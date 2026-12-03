# Supabase migration recovery status

Last reconciled against the production `supabase_migrations.schema_migrations` ledger on 2026-12-03.

## Recovered

The production ledger and repository now each contain 87 versioned migrations. The 2026-12-03 tenant profile management migration was applied as production version `20261203171908`; the owner-only tenant administration audit view was applied as production version `20261203174932`. Both source filenames match their production ledger versions. Recoverable SQL was restored from the ledger's `statements` array. Where production used a different timestamp for an otherwise identical migration, the repository filename now uses the production version. The duplicate `meta_webhook_verification_source` version at `20261127105221` is represented by an explicit no-op migration because its SQL was already applied by `20261127102238`.

## Historical records whose SQL is unavailable

These three production rows have null `statements`, `rollback`, `created_by`, and `idempotency_key` values. The migration ledger cannot reproduce their original source:

- `20261120090000_fix_mpesa_rls_recursion_and_privilege_escalation`
- `20261121090000_security_and_billing_hardening`
- `20261121120000_platform_console_health_and_audit`

Do not mark these as source-recovered or invent their original SQL. Their current effects must be verified against the live schema and captured in a reviewed baseline/reconciliation migration before claiming a clean-room database can be provisioned from this repository.

## Repository migrations not yet recorded in production

These files are intentionally retained but are not in the production migration ledger:

- `20261125030000_secure_tenant_billing_summary.sql` — the corresponding `tenant_billing_summary` function is present in production, but the ledger does not contain this version. Compare its definition before any deployment.
- `20261202090000_progressive_plan_entitlements.sql` — not recorded in production; do not apply without a separate plan-catalog and entitlement release check.
- `20261203130000_business_monthly_message_limit_50000.sql` — not recorded in production; retain for the requested Business-plan 50,000-message change and deploy only with its release checks.

## Safety rule

Never run `supabase db reset`, blindly repair migration history, or push these pending migrations to production as a shortcut. First compare the target schema, function definitions, grants, RLS policies, triggers, and relevant data invariants. Production was intentionally updated by two reviewed migrations on 2026-12-03: `platform_tenant_profile_management` and `platform_tenant_admin_audit_view`. Both are recorded in the production migration ledger and have owner-access smoke coverage. The three historical rows with unavailable SQL and the three pending repository migrations remain unresolved and must not be applied or rewritten without the checks above.
