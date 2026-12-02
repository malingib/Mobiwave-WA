-- Validate signup business type in the database and expire signup PII through the existing retention job.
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
set search_path = public, auth, pg_temp
as $$
declare
  v_email text := lower(trim(p_email));
  v_last_sent timestamptz;
  v_count integer;
begin
  if v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
    or length(v_email) > 254
    or p_full_name is null or length(trim(p_full_name)) not between 2 and 120
    or p_phone_e164 is null or p_phone_e164 !~ '^\+[1-9][0-9]{7,14}$'
    or p_company_name is null or length(trim(p_company_name)) not between 2 and 160
    or p_business_type is null or p_business_type not in ('business', 'nonprofit', 'government', 'education', 'other')
    or p_country_code is null or p_country_code !~ '^[A-Z]{2}$'
    or p_website is not null and length(p_website) > 2048
    or p_workspace_name is null or length(trim(p_workspace_name)) not between 2 and 80
    or p_workspace_slug is null or p_workspace_slug !~ '^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$'
    or p_otp_hash is null or p_otp_hash !~ '^[a-f0-9]{64}$'
    or p_email_hash is null or p_email_hash !~ '^[a-f0-9]{64}$'
    or p_phone_hash is null or p_phone_hash !~ '^[a-f0-9]{64}$'
    or p_ip_hash is null or p_ip_hash !~ '^[a-f0-9]{64}$'
    or p_terms_accepted_at is null
    or p_privacy_policy_version is null or length(p_privacy_policy_version) > 40 then
    return 'invalid';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(v_email, 0));

  if exists (select 1 from auth.users where lower(email) = v_email)
    and not exists (
      select 1 from public.pending_signups
      where email = v_email and phone_e164 = p_phone_e164
        and completed_tenant_id is null and expires_at > now()
    ) then
    return 'account_exists';
  end if;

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
    v_email, trim(p_full_name), p_phone_e164, trim(p_company_name), p_business_type,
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
revoke all on function public.start_signup_challenge(text,text,text,text,text,text,text,text,text,timestamptz,text,text,text,text,text) from public, anon, authenticated;
grant execute on function public.start_signup_challenge(text,text,text,text,text,text,text,text,text,timestamptz,text,text,text,text,text) to service_role;

create or replace function public.mobiwave_retention_cleanup()
returns void
language plpgsql
security definer
set search_path = public, cron
as $function$
begin
  delete from cron.job_run_details
  where id not in (
    select id from cron.job_run_details
    order by created_at desc
    limit 1000
  );

  delete from public.messages where created_at < now() - interval '365 days';
  delete from public.usage_events where occurred_at < now() - interval '365 days';
  delete from public.webhook_deliveries where created_at < now() - interval '180 days';
  delete from public.meta_webhook_events where received_at < now() - interval '180 days';
  delete from public.workspace_notifications where created_at < now() - interval '365 days';

  -- Signup PII and hashed abuse telemetry are short-lived by design.
  delete from public.pending_signups where expires_at < now();
  delete from public.signup_challenge_events where created_at < now() - interval '1 day';
end;
$function$;
