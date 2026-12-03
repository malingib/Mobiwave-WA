-- Cleanup jobs are internal maintenance routines. They must not be callable
-- by browser-facing roles. pg_cron runs them as the job owner (postgres).
REVOKE ALL ON FUNCTION public.cleanup_job_run_details() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cleanup_old_invoice_payments() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cleanup_old_invoices() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cleanup_old_messages() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cleanup_old_usage_events() FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.cleanup_job_run_details() TO service_role;
GRANT EXECUTE ON FUNCTION public.cleanup_old_invoice_payments() TO service_role;
GRANT EXECUTE ON FUNCTION public.cleanup_old_invoices() TO service_role;
GRANT EXECUTE ON FUNCTION public.cleanup_old_messages() TO service_role;
GRANT EXECUTE ON FUNCTION public.cleanup_old_usage_events() TO service_role;

-- These functions use unqualified table names; pin a controlled schema path
-- and keep pg_temp last to prevent temporary-object shadowing.
ALTER FUNCTION public.cleanup_job_run_details() SET search_path = public, pg_temp;
ALTER FUNCTION public.cleanup_old_invoice_payments() SET search_path = public, pg_temp;
ALTER FUNCTION public.cleanup_old_invoices() SET search_path = public, pg_temp;
ALTER FUNCTION public.cleanup_old_messages() SET search_path = public, pg_temp;
ALTER FUNCTION public.cleanup_old_usage_events() SET search_path = public, pg_temp;

-- The client-side admin check only needs to inspect the caller's own identity.
-- Prevent authenticated users from probing whether arbitrary user IDs are admins.
CREATE OR REPLACE FUNCTION public.check_platform_admin(p_user_id uuid)
RETURNS TABLE(user_id uuid, email text, role text)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT u.id AS user_id, u.email, pa.role
  FROM auth.users u
  JOIN public.platform_admins pa ON pa.user_id = u.id
  WHERE u.id = p_user_id
    AND u.id = (SELECT auth.uid())
    AND u.deleted_at IS NULL;
$function$;

REVOKE ALL ON FUNCTION public.check_platform_admin(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.check_platform_admin(uuid) TO authenticated, service_role;
