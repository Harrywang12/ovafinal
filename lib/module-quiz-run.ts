import { z } from "zod";
import { MODULE_PASS_QUESTION_REQUIREMENT } from "./learning";

export const moduleQuestionSchema = z.object({
  id: z.string().min(1), module_id: z.string().optional(),
  question_level: z.enum(["beginner", "intermediate", "hard"]).optional(),
  question: z.string().min(1), options: z.array(z.string()).length(4),
  rule_reference: z.string().nullable().optional(),
});
export const moduleFeedbackSchema = z.object({
  correct: z.boolean(), answer: z.string(), explanation: z.string(),
  rule_reference: z.string().nullable().optional(), source_excerpt: z.string().nullable().optional(),
  source_title: z.string().nullable().optional(),
});
const runSchema = z.object({
  version: z.literal(1), started: z.boolean(),
  answered: z.array(z.object({ questionId: z.string(), correct: z.boolean() })).max(MODULE_PASS_QUESTION_REQUIREMENT),
  question: moduleQuestionSchema.nullable(), selectedAnswer: z.string().nullable(), feedback: moduleFeedbackSchema.nullable(),
});
export type ModuleQuizRun = z.infer<typeof runSchema>;
export const emptyModuleQuizRun = (): ModuleQuizRun => ({ version: 1, started: false, answered: [], question: null, selectedAnswer: null, feedback: null });

export function restoreModuleQuizRun(value: string | null, moduleId: string): ModuleQuizRun {
  try {
    const parsed = runSchema.safeParse(JSON.parse(value || "null"));
    if (!parsed.success) return emptyModuleQuizRun();
    const run = parsed.data;
    if (new Set(run.answered.map((answer) => answer.questionId)).size !== run.answered.length
      || (run.question?.module_id && run.question.module_id !== moduleId)
      || (!run.started && (run.answered.length || run.question))) return emptyModuleQuizRun();
    return run;
  } catch { return emptyModuleQuizRun(); }
}

export function recordModuleQuizAnswer(run: ModuleQuizRun, questionId: string, feedback: z.infer<typeof moduleFeedbackSchema>): ModuleQuizRun {
  if (run.question?.id !== questionId || run.answered.some((answer) => answer.questionId === questionId)
    || run.answered.length >= MODULE_PASS_QUESTION_REQUIREMENT) return run;
  return { ...run, feedback, answered: [...run.answered, { questionId, correct: feedback.correct }] };
}
