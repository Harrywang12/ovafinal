import type { Module } from "./module-content";
import type { RuleSet } from "./rule-source-classification";

const CHAPTER_RULES: Record<string, number[]> = {
  facilities: [1, 2, 3], participants: [4, 5], format: [6, 7],
  actions: [8, 9, 10, 11, 12, 13, 14], interruptions: [15, 16, 17, 18],
  libero: [19], conduct: [20, 21], referees: [22, 23, 24, 27, 28, 29, 30],
};

export function moduleTagsForRule(ruleNumber: string | null, ruleset: RuleSet) {
  if (ruleset === "beach") return ["beach"];
  if (ruleset === "rallyball_4v4") return ["rallyball-4v4"];
  if (ruleset === "rallyball_6v6") return ["rallyball-6v6"];
  if (ruleset !== "standard_indoor" || !ruleNumber) return [];
  const top = Number(ruleNumber.split(".")[0]);
  return Object.entries(CHAPTER_RULES).filter(([, rules]) => rules.includes(top)).map(([id]) => id);
}

export type ModuleQuizScope = {
  moduleId: string;
  title: string;
  objectives: string[];
};

export function moduleQuizScope(module: Module): ModuleQuizScope {
  return {
    moduleId: module.id,
    title: module.title,
    objectives: module.lessons.map((lesson) => `${lesson.title} (${lesson.ruleRef}; ${lesson.subtitle}): ${lesson.keyPoints.join("; ")}${lesson.vcNote ? `; Canadian modification: ${lesson.vcNote}` : ""}`),
  };
}
