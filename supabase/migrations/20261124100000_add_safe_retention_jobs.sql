-- Safe retention cleanup (replaces the broken 20261124010000 variants)
--
-- The earlier drafts were unsafe and would not run:
--   * usage_events.event_time does not exist (the column is occurred_at)
--   * cron.schedule(name, fn()) passes void where pg_cron expects a SQL text command
--   * they deleted platform invoices and payment records, which are statutory
--     financial records and are protected by ON DELETE RESTRICT foreign keys
--   * two files shared the same migration version
--
-- This version only prunes operational data. Financial tables (invoices,
-- invoice items, invoice payments, M-Pesa transactions, billing audit) are
-- never deleted.

create or replace function public.mobiwave_retention_cleanup()
returns void
language plpgsql
security definer
set search_path = public, cron
as $$
begin
  -- Keep only the most recent 1000 cron run records.
  delete from cron.job_run_details
  where id not in (
    select id from cron.job_run_details
    order by created_at desc
    limit 1000
  );

  -- Conversation history and metering are retained for a full year.
  delete from messages
  where created_at < now() - interval '365 days';

  delete from usage_events
  where occurred_at < now() - interval '365 days';

  -- Delivery/Webhook attempts are operational evidence, kept for 180 days.
  delete from webhook_deliveries
  where created_at < now() - interval '180 days';

  delete from meta_webhook_events
  where received_at < now() - interval '180 days';

  delete from workspace_notifications
  where created_at < now() - interval '365 days';
end;
$$;

comment on function public.mobiwave_retention_cleanup() is
  'Prunes operational records only; financial records are never deleted.';

revoke all on function public.mobiwave_retention_cleanup() from public, anon, authenticated;

grant execute on function public.mobiwave_retention_cleanup() to service_role;

-- Schedule once daily at 02:00 UTC. Unschedule first so the migration is
-- idempotent when re-applied after a manual retry.
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    if exists (select 1 from cron.job where jobname = 'mobiwave-retention-cleanup') then
      perform cron.unschedule('mobiwave-retention-cleanup');
    end if;
    perform cron.schedule(
      'mobiwave-retention-cleanup',
      '0 2 * * *',
      'select public.mobiwave_retention_cleanup()'
    );
  end if;
end;
$$;
