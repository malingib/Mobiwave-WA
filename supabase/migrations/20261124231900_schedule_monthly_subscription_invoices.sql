create or replace function public.platform_billing_generate_monthly_invoices()
returns integer
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  sub record;
  tenant_row public.tenants%rowtype;
  account_row public.platform_customer_accounts%rowtype;
  invoice_id uuid;
  invoice_number text;
  period_start date;
  month_end date;
  invoice_marker text;
  generated integer := 0;
begin
  -- This worker is intended for pg_cron only. It has no client-facing grant.
  for sub in
    select s.tenant_id, s.tier_id, s.currency, s.monthly_price_minor, s.starts_on,
           t.name as tier_name
    from public.platform_customer_subscriptions s
    join public.platform_billing_tiers t on t.id = s.tier_id
    join public.tenants tn on tn.id = s.tenant_id
    where s.status = 'active'
      and s.monthly_price_minor > 0
      and s.starts_on < current_date
      and not tn.billing_exempt
  loop
    month_end := (date_trunc('month', current_date) + interval '1 month - 1 day')::date;
    period_start := date_trunc('month', current_date)::date
      + least(extract(day from sub.starts_on)::integer,
              extract(day from month_end)::integer) - 1;

    if current_date <> period_start then
      continue;
    end if;

    perform pg_advisory_xact_lock(hashtextextended(sub.tenant_id::text, 0));
    invoice_marker := '[subscription-monthly:' || sub.tenant_id::text || ':' ||
      period_start::text || ']';

    if exists (
      select 1 from public.platform_invoices
      where tenant_id = sub.tenant_id and notes like '%' || invoice_marker || '%'
    ) then
      continue;
    end if;

    select * into tenant_row from public.tenants where id = sub.tenant_id;
    select * into account_row from public.platform_customer_accounts where tenant_id = sub.tenant_id;

    invoice_number := 'MW-' || to_char(current_date, 'YYYY') || '-' ||
      lpad(nextval('public.platform_invoice_number_seq')::text, 6, '0');

    insert into public.platform_invoices(
      invoice_number, tenant_id, tenant_name_snapshot, billing_name_snapshot,
      billing_email_snapshot, billing_reference_snapshot, billing_address_snapshot,
      currency, subtotal_minor, due_on, notes
    ) values (
      invoice_number, sub.tenant_id, tenant_row.name,
      coalesce(account_row.billing_name, ''), coalesce(account_row.billing_email, ''),
      coalesce(account_row.billing_reference, ''), coalesce(account_row.billing_address, ''),
      sub.currency, sub.monthly_price_minor, current_date + 14,
      'Monthly ' || sub.tier_name || ' subscription renewal. ' || invoice_marker
    ) returning id into invoice_id;

    insert into public.platform_invoice_items(invoice_id, description, quantity, unit_amount_minor)
    values (invoice_id, sub.tier_name || ' monthly subscription', 1, sub.monthly_price_minor);

    insert into public.platform_billing_audit(actor_id, action, entity_type, entity_id, details)
    values (null, 'subscription_invoice_generated', 'invoice', invoice_id::text,
      jsonb_build_object('invoice_number', invoice_number, 'tenant_id', sub.tenant_id,
        'period_start', period_start, 'total_minor', sub.monthly_price_minor));

    generated := generated + 1;
  end loop;

  return generated;
end;
$function$;

revoke all on function public.platform_billing_generate_monthly_invoices() from public, anon, authenticated;
grant execute on function public.platform_billing_generate_monthly_invoices() to postgres;

select cron.unschedule(jobid)
from cron.job
where jobname = 'mobiwave-monthly-subscription-invoices';

select cron.schedule(
  'mobiwave-monthly-subscription-invoices',
  '5 0 * * *',
  'select public.platform_billing_generate_monthly_invoices();'
);
