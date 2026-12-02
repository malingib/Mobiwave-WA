-- Record the phone-verification cutover so direct Supabase Auth signup cannot bypass workspace verification.
create table if not exists public.signup_security_policy (
  id boolean primary key default true check (id),
  enforced_at timestamptz not null default now()
);
insert into public.signup_security_policy (id) values (true)
on conflict (id) do nothing;

alter table public.signup_security_policy enable row level security;
revoke all on public.signup_security_policy from public, anon, authenticated;
grant select on public.signup_security_policy to service_role;
