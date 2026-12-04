-- Bind audit actors to the authenticated session. Clients may not attribute
-- group creation or membership changes to another user.
alter table public.contact_groups
  alter column created_by set default auth.uid();
alter table public.contact_group_members
  alter column added_by set default auth.uid();

create or replace function public.prevent_contact_group_creator_rewrite()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.created_by := old.created_by;
  return new;
end;
$$;

drop trigger if exists contact_groups_creator_immutable on public.contact_groups;
create trigger contact_groups_creator_immutable
before update on public.contact_groups
for each row execute function public.prevent_contact_group_creator_rewrite();

drop policy if exists "agents can create contact groups" on public.contact_groups;
create policy "agents can create contact groups" on public.contact_groups
  for insert to authenticated
  with check (
    created_by = (select auth.uid())
    and exists (
      select 1 from public.tenant_members tm
      where tm.tenant_id = contact_groups.tenant_id
        and tm.user_id = (select auth.uid())
        and tm.role in ('owner', 'admin', 'agent')
    )
  );

drop policy if exists "agents can add contact group members" on public.contact_group_members;
create policy "agents can add contact group members" on public.contact_group_members
  for insert to authenticated
  with check (
    added_by = (select auth.uid())
    and exists (
      select 1 from public.tenant_members tm
      where tm.tenant_id = contact_group_members.tenant_id
        and tm.user_id = (select auth.uid())
        and tm.role in ('owner', 'admin', 'agent')
    )
  );

revoke all on function public.prevent_contact_group_creator_rewrite() from public, anon, authenticated;
