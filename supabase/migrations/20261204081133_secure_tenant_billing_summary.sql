-- Preserve the full production billing summary contract while explicitly
-- enforcing workspace membership before reading private billing records.
create or replace function public.tenant_billing_summary(p_tenant_id uuid)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp
as $function$
declare
 entitlements jsonb;
 tenant_row public.tenants%rowtype;
 account_row public.platform_customer_accounts%rowtype;
 registration_email text;
 invoices jsonb;
begin
 if (select auth.uid()) is null or not exists(select 1 from public.tenant_members tm where tm.tenant_id=p_tenant_id and tm.user_id=(select auth.uid())) then
  raise exception 'Workspace membership required' using errcode='42501';
 end if;
 entitlements:=public.tenant_entitlements(p_tenant_id);
 select * into tenant_row from public.tenants where id=p_tenant_id;
 select * into account_row from public.platform_customer_accounts where tenant_id=p_tenant_id;
 select case when count(distinct lower(trim(u.email)))=1 then min(trim(u.email)) else null end into registration_email
 from public.tenant_members tm join auth.users u on u.id=tm.user_id
 where tm.tenant_id=p_tenant_id and tm.role='owner' and u.email_confirmed_at is not null and nullif(trim(u.email),'') is not null;
 select coalesce(jsonb_agg(jsonb_build_object(
  'id',i.id,'invoice_number',i.invoice_number,'currency',i.currency,'subtotal_minor',i.subtotal_minor,
  'paid_minor',coalesce(payments.paid_minor,0),'balance_minor',greatest(i.subtotal_minor-coalesce(payments.paid_minor,0),0),
  'due_on',i.due_on,'issued_at',i.issued_at,'status',i.status,
  'is_overdue',i.status='issued' and greatest(i.subtotal_minor-coalesce(payments.paid_minor,0),0)>0 and i.due_on<(now() at time zone 'Africa/Nairobi')::date,
  'items',coalesce(lines.items,'[]'::jsonb),'payments',coalesce(payments.rows,'[]'::jsonb)
 ) order by i.issued_at desc),'[]'::jsonb) into invoices
 from (select pi.* from public.platform_invoices pi where pi.tenant_id=p_tenant_id order by pi.issued_at desc limit 36) i
 left join lateral (
  select coalesce(sum(pay.amount_minor) filter(where pay.reversed_at is null),0) paid_minor,
   jsonb_agg(jsonb_build_object('id',pay.id,'amount_minor',pay.amount_minor,'method',pay.method,'reference',pay.reference,'paid_at',pay.paid_at,'reversed_at',pay.reversed_at,'reversal_reason',pay.reversal_reason) order by pay.paid_at desc) rows
  from public.platform_invoice_payments pay where pay.invoice_id=i.id
 ) payments on true
 left join lateral (
  select jsonb_agg(jsonb_build_object('id',item.id,'description',item.description,'quantity',item.quantity,'unit_amount_minor',item.unit_amount_minor,'line_total_minor',coalesce(item.line_total_minor,item.quantity::bigint*item.unit_amount_minor)) order by item.id) items
  from public.platform_invoice_items item where item.invoice_id=i.id
 ) lines on true;
 return jsonb_build_object(
  'entitlements',entitlements,
  'account',jsonb_build_object('billing_name',coalesce(nullif(account_row.billing_name,''),tenant_row.name,''),'billing_email',coalesce(nullif(account_row.billing_email,''),registration_email,''),'billing_reference',coalesce(account_row.billing_reference,''),'billing_address',coalesce(account_row.billing_address,'')),
  'invoices',invoices
 );
end;
$function$;
revoke all on function public.tenant_billing_summary(uuid) from public,anon;
grant execute on function public.tenant_billing_summary(uuid) to authenticated;
