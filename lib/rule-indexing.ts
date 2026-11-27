import { createHash } from "crypto";
import pdf from "pdf-parse";
import { classifyRuleChunk, type RuleSet } from "./rule-source-classification";
import { moduleTagsForRule } from "./module-quiz-scope";

export type PdfRulePage = { pageNumber: number; text: string };

export type IndexedRuleChunk = {
  chunkText: string;
  pageNumber: number;
  ruleNumber: string | null;
  sectionTitle: string | null;
  caseNumber: string | null;
  topic: string | null;
  topicTags: string[];
  ruleset: RuleSet;
  contentHash: string;
};

const RULE_LINE = /^(\d{1,2}(?:\.\d+){0,4})\.?\s+(.{3,})$/;
const PAGE_NOISE = /^(?:-?\s*\d+\s*-?|official (?:beach )?volleyball rules.*)$/i;

function cleanLine(value: string) {
  return value.replace(/\s+/g, " ").trim();
}

function looksLikeTopLevelRule(number: string, title: string) {
  if (number.includes(".")) return true;
  const letters = title.replace(/[^a-z]/gi, "");
  if (!letters) return false;
  const uppercase = title.replace(/[^A-Z]/g, "").length;
  return uppercase / letters.length >= 0.6;
}

function ruleHeading(line: string) {
  // PDF text runs in the Beach book join rule numbers directly to headings.
  const normalized = cleanLine(line).replace(/^(\d{1,2}(?:\.\d+){1,4})(?=[A-Za-z])/, "$1 ").replace(/^(\d{1,2})(?=[A-Z]{2})/, "$1 ");
  const match = normalized.match(RULE_LINE);
  if (!match || !looksLikeTopLevelRule(match[1], match[2])) return null;
  return { ruleNumber: match[1], title: match[2].trim() };
}

function primaryTopicForRule(ruleNumber: string, discipline: "indoor" | "beach") {
  const top = Number(ruleNumber.split(".")[0]);
  if (top >= 1 && top <= 3) return "playing_area_and_equipment";
  if (top >= 4 && top <= 5) return "team_composition";
  if (top === 7) return "rotations_and_positioning";
  if (top === 12) return "service_and_service_order";
  if ((top >= 6 && top <= 14) || (discipline === "indoor" && top === 19)) return "playing_actions";
  if (top >= 15 && top <= 18) return "interruptions";
  if (discipline === "indoor" ? top >= 20 && top <= 21 : top >= 19 && top <= 20) return "misconduct";
  if (discipline === "indoor" ? top >= 22 && top <= 30 : top >= 21 && top <= 29) return "signals_and_procedures";
  return null;
}

export function topicTagsForRule(
  ruleNumber: string | null,
  discipline: "indoor" | "beach",
  ruleset: RuleSet,
  text = ""
) {
  if (!ruleNumber || !["standard_indoor", "beach"].includes(ruleset)) return [];
  const top = Number(ruleNumber.split(".")[0]);
  const tags = new Set<string>(["basic_case_scenario", "applied_case_scenario"]);
  const primary = primaryTopicForRule(ruleNumber, discipline);
  if (primary) tags.add(primary);

  const firstRefereeRule = discipline === "indoor" ? 23 : 22;
  const secondRefereeRule = discipline === "indoor" ? 24 : 23;
  const refereeStart = discipline === "indoor" ? 22 : 21;
  const refereeEnd = discipline === "indoor" ? 30 : 29;

  if (top === firstRefereeRule) tags.add("first_referee_authority");
  if (top === secondRefereeRule) tags.add("second_referee_responsibilities");
  if (top >= refereeStart && top <= refereeEnd) {
    tags.add(discipline === "indoor" ? "crew_cooperation" : "positioning_and_cooperation");
    tags.add(discipline === "indoor" ? "signals_and_procedures" : "communication_and_signals");
  }
  if ((top >= 5 && top <= 7) || (top >= 15 && top <= secondRefereeRule)) tags.add("match_management");
  if (/position|rotation|line-?up/i.test(text)) tags.add("rotations_and_positioning");
  return Array.from(tags);
}

function chunkWords(text: string, minWords = 90, maxWords = 330) {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length <= maxWords) return [text.trim()];
  const chunks: string[] = [];
  for (let index = 0; index < words.length; index += maxWords - 25) {
    const part = words.slice(index, index + maxWords).join(" ").trim();
    if (part.split(/\s+/).length < minWords && chunks.length) chunks[chunks.length - 1] += ` ${part}`;
    else chunks.push(part);
  }
  return chunks;
}

function makeChunk(input: Omit<IndexedRuleChunk, "contentHash" | "topicTags">): IndexedRuleChunk {
  const topicTags = [...topicTagsForRule(input.ruleNumber, input.ruleset === "beach" ? "beach" : "indoor", input.ruleset, input.chunkText), ...moduleTagsForRule(input.ruleNumber, input.ruleset)];
  return {
    ...input,
    topicTags,
    contentHash: createHash("sha256").update(input.chunkText).digest("hex"),
  };
}

function appendixChunks(page: PdfRulePage, discipline: "indoor" | "beach") {
  if (discipline !== "indoor" || !/(?:4\s*v\s*4|6\s*v\s*6|tripleball|rallyball)/i.test(page.text)) return [];
  const markers = /(?=\b(?:4\s*v\s*4 Volleyball:|6\s*v\s*6 (?:Volleyball|Tripleball):|Tripleball Sequence|Guidelines for Tossers:))/gi;
  return page.text.split(markers).map(cleanLine).filter((part) => part.length >= 80).flatMap((part) => {
    const ruleset: RuleSet = /6\s*v\s*6/i.test(part) || (/tripleball/i.test(part) && page.pageNumber >= 49)
      ? "rallyball_6v6"
      : /4\s*v\s*4/i.test(part)
        ? "rallyball_4v4"
        : classifyRuleChunk(part, discipline);
    if (!["rallyball_4v4", "rallyball_6v6", "rallyball_unspecified"].includes(ruleset)) return [];
    return chunkWords(part).map((chunkText) => makeChunk({
      chunkText,
      pageNumber: page.pageNumber,
      ruleNumber: null,
      sectionTitle: ruleset === "rallyball_6v6" ? "6v6 Rallyball" : "4v4 Rallyball",
      caseNumber: null,
      topic: null,
      ruleset,
    }));
  });
}

export async function extractPdfPages(buffer: Buffer): Promise<PdfRulePage[]> {
  const pages: PdfRulePage[] = [];
  let pageNumber = 0;
  const parsePdf = pdf as unknown as (data: Buffer, options: object) => Promise<unknown>;
  await parsePdf(buffer, {
    pagerender: async (pageData: { getTextContent(options: object): Promise<{ items: Array<{ str: string; transform: number[] }> }> }) => {
      pageNumber += 1;
      const content = await pageData.getTextContent({ normalizeWhitespace: true, disableCombineTextItems: false });
      let previousY: number | undefined;
      let text = "";
      for (const item of content.items) {
        const currentY = item.transform[5];
        text += previousY === undefined || Math.abs(currentY - previousY) < 0.5 ? item.str : `\n${item.str}`;
        previousY = currentY;
      }
      pages.push({ pageNumber, text });
      return "";
    },
  });
  return pages;
}

export function buildRuleIndexChunks(pages: PdfRulePage[], discipline: "indoor" | "beach") {
  const output: IndexedRuleChunk[] = [];
  let excludedSection = false;
  let youthSection = false;
  const sections: Array<{ ruleNumber: string; title: string; text: string; pageNumber: number }> = [];

  for (const page of pages) {
    if ((page.text.match(/\.{5,}/g) || []).length >= 4) continue;
    // Section boundaries persist across pages. Repeated rule numbers in the
    // international appendix must never masquerade as Canadian domestic rules.
    if (discipline === "indoor" && /(?:SECTION\s+(?:III|IV|V)\b|FIVB\s+SPECIFIC\s+RULES)/i.test(page.text)) excludedSection = true;
    if (discipline === "beach" && sections.length > 0 && /SECTION\s*3:\s*DIAGRAMS/i.test(page.text)) excludedSection = true;
    if (excludedSection) continue;
    if (discipline === "indoor" && /YOUTH RECREATIONAL RULES OF THE GAME/i.test(page.text)) youthSection = true;
    if (discipline === "indoor" && /SECTION\s+II\b/i.test(page.text)) youthSection = false;
    const rallyball = appendixChunks(page, discipline);
    if (rallyball.length) { output.push(...rallyball); continue; }
    if (youthSection) continue;
    const lines = page.text.split(/\n+/).map(cleanLine).filter((line) => line && !PAGE_NOISE.test(line));
    for (const line of lines) {
      const heading = ruleHeading(line);
      if (heading && Number(heading.ruleNumber.split(".")[0]) <= 32) {
        sections.push({ ...heading, text: line, pageNumber: page.pageNumber });
      } else if (sections.length) {
        sections[sections.length - 1].text += ` ${line}`;
      }
    }
  }
    for (let index = 0; index < sections.length; index += 1) {
      const group = [sections[index]];
      let wordCount = sections[index].text.split(/\s+/).length;
      const topRule = sections[index].ruleNumber.split(".")[0];
      while (wordCount < 90 && sections[index + 1]?.ruleNumber.split(".")[0] === topRule) {
        index += 1;
        group.push(sections[index]);
        wordCount += sections[index].text.split(/\s+/).length;
      }
      const combined = group.map((section) => section.text).join(" ");
      const ruleset = classifyRuleChunk(combined, discipline);
      if (discipline === "indoor" && ruleset !== "standard_indoor") continue;
      for (const chunkText of chunkWords(combined)) {
        const ruleNumber = group[0].ruleNumber;
        const topic = primaryTopicForRule(ruleNumber, discipline);
        output.push(makeChunk({
          chunkText,
          pageNumber: group[0].pageNumber,
          ruleNumber,
          sectionTitle: group[0].title,
          caseNumber: chunkText.match(/\bCase\s+(\d+(?:\.\d+)*)\b/i)?.[1] || null,
          topic,
          ruleset: discipline === "beach" ? "beach" : "standard_indoor",
        }));
      }
    }
  return output.filter((chunk, index, all) => all.findIndex((candidate) => candidate.contentHash === chunk.contentHash) === index);
}

export function indexRuleDocument(pages: PdfRulePage[], discipline: "indoor" | "beach", documentType: string, sourceUrl?: string | null) {
  if (documentType === "scorekeeping_guide") return buildSupplementChunks(pages, "scorekeeping");
  if (documentType === "competition_regulations") return buildSupplementChunks(pages, "ova");
  if (sourceUrl?.endsWith("2026-27_Rule_Change_Summary_-_EN.pdf")) return buildInterpretationChunks(pages);
  return buildRuleIndexChunks(pages, discipline);
}

// These sources are instructional slides / OVA tables, rather than numbered
// domestic rules. Preserve page citations without treating slide numbers as rules.
export function buildSupplementChunks(pages: PdfRulePage[], kind: "scorekeeping" | "ova") {
  return pages.flatMap((page) => {
    const text = page.text.split(/\n+/).map(cleanLine).filter((line) => /[a-z]{3}/i.test(line)).join(" ");
    if (text.length < 100) return [];
    const rulesets: RuleSet[] = kind === "scorekeeping" ? ["standard_indoor"]
      : /4\s*v\s*4/i.test(text) && /6\s*v\s*6/i.test(text) ? []
      : /4\s*v\s*4/i.test(text) ? ["rallyball_4v4"] : /6\s*v\s*6|tripleball|tosser/i.test(text) ? ["rallyball_6v6"] : [];
    return rulesets.flatMap((ruleset) => chunkWords(text).map((chunkText) => {
      const chunk = makeChunk({ chunkText, pageNumber: page.pageNumber, ruleNumber: null,
        sectionTitle: kind === "scorekeeping" ? `Score sheet training, page ${page.pageNumber}` : ruleset === "rallyball_4v4" ? "OVA 4v4 Rallyball" : "OVA 6v6 Rallyball",
        caseNumber: null, topic: kind === "scorekeeping" ? "scorekeeping" : null, ruleset });
      if (kind === "scorekeeping") chunk.topicTags.push("scorekeeping");
      return chunk;
    }));
  });
}

export function buildInterpretationChunks(pages: PdfRulePage[]) {
  return pages.flatMap((page) => {
    // The first two pages compare old and new rule text. Index only the
    // current-season pilot note, never the superseded comparison text.
    const text = page.pageNumber === 2 ? page.text.slice(page.text.indexOf("Note: For"))
      : page.pageNumber >= 3 ? page.text.replace(/^.*?Application and Interpretation\s*/s, "") : "";
    if (!text || (page.pageNumber === 2 && !text.startsWith("Note: For"))) return [];
    const sections = text.split(/(?=Internal Pass \(Double Contact\) Interpretation|[‘']?Push.Car\w*.Catch.Throw[’']? Tip Attack|Two \(2\) Handed Attacks|Ball Contacting the Ceiling)/i);
    return sections.map(cleanLine).filter((part) => part.length > 100).flatMap((part) => chunkWords(part).map((chunkText) => ({
      ...makeChunk({ chunkText, pageNumber: page.pageNumber, ruleNumber: /9\.2\.2/.test(part) ? "9.2.2" : null,
        sectionTitle: page.pageNumber === 2 ? "2027 15U Libero pilot" : part.slice(0, 90),
        caseNumber: null, topic: "playing_actions", ruleset: "standard_indoor" }),
      topicTags: [page.pageNumber === 2 ? "libero" : "actions", "playing_actions", "basic_case_scenario", "applied_case_scenario"],
    })));
  });
}
