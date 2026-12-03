-- Client dashboard contract fixes.
--
-- 1. Realtime publication was missing four tables the dashboard subscribes
--    to, so those subscriptions never fired and the Overview counters and
--    inbox unread badge went stale.
--
-- 2. public.get_tenant_overview ran under the caller's RLS. When a tier
--    feature is disabled the counts silently became zero instead of raising
--    an error, so the dashboard reported "no conversations" rather than
--    "not available on this plan". It already performs its own membership
--    check, so it is safe to run as SECURITY DEFINER.
--
-- 3. Added public.tenant_usage_series so the Usage screen can show a real
--    per-day inbound/outbound breakdown for the selected period without
--    pulling thousands of message rows into the browser.
--
-- 4. public.tenant_entitlements mapped a 'past_due' subscription onto the
--    'suspended' state, which hid the reason the workspace was paused and
--    disagreed with private.tenant_feature_enabled, where 'past_due' still
--    grants reads. 'past_due' is now reported as its own state; sending
--    stays disabled, matching the existing grace/suspended behaviour.

-- ---------------------------------------------------------------------------
-- 1. Realtime publication
-- ---------------------------------------------------------------------------
do $$
declare
  target text;
begin
  foreach target in array array[
    'public.contacts',
    'public.campaigns',
    'public.wa_templates',
    'public.conversation_reads'
  ] loop
    if not exists (
      select 1
      from pg_publication p
      join pg_publication_rel pr on pr.prpubid = p.oid
      join pg_class c on c.oid = pr.prrelid
      join pg_namespace n on n.oid = c.relnamespace
      where p.pubname = 'supabase_realtime'
        and n.nspname || '.' || c.relname = target
    ) then
      execute format('alter publication supabase_realtime add table %s', target);
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- 2. get_tenant_overview becomes SECURITY DEFINER
-- ---------------------------------------------------------------------------
alter function public.get_tenant_overview(uuid) security definer;

alter function public.get_tenant_overview(uuid) set search_path = '';

-- ---------------------------------------------------------------------------
-- 3. tenant_usage_series
-- ---------------------------------------------------------------------------
create or replace function public.tenant_usage_series(
  p_tenant_id uuid,
  p_days integer default 30
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  days integer := greatest(least(coalesce(p_days, 30), 1), 365);
  today_utc date := (now() at time zone 'UTC')::date;
  window_start timestamptz := ((today_utc - days)::timestamp at time zone 'UTC');
begin
  if auth.uid() is null or not exists (
    select 1 from public.tenant_members tm
    where tm.tenant_id = p_tenant_id and tm.user_id = auth.uid()
  ) then
    raise exception 'Workspace membership required' using errcode = '42501';
  end if;

  return jsonb_build_object(
    'period_days', days,
    'totals', jsonb_build_object(
      'sent', coalesce((
        select count(*) from public.messages m
        where m.tenant_id = p_tenant_id
          and m.direction = 'outbound'
          and m.created_at >= window_start
      ), 0),
      'received', coalesce((
        select count(*) from public.messages m
        where m.tenant_id = p_tenant_id
          and m.direction = 'inbound'
          and m.created_at >= window_start
      ), 0)
    ),
    'daily', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'date', d.day::date::text,
          'label', to_char(d.day::date, 'Mon FMDD'),
          'sent', coalesce(t.sent, 0),
          'received', coalesce(t.received, 0)
        )
        order by d.day
      )
      from generate_series(today_utc - (days - 1), today_utc, interval '1 day') as d(day)
      left join (
        select (m.created_at at time zone 'UTC')::date as day,
          count(*) filter (where m.direction = 'outbound') as sent,
          count(*) filter (where m.direction = 'inbound') as received
        from public.messages m
        where m.tenant_id = p_tenant_id
          and m.created_at >= window_start
        group by (m.created_at at time zone 'UTC')::date
      ) t on t.day = d.day::date
    ), '[]'::jsonb)
  );
end;
$$;

revoke all on function public.tenant_usage_series(uuid, integer) from public, anon;

grant execute on function public.tenant_usage_series(uuid, integer) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. tenant_entitlements reports 'past_due' distinctly
-- ---------------------------------------------------------------------------
create or replace function public.tenant_entitlements(p_tenant_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = 'public', 'pg_temp'
as $$
declare
  actor uuid := (select auth.uid());
  is_service boolean := coalesce((select auth.role()), '') = 'service_role';
  tenant_row public.tenants%rowtype;
  subscription_row public.platform_customer_subscriptions%rowtype;
  tier_row public.platform_billing_tiers%rowtype;
  has_subscription boolean := false;
  effective text;
  send_allowed boolean := false;
  days_left integer;
  today date := current_date;
begin
  if not is_service then
    if actor is null or not exists (
      select 1 from public.tenant_members tm
      where tm.tenant_id = p_tenant_id and tm.user_id = actor
    ) then
      raise exception 'Workspace membership required' using errcode = '42501';
    end if;
  end if;

  select * into tenant_row from public.tenants where id = p_tenant_id;
  if not found then raise exception 'Workspace not found' using errcode = 'P0002'; end if;

  select * into subscription_row from public.platform_customer_subscriptions where tenant_id = p_tenant_id;
  has_subscription := found;
  if has_subscription and subscription_row.tier_id is not null then
    select * into tier_row from public.platform_billing_tiers where id = subscription_row.tier_id;
  end if;

  if tenant_row.billing_exempt then
    effective := 'exempt';
    send_allowed := true;
  elsif not has_subscription then
    effective := 'unassigned';
  elsif subscription_row.status = 'canceled' then
    effective := 'canceled';
  elsif subscription_row.status = 'paused' then
    effective := 'paused';
  elsif subscription_row.status = 'suspended' then
    effective := 'suspended';
  elsif subscription_row.status = 'active'
    and (subscription_row.ends_on is null or subscription_row.ends_on >= today) then
    effective := 'active';
    send_allowed := true;
  elsif subscription_row.status = 'trialing'
    and subscription_row.trial_ends_on is not null
    and subscription_row.trial_ends_on >= today then
    effective := 'trialing';
    send_allowed := true;
  elsif subscription_row.grace_ends_on is not null
    and subscription_row.grace_ends_on >= today then
    effective := 'grace';
    send_allowed := true;
  elsif subscription_row.status = 'past_due' then
    -- Reads stay available (private.tenant_feature_enabled allows 'past_due');
    -- outbound sending stays paused until the account is settled.
    effective := 'past_due';
  else
    effective := 'suspended';
  end if;

  if effective = 'trialing' then
    days_left := greatest(0, subscription_row.trial_ends_on - today);
  elsif effective = 'grace' then
    days_left := greatest(0, subscription_row.grace_ends_on - today);
  end if;

  return jsonb_build_object(
    'state', effective,
    'subscription_status', case when has_subscription then subscription_row.status else null end,
    'can_send', send_allowed,
    'billing_exempt', tenant_row.billing_exempt,
    'has_subscription', has_subscription,
    'trial_ends_on', subscription_row.trial_ends_on,
    'grace_ends_on', subscription_row.grace_ends_on,
    'days_remaining', days_left,
    'currency', case when has_subscription then subscription_row.currency else null end,
    'monthly_price_minor', case when has_subscription then subscription_row.monthly_price_minor else null end,
    'starts_on', case when has_subscription then subscription_row.starts_on else null end,
    'ends_on', case when has_subscription then subscription_row.ends_on else null end,
    'tier', case when tier_row.id is null then null else jsonb_build_object(
      'id', tier_row.id, 'slug', tier_row.slug, 'name', tier_row.name,
      'feature_highlights', to_jsonb(tier_row.feature_highlights),
      'feature_flags', tier_row.feature_flags,
      'max_team_members', tier_row.max_team_members,
      'monthly_message_limit', tier_row.monthly_message_limit
    ) end
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Redundant index: mpesa_config carried both a plain and a unique index on
-- the same column.
-- ---------------------------------------------------------------------------
drop index if exists public.idx_mpesa_config_tenant;

-- ---------------------------------------------------------------------------
-- auth_rls_initplan: the dunning template policy re-evaluated auth.uid()
-- for every row. The predicate itself is unchanged -- any platform admin
-- may manage dunning templates -- only the role list is narrowed from
-- "public" to "authenticated" and auth.uid() is hoisted out of the row loop.
-- ---------------------------------------------------------------------------
drop policy if exists "Admins can manage dunning templates" on public.dunning_notification_templates;

create policy "Admins can manage dunning templates"
  on public.dunning_notification_templates
  for all
  to authenticated
  using ((select auth.uid()) in (select pa.user_id from public.platform_admins pa))
  with check ((select auth.uid()) in (select pa.user_id from public.platform_admins pa));
