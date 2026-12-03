-- Remove AI functions that are live in production but not in the repo
--
-- Background
-- ----------
-- These functions are deployed with service-role access but have no source in the repo:
-- - ai-reply
-- - crawl-source
-- - suggest-memory
-- - suggest-source-memory
--
-- This is a security risk as we cannot review or control what they do.
--
-- Solution: Drop these functions and any related tables/objects.

-- Drop the functions
drop function if exists public.ai_reply(uuid, jsonb) cascade;

drop function if exists public.crawl_source(uuid, jsonb) cascade;

drop function if exists public.suggest_memory(uuid, jsonb) cascade;

drop function if exists public.suggest_source_memory(uuid, jsonb) cascade;

-- Drop related tables if they exist
drop table if exists public.ai_memory_items cascade;

drop table if exists public.knowledge_chunks cascade;

drop table if exists public.knowledge_documents cascade;

drop table if exists public.knowledge_sources cascade;

drop table if exists public.source_ingestion_runs cascade;

-- Drop any indexes related to these tables
drop index if exists public.ai_memory_items_approved_by_idx cascade;

drop index if exists public.ai_memory_items_created_by_idx cascade;

drop index if exists public.knowledge_documents_source_id_idx cascade;

drop index if exists public.knowledge_sources_created_by_idx cascade;

drop index if exists public.source_ingestion_runs_source_id_idx cascade;

-- Policies are removed automatically by DROP TABLE ... CASCADE above; trying
-- to drop them afterwards fails because the relations no longer exist.

-- Verify the changes
select 'Functions removed' as action, count(*) as count
where not exists (
  select 1 from information_schema.routines 
  where routine_name in ('ai_reply', 'crawl_source', 'suggest_memory', 'suggest_source_memory')
  and routine_schema = 'public'
);

select 'Tables removed' as action, count(*) as count
where not exists (
  select 1 from information_schema.tables 
  where table_name in ('ai_memory_items', 'knowledge_chunks', 'knowledge_documents', 'knowledge_sources', 'source_ingestion_runs')
  and table_schema = 'public'
);
