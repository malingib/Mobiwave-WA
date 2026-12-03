import { checkTenantFeature, checkSendAccess, requireUser, requireTenantRole, internalTokenMatches, serviceRoleClient } from "../_shared/auth.ts";
import { decryptToken } from "../_shared/meta.ts";
import { verifyMediaUploadToken } from "../_shared/media-upload-token.ts";
import { emitWebhook } from "../_shared/customer-webhooks.ts";
import { mostAdvancedMetaStatus } from "../_shared/meta-status.ts";
import { corsHeaders, json, errorMessage, readRequestJson } from "../_shared/cors.ts";

const GRAPH_VERSION = Deno.env.get("META_GRAPH_VERSION") || "v23.0";
async function sha256(value: string) {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
  try {
    const internal = internalTokenMatches(request);
    const actor = internal ? null : await requireUser(request);
    const admin = actor?.admin ?? serviceRoleClient();
    const body = await readRequestJson(request);
    const tenantId = String(body.tenant_id ?? ""), to = String(body.to ?? "");
    const idempotencyKey = String(request.headers.get("idempotency-key") ?? body.idempotency_key ?? "");
    const type = ["template", "otp", "text", "image", "document", "audio", "video"].includes(String(body.type)) ? String(body.type) : "invalid";
    if (type === "invalid") return json({ error: "Unsupported message type." }, 422);
    if (!tenantId || !/^\+[1-9][0-9]{7,14}$/.test(to)) return json({ error: "A tenant_id and E.164 recipient phone number are required." }, 400);
    if (!/^[A-Za-z0-9._:-]{8,200}$/.test(idempotencyKey)) return json({ error: "Provide a stable Idempotency-Key (8–200 letters, numbers, or . _ : -) and reuse it only for this send operation." }, 400);
    if (actor) await requireTenantRole(admin, tenantId, actor.userId, ["owner", "admin", "agent"]);
    const feature = await checkTenantFeature(admin, tenantId, "inbox");
    if (feature.error) return json({ error: feature.error }, 503);
    if (!feature.allowed) return json({ error: "Inbox messaging is not included in this workspace plan." }, 403);
    const sendAccess = await checkSendAccess(admin, tenantId);
    if (!sendAccess.allowed) return json({ error: sendAccess.error }, sendAccess.httpStatus);
    const { data: tenantRateAllowed, error: tenantRateError } = await admin.rpc("claim_tenant_message_rate_limit", {
      p_tenant_id: tenantId,
      p_limit: 60,
    });
    if (tenantRateError) {
      console.error("Could not verify tenant message rate limit:", tenantRateError.code);
      return json({ error: "Message request limits could not be verified. No message was submitted." }, 503);
    }
    if (tenantRateAllowed !== true) {
      return json({ error: "This workspace has exceeded its limit of 60 message requests per minute." }, 429);
    }
    const { data: integration, error: integrationError } = await admin.from("meta_integrations").select("*").eq("tenant_id", tenantId).eq("enabled", true).maybeSingle();
    if (integrationError || !integration?.encrypted_access_token || !integration.phone_number_id) return json({ error: "Official Meta Cloud API is not configured and enabled for this workspace." }, 409);
    const { data: contact } = await admin.from("contacts").select("id,consent_status").eq("tenant_id", tenantId).eq("phone_e164", to).maybeSingle();
    if (!contact) return json({ error: "Recipient must exist in this workspace's contacts." }, 404);
    if (contact.consent_status === "opted_out") return json({ error: "This contact opted out and is suppressed." }, 403);

    let payload: any;
    let conversationId: string | null = null;
    if (type === "template" || type === "otp") {
      if (contact.consent_status !== "opted_in") return json({ error: "Template messages require recorded opt-in consent." }, 403);
      const name = String(body.template_name ?? "");
      const language = String(body.language_code ?? "en");
      if (!/^[a-z0-9_]{1,512}$/.test(name) || !/^[a-zA-Z_]{2,10}(-[a-zA-Z0-9]{2,10})?$/.test(language)) return json({ error: "Invalid template name or language code." }, 400);
      const { data: template } = await admin.from("wa_templates").select("meta_status,components,category").eq("tenant_id", tenantId).eq("meta_template_name", name).eq("language_code", language).maybeSingle();
      if (!template || template.meta_status !== "approved") return json({ error: "Only Meta-approved templates can be sent outside the customer-service window." }, 403);
      let components = Array.isArray(body.components) ? body.components : [];
      if (type === "otp") {
        if (String(template.category ?? "").toLowerCase() !== "authentication") return json({ error: "OTP messages require a Meta-approved AUTHENTICATION template." }, 403);
        const code = String(body.otp_code ?? "");
        if (!/^[A-Za-z0-9]{1,15}$/.test(code)) return json({ error: "A 1–15 character OTP code is required." }, 400);
        components = [
          { type: "body", parameters: [{ type: "text", text: code }] },
          { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: code }] },
        ];
      }
      payload = { messaging_product: "whatsapp", to: to.replace("+", ""), type: "template", template: { name, language: { code: language }, components } };
      const { data: existingConversation, error: conversationLookupError } = await admin.from("conversations").select("id").eq("tenant_id", tenantId).eq("contact_id", contact.id).maybeSingle();
      if (conversationLookupError) throw conversationLookupError;
      conversationId = existingConversation?.id ?? null;
    } else {
      const { data: conversation, error: conversationLookupError } = await admin.from("conversations").select("id").eq("tenant_id", tenantId).eq("contact_id", contact.id).maybeSingle();
      if (conversationLookupError) throw conversationLookupError;
      if (!conversation) return json({ error: "An active conversation is required for free-form messages." }, 409);
      conversationId = conversation.id;
      const { data: inbound } = await admin.from("messages").select("created_at").eq("tenant_id", tenantId).eq("conversation_id", conversation.id).eq("direction", "inbound").order("created_at", { ascending: false }).limit(1).maybeSingle();
      if (!inbound || Date.now() - new Date(inbound.created_at).getTime() > 24 * 60 * 60 * 1000) return json({ error: "Free-form messages are only allowed within the 24-hour customer-service window. Use an approved template instead." }, 403);
      if (type === "text") {
        const text = String(body.text ?? "").trim();
        if (!text || text.length > 4000) return json({ error: "Text must contain 1–4,000 characters." }, 400);
        payload = { messaging_product: "whatsapp", to: to.replace("+", ""), type: "text", text: { preview_url: false, body: text } };
      } else {
        const media = body[type] && typeof body[type] === "object" ? body[type] : {};
        const mediaId = String(media.id ?? "");
        const mediaLink = String(media.link ?? "");
        const mediaPayload: Record<string, unknown> = {};
        if (mediaId) {
          if (!/^\d{5,80}$/.test(mediaId)) return json({ error: "A valid Meta media ID is required." }, 400);
          const mediaToken = String(media.token ?? "");
          const mediaAuthorized = await verifyMediaUploadToken(mediaToken, {
            tenant_id: tenantId, media_id: mediaId, message_type: type as "image" | "video" | "audio" | "document",
          });
          if (!mediaAuthorized) return json({ error: "This uploaded attachment is invalid, expired, or belongs to another workspace. Upload it again." }, 403);
          mediaPayload.id = mediaId;
        } else {
          let mediaUrl: URL;
          try { mediaUrl = new URL(mediaLink); } catch { return json({ error: "A valid public HTTPS media link or uploaded Meta media ID is required." }, 400); }
          if (mediaUrl.protocol !== "https:" || mediaUrl.username || mediaUrl.password) return json({ error: "Media links must use public HTTPS URLs." }, 400);
          mediaPayload.link = mediaLink;
        }
        if (type === "image" || type === "video" || type === "document") {
          if (media.caption) mediaPayload.caption = String(media.caption).slice(0, 1024);
        }
                if (type === "document" && media.filename) mediaPayload.filename = String(media.filename).replaceAll(String.fromCharCode(13), "_").replaceAll(String.fromCharCode(10), "_").replaceAll("/", "_").replaceAll(String.fromCharCode(92), "_").slice(0, 180);
        payload = { messaging_product: "whatsapp", to: to.replace("+", ""), type, [type]: mediaPayload };
      }
    }

    const requestHash = await sha256(JSON.stringify({ tenantId, contactId: contact.id, type, payload }));
    const { data: prior, error: priorError } = await admin.from("outbound_send_attempts").select("request_hash,status,meta_message_id,error_code,error_detail").eq("tenant_id", tenantId).eq("idempotency_key", idempotencyKey).maybeSingle();
    if (priorError) throw priorError;
    if (prior) {
      if (prior.request_hash !== requestHash) return json({ error: "This idempotency key was already used for a different request." }, 409);
      if (prior.status === "accepted") return json({ ok: true, message_id: prior.meta_message_id, status: "accepted", idempotent_replay: true });
      if (prior.status === "rejected") {
        const limited = prior.error_code === "monthly_limit_reached";
        const expired = prior.error_code === "prepared_attempt_expired";
        if (prior.error_code === "usage_check_unavailable") return json({ error: "The original attempt was never submitted because usage limits could not be verified. Use a new idempotency key.", error_code: prior.error_code, idempotent_replay: true }, 409);
        return json({ error: prior.error_detail || (limited ? "Monthly message limit reached." : "Meta rejected this message."), error_code: prior.error_code, idempotent_replay: true }, limited ? 429 : expired ? 409 : 502);
      }
      return json({ error: "A send attempt with this key is already in progress or has an unknown provider outcome. It was not resent to prevent duplicate delivery.", status: prior.status, idempotent_replay: true }, 409);
    }
    const { data: attempt, error: attemptError } = await admin.from("outbound_send_attempts").insert({
      tenant_id: tenantId, idempotency_key: idempotencyKey, request_hash: requestHash,
      contact_id: contact.id, conversation_id: conversationId, message_type: type,
      request_payload: type === "otp" ? { ...payload, template: { ...payload.template, components: payload.template.components.map((component: any) => ({ ...component, parameters: Array.isArray(component.parameters) ? component.parameters.map((parameter: any) => ({ ...parameter, text: "[REDACTED]" })) : component.parameters })) } } : payload, status: "prepared",
    }).select("id").single();
    if (attemptError) {
      if (attemptError.code === "23505") return json({ error: "A request with this idempotency key is being processed. Retry the same key to retrieve its outcome; it will not be sent twice." }, 409);
      throw attemptError;
    }
    const monthStart = new Date(); monthStart.setUTCDate(1); monthStart.setUTCHours(0, 0, 0, 0);
    const { data: quotaAllowed, error: quotaError } = await admin.rpc("claim_monthly_message_quota", {
      p_tenant_id: tenantId, p_attempt_id: attempt.id, p_month_start: monthStart.toISOString().slice(0, 10),
    });
    if (quotaError) {
      // No provider request was made, so release the key instead of replaying a
      // permanent rejection for a transient quota-lookup failure.
      const { error: releaseError } = await admin.from("outbound_send_attempts").delete().eq("id", attempt.id).eq("tenant_id", tenantId);
      console.error("Atomic monthly quota check failed", quotaError.message, releaseError?.code ?? "released");
      return json({
        error: releaseError
          ? "Usage limits could not be verified and the send attempt could not be released. No message was submitted; use a new idempotency key."
          : "Usage limits could not be verified. No message was submitted; retry with the same idempotency key.",
        status: "not_submitted",
      }, 503);
    }
    if (quotaAllowed !== true) {
      await admin.from("outbound_send_attempts").update({
        status: "rejected", error_code: "monthly_limit_reached",
        error_detail: "Workspace monthly message limit reached before provider submission.",
        updated_at: new Date().toISOString(),
      }).eq("id", attempt.id).eq("tenant_id", tenantId);
      return json({ error: "This workspace has reached its configured monthly message limit.", error_code: "monthly_limit_reached", status: "rejected" }, 429);
    }
    const { data: submittingAttempt, error: markError } = await admin.from("outbound_send_attempts").update({ status: "submitting", attempts: 1, updated_at: new Date().toISOString() }).eq("id", attempt.id).eq("tenant_id", tenantId).eq("status", "prepared").select("id").maybeSingle();
    if (markError) throw markError;
    if (!submittingAttempt) return json({ error: "This send attempt expired before provider submission. Use a new idempotency key for a new attempt.", status: "rejected" }, 409);

    let response: Response;
    let result: any;
    try {
      const token = await decryptToken(integration.encrypted_access_token);
      response = await fetch("https://graph.facebook.com/" + GRAPH_VERSION + "/" + integration.phone_number_id + "/messages", {
        method: "POST", headers: { "Authorization": "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify(payload), signal: AbortSignal.timeout(15000),
      });
      result = await response.json();
    } catch (error) {
      await admin.from("outbound_send_attempts").update({ status: "outcome_unknown", error_code: "provider_transport_unknown", error_detail: "The provider request may have reached Meta; reconcile before any manual retry.", updated_at: new Date().toISOString() }).eq("id", attempt.id);
      await admin.from("workspace_notifications").insert({ tenant_id: tenantId, recipient_user_id: actor?.userId ?? null, category: "send_error", severity: "critical", title: "WhatsApp send outcome unknown", body: "Meta may have accepted this message, but MobiWave could not confirm the response. Do not resend. Reconcile the provider message status first.", entity_type: "outbound_send_attempt", entity_id: attempt.id, dedupe_key: "send-outcome-unknown:" + attempt.id, metadata: { error_code: "provider_transport_unknown", idempotency_key: idempotencyKey, occurred_at: new Date().toISOString() } });
      return json({ error: "Meta's outcome could not be confirmed. This request was recorded and will not be automatically resent; reconcile the outcome before retrying.", status: "outcome_unknown" }, 502);
    }
    if (!response.ok || !result.messages?.[0]?.id) {
      const detail = String(result.error?.message ?? "Meta rejected the message. Check the integration and template status.").slice(0, 500);
      const { error: rejectError } = await admin.from("outbound_send_attempts").update({ status: "rejected", error_code: String(result.error?.code ?? response.status), error_detail: detail, updated_at: new Date().toISOString() }).eq("id", attempt.id);
      if (rejectError) throw rejectError;
      await admin.from("workspace_notifications").insert({ tenant_id: tenantId, recipient_user_id: actor?.userId ?? null, category: "send_error", severity: "error", title: "WhatsApp message rejected by Meta", body: detail, entity_type: "outbound_send_attempt", entity_id: attempt.id, dedupe_key: "send-rejected:" + attempt.id, metadata: { error_code: String(result.error?.code ?? response.status), http_status: response.status, occurred_at: new Date().toISOString() } });
      console.error("Meta send rejected", response.status, JSON.stringify(result).slice(0, 1000));
      return json({ error: "Meta rejected the message. Check the integration and template status." }, 502);
    }

    const metaMessageId = String(result.messages[0].id);
    const persistenceWarnings: string[] = [];
    const acceptedEventKey = await sha256(JSON.stringify({ tenantId, metaMessageId, status: "accepted" }));
    const { error: acceptedHistoryError } = await admin.from("message_status_events").upsert({
      tenant_id: tenantId, meta_message_id: metaMessageId, status: "accepted", provider_timestamp: new Date().toISOString(),
      event_key: acceptedEventKey, payload: { source: "meta-send" },
    }, { onConflict: "event_key", ignoreDuplicates: true });
    if (acceptedHistoryError) persistenceWarnings.push("status_history");
    const { data: providerStatuses, error: providerStatusError } = await admin.from("message_status_events").select("status").eq("tenant_id", tenantId).eq("meta_message_id", metaMessageId).limit(20);
    if (providerStatusError) persistenceWarnings.push("status_reconciliation");
    const initialStatus = mostAdvancedMetaStatus(providerStatuses ?? [])?.status ?? "accepted";
    let messageId: string | null = null;
    if (conversationId) {
      const { data: savedMessage, error: messageError } = await admin.from("messages").insert({
        tenant_id: tenantId, conversation_id: conversationId, direction: "outbound",
        actor_type: "agent", message_type: type, body: type === "text" ? payload.text.body : type === "template" ? "[Template: " + payload.template.name + "]" : (payload[type]?.caption ?? "[" + type + " message]"),
        status: initialStatus, meta_message_id: metaMessageId, metadata: {
          meta_status: initialStatus, outbound_attempt_id: attempt.id,
          ...(type !== "text" && type !== "template" ? {
            media_id: payload[type]?.id ?? null,
            filename: type === "document" ? payload[type]?.filename ?? null : null,
          } : {}),
        },
      }).select("id").single();
      if (messageError) {
        console.error("Meta accepted message but history persistence failed", attempt.id, messageError.code);
        persistenceWarnings.push("message_history");
      } else {
        messageId = savedMessage.id;
      }
    }
    const { error: acceptedError } = await admin.from("outbound_send_attempts").update({
      status: "accepted", meta_message_id: metaMessageId, message_id: messageId,
      accepted_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    }).eq("id", attempt.id).eq("tenant_id", tenantId);
    if (acceptedError) {
      console.error("Meta accepted send but attempt finalization failed", attempt.id, acceptedError.message);
      await admin.from("workspace_notifications").insert({ tenant_id: tenantId, recipient_user_id: actor?.userId ?? null, category: "send_error", severity: "critical", title: "Meta accepted message; reconciliation required", body: "Meta accepted this message, but MobiWave could not finalize its send record. Do not resend. Reconcile the recorded provider message ID.", entity_type: "outbound_send_attempt", entity_id: attempt.id, dedupe_key: "attempt-finalization-failed:" + attempt.id, metadata: { error_code: "attempt_finalization_failed", meta_message_id: metaMessageId, occurred_at: new Date().toISOString() } });
      return json({ error: "Meta accepted the message; the durable attempt needs reconciliation. Do not resend this request key.", message_id: metaMessageId, status: "outcome_unknown" }, 500);
    }
    const { error: usageError } = await admin.from("usage_events").insert({ tenant_id: tenantId, event_type: "message_submitted", quantity: 1, reference_id: metaMessageId, metadata: { channel: "agent", outbound_attempt_id: attempt.id } });
    if (usageError) persistenceWarnings.push("usage_event");
    if (persistenceWarnings.length) {
      console.error("Accepted Meta send has persistence warnings", attempt.id, persistenceWarnings.join(","));
      const { error: warningError } = await admin.from("workspace_notifications").insert({
        tenant_id: tenantId, recipient_user_id: actor?.userId ?? null, category: "send_error", severity: "error",
        title: "Accepted message needs a persistence check",
        body: "Meta accepted this message, but MobiWave could not confirm every history or usage write. The message was not resent; review its Meta message ID and usage record.",
        entity_type: "outbound_send_attempt", entity_id: attempt.id,
        dedupe_key: "send-persistence-warning:" + attempt.id,
        metadata: { error_code: "send_persistence_warning", meta_message_id: metaMessageId, warnings: persistenceWarnings },
      });
      if (warningError) console.error("Could not save send persistence warning", warningError.code);
    }
    await emitWebhook(admin, tenantId, "message.outbound", { message_id: metaMessageId, to, type, status: "accepted" });
    return json({ ok: true, message_id: metaMessageId, status: "accepted", persistence_warning: persistenceWarnings.length > 0 });
  } catch (error) {
    const message = errorMessage(error);
    return json({ error: message }, /sign in|session is invalid/i.test(message) ? 401 : /permission/i.test(message) ? 403 : 400);
  }
});
