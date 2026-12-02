# MobiWave WA progressive signup rollout

## Signup lifecycle

1. Collect personal details (name, work email and E.164 phone number).
2. Collect organisation and workspace details, then request a six-digit phone OTP.
3. Verify the OTP (five-minute expiry; 60-second resend cooldown; maximum four sends in a rolling 15-minute window; five incorrect attempts).
4. Create the Supabase Auth identity only after phone verification. A cryptographically random bootstrap password is used; it is never disclosed or logged.
5. Supabase sends its normal email confirmation. The user must confirm that email, establish a private password in the authenticated confirmation session, and then complete workspace setup.
6. A server-side Postgres function creates the tenant, owner membership, settings and usage limits in one transaction. It is idempotent. The legacy create-workspace endpoint refuses to bypass an active pending signup and blocks accounts created after the security cutover unless their pending signup is completed.

The workspace is not provisioned until email confirmation and phone verification have both succeeded and the user has set their own password. A database-recorded cutover timestamp also blocks direct Supabase Auth signups from using the legacy workspace-creation endpoint without a completed pending-signup record; accounts created before that cutover retain the legacy workspace-creation path.

## Required Supabase Edge Function secrets

Set these in Supabase project settings before enabling the signup UI:

- `TURNSTILE_SECRET_KEY`: Cloudflare Turnstile secret. Keep it server-side.
- `TURNSTILE_ALLOWED_HOSTNAMES`: comma-separated exact hostnames, e.g. `wap.mobiwave.co.ke` and approved Vercel preview hostnames. If omitted, only `wap.mobiwave.co.ke` is accepted.
- `SIGNUP_OTP_PEPPER`: at least 32 random bytes, used as the HMAC key for OTP and rate-limit identifiers. Keep it stable; rotating it invalidates active OTPs.
- `MOBIWAVE_SMS_API_TOKEN`: server-side bearer token for the MobiWave SMS API.
- `MOBIWAVE_SMS_SENDER_ID`: approved MobiWave sender ID (maximum 11 characters).

Supabase provides `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` to Edge Functions. Never put service-role, SMS or Turnstile secret keys in Vite variables.

## Required frontend configuration

Set `VITE_TURNSTILE_SITE_KEY` in Vercel for the production deployment and approved preview deployments. The site key is public. Configure the matching secret in Supabase Auth CAPTCHA settings as well as the Edge Function secret above.

## SMS request

The function sends one recipient at a time using the documented MobiWave endpoint `https://sms.mobiwave.co.ke/api/v3/sms/send`, bearer authentication, and the `recipient`, `sender_id`, `type: plain`, and `message` fields. The phone number is converted from E.164 to international digits for the SMS API.

## Database controls

- Pending signup records and challenge events have RLS enabled and no client policies.
- OTP values are never stored in plaintext; HMAC-SHA256 hashes are stored.
- Email, phone and IP rate-limit identifiers are HMACed with the server pepper.
- OTP expires after five minutes, with five failed attempts maximum.
- Resend cooldown is 60 seconds; at most four sends per email/phone in 15 minutes and ten per IP in 15 minutes.
- Pending signup data expires after 24 hours.
- Tenant creation is a single transaction and is idempotent.
- Existing tenants and subscription records are not changed.

## Rollout checklist

1. Configure the required Edge Function secrets and Vercel site key.
2. Ensure Supabase Auth email confirmation is enabled and the production URL is allowed in Auth redirect URLs.
3. Deploy the `signup-verification` Edge Function with `verify_jwt = false`. Public send/verify actions enforce Turnstile internally; the complete action independently validates the user JWT and requires confirmed email plus verified phone.
4. Test valid/invalid/expired/replayed OTP, resend cooldown, IP/email/phone limits, invalid Turnstile, SMS provider failure, email confirmation, password setup, duplicate slug, and idempotent completion.
5. Only then enable the signup UI in production.

The Edge Function fails closed if any required secret is missing. No production secrets are included in this repository.
