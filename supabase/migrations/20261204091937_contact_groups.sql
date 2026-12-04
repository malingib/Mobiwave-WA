create table if not exists public.contact_groups (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  name text not null,
  description text,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint contact_groups_name_length check (length(btrim(name)) between 1 and 80),
  constraint contact_groups_description_length check (description is null or length(description) <= 280),
  constraint contact_groups_tenant_id_id_key unique (tenant_id, id)
);

create unique index if not exists contact_groups_tenant_name_ci_key
  on public.contact_groups (tenant_id, lower(btrim(name)));
create index if not exists contact_groups_tenant_created_idx
  on public.contact_groups (tenant_id, created_at desc);

create table if not exists public.contact_group_members (
  tenant_id uuid not null,
  group_id uuid not null,
  contact_id uuid not null,
  added_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (tenant_id, group_id, contact_id),
  constraint contact_group_members_group_same_tenant_fk
    foreign key (tenant_id, group_id)
    references public.contact_groups(tenant_id, id) on delete cascade,
  constraint contact_group_members_contact_same_tenant_fk
    foreign key (tenant_id, contact_id)
    references public.contacts(tenant_id, id) on delete cascade
);
create index if not exists contact_group_members_tenant_contact_idx
  on public.contact_group_members (tenant_id, contact_id, group_id);

alter table public.contact_groups enable row level security;
alter table public.contact_group_members enable row level security;
grant select, insert, update, delete on public.contact_groups to authenticated;
grant select, insert, update, delete on public.contact_group_members to authenticated;

drop policy if exists "members can read contact groups" on public.contact_groups;
create policy "members can read contact groups" on public.contact_groups
  for select to authenticated using (exists (
    select 1 from public.tenant_members tm
    where tm.tenant_id = contact_groups.tenant_id and tm.user_id = (select auth.uid())
  ));
drop policy if exists "agents can create contact groups" on public.contact_groups;
create policy "agents can create contact groups" on public.contact_groups
  for insert to authenticated with check (exists (
    select 1 from public.tenant_members tm
    where tm.tenant_id = contact_groups.tenant_id and tm.user_id = (select auth.uid())
      and tm.role in ('owner', 'admin', 'agent')
  ));
drop policy if exists "agents can update contact groups" on public.contact_groups;
create policy "agents can update contact groups" on public.contact_groups
  for update to authenticated using (exists (
    select 1 from public.tenant_members tm
    where tm.tenant_id = contact_groups.tenant_id and tm.user_id = (select auth.uid())
      and tm.role in ('owner', 'admin', 'agent')
  )) with check (exists (
    select 1 from public.tenant_members tm
    where tm.tenant_id = contact_groups.tenant_id and tm.user_id = (select auth.uid())
      and tm.role in ('owner', 'admin', 'agent')
  ));
drop policy if exists "agents can delete contact groups" on public.contact_groups;
create policy "agents can delete contact groups" on public.contact_groups
  for delete to authenticated using (exists (
    select 1 from public.tenant_members tm
    where tm.tenant_id = contact_groups.tenant_id and tm.user_id = (select auth.uid())
      and tm.role in ('owner', 'admin', 'agent')
  ));

drop policy if exists "members can read contact group members" on public.contact_group_members;
create policy "members can read contact group members" on public.contact_group_members
  for select to authenticated using (exists (
    select 1 from public.tenant_members tm
    where tm.tenant_id = contact_group_members.tenant_id and tm.user_id = (select auth.uid())
  ));
drop policy if exists "agents can add contact group members" on public.contact_group_members;
create policy "agents can add contact group members" on public.contact_group_members
  for insert to authenticated with check (exists (
    select 1 from public.tenant_members tm
    where tm.tenant_id = contact_group_members.tenant_id and tm.user_id = (select auth.uid())
      and tm.role in ('owner', 'admin', 'agent')
  ));
drop policy if exists "agents can remove contact group members" on public.contact_group_members;
create policy "agents can remove contact group members" on public.contact_group_members
  for delete to authenticated using (exists (
    select 1 from public.tenant_members tm
    where tm.tenant_id = contact_group_members.tenant_id and tm.user_id = (select auth.uid())
      and tm.role in ('owner', 'admin', 'agent')
  ));