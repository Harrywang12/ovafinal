import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { AI_CONFIG } from "./ai-config";
import { recordQuizGenerationOutcome } from "./ai-telemetry";
import {
  acceptBlueprint,
  blueprintConceptKey,
  getActiveBlueprintFingerprints,
  rankBlueprintCandidates,
  releaseBlueprint,
  reserveBlueprint,
  type QuizBlueprint,
} from "./quiz-blueprint-planner";
import {
  generatedQuizQuestionSchema,
  shuffleQuestionOptions,
  validateGeneratedQuestion,
  type GeneratedQuizQuestion,
} from "./generated-quiz-question";
import { llmObject } from "./llm";
import { RateLimitError, RateLimitUnavailableError } from "./rate-limit";
import { assessQuizQuestionNovelty, getRecentStructuredQuizHistory, type StructuredQuizHistory } from "./quiz-question-history";
import { styleInstruction } from "./quiz-question-styles";
import { searchRuleChunks } from "./rag";
import type { QuizDifficulty, QuizDiscipline, RefereeLevel } from "./quiz-programs";
import type { RuleSet } from "./rule-source-classification";
import { approvedRuleDocumentIds } from "./rule-sources";
import type { ModuleQuizScope } from "./module-quiz-scope";

export class QuizGenerationError extends Error {
  constructor(public code: string, message: string, public status = 422) {
    super(message);
  }
}

export type QuizGenerationFlow = "adaptive" | "program" | "module";

export type GenerateQuestionInput = {
  supabase: SupabaseClient;
  userId: string;
  discipline: QuizDiscipline;
  refereeLevel: RefereeLevel;
  difficulty: QuizDifficulty;
  topic: string;
  flow?: QuizGenerationFlow;
  moduleId?: string | null;
  quizSessionId?: string | null;
  rulesets?: RuleSet[];
  sourceQuery?: string;
  requireSourceTopic?: boolean;
  maxAttempts?: number;
  blueprint?: QuizBlueprint;
  sourceDocumentIds?: string[];
  moduleScope?: ModuleQuizScope;
};

const generatedLanguageSchema = z.object({
  question: z.string().trim().min(1),
  options: z.tuple([
    z.string().trim().min(1), z.string().trim().min(1),
    z.string().trim().min(1), z.string().trim().min(1),
  ]),
  correctOptionIndex: z.number().int().min(0).max(3),
  explanation: z.string().trim().min(1),
  supportingQuote: z.string().trim().min(20),
}).superRefine((value, ctx) => {
  if (new Set(value.options.map((option) => option.toLowerCase())).size !== 4) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["options"], message: "Options must be unique" });
  }
});

const verificationSchema = z.object({
  supported: z.boolean(),
  answerSupported: z.boolean(),
  explanationSupported: z.boolean(),
  positionRulesSupported: z.boolean().optional(),
  domesticRulesSupported: z.boolean().optional(),
  lessonAligned: z.boolean().optional(),
  failureCode: z.enum(["ANSWER_NOT_ENTAILED", "EXPLANATION_NOT_ENTAILED", "SOURCE_MISMATCH", "AMBIGUOUS_ANSWER", "POSITION_RULE_CONTRADICTION", "LESSON_MISMATCH"]).optional(),
});

// VC Rules 7.4.3.1–7.4.4 and 7.5.1. Keep these checks separate from
// source entailment: a short excerpt can omit the timing or equality exception.
// https://volleyball.ca/uploads/Development/Referee/Rules/Rulebook_Files/Current_Year/2026-27_VC_Rulebook_EN.pdf
const INDOOR_POSITION_CHECKS = [
  "Indoor position checks: Judge relative positional order at the moment of the service hit, not throughout the rally or simply before service contact.",
  "After the service hit, changing places on the team's court or free zone alone is legal: a front-left player may move to front-right during a rally without a positional fault.",
  "Players retain their rotational front-row/back-row status; attack, blocking and Libero restrictions still apply.",
  "When comparing feet at service contact, level with is legal, as is a back-row player having at least part of one foot further from the centre line than the corresponding front-row player's front foot.",
  "Lateral foot-order checks also permit level positions. Use the last floor contact for airborne players.",
  "Never require strictly separated feet or three front-row players to remain along the net during a rally. Do not invent a fault that is not described in the question.",
  "These are consistency checks; the answer and explanation must still be entailed by the supplied source. If the excerpt omits a necessary condition, do not assume that condition away.",
].join(" ");

const CANADIAN_RULE_CHECKS = [
  "Canadian domestic checks for 2026-2027: Jersey numbers are 1-99, not the FIVB-specific 1-20 restriction; requested timeouts last 60 seconds.",
  "16U/17U permit one Libero per set; 18U permits up to two, with one on court at a time. The 15U Libero pilot is specific to 2027 VC Championships and any PTA/event explicitly adopting it, not all 15U play.",
  "An overhand finger double contact on the second team hit during one action is not penalized if it stays on the same side. A double contact on a completed attack hit remains a fault. Catch/throw restrictions still apply.",
  "A first or second team hit may touch the ceiling or attached infrastructure above the playing area if it remains available for the same team to continue. A rebound into the opponent's court, an overhead contact outside the playing area, or a third-hit ceiling contact is a fault.",
  "A Libero declared unable to play and replaced through re-designation cannot return that match; the newly re-designated Libero continues in the Libero role.",
  "Reject an answer that contradicts these current Canadian rules even if a generic source passage could be read to support it. Preserve age, event, timing and exception conditions; do not test an exception unless the supplied source supports it.",
].join(" ");

function usesStandardIndoorRules(input: GenerateQuestionInput) {
  return input.discipline === "indoor" && configuredRulesets(input).includes("standard_indoor");
}

function scopeFor(input: GenerateQuestionInput) {
  const flow = input.flow || (input.quizSessionId ? "program" : "adaptive");
  return { flow, scope: flow === "program" ? "program" : flow === "module" ? "module" : "adaptive" } as const;
}

function configuredRulesets(input: GenerateQuestionInput) {
  return input.rulesets || [input.discipline === "indoor" ? "standard_indoor" : "beach"] as RuleSet[];
}

function snake(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 64) || "rule_concept";
}

function levelGuidance(level: RefereeLevel) {
  if (level === "level_1") return "Use a fundamental rule and one clear application. Do not test authority beyond this level.";
  if (level === "level_2") return "Use realistic role-based application within Level 2 responsibilities.";
  return "Use realistic applied officiating judgment within the assigned referee level.";
}

function disciplineGuidance(discipline: QuizDiscipline, rulesets: RuleSet[]) {
  if (rulesets.some((value) => value.startsWith("rallyball"))) return "Use only the supplied Rallyball format and never import standard six-player or beach procedures.";
  return discipline === "indoor"
    ? "Use standard six-player Indoor rules only; never introduce Rallyball, Tripleball, or beach procedures."
    : "Use two-player Beach rules only; never introduce Indoor or Rallyball procedures.";
}

function generationMessages(input: GenerateQuestionInput, blueprint: QuizBlueprint) {
  return [
    {
      role: "system" as const,
      content: "Create one official-source-grounded volleyball referee multiple-choice question. Return JSON only with: question, exactly four unique options, correctOptionIndex (0-3), concise explanation, and supportingQuote. The quote must be copied exactly as one contiguous substring of the source. Use only the supplied source. Preserve its timing conditions, equality allowances and exceptions. Do not output metadata or citations. Exactly one option must be correct."
        + (usesStandardIndoorRules(input) ? `\n${INDOOR_POSITION_CHECKS}\n${CANADIAN_RULE_CHECKS}` : ""),
    },
    {
      role: "user" as const,
      content: `Blueprint:\nquestionStyle=${blueprint.questionStyle}\nstyleInstruction=${styleInstruction(blueprint.questionStyle)}\nscenarioType=${blueprint.scenarioType}\nrefereeRole=${blueprint.refereeRole}\ndecisionType=${blueprint.decisionType}\ndifficulty=${input.difficulty}\n${levelGuidance(input.refereeLevel)}\n${disciplineGuidance(input.discipline, configuredRulesets(input))}\n${moduleScopeInstruction(input)}\n\nOfficial source (the only authority):\n${blueprint.chunk.chunk_text}`,
    },
  ];
}

function moduleScopeInstruction(input: GenerateQuestionInput) {
  return input.moduleScope ? `Test only the lessons in ${input.moduleScope.title}. A related word alone is not lesson relevance (for example, generic blocking is not a Libero question). The tested concept must be taught by these objectives, and the official source must support the answer:\n${input.moduleScope.objectives.join("\n")}` : "";
}

function verificationMessages(input: GenerateQuestionInput, question: GeneratedQuizQuestion, blueprint: QuizBlueprint) {
  return [
    {
      role: "system" as const,
      content: "Classify whether a multiple-choice question is fully entailed by the supplied official source. Return compact JSON only: supported, answerSupported, explanationSupported, and optional failureCode. supported is true only if the selected answer and explanation are both supported and exactly one option is correct. Check the scenario's actual timing and conditions, not just whether the quote mentions a similar rule."
        + (input.moduleScope ? " Also return lessonAligned: true only if the tested concept is explicitly taught in the supplied lesson objectives. Generic volleyball relevance is insufficient. A mismatch makes supported false with failureCode LESSON_MISMATCH." : "")
        + (usesStandardIndoorRules(input)
          ? `\n${INDOOR_POSITION_CHECKS}\n${CANADIAN_RULE_CHECKS}\nAlso return domesticRulesSupported: true only if the answer and explanation satisfy the current Canadian domestic checks, and positionRulesSupported: true only if they pass every applicable indoor position check (true if none apply). A position violation makes supported false with failureCode POSITION_RULE_CONTRADICTION. A Canadian domestic contradiction makes supported false with failureCode SOURCE_MISMATCH. Incorrect distractors are allowed; assess the selected answer and explanation.`
          : ""),
    },
    {
      role: "user" as const,
      content: `${moduleScopeInstruction(input)}\nOfficial source:\n${blueprint.chunk.chunk_text}\n\nQuestion:\n${question.question}\nOptions:\n${question.options.map((option, index) => `${index}: ${option}`).join("\n")}\nSelected answer:\n${question.answer}\nExplanation:\n${question.explanation}\nSupporting quote:\n${question.sourceExcerpt}`,
    },
  ];
}

async function historyFor(input: GenerateQuestionInput) {
  const { scope } = scopeFor(input);
  return getRecentStructuredQuizHistory({
    supabase: input.supabase, userId: input.userId, scope,
    moduleId: input.moduleId || null, discipline: input.discipline, refereeLevel: input.refereeLevel,
  });
}

export async function planGroundedQuizBlueprint(
  input: GenerateQuestionInput,
  history?: StructuredQuizHistory[],
  locallyExcluded: Set<string> = new Set(),
  excludedConcepts: Set<string> = new Set()
): Promise<QuizBlueprint> {
  const { scope } = scopeFor(input);
  const documentIds = input.sourceDocumentIds ?? await approvedRuleDocumentIds(input.supabase, input.discipline, configuredRulesets(input), input.moduleId);
  const retrievalTopic = input.requireSourceTopic === false ? undefined : input.topic;
  const filters = {
    discipline: input.discipline,
    refereeLevel: input.refereeLevel,
    topic: retrievalTopic,
    rulesets: configuredRulesets(input),
    documentIds,
  };
  let chunks = await searchRuleChunks(input.sourceQuery || "", filters, AI_CONFIG.novelty.candidateChunkCount);
  if (!chunks.length && !input.moduleScope && input.sourceQuery) {
    chunks = await searchRuleChunks("", filters, AI_CONFIG.novelty.candidateChunkCount);
  }
  chunks = chunks.filter((chunk) => documentIds.includes(chunk.document_id)
    && (!input.moduleScope || chunk.topic === input.moduleScope.moduleId || chunk.topic_tags.includes(input.moduleScope.moduleId)));
  if (!chunks.length) throw new QuizGenerationError("INSUFFICIENT_SOURCE_CONTEXT", "No suitable official source material was found for this question.", 422);
  const [recentHistory, reserved] = await Promise.all([
    history ? Promise.resolve(history) : historyFor(input),
    getActiveBlueprintFingerprints(input.supabase, input.userId, scope),
  ]);
  for (const fingerprint of locallyExcluded) reserved.add(fingerprint);
  const candidates = rankBlueprintCandidates(chunks, input.topic, input.difficulty, recentHistory, reserved)
    .filter((candidate) => !excludedConcepts.has(blueprintConceptKey(candidate)));
  const result = await reserveBlueprint({
    supabase: input.supabase, userId: input.userId, scope,
    moduleId: input.moduleId, quizSessionId: input.quizSessionId,
    candidates, excludedFingerprints: locallyExcluded,
  });
  if (!result) throw new QuizGenerationError("BLUEPRINT_RESERVATION_CONFLICT", "No distinct question blueprint could be reserved.", 409);
  return result;
}

export async function planGroundedQuizBlueprints(
  base: Omit<GenerateQuestionInput, "topic" | "difficulty" | "blueprint">,
  requests: Array<{ topic: string; difficulty: QuizDifficulty; sourceQuery?: string }>
) {
  if (!requests.length) return [];
  const history = await historyFor({ ...base, ...requests[0] });
  const excluded = new Set<string>();
  const excludedConcepts = new Set<string>();
  const planned: QuizBlueprint[] = [];
  try {
    for (const request of requests) {
      const blueprint = await planGroundedQuizBlueprint({ ...base, ...request }, history, excluded, excludedConcepts);
      excluded.add(blueprint.fingerprint);
      excludedConcepts.add(blueprintConceptKey(blueprint));
      planned.push(blueprint);
    }
    return planned;
  } catch (error) {
    await Promise.all(planned.map((blueprint) => releaseBlueprint(base.supabase, blueprint.reservationId)));
    throw error;
  }
}

function assembleQuestion(input: GenerateQuestionInput, blueprint: QuizBlueprint, language: z.infer<typeof generatedLanguageSchema>) {
  const quotedRule = language.supportingQuote.match(/(?:^|\s)(\d{1,2}(?:\.\d+){1,4})\s+[A-Z]/)?.[1];
  const ruleId = quotedRule || blueprint.ruleId;
  const ruleReference = blueprint.chunk.rule_number
    ? `Rule ${ruleId}`
    : blueprint.chunk.section_title || "Official rule source";
  return generatedQuizQuestionSchema.parse({
    question: language.question,
    options: language.options,
    answer: language.options[language.correctOptionIndex],
    explanation: language.explanation,
    ruleReference,
    discipline: input.discipline,
    refereeLevel: input.refereeLevel,
    difficulty: input.difficulty,
    topic: input.topic,
    subtopic: snake(`${input.topic}_${blueprint.ruleId}`),
    ruleId,
    scenarioType: blueprint.scenarioType,
    refereeRole: blueprint.refereeRole,
    decisionType: blueprint.decisionType,
    questionStyle: blueprint.questionStyle,
    sourceDocumentId: blueprint.chunk.document_id,
    sourceChunkIds: [blueprint.chunk.id],
    sourceExcerpt: language.supportingQuote,
    blueprintFingerprint: blueprint.fingerprint,
  });
}

export async function generateGroundedQuizQuestion(input: GenerateQuestionInput): Promise<GeneratedQuizQuestion> {
  input = { ...input, sourceDocumentIds: input.sourceDocumentIds ?? await approvedRuleDocumentIds(input.supabase, input.discipline, configuredRulesets(input), input.moduleId) };
  const { flow, scope } = scopeFor(input);
  const attempts = Math.min(2, input.maxAttempts ?? AI_CONFIG.novelty.maxAttempts);
  const history = await historyFor(input);
  const attemptedFingerprints = new Set<string>();
  const attemptedConcepts = new Set<string>();
  let blueprint = input.blueprint;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    blueprint ||= await planGroundedQuizBlueprint(input, history, attemptedFingerprints, attemptedConcepts);
    attemptedFingerprints.add(blueprint.fingerprint);
    attemptedConcepts.add(blueprintConceptKey(blueprint));
    try {
      if (!input.sourceDocumentIds!.includes(blueprint.chunk.document_id)
        || (input.moduleScope && blueprint.chunk.topic !== input.moduleScope.moduleId && !blueprint.chunk.topic_tags.includes(input.moduleScope.moduleId))) {
        throw new Error("SOURCE_SCOPE_MISMATCH");
      }
      const language = await llmObject(generationMessages(input, blueprint), generatedLanguageSchema, {
        maxTokens: AI_CONFIG.outputTokens.quiz, timeoutMs: AI_CONFIG.timeoutMs,
        userId: input.userId, requestType: `quiz_generation:${flow}`, attempt,
      });
      const question = validateGeneratedQuestion(assembleQuestion(input, blueprint, language), {
        discipline: input.discipline, refereeLevel: input.refereeLevel, difficulty: input.difficulty,
        topic: input.topic, questionStyle: blueprint.questionStyle,
        requireSourceTopic: input.requireSourceTopic, rulesets: configuredRulesets(input),
        sourceDocumentIds: input.sourceDocumentIds,
      }, [blueprint.chunk]);
      const novelty = await assessQuizQuestionNovelty({
        supabase: input.supabase, userId: input.userId, scope,
        moduleId: input.moduleId || null, discipline: input.discipline, refereeLevel: input.refereeLevel,
        questionText: question.question, metadata: question,
      });
      if (novelty.duplicate) throw new Error(`DUPLICATE_${novelty.reason || "UNKNOWN"}`);
      const verification = await llmObject(verificationMessages(input, question, blueprint), verificationSchema, {
        maxTokens: AI_CONFIG.outputTokens.verifier, timeoutMs: 12_000,
        userId: input.userId, requestType: `quiz_verification:${flow}`, attempt,
      });
      if (usesStandardIndoorRules(input) && verification.positionRulesSupported !== true) {
        throw new Error("GROUNDING_POSITION_RULE_CONTRADICTION");
      }
      if (usesStandardIndoorRules(input) && verification.domesticRulesSupported !== true) throw new Error("GROUNDING_CANADIAN_RULE_CONTRADICTION");
      if (input.moduleScope && verification.lessonAligned !== true) throw new Error("GROUNDING_LESSON_MISMATCH");
      if (!verification.supported || !verification.answerSupported || !verification.explanationSupported) {
        throw new Error(`GROUNDING_${verification.failureCode || "REJECTED"}`);
      }
      await acceptBlueprint(input.supabase, blueprint.reservationId);
      console.info("quiz_generation_outcome", {
        flow, attempt, outcome: "accepted", validation: "passed", duplicate: false,
        verifier: "supported", blueprintFingerprint: blueprint.fingerprint,
      });
      await recordQuizGenerationOutcome({
        userId: input.userId, flow, attempt, blueprintFingerprint: blueprint.fingerprint, outcome: "accepted",
      });
      return shuffleQuestionOptions(question);
    } catch (error) {
      const reason = error instanceof Error ? error.message : "unknown";
      const rejectionStage = reason.startsWith("DUPLICATE_")
        ? "duplicate" as const
        : reason.startsWith("GROUNDING_")
          ? "verification" as const
          : reason.includes("DeepSeek")
            ? "generation" as const
            : "validation" as const;
      console.info("quiz_generation_outcome", {
        flow, attempt, outcome: "rejected",
        reason,
        blueprintFingerprint: blueprint.fingerprint,
      });
      await recordQuizGenerationOutcome({
        userId: input.userId, flow, attempt, blueprintFingerprint: blueprint.fingerprint,
        outcome: "rejected", rejectionStage, rejectionReason: reason,
      });
      await releaseBlueprint(input.supabase, blueprint.reservationId);
      blueprint = undefined;
      if (error instanceof RateLimitError || error instanceof RateLimitUnavailableError) throw error;
    }
  }
  throw new QuizGenerationError("UNIQUE_QUESTION_GENERATION_FAILED", "A sufficiently distinct, source-supported question could not be generated.", 422);
}
