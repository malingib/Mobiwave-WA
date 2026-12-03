import { requireUser, requireTenantRole } from "../_shared/auth.ts";
import { decryptToken } from "../_shared/meta.ts";
import { corsHeaders, json, errorMessage, readRequestJson } from "../_shared/cors.ts";

const GRAPH_VERSION = Deno.env.get("META_GRAPH_VERSION") || "v23.0";

type GraphResult = Record<string, unknown>;

async function graphGet(url: string, token: string): Promise<{ ok: boolean; status: number; body: GraphResult }> {
  const response = await fetch(url, {
    headers: { Authorization: "Bearer " + token },
    signal: AbortSignal.timeout(12000),
  });
  let body: GraphResult = {};
  try {
    const parsed = await response.json();
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as GraphResult;
  } catch {
    body = {};
  }
  return { ok: response.ok, status: response.status, body };
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
  try {
    const auth = await requireUser(request);
    const body = await readRequestJson(request);
    const tenantId = String(body.tenant_id ?? "");
    if (!tenantId) return json({ error: "tenant_id is required." }, 400);
    await requireTenantRole(auth.admin, tenantId, auth.userId, ["owner", "admin"]);

    const { data: integration, error } = await auth.admin.from("meta_integrations")
      .select("waba_id,encrypted_access_token,enabled,verified")
      .eq("tenant_id", tenantId)
      .maybeSingle();
    if (error) throw error;
    if (!integration?.waba_id || !integration.encrypted_access_token || !integration.enabled || !integration.verified) {
      return json({ error: "Connect and verify the official Meta Cloud API before checking Meta billing." }, 409);
    }

    const token = await decryptToken(integration.encrypted_access_token);
    // Keep the core lookup compatible with Graph versions that predate the
    // optional Marketing Messages Lite account-status fields.
    const accountFields = ["id", "name", "currency", "primary_funding_id"].join(",");
    const accountUrl = "https://graph.facebook.com/" + GRAPH_VERSION + "/" +
      encodeURIComponent(integration.waba_id) + "?fields=" + encodeURIComponent(accountFields);
    const accountResult = await graphGet(accountUrl, token);
    if (!accountResult.ok || !accountResult.body.id) {
      const graphError = accountResult.body.error as Record<string, unknown> | undefined;
      const code = Number(graphError?.code ?? 0);
      console.error("Meta billing account lookup failed.", { status: accountResult.status, code });
      return json({
        error: code === 100 || code === 10 || accountResult.status === 403
          ? "Meta did not authorize access to billing configuration for this WhatsApp account. Check the app's WhatsApp Business Management permission and account access."
          : "Meta billing information could not be retrieved right now. Retry shortly.",
        code: "meta_billing_account_unavailable",
      }, accountResult.status === 403 ? 403 : 502);
    }

    const accountId = encodeURIComponent(integration.waba_id);
    const paymentUrl = "https://graph.facebook.com/" + GRAPH_VERSION + "/" + accountId + "/payment_configurations";
    const optionalStatusUrl = "https://graph.facebook.com/" + GRAPH_VERSION + "/" + accountId +
      "?fields=marketing_messages_lite_api_status,marketing_messages_onboarding_status";
    const [paymentResult, optionalStatusResult] = await Promise.all([
      graphGet(paymentUrl, token),
      graphGet(optionalStatusUrl, token),
    ]);
    const configurations = Array.isArray(paymentResult.body.data) ? paymentResult.body.data : null;
    const account = accountResult.body;
    const fundingReference = account.primary_funding_id;
    const liteStatus = typeof optionalStatusResult.body.marketing_messages_lite_api_status === "string"
      ? optionalStatusResult.body.marketing_messages_lite_api_status : null;
    const onboardingStatus = typeof optionalStatusResult.body.marketing_messages_onboarding_status === "string"
      ? optionalStatusResult.body.marketing_messages_onboarding_status : null;

    return json({
      ok: true,
      checked_at: new Date().toISOString(),
      account: {
        id: String(account.id),
        name: typeof account.name === "string" ? account.name : null,
        currency: typeof account.currency === "string" ? account.currency : null,
        primary_funding_reference_present: fundingReference !== null && fundingReference !== undefined && String(fundingReference).length > 0,
        payment_configurations_status: paymentResult.ok ? "available" : "unavailable",
        payment_configurations_count: configurations ? configurations.length : null,
        marketing_messages_lite_api_status: liteStatus,
        marketing_messages_onboarding_status: onboardingStatus,
      },
      balance: {
        available: false,
        status: "not_exposed_by_graph_api",
        message: "Meta's public Graph API did not provide an available credit balance or settled amount for this account.",
      },
      billing_model: {
        value: null,
        status: "not_reported",
        message: "The account's prepaid, automatic-charge, or invoiced billing model is not reliably exposed by this response.",
      },
      notice: "A funding reference or payment configuration does not prove that funds are available, a payment succeeded, or an invoice is settled.",
    });
  } catch (error) {
    const message = errorMessage(error);
    const status = /sign in|session is invalid/i.test(message) ? 401 : /permission/i.test(message) ? 403 : 400;
    return json({ error: message }, status);
  }
});
