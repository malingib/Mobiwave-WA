create or replace function public.platform_billing_save_customer(
  p_tenant_id uuid,
  p_billing_name text,
  p_billing_email text,
  p_billing_reference text,
  p_billing_address text,
  p_notes text,
  p_tier_id uuid,
  p_subscription_status text,
  p_starts_on date
)
returns uuid
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  previous_tier_id uuid;
  previous_status text;
  chosen public.platform_billing_tiers%rowtype;
  invoice_marker text;
  invoice_notes text;
  invoice_items jsonb;
  invoice_total bigint;
begin
  if not exists (
    select 1 from public.platform_admins
    where user_id = (select auth.uid()) and role = 'owner'
  ) then
    raise exception 'Platform owner access required' using errcode = '42501';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_tenant_id::text, 0));

  select tier_id, status into previous_tier_id, previous_status
  from public.platform_customer_subscriptions
  where tenant_id = p_tenant_id;

  perform public.platform_billing_save_account(
    p_tenant_id, p_billing_name, p_billing_email,
    p_billing_reference, p_billing_address, p_notes
  );

  if p_subscription_status is not null then
    perform public.platform_billing_assign_tier(
      p_tenant_id, p_tier_id, p_subscription_status, p_starts_on
    );
  elsif p_tier_id is not null then
    raise exception 'Choose a subscription status when assigning a tier' using errcode = '22023';
  end if;

  if p_subscription_status = 'active' and p_tier_id is not null then
    select * into chosen from public.platform_billing_tiers where id = p_tier_id;
    if not found then
      raise exception 'Selected billing tier not found' using errcode = 'P0002';
    end if;

    update public.platform_customer_subscriptions
    set currency = chosen.currency,
        monthly_price_minor = chosen.monthly_price_minor,
        updated_at = now()
    where tenant_id = p_tenant_id;

    invoice_marker := '[subscription-initial:' || p_tenant_id::text || ':' ||
      coalesce(p_starts_on, current_date)::text || ']';

    if (previous_tier_id is distinct from p_tier_id
        or previous_status is distinct from 'active')
       and not exists (
         select 1 from public.platform_invoices
         where tenant_id = p_tenant_id and notes like '%' || invoice_marker || '%'
       ) then
      invoice_items := jsonb_build_array();
      if chosen.setup_fee_minor > 0 then
        invoice_items := invoice_items || jsonb_build_array(jsonb_build_object(
          'description', chosen.name || ' one-time setup fee',
          'quantity', 1,
          'unit_amount_minor', chosen.setup_fee_minor
        ));
      end if;
      if chosen.monthly_price_minor > 0 then
        invoice_items := invoice_items || jsonb_build_array(jsonb_build_object(
          'description', chosen.name || ' monthly subscription',
          'quantity', 1,
          'unit_amount_minor', chosen.monthly_price_minor
        ));
      end if;
      select coalesce(sum((line->>'unit_amount_minor')::bigint *
        (line->>'quantity')::integer), 0) into invoice_total
      from jsonb_array_elements(invoice_items) line;

      if invoice_total > 0 then
        invoice_notes := 'Initial subscription invoice. Setup fee is charged once; monthly subscription is recurring. ' || invoice_marker;
        perform public.platform_billing_issue_invoice(
          p_tenant_id, current_date + 14, invoice_items, invoice_notes
        );
      end if;
    end if;
  end if;

  return p_tenant_id;
end;
$function$;

update public.platform_billing_tiers
set monthly_price_minor = 2000000,
    setup_fee_minor = 3000000,
    currency = 'KES',
    updated_at = now()
where slug = 'enterprise';

update public.platform_customer_subscriptions s
set currency = t.currency,
    monthly_price_minor = t.monthly_price_minor,
    updated_at = now()
from public.platform_billing_tiers t
where s.tier_id = t.id
  and t.slug = 'enterprise'
  and s.monthly_price_minor = 0;

do $migration$
declare
  v_tenant_id uuid := 'b972d13e-d905-4dcb-8933-154fcf7488c8';
  v_start date;
  v_marker text;
  v_invoice_id uuid;
  v_invoice_number text;
  v_tenant public.tenants%rowtype;
  v_account public.platform_customer_accounts%rowtype;
  v_owner uuid := '64bda999-641a-4c79-b8c1-a3a680d0885e';
begin
  select starts_on into v_start
  from public.platform_customer_subscriptions
  where tenant_id = v_tenant_id and status = 'active'
    and tier_id = (select id from public.platform_billing_tiers where slug = 'enterprise');

  if v_start is not null then
    v_marker := '[subscription-initial:' || v_tenant_id::text || ':' || v_start::text || ']';
    if not exists (
      select 1 from public.platform_invoices
      where tenant_id = v_tenant_id and notes like '%' || v_marker || '%'
    ) then
      select * into v_tenant from public.tenants where id = v_tenant_id;
      select * into v_account from public.platform_customer_accounts where tenant_id = v_tenant_id;
      v_invoice_number := 'MW-' || to_char(current_date, 'YYYY') || '-' ||
        lpad(nextval('public.platform_invoice_number_seq')::text, 6, '0');
      insert into public.platform_invoices(
        invoice_number, tenant_id, tenant_name_snapshot, billing_name_snapshot,
        billing_email_snapshot, billing_reference_snapshot, billing_address_snapshot,
        currency, subtotal_minor, due_on, notes, created_by
      ) values (
        v_invoice_number, v_tenant_id, v_tenant.name,
        coalesce(v_account.billing_name, ''), coalesce(v_account.billing_email, ''),
        coalesce(v_account.billing_reference, ''), coalesce(v_account.billing_address, ''),
        'KES', 5000000, current_date + 14,
        'Initial Enterprise subscription invoice. Setup fee is charged once; monthly subscription is recurring. ' || v_marker,
        v_owner
      ) returning id into v_invoice_id;

      insert into public.platform_invoice_items(invoice_id, description, quantity, unit_amount_minor)
      values
        (v_invoice_id, 'Enterprise one-time setup fee', 1, 3000000),
        (v_invoice_id, 'Enterprise monthly subscription', 1, 2000000);

      insert into public.platform_billing_audit(actor_id, action, entity_type, entity_id, details)
      values (v_owner, 'invoice_issued', 'invoice', v_invoice_id::text,
        jsonb_build_object('invoice_number', v_invoice_number, 'tenant_id', v_tenant_id, 'total_minor', 5000000));
    end if;
  end if;
end;
$migration$;
