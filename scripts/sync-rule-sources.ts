import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { buildInterpretationChunks, buildRuleIndexChunks, buildSupplementChunks, extractPdfPages, type IndexedRuleChunk } from "../lib/rule-indexing";
import { INDOOR_INTERPRETATIONS_SOURCE, INDOOR_RULE_SOURCE, SCOREKEEPING_SOURCE } from "../lib/rule-sources";
import { getAllModules } from "../lib/module-content";

const dryRun = process.argv.includes("--dry-run");
const sources = [
  { ...INDOOR_RULE_SOURCE, file: "public/rulebook-compressed.pdf", discipline: "indoor", documentType: "official_rulebook", kind: "rules" },
  { ...INDOOR_INTERPRETATIONS_SOURCE, file: "rulebooks/2026-27-rule-changes.pdf", discipline: "indoor", documentType: "referee_guidelines", kind: "interpretations" },
  { ...SCOREKEEPING_SOURCE, file: "rulebooks/scorekeeping.pdf", discipline: "indoor", documentType: "scorekeeping_guide", kind: "scorekeeping" },
  { title: "FIVB Official Beach Volleyball Rules 2025-2028", effectiveYear: "2025-2028", sourceUrl: null, file: "rulebooks/beachrules.pdf", discipline: "beach", documentType: "official_rulebook", kind: "rules" },
  { title: "OVA 2025-2026 Rallyball Playing Regulations", effectiveYear: "2025-2026", sourceUrl: null, file: "rulebooks/6v6and4v4rules.pdf", discipline: "indoor", documentType: "competition_regulations", kind: "ova" },
  { title: "OVA 2025-2026 Rallyball Additional Regulations", effectiveYear: "2025-2026", sourceUrl: null, file: "rulebooks/additional4v4and6v6info.pdf", discipline: "indoor", documentType: "competition_regulations", kind: "ova" },
] as const;

async function main() {
  const coverage = new Map<string, number>();
  // Extract and validate everything before changing the remote index.
  const prepared = [];
  for (const source of sources) {
    const buffer = await readFile(source.file);
    const pages = await extractPdfPages(buffer);
    if (source.kind === "rules" && source.discipline === "indoor" && !/2026[–-]2027/.test(pages[0].text.replace(/\s/g, ""))) throw new Error("The indoor PDF is not the approved 2026-2027 edition");
    const chunks: IndexedRuleChunk[] = source.kind === "rules" ? buildRuleIndexChunks(pages, source.discipline)
      : source.kind === "interpretations" ? buildInterpretationChunks(pages) : buildSupplementChunks(pages, source.kind);
    if (!chunks.length) throw new Error(`No usable source material in ${source.file}`);
    for (const chunk of chunks) for (const tag of chunk.topicTags) coverage.set(tag, (coverage.get(tag) || 0) + 1);
    if (source.kind === "rules" && source.discipline === "indoor" && chunks.some((chunk) => /FIVB, World and Official Competitions, players' jerseys|numbered from 1 to 20/.test(chunk.chunkText))) throw new Error("International appendix leaked into domestic rules");
    prepared.push({ source, buffer, chunks });
    console.info(JSON.stringify({ source: source.title, chunks: chunks.length }));
  }
  for (const learningModule of getAllModules()) if (!coverage.get(learningModule.id)) throw new Error(`Missing module source coverage: ${learningModule.id}`);
  console.info(JSON.stringify({ moduleCoverage: Object.fromEntries(getAllModules().map((learningModule) => [learningModule.id, coverage.get(learningModule.id)])) }));
  if (dryRun) return;
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY) throw new Error("Supabase server credentials are required");
  const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY, { auth: { persistSession: false } });
  for (const { source, buffer, chunks } of prepared) {
    const { data: documents, error: listError } = await db.from("rule_documents").select("id,title,active_index_version,storage_path,effective_year,source_url").eq("discipline", source.discipline).eq("document_type", source.documentType);
    if (listError) throw listError;
    const existing = documents?.find((document) => document.title === source.title)
      || (source.kind === "rules" ? documents?.find((document) => source.discipline === "beach" || document.title.startsWith("Volleyball Canada")) : undefined);
    // New documents point at an empty version 1 while version 2 is staged.
    // The schema requires positive versions; no partial staged rows are active.
    const previousVersion = Number(existing?.active_index_version || 1);
    const version = previousVersion + 1;
    const hash = createHash("sha256").update(buffer).digest("hex");
    const storagePath = `approved/${hash}-${source.file.split("/").at(-1)}`;
    if (existing?.storage_path === storagePath && existing.effective_year === source.effectiveYear && existing.source_url === source.sourceUrl) {
      const { data: active, error } = await db.from("rule_chunks").select("content_hash,rule_number,ruleset,topic,topic_tags").eq("document_id", existing.id).eq("index_version", previousVersion);
      if (error) throw error;
      const expected = chunks.map((chunk) => JSON.stringify([chunk.contentHash, chunk.ruleNumber, chunk.ruleset, chunk.topic, [...chunk.topicTags].sort()])).sort();
      const actual = (active || []).map((chunk) => JSON.stringify([chunk.content_hash, chunk.rule_number, chunk.ruleset, chunk.topic, [...chunk.topic_tags].sort()])).sort();
      if (JSON.stringify(expected) === JSON.stringify(actual)) { console.info(JSON.stringify({ unchanged: source.title, indexVersion: previousVersion })); continue; }
    }
    const { error: uploadError } = await db.storage.from("rules").upload(storagePath, buffer, { contentType: "application/pdf", upsert: true });
    if (uploadError) throw uploadError;
    const metadata = { title: source.title, discipline: source.discipline, document_type: source.documentType, effective_year: source.effectiveYear, source_url: source.sourceUrl, storage_path: storagePath };
    let documentId = existing?.id;
    if (!documentId) {
      const { data, error } = await db.from("rule_documents").insert({ ...metadata, active_index_version: previousVersion }).select("id").single();
      if (error) throw error;
      documentId = data.id;
    }
    try {
      for (let offset = 0; offset < chunks.length; offset += 50) {
        const rows = chunks.slice(offset, offset + 50).map((chunk, index) => ({ document_id: documentId, chunk_text: chunk.chunkText,
          page_number: chunk.pageNumber, rule_number: chunk.ruleNumber, section_title: chunk.sectionTitle, case_number: chunk.caseNumber,
          topic: chunk.topic, topic_tags: chunk.topicTags, ruleset: chunk.ruleset, index_version: version, chunk_index: offset + index,
          content_hash: chunk.contentHash, minimum_referee_level: "level_1", maximum_referee_level: "level_4" }));
        const { error } = await db.from("rule_chunks").insert(rows);
        if (error) throw error;
      }
      const { count, error: countError } = await db.from("rule_chunks").select("id", { count: "exact", head: true }).eq("document_id", documentId).eq("index_version", version);
      if (countError || count !== chunks.length) throw countError || new Error("Staged index count did not match");
      const { data: activated, error: activationError } = await db.from("rule_documents").update({ ...metadata, active_index_version: version })
        .eq("id", documentId).eq("active_index_version", previousVersion).select("id").maybeSingle();
      if (activationError || !activated) throw activationError || new Error("Another index update won activation; retry after reviewing the current source");
      console.info(JSON.stringify({ activated: source.title, documentId, indexVersion: version, rollbackVersion: existing?.active_index_version ?? null, rollbackStoragePath: existing?.storage_path ?? null }));
    } catch (error) {
      const { data: current } = await db.from("rule_documents").select("active_index_version").eq("id", documentId).single();
      if (current && current.active_index_version !== version) await db.from("rule_chunks").delete().eq("document_id", documentId).eq("index_version", version);
      throw error;
    }
  }
}

main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; });
