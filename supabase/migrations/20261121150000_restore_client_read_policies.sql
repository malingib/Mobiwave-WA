-- Restore membership-scoped read access for the client dashboard.
--
-- Background
-- ----------
-- 20261121090000 dropped the permissive "members can read ..." policies on
-- contacts, messages, campaigns, campaign_recipients, wa_templates and
-- conversations, on the assumption that the remaining tier policy would
-- still grant reads.
--
-- The tier policies created by 20261114200835 are RESTRICTIVE:
--
--   create policy ... as restrictive for select to authenticated
--
-- PostgreSQL ANDs RESTRICTIVE policies with PERMISSIVE ones. A table that
-- has no applicable PERMISSIVE policy for a command denies that command
-- outright -- it returns zero rows rather than an error. Dropping the
-- permissive policies therefore turned every client dashboard read into
-- an empty result set.
--
-- Verified against production on 2026-11-21, authenticated as the workspace
-- owner: conversations returned 0 of 4 rows, messages 0 of 46, contacts 0 of 4.
-- Creating one permissive SELECT policy made the same reads return 4 and 46.
--
-- The fix
-- -------
-- Re-add the permissive membership-scoped SELECT policies. The RESTRICTIVE
-- tier policies stay in place and are ANDed on top, so a workspace whose
-- tier excludes a capability still reads nothing for it. This keeps the
-- intent of the original C9 fix (the tier gate must actually deny) while
-- restoring access for tenants whose tier includes the capability.
--
-- auth.uid() is wrapped in (select ...) so it is evaluated once per query
-- rather than once per row (advisor: auth_rls_initplan).

-- ---------------------------------------------------------------------------
-- contacts
-- ---------------------------------------------------------------------------
drop policy if exists "members can read contacts" on public.contacts;

create policy "members can read contacts"
  on public.contacts
  for select
  to authenticated
  using (exists (
    select 1
    from public.tenant_members tm
    where tm.tenant_id = contacts.tenant_id
      and tm.user_id = (select auth.uid())
  ));

-- ---------------------------------------------------------------------------
-- messages
-- ---------------------------------------------------------------------------
drop policy if exists "members can read messages" on public.messages;

create policy "members can read messages"
  on public.messages
  for select
  to authenticated
  using (exists (
    select 1
    from public.tenant_members tm
    where tm.tenant_id = messages.tenant_id
      and tm.user_id = (select auth.uid())
  ));

-- ---------------------------------------------------------------------------
-- conversations
-- ---------------------------------------------------------------------------
drop policy if exists "members can read conversations" on public.conversations;

create policy "members can read conversations"
  on public.conversations
  for select
  to authenticated
  using (exists (
    select 1
    from public.tenant_members tm
    where tm.tenant_id = conversations.tenant_id
      and tm.user_id = (select auth.uid())
  ));

-- ---------------------------------------------------------------------------
-- campaigns
-- ---------------------------------------------------------------------------
drop policy if exists "members can read campaigns" on public.campaigns;

create policy "members can read campaigns"
  on public.campaigns
  for select
  to authenticated
  using (exists (
    select 1
    from public.tenant_members tm
    where tm.tenant_id = campaigns.tenant_id
      and tm.user_id = (select auth.uid())
  ));

-- ---------------------------------------------------------------------------
-- campaign_recipients
-- ---------------------------------------------------------------------------
drop policy if exists "members can read campaign recipients" on public.campaign_recipients;

create policy "members can read campaign recipients"
  on public.campaign_recipients
  for select
  to authenticated
  using (exists (
    select 1
    from public.tenant_members tm
    where tm.tenant_id = campaign_recipients.tenant_id
      and tm.user_id = (select auth.uid())
  ));

-- ---------------------------------------------------------------------------
-- wa_templates
-- ---------------------------------------------------------------------------
drop policy if exists "members can read templates" on public.wa_templates;

create policy "members can read templates"
  on public.wa_templates
  for select
  to authenticated
  using (exists (
    select 1
    from public.tenant_members tm
    where tm.tenant_id = wa_templates.tenant_id
      and tm.user_id = (select auth.uid())
  ));

-- ---------------------------------------------------------------------------
-- Verification (run as an authenticated workspace member):
--
--   select count(*) from public.conversations;   -- must be > 0
--   select count(*) from public.messages;        -- must be > 0
--   select count(*) from public.contacts;        -- must be > 0
--
-- A workspace whose tier excludes the capability must still read 0 rows,
-- because the RESTRICTIVE tier policy is ANDed on top of these.
-- ---------------------------------------------------------------------------;
