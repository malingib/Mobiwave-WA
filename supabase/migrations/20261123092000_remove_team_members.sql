-- Remove team_members table which is not used anymore
--
-- Background
-- ----------
-- The team_members table was the source of C4 recursion in the prior audit.
-- It has 0 rows and only a SELECT policy, making it redundant.
-- The tenant_members table is now used for team management.

-- Drop the team_members table
drop table if exists public.team_members cascade;

-- Drop any indexes related to this table
drop index if exists public.idx_team_members_tenant cascade;

drop index if exists public.idx_team_members_user cascade;

drop index if exists public.idx_team_members_role cascade;

-- Policies are removed by DROP TABLE ... CASCADE; no relation remains here.

-- Drop any functions that reference this table
drop function if exists public.is_team_member(uuid, uuid) cascade;

drop function if exists public.is_tenant_admin(uuid, uuid) cascade;

-- Verify the table is removed
select 'team_members table removed' as status
where not exists (
  select 1 from information_schema.tables 
  where table_name = 'team_members'
  and table_schema = 'public'
);
