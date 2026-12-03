-- Owner-controlled tenant profile and administrative designation management.
-- Replaces the live tenant detail function with the same operational response,
-- adding company profile fields and owner-only billing/demo controls.
CREATE OR REPLACE FUNCTION public.platform_tenant_detail(p_tenant_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  actor uuid := (select auth.uid());
  is_owner boolean;
  result jsonb;
begin
  if actor is null or not exists (
    select 1 from public.platform_admins pa where pa.user_id = actor
  ) then
    raise exception 'Platform access required' using errcode = '42501';
  end if;
  if not exists (select 1 from public.tenants t where t.id = p_tenant_id) then
    return null;
  end if;

  is_owner := exists (
    select 1 from public.platform_admins pa where pa.user_id = actor and pa.role = 'owner'
  );

  select jsonb_build_object(
    'tenant', (
      select jsonb_build_object(
        'id', t.id,
        'name', t.name,
        'slug', t.slug,
        'created_at', t.created_at,
        'company_name', t.company_name,
        'business_type', t.business_type,
        'country_code', t.country_code,
        'website', t.website,
        'contact_phone', t.contact_phone
      ) from public.tenants t where t.id = p_tenant_id
    ),
    'counts', jsonb_build_object(
      'members', (select count(*) from public.tenant_members tm where tm.tenant_id = p_tenant_id),
      'contacts', (select count(*) from public.contacts c where c.tenant_id = p_tenant_id),
      'opted_in', (select count(*) from public.contacts c where c.tenant_id = p_tenant_id and c.consent_status = 'opted_in'),
      'open_conversations', (select count(*) from public.conversations cv where cv.tenant_id = p_tenant_id and cv.status = 'open'),
      'campaigns', (select count(*) from public.campaigns ca where ca.tenant_id = p_tenant_id),
      'approved_templates', (select count(*) from public.wa_templates wt where wt.tenant_id = p_tenant_id and wt.meta_status = 'approved'),
      'messages_30d', (select count(*) from public.messages m where m.tenant_id = p_tenant_id and m.created_at >= now() - interval '30 days'),
      'outcome_unknown_30d', (select count(*) from public.messages m where m.tenant_id = p_tenant_id and m.status = 'outcome_unknown' and m.created_at >= now() - interval '30 days'),
      'last_message_at', (select max(m.created_at) from public.messages m where m.tenant_id = p_tenant_id)
    ),
    'integration', coalesce((
      select jsonb_build_object(
        'connected', coalesce(mi.enabled and mi.verified, false),
        'verified', coalesce(mi.verified, false),
        'enabled', coalesce(mi.enabled, false),
        'display_phone_number', mi.display_phone_number,
        'verified_name', mi.verified_name,
        'waba_id', mi.waba_id,
        'last_error_code', mi.last_error_code,
        'last_health_check_at', mi.last_health_check_at,
        'messaging_limit_tier', mi.messaging_limit_tier,
        'quality_rating', mi.quality_rating
      ) from public.meta_integrations mi where mi.tenant_id = p_tenant_id
    ), jsonb_build_object('connected', false, 'verified', false, 'enabled', false)),
    'delivery_health', (
      select jsonb_build_object(
        'queued', count(*) filter (where wd.status = 'queued'),
        'failed', count(*) filter (where wd.status = 'failed'),
        'dead', count(*) filter (where wd.status = 'dead'),
        'oldest_pending_at', min(wd.created_at) filter (where wd.status in ('queued', 'failed'))
      ) from public.webhook_deliveries wd where wd.tenant_id = p_tenant_id
    ),
    'meta_events', (
      select jsonb_build_object(
        'pending', count(*) filter (where e.status in ('pending', 'retry', 'processing')),
        'dead_letter', count(*) filter (where e.status = 'dead_letter')
      ) from public.meta_webhook_events e where e.tenant_id = p_tenant_id
    ),
    'alerts', coalesce((
      select jsonb_agg(a order by a->>'created_at' desc)
      from (
        select jsonb_build_object(
          'id', n.id,
          'category', n.category,
          'severity', n.severity,
          'title', n.title,
          'created_at', n.created_at,
          'read_at', n.read_at,
          'entity_id', n.entity_id
        ) as a
        from public.workspace_notifications n
        where n.tenant_id = p_tenant_id
        order by n.created_at desc
        limit 8
      ) recent
    ), '[]'::jsonb),
    'recent_deliveries', coalesce((
      select jsonb_agg(d order by d->>'created_at' desc)
      from (
        select jsonb_build_object(
          'id', wd.id,
          'event_type', wd.event_type,
          'status', wd.status,
          'attempt_count', wd.attempt_count,
          'response_status', wd.response_status,
          'created_at', wd.created_at
        ) as d
        from public.webhook_deliveries wd
        where wd.tenant_id = p_tenant_id
        order by wd.created_at desc
        limit 8
      ) recent
    ), '[]'::jsonb)
  ) into result;

  if is_owner then
    result := result || jsonb_build_object(
      'admin', (
        select jsonb_build_object(
          'billing_exempt', t.billing_exempt,
          'is_demo', coalesce(t.is_demo, false)
        )
        from public.tenants t where t.id = p_tenant_id
      )
    );
    result := result || jsonb_build_object(
      'plan', coalesce((
        select jsonb_build_object(
          'status', s.status,
          'tier_name', t.name,
          'currency', s.currency,
          'monthly_price_minor', s.monthly_price_minor,
          'starts_on', s.starts_on,
          'ends_on', s.ends_on
        )
        from public.platform_customer_subscriptions s
        left join public.platform_billing_tiers t on t.id = s.tier_id
        where s.tenant_id = p_tenant_id
      ), jsonb_build_object('status', null)),
      'billing', jsonb_build_object(
        'open_invoices', (select count(*) from public.platform_invoices i where i.tenant_id = p_tenant_id and i.status = 'issued'),
        'outstanding_minor', coalesce((
          select sum(greatest(i.subtotal_minor - coalesce((
            select sum(pay.amount_minor) from public.platform_invoice_payments pay
            where pay.invoice_id = i.id and pay.reversed_at is null
          ), 0), 0))
          from public.platform_invoices i
          where i.tenant_id = p_tenant_id and i.status = 'issued'
        ), 0),
        'paid_minor', coalesce((
          select sum(pay.amount_minor)
          from public.platform_invoice_payments pay
          join public.platform_invoices i on i.id = pay.invoice_id
          where i.tenant_id = p_tenant_id and pay.reversed_at is null
        ), 0)
      ),
      'mpesa', jsonb_build_object(
        'configured', exists (select 1 from public.mpesa_config mc where mc.tenant_id = p_tenant_id),
        'environment', (select mc.environment from public.mpesa_config mc where mc.tenant_id = p_tenant_id limit 1),
        'recent', coalesce((
          select jsonb_agg(m order by m->>'created_at' desc)
          from (
            select jsonb_build_object(
              'id', t.id,
              'amount', t.amount,
              'status', t.status,
              'result_description', t.result_description,
              'created_at', t.created_at
            ) as m
            from public.mpesa_transactions t
            where t.tenant_id = p_tenant_id
            order by t.created_at desc
            limit 8
          ) recent
        ), '[]'::jsonb)
      )
    );
  end if;

  return result;
end;
$function$



create or replace function public.platform_update_tenant_profile(
  p_tenant_id uuid,
  p_name text,
  p_company_name text,
  p_business_type text,
  p_country_code text,
  p_website text,
  p_contact_phone text
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  actor uuid := (select auth.uid());
  before_row public.tenants%rowtype;
  changed_fields text[];
begin
  if actor is null or not exists (
    select 1 from public.platform_admins
    where user_id = actor and role = 'owner'
  ) then
    raise exception 'Platform owner access required' using errcode = '42501';
  end if;

  if p_name is null or length(trim(p_name)) not between 1 and 160
    or length(coalesce(p_company_name, '')) > 160
    or (p_business_type is not null and p_business_type not in ('business','nonprofit','government','education','other'))
    or (p_country_code is not null and p_country_code !~ '^[A-Z]{2}$')
    or length(coalesce(p_website, '')) > 2048
    or (nullif(trim(p_website), '') is not null and trim(p_website) !~* '^https?://[^[:space:]]+$')
    or length(coalesce(p_contact_phone, '')) > 32
    or (nullif(trim(p_contact_phone), '') is not null and length(trim(p_contact_phone)) < 3) then
    raise exception 'Invalid tenant profile details' using errcode = '22023';
  end if;

  select * into before_row
  from public.tenants
  where id = p_tenant_id
  for update;

  if not found then
    raise exception 'Tenant not found' using errcode = 'P0002';
  end if;

  changed_fields := array_remove(array[
    case when before_row.name is distinct from trim(p_name) then 'name' end,
    case when before_row.company_name is distinct from nullif(trim(coalesce(p_company_name, '')), '') then 'company_name' end,
    case when before_row.business_type is distinct from nullif(trim(coalesce(p_business_type, '')), '') then 'business_type' end,
    case when before_row.country_code is distinct from nullif(trim(coalesce(p_country_code, '')), '') then 'country_code' end,
    case when before_row.website is distinct from nullif(trim(coalesce(p_website, '')), '') then 'website' end,
    case when before_row.contact_phone is distinct from nullif(trim(coalesce(p_contact_phone, '')), '') then 'contact_phone' end
  ], null);

  if cardinality(changed_fields) = 0 then
    return p_tenant_id;
  end if;

  update public.tenants
  set name = trim(p_name),
      company_name = nullif(trim(coalesce(p_company_name, '')), ''),
      business_type = nullif(trim(coalesce(p_business_type, '')), ''),
      country_code = nullif(trim(coalesce(p_country_code, '')), ''),
      website = nullif(trim(coalesce(p_website, '')), ''),
      contact_phone = nullif(trim(coalesce(p_contact_phone, '')), ''),
      updated_at = now()
  where id = p_tenant_id;

  insert into public.platform_billing_audit(actor_id, action, entity_type, entity_id, details)
  values (
    actor, 'tenant_profile_updated', 'tenant', p_tenant_id::text,
    jsonb_build_object('changed_fields', to_jsonb(changed_fields))
  );

  return p_tenant_id;
end;
$function$;

create or replace function public.platform_set_tenant_demo(
  p_tenant_id uuid,
  p_is_demo boolean
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  actor uuid := (select auth.uid());
  previous_value boolean;
begin
  if actor is null or not exists (
    select 1 from public.platform_admins
    where user_id = actor and role = 'owner'
  ) then
    raise exception 'Platform owner access required' using errcode = '42501';
  end if;
  if p_is_demo is null then
    raise exception 'Demo designation must be explicit' using errcode = '22023';
  end if;

  select coalesce(is_demo, false) into previous_value
  from public.tenants where id = p_tenant_id for update;
  if not found then
    raise exception 'Tenant not found' using errcode = 'P0002';
  end if;
  if previous_value = p_is_demo then return; end if;

  update public.tenants
  set is_demo = p_is_demo, updated_at = now()
  where id = p_tenant_id;

  update public.platform_customer_subscriptions
  set is_demo = p_is_demo,
      demo_ends_on = case when p_is_demo then demo_ends_on else null end,
      updated_at = now()
  where tenant_id = p_tenant_id;

  insert into public.platform_billing_audit(actor_id, action, entity_type, entity_id, details)
  values (
    actor, 'tenant_demo_designation_updated', 'tenant', p_tenant_id::text,
    jsonb_build_object('is_demo', p_is_demo, 'previous_is_demo', previous_value)
  );
end;
$function$;

revoke all on function public.platform_update_tenant_profile(uuid,text,text,text,text,text,text) from public, anon;
grant execute on function public.platform_update_tenant_profile(uuid,text,text,text,text,text,text) to authenticated;
revoke all on function public.platform_set_tenant_demo(uuid,boolean) from public, anon;
grant execute on function public.platform_set_tenant_demo(uuid,boolean) to authenticated;
