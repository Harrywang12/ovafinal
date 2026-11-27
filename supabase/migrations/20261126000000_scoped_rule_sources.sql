begin;

drop function if exists public.search_rule_chunks_fts(text, integer, text, text, text[], text, text[], uuid[]);

create function public.search_rule_chunks_fts(
  search_query text default null,
  match_count integer default 6,
  filter_discipline text default null,
  filter_referee_level text default null,
  filter_document_types text[] default null,
  filter_topic text default null,
  filter_rulesets text[] default null,
  exclude_chunk_ids uuid[] default null,
  filter_document_ids uuid[] default null
) returns table (
  id uuid,
  document_id uuid,
  document_title text,
  document_type text,
  discipline text,
  ruleset text,
  chunk_text text,
  page_number integer,
  rule_number text,
  section_title text,
  case_number text,
  topic text,
  topic_tags text[],
  source_url text,
  storage_path text,
  index_version integer,
  chunk_index integer,
  content_hash text,
  similarity double precision
) language sql stable as $$
  with query as (
    select case
      when nullif(btrim(search_query), '') is null then null::tsquery
      else websearch_to_tsquery('english', search_query)
    end as terms
  )
  select c.id, c.document_id, d.title, d.document_type, d.discipline, c.ruleset,
    c.chunk_text, c.page_number, c.rule_number, c.section_title, c.case_number,
    c.topic, c.topic_tags, d.source_url, d.storage_path, c.index_version, c.chunk_index,
    c.content_hash,
    (case when q.terms is null then 0.0 else ts_rank_cd(c.search_vector, q.terms, 32) end
      + case when filter_topic is not null and (c.topic = filter_topic or filter_topic = any(c.topic_tags)) then 1.0 else 0.0 end
      + case when nullif(btrim(search_query), '') is not null then
          greatest(similarity(coalesce(c.rule_number, ''), search_query), similarity(coalesce(c.section_title, ''), search_query)) * 0.25
        else 0.0 end)::double precision as similarity
  from public.rule_chunks c
  join public.rule_documents d on d.id = c.document_id
  cross join query q
  where c.index_version = d.active_index_version
    and (filter_document_ids is null or d.id = any(filter_document_ids))
    and (filter_discipline is null or d.discipline = filter_discipline)
    and (filter_document_types is null or d.document_type = any(filter_document_types))
    and (filter_rulesets is null or c.ruleset = any(filter_rulesets))
    and (filter_topic is null or c.topic = filter_topic or filter_topic = any(c.topic_tags))
    and (exclude_chunk_ids is null or not (c.id = any(exclude_chunk_ids)))
    and (
      filter_referee_level is null
      or (
        coalesce(nullif(substring(c.minimum_referee_level from '[0-9]+'), ''), '1')::integer <= substring(filter_referee_level from '[0-9]+')::integer
        and coalesce(nullif(substring(c.maximum_referee_level from '[0-9]+'), ''), '4')::integer >= substring(filter_referee_level from '[0-9]+')::integer
      )
    )
    and (q.terms is null or c.search_vector @@ q.terms
      or similarity(coalesce(c.rule_number, ''), search_query) > 0.25
      or similarity(coalesce(c.section_title, ''), search_query) > 0.2)
  order by similarity desc, c.rule_number nulls last, c.chunk_index
  limit greatest(1, least(match_count, 50));
$$;

revoke all on function public.search_rule_chunks_fts(text, integer, text, text, text[], text, text[], uuid[], uuid[]) from public, anon, authenticated;
grant execute on function public.search_rule_chunks_fts(text, integer, text, text, text[], text, text[], uuid[], uuid[]) to service_role;

notify pgrst, 'reload schema';
commit;
