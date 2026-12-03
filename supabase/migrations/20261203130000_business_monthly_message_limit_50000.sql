-- Align the Business plan's configured monthly platform-message cap to 50,000.
-- Updating the tier fires sync_updated_tier_message_limits; the explicit tenant
-- update also reconciles existing subscribed workspaces safely.
update public.platform_billing_tiers
set monthly_message_limit = 50000,
    updated_at = now()
where slug = 'business'
  and monthly_message_limit is distinct from 50000;

update public.tenant_usage_limits limits
set monthly_message_limit = 50000,
    updated_at = now()
from public.platform_customer_subscriptions subscriptions
join public.platform_billing_tiers tiers on tiers.id = subscriptions.tier_id
where subscriptions.tenant_id = limits.tenant_id
  and tiers.slug = 'business'
  and limits.monthly_message_limit is distinct from 50000;
