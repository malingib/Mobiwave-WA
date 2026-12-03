import { createClient } from "https://esm.sh/@supabase/supabase-js@2.57.0";
import { decryptToken, verifyMetaSignature } from "../_shared/meta.ts";
import { emitWebhook } from "../_shared/customer-webhooks.ts";
import { corsHeaders, json, readRequestText } from "../_shared/cors.ts";

const GRAPH_VERSION = Deno.env.get("META_GRAPH_VERSION") || "v23.0";
const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
async function sha256(value: string) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
  return [...digest].map((b) => b.toString(16).padStart(2, "0")).join("");
}
const admin = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

async function hasValidClientSignature(rawBody: string, signature: string | null, body: any): Promise<boolean> {
  const phoneNumberIds = new Set<string>();
  const wabaIds = new Set<string>();
  for (const entry of body.entry ?? []) {
    const wabaId = String(entry.id ?? "");
    if (/^\d{5,30}$/.test(wabaId)) wabaIds.add(wabaId);
    for (const change of entry.changes ?? []) {
      const phoneNumberId = String(change.value?.metadata?.phone_number_id ?? "");
      if (/^\d{5,30}$/.test(phoneNumberId)) phoneNumberIds.add(phoneNumberId);
    }
  }

  const lookups = await Promise.all([
    phoneNumberIds.size
      ? admin.from("meta_integrations").select("encrypted_app_secret").in("phone_number_id", [...phoneNumberIds])
      : Promise.resolve({ data: [], error: null }),
    wabaIds.size
      ? admin.from("meta_integrations").select("encrypted_app_secret").in("waba_id", [...wabaIds])
      : Promise.resolve({ data: [], error: null }),
  ]);
  for (const result of lookups) if (result.error) throw result.error;

  const encryptedSecrets = new Set<string>();
  for (const result of lookups) for (const row of result.data ?? []) {
    if (row.encrypted_app_secret) encryptedSecrets.add(String(row.encrypted_app_secret));
  }
  const candidateSecrets: string[] = [];
  for (const encryptedSecret of encryptedSecrets) candidateSecrets.push(await decryptToken(encryptedSecret));
  // A platform-level secret keeps webhook delivery working for the platform's
  // own Meta app when a workspace has not saved a client app secret yet.
  const platformSecret = Deno.env.get("META_APP_SECRET")?.trim();
  if (platformSecret) candidateSecrets.push(platformSecret);
  for (const secret of candidateSecrets) {
    if (await verifyMetaSignature(rawBody, signature, secret)) return true;
  }
  console.error("Rejected Meta webhook signature.", {
    signature_provided: Boolean(signature),
    phone_number_ids: [...phoneNumberIds],
    waba_ids: [...wabaIds],
    stored_app_secrets: encryptedSecrets.size,
    platform_secret_configured: Boolean(platformSecret),
  });
  return false;
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method === "GET") {
    const url = new URL(request.url);
    const mode = url.searchParams.get("hub.mode");
    const token = url.searchParams.get("hub.verify_token");
    const challenge = url.searchParams.get("hub.challenge");
    const legacyExpected = Deno.env.get("META_WEBHOOK_VERIFY_TOKEN");
    const tokenHash = token ? await sha256(token) : "";
    const { data: matchingTenant } = tokenHash ? await admin.from("meta_integrations").select("tenant_id").eq("webhook_verify_token_hash", tokenHash).eq("enabled", true).limit(1).maybeSingle() : { data: null };
    const workspaceTokenMatches = Boolean(matchingTenant?.tenant_id && tokenHash);
    const legacyTokenMatches = Boolean(legacyExpected && token === legacyExpected);
    if (mode === "subscribe" && challenge && (workspaceTokenMatches || legacyTokenMatches)) {
      // A workspace token always identifies its tenant. A legacy platform token
      // can be attributed only when exactly one active integration exists;
      // never mark every tenant verified from a shared platform secret.
      let auditTenantId: string | null = matchingTenant?.tenant_id ?? null;
      let auditSource = "workspace_token";
      if (!auditTenantId && legacyTokenMatches) {
        const { data: activeIntegrations, error: lookupError } = await admin
          .from("meta_integrations")
          .select("tenant_id")
          .eq("enabled", true)
          .limit(2);
        if (lookupError) {
          console.error("Meta legacy webhook handshake could not resolve its active workspace.", lookupError.message);
          return new Response("Verification audit could not be saved", { status: 500 });
        }
        if (activeIntegrations?.length === 1) {
          auditTenantId = String(activeIntegrations[0].tenant_id);
          auditSource = "platform_legacy_token";
        }
      }
      if (auditTenantId) {
        const verifiedAt = new Date().toISOString();
        const { data: audited, error: auditError } = await admin.from("meta_integrations")
          .update({
            webhook_verified_at: verifiedAt,
            webhook_verification_source: auditSource,
            updated_at: verifiedAt,
          })
          .eq("tenant_id", auditTenantId)
          .select("tenant_id")
          .maybeSingle();
        if (auditError || !audited) {
          console.error("Meta webhook handshake succeeded but its workspace audit could not be persisted.", auditError?.message ?? "No matching integration row.");
          return new Response("Verification audit could not be saved", { status: 500 });
        }
      }
      return new Response(challenge, { status: 200, headers: { "Content-Type": "text/plain" } });
    }
    return new Response("Forbidden", { status: 403 });
  }
  if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
  const rawBody = await readRequestText(request, 1_048_576);
  if (rawBody === null) return json({ error: "Webhook payload exceeds the 1 MiB limit." }, 413);
  let body: any;
  try { body = JSON.parse(rawBody); } catch { return json({ error: "Invalid JSON." }, 400); }
  if (body.object !== "whatsapp_business_account") return json({ received: true, ignored: true });
  const replaySecret = Deno.env.get("INTERNAL_FUNCTION_TOKEN");
  const isTrustedReplay = Boolean(replaySecret && request.headers.get("X-Internal-Replay-Token") === replaySecret);
  if (!isTrustedReplay) {
    try {
      if (!(await hasValidClientSignature(rawBody, request.headers.get("x-hub-signature-256"), body))) {
        return json({ error: "Invalid Meta webhook signature." }, 401);
      }
    } catch {
      console.error("Meta webhook signature verification failed while loading a client integration secret.");
      return json({ error: "Webhook signature verification is unavailable." }, 500);
    }
  }
  const requestEventIds: string[] = [];
  try {
    for (const entry of body.entry ?? []) for (const change of entry.changes ?? []) {
      const value = change.value ?? {};
      // WhatsApp template review events are delivered against the WABA, not a phone-number ID.
      // Keep Meta as the source of truth and update only templates owned by integrations for this WABA.
      if (change.field === "message_template_status_update") {
        const wabaId = String(entry.id ?? "");
        const eventStatus = String(value.event ?? value.status ?? "").toUpperCase();
        const mappedTemplateStatus: Record<string, string> = {
          APPROVED: "approved", REINSTATED: "approved", UNARCHIVED: "approved",
          PENDING: "pending", IN_APPEAL: "pending", FLAGGED: "pending",
          REJECTED: "rejected", PAUSED: "paused", DISABLED: "disabled",
          ARCHIVED: "disabled", DELETED: "disabled", PENDING_DELETION: "disabled",
          LOCKED: "disabled", LIMIT_EXCEEDED: "disabled",
        };
        const nextStatus = mappedTemplateStatus[eventStatus];
        if (wabaId && nextStatus) {
          const { data: integrations, error: integrationError } = await admin.from("meta_integrations")
            .select("tenant_id").eq("waba_id", wabaId);
          if (integrationError) throw integrationError;
          const templateId = String(value.message_template_id ?? "");
          const templateName = String(value.message_template_name ?? "");
          const language = String(value.message_template_language ?? value.language ?? "");
          for (const integration of integrations ?? []) {
            const patch = {
              meta_status: nextStatus,
              rejection_reason: nextStatus === "rejected" ? [value.reason, value.rejection_info?.recommendation, value.rejection_info?.reason].filter(Boolean).map(String).join(" — ").slice(0, 1000) || "Meta rejected this template. Check WhatsApp Manager for details." : null,
              synced_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
            };
            const updateResult = templateId
              ? await admin.from("wa_templates").update(patch).eq("tenant_id", integration.tenant_id).eq("meta_template_id", templateId).select("id")
              : templateName && language
                ? await admin.from("wa_templates").update(patch).eq("tenant_id", integration.tenant_id).eq("meta_template_name", templateName).eq("language_code", language).select("id")
                : { data: [], error: null };
            if (updateResult.error) throw updateResult.error;
            const statusEventKey = await sha256(JSON.stringify({ wabaId, value }));
            for (const row of updateResult.data ?? []) {
              const reason = String(value.reason ?? value.rejection_info?.recommendation ?? value.other_info?.description ?? "");
              const severity = nextStatus === "rejected" || nextStatus === "disabled" ? "error" : nextStatus === "paused" ? "warning" : "info";
              const { error: notificationError } = await admin.from("workspace_notifications").insert({
                tenant_id: integration.tenant_id,
                recipient_user_id: null,
                category: "system",
                severity,
                title: "WhatsApp template " + nextStatus,
                body: (templateName || "A message template") + " is now " + nextStatus + (reason ? ": " + reason : "."),
                entity_type: "template",
                entity_id: String(row.id),
                dedupe_key: "meta-template-status:" + statusEventKey,
                metadata: { template_id: templateId || null, template_name: templateName || null, language, status: nextStatus, reason: reason || null },
              });
              if (notificationError && notificationError.code !== "23505") throw notificationError;
            }
          }
        }
        continue;
      }
      const phoneNumberId = String(value.metadata?.phone_number_id ?? "");
      if (!phoneNumberId) continue;
      const { data: integration, error: integrationLookupError } = await admin.from("meta_integrations").select("*").eq("phone_number_id", phoneNumberId).eq("enabled", true).maybeSingle();
      if (integrationLookupError) throw integrationLookupError;
      if (!integration) continue;
      const tenantId = integration.tenant_id;
      const eventKey = await sha256(JSON.stringify({ entry_id: entry.id ?? null, field: change.field ?? null, value }));
      const { data: inboxEvent, error: inboxError } = await admin.from("meta_webhook_events").upsert({
        tenant_id: tenantId, event_key: eventKey, phone_number_id: phoneNumberId,
        payload: { entry_id: entry.id ?? null, field: change.field ?? null, value },
        status: "processing", updated_at: new Date().toISOString(),
      }, { onConflict: "event_key", ignoreDuplicates: true }).select("id").maybeSingle();
      if (inboxError) throw inboxError;
      if (inboxEvent?.id) requestEventIds.push(inboxEvent.id);
      else if (!isTrustedReplay) continue; // A provider duplicate is acknowledged; replay is permitted only via the worker secret.
      for (const message of value.messages ?? []) {
        const from = String(message.from ?? "");
        if (!/^\d{8,15}$/.test(from)) continue;
        const phone = "+" + from;
        const metaId = String(message.id ?? "");
        if (!metaId) continue;
        const profile = (value.contacts ?? []).find((c: any) => c.wa_id === from);
        const messageType = ["text", "image", "audio", "video", "document", "interactive"].includes(String(message.type)) ? String(message.type) : "unknown";
        const media = ["image", "audio", "video", "document"].includes(messageType) ? message[messageType] ?? {} : {};
        const text = messageType === "text" ? String(message.text?.body ?? "") : String(media.caption ?? "") || "[" + String(message.type ?? "unknown") + " message]";
        const { data: existing } = await admin.from("messages").select("id,conversation_id").eq("tenant_id", tenantId).eq("meta_message_id", metaId).maybeSingle();
        if (existing) {
          // A prior attempt may have saved the message but failed before its
          // customer-webhook outbox insert. Stable event keys make replay safe.
          await emitWebhook(admin, tenantId, "message.inbound", {
            message_id: metaId, conversation_id: existing.conversation_id,
            contact: { phone_e164: phone, display_name: profile?.profile?.name ?? null },
            message: { type: message.type, text: text.slice(0, 3000), timestamp: message.timestamp },
          }, false, true);
          continue;
        }
        const { data: oldContact } = await admin.from("contacts").select("id,consent_status").eq("tenant_id", tenantId).eq("phone_e164", phone).maybeSingle();
        let contact: any;
        if (oldContact) {
          const { data } = await admin.from("contacts").update({ display_name: profile?.profile?.name ?? undefined, updated_at: new Date().toISOString() }).eq("id", oldContact.id).select("id,consent_status").single();
          contact = data ?? oldContact;
        } else {
          const { data, error } = await admin.from("contacts").insert({ tenant_id: tenantId, phone_e164: phone, display_name: profile?.profile?.name ?? null, consent_status: "unknown" }).select("id,consent_status").single();
          if (error) throw error;
          contact = data;
        }
        const normalized = text.trim().toLowerCase().replace(/[.!?,]+$/g, "").replace(/\s+/g, " ");
        if (/^(stop|stop all|unsubscribe( me)?|opt ?out|cancel|end|quit|remove me|do not (message|text) me|don't (message|text) me)$/.test(normalized)) {
          const previousConsent = contact.consent_status ?? "unknown";
          const consentSource = "WhatsApp opt-out keyword: " + text.trim().slice(0, 80);
          const optedOutAt = new Date().toISOString();
          const { error: optOutError } = await admin.from("contacts").update({ consent_status: "opted_out", consent_source: consentSource, opted_out_at: optedOutAt, updated_at: optedOutAt }).eq("id", contact.id).eq("tenant_id", tenantId);
          if (optOutError) throw optOutError;
          if (previousConsent !== "opted_out") {
            const { error: auditError } = await admin.from("contact_consent_audit").insert({
              tenant_id: tenantId, contact_id: contact.id, api_key_id: null,
              previous_status: previousConsent, new_status: "opted_out", source: consentSource,
            });
            if (auditError) throw auditError;
          }
          contact.consent_status = "opted_out";
        }
        const { data: conversation, error: convError } = await admin.from("conversations").upsert({
          tenant_id: tenantId, contact_id: contact.id, status: "open", last_message_at: new Date().toISOString(), updated_at: new Date().toISOString(),
        }, { onConflict: "tenant_id,contact_id" }).select("id,bot_paused").single();
        if (convError) throw convError;
        const { error: messageError } = await admin.from("messages").insert({
          tenant_id: tenantId, conversation_id: conversation.id, direction: "inbound", actor_type: "contact",
          message_type: messageType, body: text, status: "received", meta_message_id: metaId,
          metadata: { timestamp: message.timestamp, type: message.type, media_id: media.id ?? null, mime_type: media.mime_type ?? null, filename: media.filename ?? null },
        });
        if (messageError) throw messageError;
        await emitWebhook(admin, tenantId, "message.inbound", {
          message_id: metaId, conversation_id: conversation.id, contact: { phone_e164: phone, display_name: profile?.profile?.name ?? null },
          message: { type: message.type, text: text.slice(0, 3000), timestamp: message.timestamp },
        }, false, true);
        await admin.from("conversations").update({ last_message_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq("id", conversation.id);
      }
      for (const status of value.statuses ?? []) {
        const statusName = String(status.status ?? "");
        const metaId = String(status.id ?? "");
        if (!metaId) continue;
        const mapped = ["sent", "delivered", "read", "failed"].includes(statusName) ? statusName : null;
        if (!mapped) continue;
        const providerTimestamp = status.timestamp ? new Date(Number(status.timestamp) * 1000).toISOString() : null;
        // Keep campaign-recipient reporting in step with Meta delivery events.
        // Only advance from earlier states so out-of-order webhook events cannot regress a recipient.
        const previousStates: Record<string, string[]> = {
          sent: ["accepted"],
          delivered: ["accepted", "sent"],
          read: ["accepted", "sent", "delivered"],
          failed: ["accepted", "sent"],
        };
        const recipientPatch: Record<string, unknown> = { status: mapped, updated_at: new Date().toISOString() };
        if (mapped === "sent") recipientPatch.sent_at = providerTimestamp ?? new Date().toISOString();
        if (mapped === "delivered") recipientPatch.delivered_at = providerTimestamp ?? new Date().toISOString();
        if (mapped === "read") recipientPatch.read_at = providerTimestamp ?? new Date().toISOString();
        const { error: campaignRecipientError } = await admin.from("campaign_recipients")
          .update(recipientPatch).eq("tenant_id", tenantId).eq("meta_message_id", metaId)
          .in("status", previousStates[mapped]);
        if (campaignRecipientError) throw campaignRecipientError;
        const statusEventKey = await sha256(JSON.stringify({ tenantId, metaId, status: mapped, timestamp: status.timestamp ?? null, errors: status.errors ?? [] }));
        const firstError = Array.isArray(status.errors) ? status.errors[0] : null;
        const { error: historyError } = await admin.from("message_status_events").upsert({
          tenant_id: tenantId, meta_message_id: metaId, status: mapped,
          provider_timestamp: providerTimestamp, error_code: firstError?.code == null ? null : String(firstError.code),
          error_title: firstError?.title == null ? null : String(firstError.title),
          error_detail: firstError?.message == null ? null : String(firstError.message),
          event_key: statusEventKey, payload: status,
        }, { onConflict: "event_key", ignoreDuplicates: true });
        if (historyError) throw historyError;
        // Apply status in one database statement so concurrent, out-of-order
        // provider events cannot move persisted delivery state backward.
        const { error: applyStatusError } = await admin.rpc("apply_meta_message_status", {
          p_tenant_id: tenantId,
          p_meta_message_id: metaId,
          p_status: mapped,
          p_provider_timestamp: providerTimestamp,
          p_metadata: { status_timestamp: status.timestamp, errors: status.errors ?? [], provider_status: mapped },
        });
        if (applyStatusError) throw applyStatusError;
        if (mapped === "failed") {
          const detail = String(firstError?.message ?? firstError?.title ?? "Meta reported that the WhatsApp message failed.");
          const { error: notificationError } = await admin.from("workspace_notifications").insert({
            tenant_id: tenantId, recipient_user_id: null, category: "send_error", severity: "error",
            title: "WhatsApp message delivery failed", body: detail.slice(0, 1000),
            entity_type: "message", entity_id: metaId, dedupe_key: "meta-status-failed:" + statusEventKey,
            metadata: { error_code: firstError?.code == null ? "meta_delivery_failed" : String(firstError.code), error_title: firstError?.title ?? null, provider_timestamp: providerTimestamp, received_at: new Date().toISOString() },
          });
          if (notificationError && notificationError.code !== "23505") throw notificationError;
        }
        
        await emitWebhook(admin, tenantId, "message.status", { message_id: metaId, status: mapped, timestamp: status.timestamp, errors: status.errors ?? [] }, false, true);
      }
      // Finalize each change independently so a later failure does not replay completed side effects.
      if (inboxEvent?.id) {
        const { error: eventFinishError } = await admin.from("meta_webhook_events").update({ status: "processed", processed_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq("id", inboxEvent.id).eq("status", "processing");
        if (eventFinishError) throw eventFinishError;
        const completedIndex = requestEventIds.indexOf(inboxEvent.id);
        if (completedIndex >= 0) requestEventIds.splice(completedIndex, 1);
      }
    }
    // Any remaining newly inserted events are finalized after all their side effects succeed.
    if (requestEventIds.length) {
      const { error: finishError } = await admin.from("meta_webhook_events").update({
        status: "processed", processed_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      }).in("id", requestEventIds);
      if (finishError) throw finishError;
    }
    return json({ received: true });
  } catch (error) {
    if (requestEventIds.length) {
      const detail = error instanceof Error ? error.message.slice(0, 1000) : "Unknown webhook processing error";
      const { error: retryError } = await admin.from("meta_webhook_events").update({
        status: "retry", attempts: 1, last_error: detail,
        next_attempt_at: new Date(Date.now() + 60_000).toISOString(), updated_at: new Date().toISOString(),
      }).in("id", requestEventIds);
      if (retryError) console.error("Could not schedule webhook retry", retryError.message);
    }
    console.error("Meta webhook processing failed:", error instanceof Error ? error.message : "unknown");
    // Return a non-2xx response so Meta may retry; writes are idempotent by Meta message ID.
    return json({ error: "Webhook processing failed. The event can be retried." }, 500);
  }
});
