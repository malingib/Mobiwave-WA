alter function public.claim_meta_webhook_events(integer) set search_path = public, pg_temp;
alter function public.claim_tenant_api_rate_limit(uuid, integer) set search_path = public, pg_temp;
alter function public.claim_tenant_message_rate_limit(uuid, integer) set search_path = public, pg_temp;
alter function public.count_unread_workspace_notifications(uuid, uuid) set search_path = public, pg_temp;
alter function public.log_contact_consent_change() set search_path = public, pg_temp;
alter function public.mobiwave_retention_cleanup() set search_path = public, cron, pg_temp;
alter function public.platform_set_billing_exemption(uuid, boolean) set search_path = public, pg_temp;
alter function public.sync_platform_invoice_paid_status() set search_path = public, pg_temp;
