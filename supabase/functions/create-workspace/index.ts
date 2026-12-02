import { createClient } from "https://esm.sh/@supabase/supabase-js@2.57.0";
import { corsHeaders, json, errorMessage, readRequestJson } from "../_shared/cors.ts";

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
  try {
    const authHeader = request.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) throw new Error("Sign in is required.");
    const url = Deno.env.get("SUPABASE_URL")!, anon = Deno.env.get("SUPABASE_ANON_KEY")!, service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const userClient = createClient(url, anon, { global: { headers: { Authorization: authHeader } }, auth: { persistSession: false, autoRefreshToken: false } });
    const { data: userData, error: userError } = await userClient.auth.getUser(authHeader.slice(7));
    if (userError || !userData.user) throw new Error("Session is invalid or expired.");
    const body = await readRequestJson(request);
    const name = String(body.name ?? "").trim();
    const slug = String(body.slug ?? "").trim().toLowerCase();
    if (name.length < 2 || name.length > 160 || !/^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/.test(slug)) return json({ error: "Workspace name must be 2–160 characters; slug must be 3–64 lowercase letters, numbers or hyphens." }, 400);
    const admin = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } });
    const userEmail = userData.user.email?.trim().toLowerCase();
    const [{ data: signupPolicy, error: policyError }, { data: pendingSignup, error: pendingError }] = await Promise.all([
      admin.from("signup_security_policy").select("enforced_at").eq("id", true).single(),
      userEmail
        ? admin.from("pending_signups").select("id,completed_tenant_id,expires_at").eq("email", userEmail).maybeSingle()
        : Promise.resolve({ data: null, error: null }),
    ]);
    if (policyError || pendingError || !signupPolicy?.enforced_at) {
      return json({ error: "Signup verification status could not be checked." }, 503);
    }
    const userCreatedAt = Date.parse(userData.user.created_at ?? "");
    const enforcementAt = Date.parse(signupPolicy.enforced_at);
    const accountCreatedAfterCutover = Number.isFinite(userCreatedAt) && Number.isFinite(enforcementAt) && userCreatedAt >= enforcementAt;
    const pendingIsActive = Boolean(pendingSignup && !pendingSignup.completed_tenant_id && Date.parse(pendingSignup.expires_at) > Date.now());
    if (pendingIsActive || (accountCreatedAfterCutover && !pendingSignup?.completed_tenant_id)) {
      return json({ error: "Complete the required email and phone verification before workspace provisioning." }, 403);
    }
    const { data: tenant, error: tenantError } = await admin.from("tenants").insert({ name, slug }).select("id,name,slug").single();
    if (tenantError) return json({ error: tenantError.code === "23505" ? "That workspace URL is already in use." : "Could not create workspace." }, 400);
    const rollbackWorkspace = async (reason: string) => {
      const { error: cleanupError } = await admin.from("tenants").delete().eq("id", tenant.id);
      if (cleanupError) throw new Error(reason + " The incomplete workspace could not be removed: " + cleanupError.message);
      throw new Error(reason);
    };
    const { error: memberError } = await admin.from("tenant_members").insert({ tenant_id: tenant.id, user_id: userData.user.id, role: "owner" });
    if (memberError) await rollbackWorkspace("Could not assign the workspace owner: " + memberError.message);
    const { error: settingsError } = await admin.from("tenant_settings").insert({ tenant_id: tenant.id, ai_enabled: false });
    if (settingsError) await rollbackWorkspace("Could not initialize workspace settings: " + settingsError.message);
    const { error: limitError } = await admin.from("tenant_usage_limits").insert({ tenant_id: tenant.id, monthly_message_limit: 0, monthly_ai_request_limit: 500 });
    if (limitError) await rollbackWorkspace("Could not initialize workspace usage limits: " + limitError.message);
    return json({ ok: true, tenant });
  } catch (error) {
    const message = errorMessage(error);
    return json({ error: message }, /sign in|session is invalid/i.test(message) ? 401 : 400);
  }
});
