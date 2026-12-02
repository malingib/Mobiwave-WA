# Authentication CAPTCHA rollout

The application supports Cloudflare Turnstile tokens on Supabase Auth password sign-in, sign-up, and password-reset requests.

## Required configuration

1. Create a Turnstile widget for the production hostname and any approved preview/local hostnames.
2. Add `VITE_TURNSTILE_SITE_KEY` to the Vercel environments that should display the challenge. The site key is public.
3. In the Supabase project, open **Authentication → Bot and Abuse Protection → CAPTCHA**.
4. Select **Cloudflare Turnstile**, paste the matching Turnstile secret key, and enable CAPTCHA protection.
5. Never put the Turnstile secret key in a `VITE_` variable, browser bundle, repository, or client-side configuration.
6. Deploy only after the site key and Supabase secret are configured together.

## Protected browser flows

- Password sign-in
- Password sign-up (legacy direct Auth signup remains temporarily until the pending-signup workflow replaces it)
- Password-reset request

Each request includes the one-use CAPTCHA token. The challenge is reset after each attempt and must be completed again. Missing tokens block submission whenever a site key is configured. Auth errors are deliberately generic to avoid exposing account existence or provider internals.

## Verification before enabling enforcement

Test all three flows against the Supabase project with CAPTCHA enabled:
- valid challenge + valid credentials
- missing token
- expired token
- reused token
- invalid challenge
- challenge script blocked/unavailable
- password-reset request for both known and unknown email addresses (response must remain generic)

Also verify that the configured Turnstile hostname and action are accepted. Do not enable the Supabase CAPTCHA toggle until the matching frontend site key is deployed; otherwise users may be unable to authenticate.

## Current rollout boundary

This code change does not modify Supabase dashboard settings or Vercel environment variables. Until both keys are configured and Supabase CAPTCHA enforcement is enabled, the existing Auth service is not protected by Turnstile. Server-side rate limiting and the pending-signup/OTP Edge Function protections are separate follow-up work.
