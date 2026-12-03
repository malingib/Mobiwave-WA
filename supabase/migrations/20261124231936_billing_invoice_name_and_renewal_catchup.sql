do $patch$
declare
  v_definition text;
begin
  v_definition := pg_get_functiondef('public.platform_billing_data()'::regprocedure);
  v_definition := replace(
    v_definition,
    'coalesce(a.billing_name, pi.billing_name_snapshot)',
    'coalesce(nullif(a.billing_name, ''''), nullif(pi.billing_name_snapshot, ''''), pi.tenant_name_snapshot)'
  );
  execute v_definition;

  v_definition := pg_get_functiondef('public.platform_billing_generate_monthly_invoices()'::regprocedure);
  v_definition := replace(
    v_definition,
    'if current_date <> period_start then',
    'if current_date < period_start then'
  );
  execute v_definition;
end;
$patch$;
