-- Billing exemption: make it an explicit, audited owner decision
--
-- The previous draft reset every exemption and then re-granted it to any
-- tenant whose *name* contained "demo" or "test". A real customer renamed to
-- "Test Trading Ltd" would become permanently unsuspendable. The live data is
-- already correct (only the demo tenant is exempt), so this migration preserves
-- current values and adds a controlled way to change them going forward.

comment on column public.tenants.billing_exempt is
  'Whether the tenant is exempt from platform billing. Set only through '
  'platform_set_billing_exemption() by a platform owner; never inferred from '
  'the tenant name.';

create or replace function public.platform_set_billing_exemption(
  p_tenant_id uuid,
  p_exempt boolean
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not exists (
    select 1 from public.platform_admins
    where user_id = auth.uid() and role = 'owner'
  ) then
    raise exception 'Only a platform owner can change billing exemption';
  end if;

  update public.tenants
  set billing_exempt = p_exempt, updated_at = now()
  where id = p_tenant_id;

  if not found then
    raise exception 'Tenant not found';
  end if;

  insert into public.platform_billing_audit (
    actor_id, action, entity_type, entity_id, details
  ) values (
    auth.uid(), 'set_billing_exemption', 'tenant', p_tenant_id::text,
    jsonb_build_object('billing_exempt', p_exempt)
  );
end;
$$;

revoke all on function public.platform_set_billing_exemption(uuid, boolean) from public, anon;

grant execute on function public.platform_set_billing_exemption(uuid, boolean) to authenticated;
