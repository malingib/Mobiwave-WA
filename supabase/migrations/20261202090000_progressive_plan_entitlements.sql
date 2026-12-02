-- Progressive MobiWave WA plan catalogue and backend entitlement vocabulary.
begin;

alter table public.platform_billing_tiers
  add column if not exists optional_setup_fee_minor bigint not null default 0;
alter table public.platform_billing_tiers
  add constraint platform_billing_tiers_optional_setup_fee_check
  check (optional_setup_fee_minor >= 0);

alter table public.platform_billing_tiers
  alter column feature_flags set default
  '{"inbox":true,"contacts":true,"templates":true,"campaigns":true,"api":true,"webhooks":false,"ai":false,"automations":false}'::jsonb;

update public.platform_billing_tiers set slug = 'legacy-' || slug
where slug in ('starter', 'basic', 'pro');

update public.platform_billing_tiers
set name = case slug when 'legacy-starter' then 'Basic' when 'legacy-basic' then 'Professional'
  when 'legacy-pro' then 'Business' else name end,
  slug = case slug when 'legacy-starter' then 'basic' when 'legacy-basic' then 'professional'
  when 'legacy-pro' then 'business' else slug end,
  description = case slug when 'legacy-starter' then 'Essential WhatsApp operations for one user.'
    when 'legacy-basic' then 'WhatsApp operations for a small team.'
    when 'legacy-pro' then 'Advanced customer operations with AI and automation.' else description end,
  monthly_price_minor = case slug when 'legacy-starter' then 300000 when 'legacy-basic' then 500000
    when 'legacy-pro' then 800000 else monthly_price_minor end,
  setup_fee_minor = case when slug in ('legacy-starter','legacy-basic','legacy-pro') then 0
    when slug = 'enterprise' then 3000000 else setup_fee_minor end,
  optional_setup_fee_minor = case when slug in ('legacy-starter','legacy-basic','legacy-pro') then 500000
    when slug = 'enterprise' then 0 else optional_setup_fee_minor end,
  max_team_members = case slug when 'legacy-starter' then 1 when 'legacy-basic' then 2
    when 'legacy-pro' then 5 when 'enterprise' then 0 else max_team_members end,
  monthly_message_limit = case slug when 'legacy-starter' then 5000 when 'legacy-basic' then 20000
    when 'legacy-pro' then 100000 when 'enterprise' then 0 else monthly_message_limit end,
  feature_flags = jsonb_build_object('inbox',true,'contacts',true,'templates',true,'campaigns',true,
    'api',true,'webhooks',slug <> 'legacy-starter','ai',slug in ('legacy-pro','enterprise'),
    'automations',slug in ('legacy-pro','enterprise')),
  display_order = case slug when 'legacy-starter' then 10 when 'legacy-basic' then 20
    when 'legacy-pro' then 30 when 'enterprise' then 40 else display_order end,
  featured = slug = 'legacy-pro', is_public = true, active = true
where slug in ('legacy-starter','legacy-basic','legacy-pro','enterprise');

insert into public.platform_billing_tiers
(name,slug,description,currency,monthly_price_minor,setup_fee_minor,optional_setup_fee_minor,active,is_public,display_order,featured,
 feature_highlights,feature_flags,max_team_members,monthly_message_limit)
values
('Basic','basic','Essential WhatsApp operations for one user.','KES',300000,0,500000,true,true,10,false,
 array['1 user','Developer API included'],
 '{"inbox":true,"contacts":true,"templates":true,"campaigns":true,"api":true,"webhooks":false,"ai":false,"automations":false}',1,5000),
('Professional','professional','WhatsApp operations for a small team.','KES',500000,0,500000,true,true,20,false,
 array['2 users','Developer API and webhooks included'],
 '{"inbox":true,"contacts":true,"templates":true,"campaigns":true,"api":true,"webhooks":true,"ai":false,"automations":false}',2,20000),
('Business','business','Advanced customer operations with AI and automation.','KES',800000,0,500000,true,true,30,true,
 array['5 users','AI assistant and automations included'],
 '{"inbox":true,"contacts":true,"templates":true,"campaigns":true,"api":true,"webhooks":true,"ai":true,"automations":true}',5,100000),
('Enterprise','enterprise','Full platform access for larger teams and custom requirements.','KES',2000000,3000000,0,true,true,40,false,
 array['Unlimited users','Advanced AI, automations and priority support'],
 '{"inbox":true,"contacts":true,"templates":true,"campaigns":true,"api":true,"webhooks":true,"ai":true,"automations":true}',0,0)
on conflict (slug) do update set name=excluded.name, description=excluded.description,
 currency=excluded.currency, monthly_price_minor=excluded.monthly_price_minor, setup_fee_minor=excluded.setup_fee_minor,optional_setup_fee_minor=excluded.optional_setup_fee_minor,
 active=true,is_public=true,display_order=excluded.display_order,featured=excluded.featured,
 feature_highlights=excluded.feature_highlights,feature_flags=excluded.feature_flags,
 max_team_members=excluded.max_team_members,monthly_message_limit=excluded.monthly_message_limit,updated_at=now();

create or replace function public.platform_public_tiers()
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', t.id, 'slug', t.slug, 'name', t.name, 'description', t.description,
    'currency', t.currency, 'monthly_price_minor', t.monthly_price_minor,
    'setup_fee_minor', t.setup_fee_minor, 'optional_setup_fee_minor', t.optional_setup_fee_minor,
    'featured', t.featured, 'display_order', t.display_order,
    'feature_highlights', to_jsonb(t.feature_highlights),
    'max_team_members', t.max_team_members, 'monthly_message_limit', t.monthly_message_limit,
    'feature_flags', t.feature_flags
  ) order by t.display_order, t.name), '[]'::jsonb)
  from public.platform_billing_tiers t where t.active and t.is_public;
$;

create or replace function public.platform_billing_save_tier_catalog(
 p_id uuid,p_name text,p_slug text,p_description text,p_currency text,p_monthly_price_minor bigint,
 p_setup_fee_minor bigint,p_active boolean,p_is_public boolean,p_display_order integer,p_featured boolean,
 p_feature_highlights text[],p_feature_flags jsonb,p_max_team_members integer,p_monthly_message_limit integer,
 p_monthly_ai_request_limit integer)
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare saved_id uuid;
begin
 if not exists(select 1 from public.platform_admins pa where pa.user_id=(select auth.uid()) and pa.role='owner') then
  raise exception 'Platform owner access required' using errcode='42501';
 end if;
 if nullif(trim(p_name),'') is null or length(p_name)>80
  or coalesce(p_slug,'') !~ '^[a-z0-9]+(-[a-z0-9]+)*$' or length(p_slug)>100
  or length(coalesce(p_description,''))>1000 or p_currency not in ('KES','USD')
  or p_monthly_price_minor<0 or p_setup_fee_minor<0 or p_display_order<0 or p_max_team_members<0
  or p_monthly_message_limit<0 or p_monthly_ai_request_limit<0
  or p_feature_flags is null or jsonb_typeof(p_feature_flags)<>'object'
  or exists(select 1 from unnest(coalesce(p_feature_highlights,'{}')) item where length(item)>180)
  or cardinality(coalesce(p_feature_highlights,'{}'))>12 then
  raise exception 'Invalid tier details' using errcode='22023';
 end if;
 if not(p_feature_flags ?& array['inbox','contacts','templates','campaigns','api','webhooks','ai','automations'])
  or p_feature_flags - array['inbox','contacts','templates','campaigns','api','webhooks','ai','automations'] <> '{}'::jsonb
  or exists(select 1 from jsonb_each(p_feature_flags) e where jsonb_typeof(e.value)<>'boolean') then
  raise exception 'Unsupported feature flags' using errcode='22023';
 end if;
 if p_id is null then
  insert into public.platform_billing_tiers(name,slug,description,currency,monthly_price_minor,setup_fee_minor,
   active,is_public,display_order,featured,feature_highlights,feature_flags,max_team_members,monthly_message_limit,monthly_ai_request_limit)
  values(trim(p_name),p_slug,coalesce(p_description,''),p_currency,p_monthly_price_minor,p_setup_fee_minor,
   p_active,p_is_public,p_display_order,p_featured,coalesce(p_feature_highlights,'{}'),p_feature_flags,
   p_max_team_members,p_monthly_message_limit,p_monthly_ai_request_limit) returning id into saved_id;
 else
  update public.platform_billing_tiers set name=trim(p_name),slug=p_slug,description=coalesce(p_description,''),
   currency=p_currency,monthly_price_minor=p_monthly_price_minor,setup_fee_minor=p_setup_fee_minor,
   active=p_active,is_public=p_is_public,display_order=p_display_order,featured=p_featured,
   feature_highlights=coalesce(p_feature_highlights,'{}'),feature_flags=p_feature_flags,
   max_team_members=p_max_team_members,monthly_message_limit=p_monthly_message_limit,
   monthly_ai_request_limit=p_monthly_ai_request_limit,updated_at=now()
  where id=p_id returning id into saved_id;
  if saved_id is null then raise exception 'Tier not found' using errcode='P0002'; end if;
 end if;
 insert into public.platform_billing_audit(actor_id,action,entity_type,entity_id,details)
 values((select auth.uid()),case when p_id is null then 'tier_created' else 'tier_updated' end,
 'tier',saved_id::text,jsonb_build_object('name',trim(p_name),'active',p_active,'is_public',p_is_public));
 return saved_id;
end; $$;

create or replace function private.tenant_feature_enabled(p_tenant_id uuid,p_feature text)
returns boolean language sql stable security definer set search_path='' as $$
 select p_feature=any(array['inbox','contacts','templates','campaigns','api','webhooks','ai','automations']::text[])
 and exists(select 1 from public.tenant_members tm where tm.tenant_id=p_tenant_id and tm.user_id=(select auth.uid()))
 and coalesce((select s.status<>'active' or coalesce((t.feature_flags->>p_feature)::boolean,false)
  from public.platform_customer_subscriptions s left join public.platform_billing_tiers t on t.id=s.tier_id
  where s.tenant_id=p_tenant_id),true);
$$;

create or replace function private.tenant_any_feature_enabled(p_tenant_id uuid,p_features text[])
returns boolean language sql stable security definer set search_path='' as $$
 select coalesce(cardinality(p_features)>0
 and p_features <@ array['inbox','contacts','templates','campaigns','api','webhooks','ai','automations']::text[]
 and exists(select 1 from public.tenant_members tm where tm.tenant_id=p_tenant_id and tm.user_id=(select auth.uid()))
 and coalesce((select s.status<>'active' or exists(select 1 from unnest(p_features) requested(feature)
  where coalesce((t.feature_flags->>requested.feature)::boolean,false))
  from public.platform_customer_subscriptions s left join public.platform_billing_tiers t on t.id=s.tier_id
  where s.tenant_id=p_tenant_id),true),false);
$$;

revoke all on function public.platform_billing_save_tier_catalog(uuid,text,text,text,text,bigint,bigint,boolean,boolean,integer,boolean,text[],jsonb,integer,integer,integer) from public,anon;
grant execute on function public.platform_billing_save_tier_catalog(uuid,text,text,text,text,bigint,bigint,boolean,boolean,integer,boolean,text[],jsonb,integer,integer,integer) to authenticated;

-- AI configuration is stored per workspace. Prevent an account on Basic or
-- Professional from enabling it through direct table writes or a privileged UI.
create or replace function public.enforce_tenant_ai_plan()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $
begin
  if new.ai_enabled and exists (
    select 1
    from public.platform_customer_subscriptions s
    join public.platform_billing_tiers t on t.id = s.tier_id
    where s.tenant_id = new.tenant_id
      and s.status = 'active'
      and coalesce((t.feature_flags ->> 'ai')::boolean, false) = false
  ) then
    raise exception 'AI assistant is available on Business and Enterprise plans. Upgrade to enable it.'
      using errcode = '42501';
  end if;
  return new;
end;
$;

drop trigger if exists enforce_tenant_ai_plan on public.tenant_settings;
create trigger enforce_tenant_ai_plan
before insert or update of ai_enabled on public.tenant_settings
for each row execute function public.enforce_tenant_ai_plan();

revoke all on function public.enforce_tenant_ai_plan() from public, anon, authenticated;


-- Backward-compatible overload for the owner billing editor: the legacy RPC
-- remains available to older clients, while the new editor can persist the
-- optional assisted-setup quote independently from a mandatory setup fee.
create or replace function public.platform_billing_save_tier_catalog(
 p_id uuid,p_name text,p_slug text,p_description text,p_currency text,p_monthly_price_minor bigint,
 p_setup_fee_minor bigint,p_optional_setup_fee_minor bigint,p_active boolean,p_is_public boolean,
 p_display_order integer,p_featured boolean,p_feature_highlights text[],p_feature_flags jsonb,
 p_max_team_members integer,p_monthly_message_limit integer,p_monthly_ai_request_limit integer)
returns uuid
language plpgsql
security definer
set search_path=public,pg_temp
as $
declare saved_id uuid;
begin
 if p_optional_setup_fee_minor < 0 then
  raise exception 'Optional setup fee cannot be negative' using errcode='22023';
 end if;
 saved_id := public.platform_billing_save_tier_catalog(
  p_id,p_name,p_slug,p_description,p_currency,p_monthly_price_minor,p_setup_fee_minor,
  p_active,p_is_public,p_display_order,p_featured,p_feature_highlights,p_feature_flags,
  p_max_team_members,p_monthly_message_limit,p_monthly_ai_request_limit
 );
 update public.platform_billing_tiers
 set optional_setup_fee_minor=p_optional_setup_fee_minor,updated_at=now()
 where id=saved_id;
 return saved_id;
end;
$;

revoke all on function public.platform_billing_save_tier_catalog(uuid,text,text,text,text,bigint,bigint,bigint,boolean,boolean,integer,boolean,text[],jsonb,integer,integer,integer) from public,anon;
grant execute on function public.platform_billing_save_tier_catalog(uuid,text,text,text,text,bigint,bigint,bigint,boolean,boolean,integer,boolean,text[],jsonb,integer,integer,integer) to authenticated;

commit;
