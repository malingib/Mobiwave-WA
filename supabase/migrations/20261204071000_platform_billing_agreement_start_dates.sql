-- Expose the persisted subscription start date to the platform billing editor.
-- Keep the original owner-checked billing data RPC as the source of truth.
create or replace function public.platform_billing_data_with_agreement_dates()
returns jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
as $function$
declare
  result jsonb;
begin
  result := public.platform_billing_data();

  result := jsonb_set(
    result,
    '{customers}',
    coalesce((
      select jsonb_agg(
        customer.value || jsonb_build_object('starts_on', subscription.starts_on)
        order by customer.ordinality
      )
      from jsonb_array_elements(coalesce(result->'customers', '[]'::jsonb))
        with ordinality as customer(value, ordinality)
      left join public.platform_customer_subscriptions subscription
        on subscription.tenant_id = (customer.value->>'tenant_id')::uuid
    ), '[]'::jsonb),
    true
  );

  return result;
end;
$function$;

revoke all on function public.platform_billing_data_with_agreement_dates() from public, anon;
grant execute on function public.platform_billing_data_with_agreement_dates() to authenticated;
