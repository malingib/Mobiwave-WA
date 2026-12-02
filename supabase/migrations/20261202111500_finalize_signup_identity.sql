-- Mark signup identities as provisioned only after the transactional workspace setup succeeds.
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
    update auth.users set raw_user_meta_data = coalesce(raw_user_meta_data, '{}'::jsonb) - 'signup_pending'
      where id = p_user_id;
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
  update auth.users set raw_user_meta_data = coalesce(raw_user_meta_data, '{}'::jsonb) - 'signup_pending'
    where id = p_user_id;

  return query select v_tenant.id, v_tenant.name, v_tenant.slug;
end;
$$;
revoke all on function public.complete_pending_signup(uuid) from public, anon, authenticated;
grant execute on function public.complete_pending_signup(uuid) to service_role;
