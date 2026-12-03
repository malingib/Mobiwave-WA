-- Normalise tier slugs to match tier names.
--
-- Replaces the two conflicting 20261124020000 drafts. The live catalogue had
-- Basic="basic-tier" (an intermediate workaround) and Professional already
-- corrected to "professional". "basic-tier" is not referenced by the app.

update public.platform_billing_tiers as tier
set slug = 'basic',
    updated_at = now()
where tier.name = 'Basic'
  and tier.slug in ('starter', 'basic-tier')
  and not exists (
    select 1
    from public.platform_billing_tiers as other
    where other.slug = 'basic'
      and other.id <> tier.id
  );

update public.platform_billing_tiers
set slug = 'professional',
    updated_at = now()
where name = 'Professional'
  and slug in ('basic', 'professional-tier');
