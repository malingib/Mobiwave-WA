create or replace function public.tenant_usage_series(p_tenant_id uuid, p_days integer default 30)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  -- Clamp to the supported inclusive range [1, 365].
  days integer := least(greatest(coalesce(p_days, 30), 1), 365);
  today_utc date := (now() at time zone 'UTC')::date;
  window_start timestamptz := ((today_utc - days)::timestamp at time zone 'UTC');
begin
  if auth.uid() is null or not exists (
    select 1 from public.tenant_members tm
    where tm.tenant_id = p_tenant_id and tm.user_id = auth.uid()
  ) then
    raise exception 'Workspace membership required' using errcode = '42501';
  end if;

  return jsonb_build_object(
    'period_days', days,
    'totals', jsonb_build_object(
      'sent', coalesce((
        select count(*) from public.messages m
        where m.tenant_id = p_tenant_id
          and m.direction = 'outbound'
          and m.created_at >= window_start
      ), 0),
      'received', coalesce((
        select count(*) from public.messages m
        where m.tenant_id = p_tenant_id
          and m.direction = 'inbound'
          and m.created_at >= window_start
      ), 0)
    ),
    'daily', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'date', d.day::date::text,
          'label', to_char(d.day::date, 'Mon FMDD'),
          'sent', coalesce(t.sent, 0),
          'received', coalesce(t.received, 0)
        )
        order by d.day
      )
      from generate_series(today_utc - (days - 1), today_utc, interval '1 day') as d(day)
      left join (
        select (m.created_at at time zone 'UTC')::date as day,
          count(*) filter (where m.direction = 'outbound') as sent,
          count(*) filter (where m.direction = 'inbound') as received
        from public.messages m
        where m.tenant_id = p_tenant_id
          and m.created_at >= window_start
        group by (m.created_at at time zone 'UTC')::date
      ) t on t.day = d.day::date
    ), '[]'::jsonb)
  );
end;
$function$;
