import { checkTenantFeature, requireUser, requireTenantRole, checkSendAccess } from "../_shared/auth.ts";
import { decryptToken } from "../_shared/meta.ts";
import { signMediaUploadToken } from "../_shared/media-upload-token.ts";
import { corsHeaders, json, errorMessage } from "../_shared/cors.ts";

const GRAPH_VERSION = Deno.env.get("META_GRAPH_VERSION") || "v23.0";
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_REQUEST_BYTES = MAX_BYTES + 64 * 1024;

const MIME_EXTENSIONS: Record<string, string[]> = {
  "image/jpeg": ["jpg", "jpeg"],
  "image/png": ["png"],
  "video/mp4": ["mp4"],
  "video/3gpp": ["3gp", "3gpp"],
  "audio/ogg": ["ogg", "opus"],
  "audio/mpeg": ["mp3"],
  "audio/mp4": ["m4a", "mp4"],
  "audio/aac": ["aac"],
  "audio/amr": ["amr"],
  "application/pdf": ["pdf"],
  "text/plain": ["txt"],
  "application/msword": ["doc"],
  "application/vnd.ms-excel": ["xls"],
  "application/vnd.ms-powerpoint": ["ppt"],
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ["docx"],
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ["xlsx"],
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": ["pptx"],
};

function extensionOf(name: string) {
  const match = name.toLowerCase().match(/\.([a-z0-9]{1,10})$/);
  return match?.[1] ?? "";
}

function starts(bytes: Uint8Array, signature: number[]) {
  return signature.every((value, index) => bytes[index] === value);
}

function detectMime(bytes: Uint8Array, filename: string): string | null {
  if (starts(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (starts(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (new TextDecoder().decode(bytes.slice(0, 5)) === "%PDF-") return "application/pdf";
  if (new TextDecoder().decode(bytes.slice(0, 4)) === "OggS") {
    const oggHeader = new TextDecoder().decode(bytes.slice(0, Math.min(bytes.length, 512)));
    return oggHeader.includes("OpusHead") ? "audio/ogg" : null;
  }
  if (bytes[0] === 0xff && (bytes[1] & 0xf6) === 0xf0) return "audio/aac";
  if (new TextDecoder().decode(bytes.slice(0, 3)) === "ID3" || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)) return "audio/mpeg";
  if (new TextDecoder().decode(bytes.slice(0, 6)) === "#!AMR\n") return "audio/amr";
  if (new TextDecoder().decode(bytes.slice(0, 4)) === "RIFF" && new TextDecoder().decode(bytes.slice(8, 12)) === "WAVE") return null;
  if (new TextDecoder().decode(bytes.slice(4, 8)) === "ftyp") {
    const ext = extensionOf(filename);
    if (ext === "m4a") return "audio/mp4";
    if (ext === "3gp" || ext === "3gpp") return "video/3gpp";
    return ext === "mp4" ? "video/mp4" : null;
  }
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && [0x03, 0x05, 0x07].includes(bytes[2]) && [0x04, 0x06, 0x08].includes(bytes[3])) {
    const ext = extensionOf(filename);
    const archiveText = new TextDecoder().decode(bytes);
    if (!archiveText.includes("[Content_Types].xml")) return null;
    if (ext === "docx" && archiveText.includes("word/document.xml")) return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    if (ext === "xlsx" && archiveText.includes("xl/workbook.xml")) return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    if (ext === "pptx" && archiveText.includes("ppt/presentation.xml")) return "application/vnd.openxmlformats-officedocument.presentationml.presentation";
    return null;
  }
  if (bytes.length > 0 && !bytes.includes(0)) {
    try {
      new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      const ext = extensionOf(filename);
      if (ext === "txt") return "text/plain";
    } catch { /* binary data is not plain text */ }
  }
  if (bytes.length >= 8 && starts(bytes, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) {
    const ext = extensionOf(filename);
    if (ext === "doc") return "application/msword";
    if (ext === "xls") return "application/vnd.ms-excel";
    if (ext === "ppt") return "application/vnd.ms-powerpoint";
  }
  return null;
}

function safeFilename(value: string) {
  return value.replaceAll(String.fromCharCode(13), "_")
    .replaceAll(String.fromCharCode(10), "_")
    .replaceAll('"', "_")
    .replaceAll("/", "_")
    .replaceAll(String.fromCharCode(92), "_")
    .slice(0, 180) || "attachment";
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
  let stage = "authentication";
  try {
    const contentType = request.headers.get("content-type") ?? "";
    if (!contentType.toLowerCase().startsWith("multipart/form-data;")) return json({ error: "Upload must use multipart/form-data." }, 415);
    const declaredLength = Number(request.headers.get("content-length") ?? 0);
    if (declaredLength > MAX_REQUEST_BYTES) return json({ error: "File exceeds the 8 MB upload limit." }, 413);

    const auth = await requireUser(request);
    stage = "multipart";
    if (!request.body) return json({ error: "Upload body is required." }, 400);
    const reader = request.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        totalBytes += value.byteLength;
        if (totalBytes > MAX_REQUEST_BYTES) {
          await reader.cancel().catch(() => {});
          return json({ error: "Upload request exceeds the 8 MB file limit." }, 413);
        }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
    const bodyBytes = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) { bodyBytes.set(chunk, offset); offset += chunk.byteLength; }
    const boundedRequest = new Request(request.url, { method: "POST", headers: request.headers, body: bodyBytes });
    const form = await boundedRequest.formData();
    const tenantId = String(form.get("tenant_id") ?? "");
    const fileValue = form.get("file");
    if (!/^[0-9a-f-]{36}$/i.test(tenantId) || !(fileValue instanceof File)) return json({ error: "A valid workspace and file are required." }, 400);
    if (fileValue.size < 1 || fileValue.size > MAX_BYTES) return json({ error: "File must be between 1 byte and 8 MB." }, 413);

    stage = "authorization";
    await requireTenantRole(auth.admin, tenantId, auth.userId, ["owner", "admin", "agent"]);
    const feature = await checkTenantFeature(auth.admin, tenantId, "inbox");
    if (feature.error) return json({ error: feature.error }, 503);
    if (!feature.allowed) return json({ error: "Inbox attachments are not included in this workspace plan." }, 403);
    const sendAccess = await checkSendAccess(auth.admin, tenantId);
    if (!sendAccess.allowed) return json({ error: sendAccess.error ?? "Outbound sending is unavailable." }, sendAccess.httpStatus);

    const bytes = new Uint8Array(await fileValue.arrayBuffer());
    const mime = detectMime(bytes, fileValue.name);
    if (!mime || !MIME_EXTENSIONS[mime]) return json({ error: "This file type is not supported. Use a supported image, video, audio or document format." }, 415);
    if (mime.startsWith("image/") && fileValue.size > 5 * 1024 * 1024) return json({ error: "WhatsApp images must not exceed 5 MB." }, 413);
    const extension = extensionOf(fileValue.name);
    if (!MIME_EXTENSIONS[mime].includes(extension)) return json({ error: "The filename extension does not match the detected file type." }, 415);
    const declaredMime = fileValue.type.toLowerCase().split(";")[0];
    if (declaredMime && declaredMime !== "application/octet-stream" && declaredMime !== mime) {
      return json({ error: "The file's declared content type does not match its detected content." }, 415);
    }

    const { data: integration, error: integrationError } = await auth.admin.from("meta_integrations")
      .select("encrypted_access_token,phone_number_id").eq("tenant_id", tenantId).eq("enabled", true).maybeSingle();
    if (integrationError || !integration?.encrypted_access_token || !integration.phone_number_id) {
      return json({ error: "Official Meta Cloud API is not configured and enabled for this workspace." }, 409);
    }
    stage = "meta_upload";
    const token = await decryptToken(integration.encrypted_access_token);
    const upload = new FormData();
    upload.set("messaging_product", "whatsapp");
    upload.set("type", mime);
    const uploadBuffer = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(uploadBuffer).set(bytes);
    upload.set("file", new Blob([uploadBuffer], { type: mime }), safeFilename(fileValue.name));
    const response = await fetch("https://graph.facebook.com/" + GRAPH_VERSION + "/" + integration.phone_number_id + "/media", {
      method: "POST",
      headers: { Authorization: "Bearer " + token },
      body: upload,
      signal: AbortSignal.timeout(30000),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || typeof result.id !== "string" || !/^\d{5,80}$/.test(result.id)) {
      console.error("Meta media upload rejected", { status: response.status, code: result?.error?.code ?? null });
      return json({ error: "Meta could not accept this attachment. Check the WhatsApp connection and supported file format." }, 502);
    }
    const messageType = mime.startsWith("image/") ? "image" : mime.startsWith("video/") ? "video" : mime.startsWith("audio/") ? "audio" : "document";
    const mediaToken = await signMediaUploadToken({ tenant_id: tenantId, media_id: result.id, message_type: messageType });
    return json({ ok: true, media_id: result.id, media_token: mediaToken, message_type: messageType, mime_type: mime, filename: safeFilename(fileValue.name), file_size: fileValue.size });
  } catch (error) {
    const message = errorMessage(error);
    console.error("meta-media-upload failed", { stage, error: message });
    return json({ error: message }, /sign in|session is invalid/i.test(message) ? 401 : /permission/i.test(message) ? 403 : 400);
  }
});
