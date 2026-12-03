create table if not exists public.tenant_message_rate_limits (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  window_started_at timestamptz not null,
  request_count integer not null default 0 check (request_count >= 0),
  primary key (tenant_id, window_started_at)
);

alter table public.tenant_message_rate_limits enable row level security;
revoke all on table public.tenant_message_rate_limits from public, anon, authenticated;

create or replace function public.claim_tenant_message_rate_limit(
  p_tenant_id uuid,
  p_limit integer default 60
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_window timestamptz := date_trunc('minute', now());
  v_count integer;
begin
  if coalesce((select auth.jwt() ->> 'role'), '') <> 'service_role' then
    raise exception 'Service role required' using errcode = '42501';
  end if;
  if p_tenant_id is null then
    raise exception 'Tenant ID is required' using errcode = '22004';
  end if;

  insert into public.tenant_message_rate_limits(tenant_id, window_started_at, request_count)
  values (p_tenant_id, v_window, 1)
  on conflict (tenant_id, window_started_at)
  do update set request_count = public.tenant_message_rate_limits.request_count + 1
  returning request_count into v_count;

  if extract(minute from now())::integer % 10 = 0 then
    delete from public.tenant_message_rate_limits
    where window_started_at < now() - interval '1 day';
  end if;

  return v_count <= greatest(1, least(coalesce(p_limit, 60), 300));
end;
$$;

revoke all on function public.claim_tenant_message_rate_limit(uuid, integer) from public, anon, authenticated;
grant execute on function public.claim_tenant_message_rate_limit(uuid, integer) to service_role;
