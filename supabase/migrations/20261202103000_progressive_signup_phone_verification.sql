-- Progressive signup: short-lived pending records, hashed OTPs and atomic tenant provisioning.
alter table public.tenants
  add column if not exists company_name text,
  add column if not exists business_type text,
  add column if not exists country_code text,
  add column if not exists website text,
  add column if not exists contact_phone text;

create table if not exists public.pending_signups (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  full_name text not null,
  phone_e164 text not null,
  company_name text not null,
  business_type text not null,
  country_code text not null,
  website text,
  workspace_name text not null,
  workspace_slug text not null,
  terms_accepted_at timestamptz not null,
  privacy_policy_version text not null,
  otp_hash text,
  otp_expires_at timestamptz,
  otp_sent_at timestamptz,
  otp_attempts integer not null default 0 check (otp_attempts between 0 and 5),
  phone_verified_at timestamptz,
  expires_at timestamptz not null default (now() + interval '24 hours'),
  completed_tenant_id uuid references public.tenants(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint pending_signups_email_format check (email = lower(email) and length(email) between 5 and 254),
  constraint pending_signups_phone_format check (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  constraint pending_signups_workspace_slug_format check (workspace_slug ~ '^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$')
);

create index if not exists pending_signups_expiry_idx
  on public.pending_signups (expires_at) where completed_tenant_id is null;
create index if not exists pending_signups_phone_idx
  on public.pending_signups (phone_e164, created_at desc);

create table if not exists public.signup_challenge_events (
  id bigint generated always as identity primary key,
  email_hash text not null,
  phone_hash text not null,
  ip_hash text not null,
  created_at timestamptz not null default now()
);
create index if not exists signup_challenge_events_email_idx
  on public.signup_challenge_events (email_hash, created_at desc);
create index if not exists signup_challenge_events_phone_idx
  on public.signup_challenge_events (phone_hash, created_at desc);
create index if not exists signup_challenge_events_ip_idx
  on public.signup_challenge_events (ip_hash, created_at desc);

alter table public.pending_signups enable row level security;
alter table public.signup_challenge_events enable row level security;
revoke all on public.pending_signups from public, anon, authenticated;
revoke all on public.signup_challenge_events from public, anon, authenticated;
grant all on public.pending_signups to service_role;
grant all on public.signup_challenge_events to service_role;

create or replace function public.start_signup_challenge(
  p_email text,
  p_full_name text,
  p_phone_e164 text,
  p_company_name text,
  p_business_type text,
  p_country_code text,
  p_website text,
  p_workspace_name text,
  p_workspace_slug text,
  p_terms_accepted_at timestamptz,
  p_privacy_policy_version text,
  p_otp_hash text,
  p_email_hash text,
  p_phone_hash text,
  p_ip_hash text
) returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_email text := lower(trim(p_email));
  v_last_sent timestamptz;
  v_count integer;
begin
  if v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
    or length(v_email) > 254
    or p_full_name is null or length(trim(p_full_name)) not between 2 and 120
    or p_phone_e164 !~ '^\+[1-9][0-9]{7,14}$'
    or p_company_name is null or length(trim(p_company_name)) not between 2 and 160
    or p_business_type is null or length(trim(p_business_type)) not between 2 and 80
    or p_country_code !~ '^[A-Z]{2}$'
    or p_workspace_name is null or length(trim(p_workspace_name)) not between 2 and 80
    or p_workspace_slug !~ '^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$'
    or p_otp_hash !~ '^[a-f0-9]{64}$'
    or p_email_hash !~ '^[a-f0-9]{64}$'
    or p_phone_hash !~ '^[a-f0-9]{64}$'
    or p_ip_hash !~ '^[a-f0-9]{64}$'
    or p_terms_accepted_at is null
    or p_privacy_policy_version is null or length(p_privacy_policy_version) > 40 then
    return 'invalid';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(v_email, 0));

  select count(*) into v_count from public.signup_challenge_events
    where email_hash = p_email_hash and created_at > now() - interval '15 minutes';
  if v_count >= 4 then return 'rate_limited'; end if;
  select count(*) into v_count from public.signup_challenge_events
    where phone_hash = p_phone_hash and created_at > now() - interval '15 minutes';
  if v_count >= 4 then return 'rate_limited'; end if;
  select count(*) into v_count from public.signup_challenge_events
    where ip_hash = p_ip_hash and created_at > now() - interval '15 minutes';
  if v_count >= 10 then return 'rate_limited'; end if;

  select otp_sent_at into v_last_sent from public.pending_signups
    where email = v_email and completed_tenant_id is null;
  if v_last_sent is not null and v_last_sent > now() - interval '60 seconds' then
    return 'cooldown';
  end if;

  insert into public.pending_signups (
    email, full_name, phone_e164, company_name, business_type, country_code,
    website, workspace_name, workspace_slug, terms_accepted_at, privacy_policy_version,
    otp_hash, otp_expires_at, otp_sent_at, otp_attempts, phone_verified_at, expires_at, updated_at
  ) values (
    v_email, trim(p_full_name), p_phone_e164, trim(p_company_name), trim(p_business_type),
    p_country_code, nullif(trim(coalesce(p_website, '')), ''), trim(p_workspace_name),
    p_workspace_slug, p_terms_accepted_at, p_privacy_policy_version,
    p_otp_hash, now() + interval '5 minutes', now(), 0, null, now() + interval '24 hours', now()
  )
  on conflict (email) do update set
    full_name = excluded.full_name,
    phone_e164 = excluded.phone_e164,
    company_name = excluded.company_name,
    business_type = excluded.business_type,
    country_code = excluded.country_code,
    website = excluded.website,
    workspace_name = excluded.workspace_name,
    workspace_slug = excluded.workspace_slug,
    terms_accepted_at = excluded.terms_accepted_at,
    privacy_policy_version = excluded.privacy_policy_version,
    otp_hash = excluded.otp_hash,
    otp_expires_at = excluded.otp_expires_at,
    otp_sent_at = now(),
    otp_attempts = 0,
    phone_verified_at = null,
    expires_at = now() + interval '24 hours',
    updated_at = now()
  where public.pending_signups.completed_tenant_id is null;

  if not found then return 'already_completed'; end if;
  insert into public.signup_challenge_events (email_hash, phone_hash, ip_hash)
    values (p_email_hash, p_phone_hash, p_ip_hash);
  return 'sent';
end;
$$;

create or replace function public.verify_signup_phone_otp(p_email text, p_otp_hash text)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_verified boolean := false;
begin
  if p_otp_hash !~ '^[a-f0-9]{64}$' then return false; end if;
  perform pg_advisory_xact_lock(hashtextextended(lower(trim(p_email)), 0));
  if exists (
    select 1 from public.pending_signups
    where email = lower(trim(p_email))
      and phone_verified_at is not null and expires_at > now()
  ) then return true; end if;

  update public.pending_signups
  set otp_attempts = otp_attempts + 1,
      phone_verified_at = case when otp_hash = p_otp_hash then now() else phone_verified_at end,
      otp_hash = case when otp_hash = p_otp_hash then null else otp_hash end,
      updated_at = now()
  where email = lower(trim(p_email))
    and completed_tenant_id is null
    and phone_verified_at is null
    and expires_at > now()
    and otp_expires_at > now()
    and otp_attempts < 5
  returning phone_verified_at is not null into v_verified;
  return coalesce(v_verified, false);
end;
$$;

create or replace function public.complete_pending_signup(p_user_id uuid)
returns table (tenant_id uuid, tenant_name text, tenant_slug text)
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare
  v_user auth.users%rowtype;
  v_pending public.pending_signups%rowtype;
  v_tenant public.tenants%rowtype;
begin
  select * into v_user from auth.users where id = p_user_id;
  if not found or v_user.email_confirmed_at is null then
    raise exception 'Email verification is required.';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(lower(v_user.email), 0));
  select * into v_pending from public.pending_signups
    where email = lower(v_user.email) and expires_at > now()
    for update;
  if not found or v_pending.phone_verified_at is null then
    raise exception 'Both email and phone verification are required.';
  end if;

  if v_pending.completed_tenant_id is not null then
    select * into v_tenant from public.tenants where id = v_pending.completed_tenant_id;
    return query select v_tenant.id, v_tenant.name, v_tenant.slug;
    return;
  end if;

  if exists (select 1 from public.tenants where slug = v_pending.workspace_slug) then
    raise exception 'That workspace URL is already in use.';
  end if;

  insert into public.tenants (
    name, slug, company_name, business_type, country_code, website, contact_phone
  ) values (
    v_pending.workspace_name, v_pending.workspace_slug, v_pending.company_name,
    v_pending.business_type, v_pending.country_code, v_pending.website, v_pending.phone_e164
  ) returning * into v_tenant;

  insert into public.tenant_members (tenant_id, user_id, role)
    values (v_tenant.id, p_user_id, 'owner');
  insert into public.tenant_settings (tenant_id, ai_enabled)
    values (v_tenant.id, false);
  insert into public.tenant_usage_limits (tenant_id, monthly_message_limit, monthly_ai_request_limit)
    values (v_tenant.id, 0, 500);

  update public.pending_signups set completed_tenant_id = v_tenant.id, updated_at = now()
    where id = v_pending.id;

  return query select v_tenant.id, v_tenant.name, v_tenant.slug;
end;
$$;

revoke all on function public.start_signup_challenge(text,text,text,text,text,text,text,text,text,timestamptz,text,text,text,text,text,text) from public, anon, authenticated;
revoke all on function public.verify_signup_phone_otp(text,text) from public, anon, authenticated;
revoke all on function public.complete_pending_signup(uuid) from public, anon, authenticated;
grant execute on function public.start_signup_challenge(text,text,text,text,text,text,text,text,text,timestamptz,text,text,text,text,text,text) to service_role;
grant execute on function public.verify_signup_phone_otp(text,text) to service_role;
grant execute on function public.complete_pending_signup(uuid) to service_role;
