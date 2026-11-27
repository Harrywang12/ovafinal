import { getServerSupabase } from "../lib/supabase";
import { getAllModules } from "../lib/module-content";
import { moduleTagsForRule } from "../lib/module-quiz-scope";
import { approvedRuleDocumentIds } from "../lib/rule-sources";
import { searchRuleChunks } from "../lib/rag";
import type { RuleSet } from "../lib/rule-source-classification";

async function main() {
  const db = getServerSupabase();
  for (const learningModule of getAllModules()) {
    const discipline = learningModule.category === "beach" ? "beach" : "indoor";
    const rulesets: RuleSet[] = learningModule.category === "beach" ? ["beach"]
      : learningModule.category === "rallyball-4v4" ? ["rallyball_4v4", "rallyball_unspecified"]
      : learningModule.category === "rallyball-6v6" ? ["rallyball_6v6", "rallyball_unspecified"] : ["standard_indoor"];
    const documentIds = await approvedRuleDocumentIds(db, discipline, rulesets, learningModule.id);
    const chunks = await searchRuleChunks("", { discipline, rulesets, documentIds, topic: learningModule.id, refereeLevel: "level_1" }, 50);
    if (!chunks.length) throw new Error(`No current source coverage for ${learningModule.id}`);
    for (const chunk of chunks) {
      if (!documentIds.includes(chunk.document_id) || !chunk.topic_tags.includes(learningModule.id)) throw new Error(`Source leakage in ${learningModule.id}`);
      if (learningModule.id !== "scorekeeping" && chunk.rule_number && !moduleTagsForRule(chunk.rule_number, chunk.ruleset).includes(learningModule.id)) throw new Error(`Wrong chapter in ${learningModule.id}`);
    }
    console.info(JSON.stringify({ module: learningModule.id, approvedDocuments: documentIds.length, matchingChunks: chunks.length, status: "passed" }));
  }
  const documentIds = await approvedRuleDocumentIds(db, "indoor", ["standard_indoor"]);
  const uniforms = await searchRuleChunks("jerseys numbered", { discipline: "indoor", refereeLevel: "level_1", rulesets: ["standard_indoor"], documentIds, topic: "participants" }, 50);
  if (!uniforms.some((chunk) => /numbered from 1 to 99/.test(chunk.chunk_text)) || uniforms.some((chunk) => /numbered from 1 to 20/.test(chunk.chunk_text))) throw new Error("Canadian uniform-rule regression");
  console.info("PASS: Canadian jersey rule; current documents; module boundaries; all 12 modules");
}
main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; });
