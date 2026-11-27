import type { SupabaseClient } from "@supabase/supabase-js";
import type { RuleSet } from "./rule-source-classification";

export const INDOOR_RULE_SOURCE = {
  title: "Volleyball Canada 2026-2027 Official Volleyball Rules",
  effectiveYear: "2026-2027",
  sourceUrl: "https://volleyball.ca/uploads/Development/Referee/Rules/Rulebook_Files/Current_Year/2026-27_VC_Rulebook_EN.pdf",
};
export const SCOREKEEPING_SOURCE = {
  title: "Volleyball Canada Score Sheet Presentation v3.5",
  effectiveYear: "3.5",
  sourceUrl: "https://volleyball.ca/uploads/Development/Referee/Rules/Volleyball_Canada_Score_Sheet_Presentation_v3.5.pdf",
};
export const INDOOR_INTERPRETATIONS_SOURCE = {
  title: "Volleyball Canada 2026-2027 Rule Changes and Interpretations",
  effectiveYear: "2026-2027",
  sourceUrl: "https://volleyball.ca/uploads/Development/Referee/Rules/Rulebook_Files/Rule_Change_Summary/2026-27_Rule_Change_Summary_-_EN.pdf",
};

// Resolve approved editions on the server; callers cannot select an older book.
export class ApprovedRuleSourceUnavailableError extends Error {
  readonly code = "INSUFFICIENT_SOURCE_CONTEXT";
  readonly status = 422;
}

export async function approvedRuleDocumentIds(supabase: SupabaseClient, discipline: "indoor" | "beach", rulesets: RuleSet[], moduleId?: string | null) {
  let query = supabase.from("rule_documents").select("id").eq("discipline", discipline);
  if (discipline === "beach") {
    query = query.eq("document_type", "official_rulebook").eq("effective_year", "2025-2028");
  } else if (rulesets.some((ruleset) => ruleset.startsWith("rallyball"))) {
    query = query.eq("document_type", "competition_regulations").eq("effective_year", "2025-2026");
  } else {
    const source = moduleId === "scorekeeping" ? SCOREKEEPING_SOURCE : INDOOR_RULE_SOURCE;
    query = query.in("source_url", moduleId === "scorekeeping" ? [source.sourceUrl] : [source.sourceUrl, INDOOR_INTERPRETATIONS_SOURCE.sourceUrl]).eq("effective_year", source.effectiveYear);
  }
  const { data, error } = await query;
  if (error) throw error;
  if (!data?.length) throw new ApprovedRuleSourceUnavailableError("The approved rule source is not available. Please try again after the rule index has been updated.");
  return data.map((document) => document.id as string);
}
