-- Indexed lookup of an Auth user by email, used by the team-members function.
--
-- The invite flow previously paged through the entire Auth user directory
-- with listUsers() until it found a match. That made every invite slower as
-- unrelated accounts accumulated across the platform, and turned the
-- endpoint into an account-existence oracle.
--
-- This helper is SECURITY DEFINER so the edge function can read auth.users
-- without exposing the table, and it is executable only by the service role
-- so no client can turn it into a directory search.
--
-- Supabase stores auth emails lowercased and idx_users_email covers the
-- exact match, so the lookup is a single index probe.

create or replace function private.find_auth_user_by_email(p_email text)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select u.id
  from auth.users u
  where u.email = lower(trim(p_email))
  limit 1;
$$;

revoke all on function private.find_auth_user_by_email(text) from public, anon, authenticated;

grant execute on function private.find_auth_user_by_email(text) to service_role;
