grant select (
  tenant_id,
  phone_number_id,
  waba_id,
  display_phone_number,
  verified,
  enabled,
  verified_name,
  last_error_code,
  last_health_check_at,
  webhook_verified_at,
  waba_timezone,
  messaging_limit_tier,
  quality_rating,
  last_capability_update_at
) on table public.meta_integrations to authenticated;
