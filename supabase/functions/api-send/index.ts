import { createClient } from "https://esm.sh/@supabase/supabase-js@2.57.0";
import { checkTenantFeature, checkSendAccess } from "../_shared/auth.ts";
import { decryptToken } from "../_shared/meta.ts";
import { emitWebhook } from "../_shared/customer-webhooks.ts";
import { mostAdvancedMetaStatus } from "../_shared/meta-status.ts";
import { corsHeaders, json, readRequestText } from "../_shared/cors.ts";
import { hashRequest, validIdempotencyKey, resolveExistingAttempt } from "../_shared/outbound-idempotency.ts";

const GRAPH_VERSION = Deno.env.get("META_GRAPH_VERSION") || "v23.0";

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);

  try {
    const suppliedKey = request.headers.get("x-api-key") ?? request.headers.get("Authorization")?.replace(/^Bearer\s+/i, "") ?? "";
    if (!suppliedKey.startsWith("mw_live_") || suppliedKey.length < 40) return json({ error: "A valid MobiWave API key is required." }, 401);

    const idempotencyKey = request.headers.get("idempotency-key")?.trim() ?? "";
    if (idempotencyKey.length < 8 || idempotencyKey.length > 200 || /[\r\n]/.test(idempotencyKey)) {
      return json({ error: "Provide an Idempotency-Key header between 8 and 200 characters." }, 400);
    }

    const url = Deno.env.get("SUPABASE_URL")!;
    const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const admin = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data: apiKey } = await admin.from("tenant_api_keys").select("id,tenant_id,scopes,expires_at,revoked_at").eq("secret_hash", await hashRequest(suppliedKey)).maybeSingle();
    if (!apiKey || apiKey.revoked_at || (apiKey.expires_at && new Date(apiKey.expires_at).getTime() < Date.now()) || !apiKey.scopes?.includes("messages:send")) {
      return json({ error: "API key is invalid, expired, revoked or lacks permission." }, 401);
    }
    const { data: rateAllowed, error: rateError } = await admin.rpc("claim_tenant_api_rate_limit", { p_api_key_id: apiKey.id, p_limit: 120 });
    if (rateError) return json({ error: "Request limits could not be verified." }, 503);
    if (rateAllowed !== true) return json({ error: "This API key has exceeded 120 requests per minute." }, 429);

    const tenantId = apiKey.tenant_id;
    const feature = await checkTenantFeature(admin, tenantId, "api");
    if (feature.error) {
      console.error("Could not verify API plan access.");
      return json({ error: "Plan access could not be verified. No message was submitted." }, 503);
    }
    if (!feature.allowed) {
      return json({ error: "Developer API sending is not included in this workspace plan." }, 403);
    }
    const sendAccess = await checkSendAccess(admin, tenantId);
    if (!sendAccess.allowed) return json({ error: sendAccess.error }, sendAccess.httpStatus);
    const rawBody = await readRequestText(request, 131_072);
    if (rawBody === null) return json({ error: "Request body exceeds the 128 KiB limit." }, 413);
    const body = JSON.parse(rawBody);
    const to = String(body.to ?? "");
    const templateName = String(body.template_name ?? "");
    const language = String(body.language_code ?? "en");
    const components = Array.isArray(body.components) ? body.components : [];

    if (!/^\+[1-9][0-9]{7,14}$/.test(to) || !/^[a-z0-9_]{1,512}$/.test(templateName)) {
      return json({ error: "Use an E.164 recipient and an approved template name." }, 400);
    }

    const requestPayload = { to, template_name: templateName, language_code: language, components };
    const requestHash = await hashRequest(JSON.stringify(requestPayload));

    // Resolve completed/in-flight retries before checking mutable contact consent,
    // template approval, or integration state. A retry must not submit a second send.
    const { data: priorAttempt, error: priorAttemptError } = await admin.from("outbound_send_attempts")
      .select("id,status,request_hash,meta_message_id,error_code")
      .eq("tenant_id", tenantId).eq("idempotency_key", idempotencyKey).maybeSingle();
    if (priorAttemptError) {
      console.error("Could not read prior outbound idempotency state:", priorAttemptError.code);
      return json({ error: "The original request state could not be verified. Do not retry with a new key." }, 503);
    }
    const priorResponse = resolveExistingAttempt(priorAttempt, requestHash);
    if (priorResponse) return priorResponse;

    const { data: contact } = await admin.from("contacts").select("id,consent_status")
      .eq("tenant_id", tenantId).eq("phone_e164", to).maybeSingle();
    if (!contact || contact.consent_status !== "opted_in") {
      return json({ error: "Recipient must exist in contacts with recorded opt-in consent." }, 403);
    }

    const { data: template } = await admin.from("wa_templates").select("meta_status,components,language_code")
      .eq("tenant_id", tenantId).eq("meta_template_name", templateName).eq("language_code", language).maybeSingle();
    if (!template || template.meta_status !== "approved") {
      return json({ error: "Only approved Meta templates can be sent through the public API." }, 403);
    }

    const { data: integration } = await admin.from("meta_integrations").select("phone_number_id,encrypted_access_token")
      .eq("tenant_id", tenantId).eq("enabled", true).maybeSingle();
    if (!integration?.phone_number_id || !integration.encrypted_access_token) {
      return json({ error: "Official Meta Cloud API is not connected." }, 409);
    }

    // The unique (tenant_id, idempotency_key) index is the atomic claim:
    // only the request that inserts this row may contact Meta.
    const { data: claimed, error: claimError } = await admin.from("outbound_send_attempts").insert({
      tenant_id: tenantId,
      idempotency_key: idempotencyKey,
      request_hash: requestHash,
      contact_id: contact.id,
      message_type: "template",
      request_payload: requestPayload,
      status: "submitting",
      attempts: 1,
    }).select("id,status,request_hash,meta_message_id").single();

    if (claimError || !claimed) {
      if (claimError?.code !== "23505") {
        console.error("Could not claim outbound idempotency key:", claimError?.code ?? "unknown");
        return json({ error: "The send request could not be safely claimed. No message was submitted." }, 503);
      }

      const { data: existing, error: existingError } = await admin.from("outbound_send_attempts")
        .select("id,status,request_hash,meta_message_id,error_code")
        .eq("tenant_id", tenantId).eq("idempotency_key", idempotencyKey).maybeSingle();

      if (existingError || !existing) return json({ error: "The original request state could not be verified. Do not retry with a new key." }, 503);
      return resolveExistingAttempt(existing, requestHash) ?? json({ error: "The original request state could not be verified." }, 503);
    }

    const monthStart = new Date();
    monthStart.setUTCDate(1);
    monthStart.setUTCHours(0, 0, 0, 0);
    const { data: quotaAllowed, error: quotaError } = await admin.rpc("claim_monthly_message_quota", {
      p_tenant_id: tenantId, p_attempt_id: claimed.id, p_month_start: monthStart.toISOString().slice(0, 10),
    });
    if (quotaError) {
      // Nothing reached Meta, so the claimed key must stay usable. Keeping the
      // attempt as "rejected" would make the documented same-key retry replay a
      // 502 even though no message was ever submitted.
      const { error: releaseError } = await admin.from("outbound_send_attempts").delete().eq("id", claimed.id).eq("tenant_id", tenantId);
      console.error("Atomic monthly quota check failed:", quotaError.code, releaseError?.code ?? "released");
      return json({
        error: releaseError
          ? "Usage limits could not be verified and the send attempt could not be released. No message was submitted; use a new idempotency key."
          : "Usage limits could not be verified. No message was submitted; retry with the same idempotency key.",
        status: "not_submitted",
      }, 503);
    }
    if (quotaAllowed !== true) {
      await admin.from("outbound_send_attempts").update({
        status: "rejected",
        error_code: "monthly_limit_reached",
        error_detail: "Workspace monthly message limit reached before provider submission.",
        updated_at: new Date().toISOString(),
      }).eq("id", claimed.id).eq("tenant_id", tenantId).eq("status", "submitting");
      return json({ error: "This workspace has reached its configured monthly message limit." }, 429);
    }

    let response: Response;
    let result: Record<string, unknown>;
    try {
      response = await fetch("https://graph.facebook.com/" + GRAPH_VERSION + "/" + integration.phone_number_id + "/messages", {
        method: "POST",
        headers: {
          "Authorization": "Bearer " + await decryptToken(integration.encrypted_access_token),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          to: to.slice(1),
          type: "template",
          template: { name: templateName, language: { code: language }, components },
        }),
        signal: AbortSignal.timeout(15000),
      });
      result = await response.json() as Record<string, unknown>;
    } catch (error) {
      const detail = error instanceof Error ? error.name : "provider_transport_error";
      await admin.from("outbound_send_attempts").update({
        status: "outcome_unknown",
        error_code: "provider_outcome_unknown",
        error_detail: detail,
        updated_at: new Date().toISOString(),
      }).eq("id", claimed.id).eq("status", "submitting");
      return json({
        error: "The provider outcome is unknown. Reconcile this request before attempting another send.",
        status: "outcome_unknown",
        idempotency_key: idempotencyKey,
      }, 504);
    }

    const messages = Array.isArray(result.messages) ? result.messages as Record<string, unknown>[] : [];
    const metaMessageId = typeof messages[0]?.id === "string" ? messages[0].id as string : null;

    if (!response.ok) {
      const providerError = result.error && typeof result.error === "object" ? result.error as Record<string, unknown> : {};
      const providerStatusUnknown = response.status >= 500;
      await admin.from("outbound_send_attempts").update({
        status: providerStatusUnknown ? "outcome_unknown" : "rejected",
        error_code: String(providerError.code ?? response.status),
        error_detail: providerStatusUnknown
          ? "Meta returned a server error; provider acceptance cannot be ruled out."
          : "Meta rejected the outbound request.",
        updated_at: new Date().toISOString(),
      }).eq("id", claimed.id).eq("status", "submitting");

      await admin.from("usage_events").insert({
        tenant_id: tenantId,
        event_type: "api_request",
        quantity: 1,
        reference_id: apiKey.id,
        metadata: { outcome: providerStatusUnknown ? "provider_outcome_unknown" : "meta_rejected" },
      });
      return providerStatusUnknown
        ? json({ error: "Meta returned a server error. Reconcile the provider outcome before attempting another send.", status: "outcome_unknown" }, 502)
        : json({ error: "Meta rejected the message. Verify the template and WhatsApp account.", status: "rejected" }, 502);
    }

    if (!metaMessageId) {
      await admin.from("outbound_send_attempts").update({
        status: "outcome_unknown",
        error_code: "missing_provider_message_id",
        error_detail: "Meta returned success without a message identifier.",
        updated_at: new Date().toISOString(),
      }).eq("id", claimed.id).eq("status", "submitting");
      return json({ error: "Meta's response could not be correlated. Reconciliation is required.", status: "outcome_unknown" }, 502);
    }

    const acceptedAt = new Date().toISOString();
    const { error: finalizeAttemptError } = await admin.from("outbound_send_attempts").update({
      status: "accepted",
      meta_message_id: metaMessageId,
      accepted_at: acceptedAt,
      updated_at: acceptedAt,
      error_code: null,
      error_detail: null,
    }).eq("id", claimed.id).eq("status", "submitting");
    if (finalizeAttemptError) {
      const { data: recordedAttempt, error: attemptReadError } = await admin.from("outbound_send_attempts")
        .select("status,meta_message_id")
        .eq("id", claimed.id)
        .maybeSingle();
      if (attemptReadError || recordedAttempt?.status !== "accepted" || recordedAttempt.meta_message_id !== metaMessageId) {
        await admin.from("outbound_send_attempts").update({
          status: "outcome_unknown",
          meta_message_id: metaMessageId,
          error_code: "attempt_finalization_failed",
          error_detail: "Meta accepted the message, but the durable attempt could not be finalized. Reconcile before any retry.",
          updated_at: new Date().toISOString(),
        }).eq("id", claimed.id).eq("status", "submitting");
        console.error("Meta accepted API send but attempt finalization failed:", finalizeAttemptError.code);
        return json({ error: "Meta accepted the message, but its send record needs reconciliation. Do not resend this request key.", status: "outcome_unknown", message_id: metaMessageId }, 500);
      }
    }

    const acceptedEventKey = await hashRequest(JSON.stringify({ tenantId, metaMessageId, status: "accepted" }));
    const { error: acceptedHistoryError } = await admin.from("message_status_events").upsert({
      tenant_id: tenantId,
      meta_message_id: metaMessageId,
      status: "accepted",
      provider_timestamp: acceptedAt,
      event_key: acceptedEventKey,
      payload: { source: "api-send" },
    }, { onConflict: "event_key", ignoreDuplicates: true });
    if (acceptedHistoryError) console.error("Could not append Meta acceptance history:", acceptedHistoryError.code);
    const { data: providerStatuses, error: providerStatusError } = await admin.from("message_status_events")
      .select("status")
      .eq("tenant_id", tenantId)
      .eq("meta_message_id", metaMessageId)
      .limit(20);
    if (providerStatusError) console.error("Could not reconcile early provider status:", providerStatusError.code);
    const initialStatus = mostAdvancedMetaStatus(providerStatuses ?? [])?.status ?? "accepted";

    let conversationId: string | null = null;
    const { data: conversation, error: conversationError } = await admin.from("conversations")
      .upsert({
        tenant_id: tenantId,
        contact_id: contact.id,
        status: "open",
        last_message_at: acceptedAt,
        updated_at: acceptedAt,
      }, { onConflict: "tenant_id,contact_id" }).select("id").single();

    if (conversationError) {
      console.error("Meta accepted message but conversation persistence failed:", conversationError.code);
    } else {
      conversationId = conversation.id;
    }

    let messageId: string | null = null;
    if (conversationId) {
      const { data: message, error: messageError } = await admin.from("messages").insert({
        tenant_id: tenantId,
        conversation_id: conversationId,
        direction: "outbound",
        actor_type: "agent",
        message_type: "template",
        body: "[Template: " + templateName + "]",
        status: initialStatus,
        meta_message_id: metaMessageId,
        metadata: { meta_status: initialStatus, outbound_attempt_id: claimed.id },
      }).select("id").single();

      if (messageError) {
        console.error("Meta accepted message but message persistence failed:", messageError.code);
      } else {
        messageId = message.id;
      }
    }

    await admin.from("outbound_send_attempts").update({
      conversation_id: conversationId,
      message_id: messageId,
      updated_at: new Date().toISOString(),
    }).eq("id", claimed.id).eq("status", "accepted");

    const { error: usageEventError } = await admin.from("usage_events").insert([
      { tenant_id: tenantId, event_type: "message_submitted", quantity: 1, reference_id: metaMessageId, metadata: { channel: "api" } },
      { tenant_id: tenantId, event_type: "api_request", quantity: 1, reference_id: apiKey.id, metadata: { outcome: "sent_to_meta" } },
    ]);
    const persistenceWarning = !messageId || Boolean(usageEventError);
    if (persistenceWarning) {
      const warnings = [!messageId ? "message_history" : null, usageEventError ? "usage_event" : null].filter(Boolean);
      console.error("Accepted API send has persistence warnings:", claimed.id, warnings.join(","));
      const { error: warningError } = await admin.from("workspace_notifications").insert({
        tenant_id: tenantId, recipient_user_id: null, category: "send_error", severity: "error",
        title: "API-accepted message needs a persistence check",
        body: "Meta accepted a message, but MobiWave could not confirm every history or usage write. Review the provider message ID and usage record; do not resend.",
        entity_type: "outbound_send_attempt", entity_id: claimed.id,
        dedupe_key: "api-send-persistence-warning:" + claimed.id,
        metadata: { error_code: "send_persistence_warning", meta_message_id: metaMessageId, warnings },
      });
      if (warningError) console.error("Could not save API send persistence warning:", warningError.code);
    }
    await admin.from("tenant_api_keys").update({ last_used_at: acceptedAt }).eq("id", apiKey.id);
    await emitWebhook(admin, tenantId, "message.outbound", {
      message_id: metaMessageId,
      to,
      template_name: templateName,
      status: "sent_to_meta",
    });

    return json({
      ok: true,
      message_id: metaMessageId,
      status: "sent_to_meta",
      idempotent_replay: false,
      persistence_warning: persistenceWarning,
    });
  } catch (error) {
    console.error("Public API send error:", error instanceof Error ? error.message : "unknown");
    return json({ error: "Request could not be processed." }, 400);
  }
});
