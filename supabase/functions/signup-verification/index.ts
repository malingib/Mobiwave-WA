import { createClient } from "https://esm.sh/@supabase/supabase-js@2.57.0";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
}
class RequestBodyTooLargeError extends Error {}

async function readRequestJson(request: Request, maxBytes: number): Promise<any> {
  const declaredLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw new RequestBodyTooLargeError("Request body exceeds the allowed size.");
  }
  if (!request.body) throw new Error("Request body is required.");

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new RequestBodyTooLargeError("Request body exceeds the allowed size.");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const raw = new TextDecoder().decode(bytes);
  if (!raw.trim()) throw new Error("Request body is required.");
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error("Request body must contain valid JSON.");
  }
}
async function requireUser(request: Request): Promise<{ userId: string; admin: ReturnType<typeof createClient<any>> }> {
  const authorization = request.headers.get("Authorization");
  const url = env("SUPABASE_URL");
  const anonKey = env("SUPABASE_ANON_KEY");
  const serviceKey = env("SUPABASE_SERVICE_ROLE_KEY");
  if (!authorization?.startsWith("Bearer ") || !url || !anonKey || !serviceKey) throw new Error("Sign in is required.");
  const client = createClient(url, anonKey, { global: { headers: { Authorization: authorization } }, auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await client.auth.getUser(authorization.slice(7));
  if (error || !data.user) throw new Error("Session is invalid or expired.");
  const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  return { userId: data.user.id, admin };
}

const SMS_ENDPOINT = "https://sms.mobiwave.co.ke/api/v3/sms/send";
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_RE = /^\+[1-9][0-9]{7,14}$/;
const encoder = new TextEncoder();

function env(name: string): string {
  return Deno.env.get(name)?.trim() ?? "";
}

function normalizeEmail(value: unknown): string {
  return typeof value === "string" ? value.trim().normalize("NFKC").toLowerCase() : "";
}

function validWebsite(value: unknown): string | null | false {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || value.length > 2048) return false;
  try {
    const url = new URL(value);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return false;
    return url.toString();
  } catch {
    return false;
  }
}

async function hmac(value: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(value)));
  return Array.from(signature, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function verifyTurnstile(token: unknown, request: Request): Promise<boolean> {
  const secret = env("TURNSTILE_SECRET_KEY");
  if (!secret || typeof token !== "string" || token.length < 10 || token.length > 2048) return false;
  const form = new URLSearchParams({ secret, response: token });
  const ip = request.headers.get("cf-connecting-ip");
  if (ip) form.set("remoteip", ip);
  try {
    const response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form,
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return false;
    const result = await response.json();
    if (!result.success || result.action !== "auth" || typeof result.hostname !== "string") return false;
    const allowed = (env("TURNSTILE_ALLOWED_HOSTNAMES") || "wap.mobiwave.co.ke")
      .split(",").map((host) => host.trim().toLowerCase()).filter(Boolean);
    return allowed.includes(result.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function clientIp(request: Request): string {
  const value = request.headers.get("cf-connecting-ip")
    || request.headers.get("x-forwarded-for")?.split(",")[0]?.trim()
    || "unknown";
  return value.slice(0, 128);
}

function randomOtp(): string {
  const bytes = crypto.getRandomValues(new Uint32Array(1));
  return String(bytes[0] % 1_000_000).padStart(6, "0");
}

async function sendSms(phone: string, code: string): Promise<boolean> {
  const token = env("MOBIWAVE_SMS_API_TOKEN");
  const senderId = env("MOBIWAVE_SMS_SENDER_ID");
  if (!token || !senderId || senderId.length > 11) return false;
  try {
    const response = await fetch(SMS_ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        recipient: phone.replace(/^\+/, ""),
        sender_id: senderId,
        type: "plain",
        message: `Your MobiWave WA verification code is ${code}. It expires in 5 minutes. Do not share this code.`,
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) {
      await response.text().catch(() => "");
      return false;
    }
    await response.text().catch(() => "");
    return true;
  } catch {
    return false;
  }
}

function jsonError(message: string, status: number) {
  return json({ error: message }, status);
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return jsonError("Method not allowed.", 405);

  try {
    const body = await readRequestJson(request, 16 * 1024);
    const action = typeof body.action === "string" ? body.action : "";
    if (!["send", "verify", "complete", "check_slug"].includes(action)) return jsonError("Unsupported signup operation.", 400);
    if (action !== "complete" && !await verifyTurnstile(body.captchaToken, request)) return jsonError("Verification could not be completed. Refresh the challenge and try again.", 400);

    if (action === "check_slug") {
      const slug = typeof body.workspaceSlug === "string" ? body.workspaceSlug.trim().toLowerCase() : "";
      if (!/^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/.test(slug)) return json({ ok: true, available: false, reason: "invalid" });
      const admin = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const { data, error } = await admin.from("tenants").select("id").eq("slug", slug).maybeSingle();
      if (error) return jsonError("Workspace URL availability could not be checked. Try again.", 503);
      return json({ ok: true, available: !data });
    }

    const pepper = env("SIGNUP_OTP_PEPPER");
    if (!pepper || pepper.length < 32) return jsonError("Signup verification is temporarily unavailable.", 503);

    if (action === "send") {
      const email = normalizeEmail(body.email);
      const fullName = typeof body.fullName === "string" ? body.fullName.trim() : "";
      const phone = typeof body.phone === "string" ? body.phone.trim() : "";
      const companyName = typeof body.companyName === "string" ? body.companyName.trim() : "";
      const businessType = typeof body.businessType === "string" ? body.businessType.trim() : "";
      const countryCode = typeof body.countryCode === "string" ? body.countryCode.trim().toUpperCase() : "";
      const workspaceName = typeof body.workspaceName === "string" ? body.workspaceName.trim() : "";
      const workspaceSlug = typeof body.workspaceSlug === "string" ? body.workspaceSlug.trim().toLowerCase() : "";
      const website = validWebsite(body.website);
      if (!EMAIL_RE.test(email) || email.length > 254 || fullName.length < 2 || fullName.length > 120
        || !PHONE_RE.test(phone) || companyName.length < 2 || companyName.length > 160
        || businessType.length < 2 || businessType.length > 80 || !/^[A-Z]{2}$/.test(countryCode)
        || workspaceName.length < 2 || workspaceName.length > 80
        || !/^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/.test(workspaceSlug) || website === false
        || body.termsAccepted !== true || typeof body.privacyPolicyVersion !== "string"
        || body.privacyPolicyVersion.length > 40) {
        return jsonError("Review the signup details and correct the highlighted fields.", 422);
      }
      if (!env("MOBIWAVE_SMS_API_TOKEN") || !env("MOBIWAVE_SMS_SENDER_ID")) {
        return jsonError("Phone verification is not configured yet.", 503);
      }

      const otp = randomOtp();
      const emailHash = await hmac(`email:${email}`, pepper);
      const phoneHash = await hmac(`phone:${phone}`, pepper);
      const ipHash = await hmac(`ip:${clientIp(request)}`, pepper);
      const otpHash = await hmac(`otp:${email}:${phone}:${otp}`, pepper);
      const admin = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const { data: stored, error: storeError } = await admin.rpc("start_signup_challenge", {
        p_email: email,
        p_full_name: fullName,
        p_phone_e164: phone,
        p_company_name: companyName,
        p_business_type: businessType,
        p_country_code: countryCode,
        p_website: website,
        p_workspace_name: workspaceName,
        p_workspace_slug: workspaceSlug,
        p_terms_accepted_at: new Date().toISOString(),
        p_privacy_policy_version: body.privacyPolicyVersion,
        p_otp_hash: otpHash,
        p_email_hash: emailHash,
        p_phone_hash: phoneHash,
        p_ip_hash: ipHash,
      });
      if (storeError) return jsonError("Could not start phone verification. Try again shortly.", 503);
      if (stored === "rate_limited") return jsonError("Too many verification requests. Try again later.", 429);
      if (stored === "cooldown") return jsonError("Wait 60 seconds before requesting another code.", 429);
      if (stored === "already_completed") return jsonError("This signup has already been completed. Sign in instead.", 409);
      if (stored === "account_exists") return json({ ok: true, message: "If the details are eligible, a verification code will be sent. If you do not receive one, check your details or sign in." });
      if (stored !== "sent") return jsonError("Review the signup details and try again.", 422);

      if (!await sendSms(phone, otp)) {
        await admin.from("pending_signups").update({ otp_hash: null, otp_expires_at: null }).eq("email", email).is("phone_verified_at", null);
        return jsonError("We could not send the verification code. Try again shortly.", 502);
      }
      return json({ ok: true, message: "If the details are eligible, a verification code has been sent.", expiresInSeconds: 300, resendAfterSeconds: 60 });
    }

    if (action === "verify") {
      const email = normalizeEmail(body.email);
      const phone = typeof body.phone === "string" ? body.phone.trim() : "";
      const code = typeof body.code === "string" ? body.code.trim() : "";
      if (!EMAIL_RE.test(email) || !PHONE_RE.test(phone) || !/^\d{6}$/.test(code)) {
        return jsonError("Enter the six-digit code sent to your phone.", 422);
      }
      const otpHash = await hmac(`otp:${email}:${phone}:${code}`, pepper);
      const admin = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const { data: verified, error } = await admin.rpc("verify_signup_phone_otp", {
        p_email: email,
        p_otp_hash: otpHash,
      });
      if (error) return jsonError("Phone verification is temporarily unavailable.", 503);
      if (verified !== true) return jsonError("The code is invalid or expired. Check it and try again.", 400);
      return json({ ok: true, phoneVerified: true });
    }

    const actor = await requireUser(request);
    const { data, error } = await actor.admin.rpc("complete_pending_signup", { p_user_id: actor.userId });
    if (error) {
      const message = String(error.message ?? "");
      if (/email verification is required/i.test(message)) return jsonError("Confirm your email address before continuing.", 403);
      if (/both email and phone verification are required/i.test(message)) return jsonError("Both email and phone verification are required before workspace setup.", 403);
      if (/workspace url is already in use/i.test(message)) return jsonError("That workspace URL is already in use. Contact support to finish setup.", 409);
      return jsonError("Workspace setup could not be completed. Please try again.", 500);
    }
    const tenant = Array.isArray(data) ? data[0] : data;
    if (!tenant?.tenant_id) return jsonError("Signup details were not found or have expired.", 404);
    return json({ ok: true, tenant: { id: tenant.tenant_id, name: tenant.tenant_name, slug: tenant.tenant_slug } });
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) return jsonError("Request body exceeds the 16 KiB limit.", 413);
    if (error instanceof Error && /request body (is required|must contain valid json)/i.test(error.message)) {
      return jsonError(error.message, 400);
    }
    console.error("Signup verification failed:", error instanceof Error ? error.message : "unknown error");
    return jsonError("Signup verification could not be completed. Try again shortly.", 500);
  }
});
