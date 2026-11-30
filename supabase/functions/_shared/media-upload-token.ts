const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toBase64Url(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64Url(value: string): Uint8Array {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(normalized + "=".repeat((4 - normalized.length % 4) % 4));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

async function signingKey() {
  const secret = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!secret || secret.length < 32) throw new Error("Media upload signing is not configured.");
  return crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

export type MediaUploadClaims = {
  tenant_id: string;
  media_id: string;
  message_type: "image" | "video" | "audio" | "document";
  exp: number;
};

export async function signMediaUploadToken(claims: Omit<MediaUploadClaims, "exp">) {
  const payload: MediaUploadClaims = { ...claims, exp: Math.floor(Date.now() / 1000) + 29 * 24 * 60 * 60 };
  const encoded = toBase64Url(encoder.encode(JSON.stringify(payload)));
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", await signingKey(), encoder.encode(encoded)));
  return encoded + "." + toBase64Url(signature);
}

export async function verifyMediaUploadToken(token: string, expected: Pick<MediaUploadClaims, "tenant_id" | "media_id" | "message_type">) {
  if (token.length > 2048) return false;
  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return false;
  try {
    const key = await signingKey();
    const signature = fromBase64Url(parts[1]).slice().buffer as ArrayBuffer;
    const valid = await crypto.subtle.verify("HMAC", key, signature, encoder.encode(parts[0]));
    if (!valid) return false;
    const claims = JSON.parse(decoder.decode(fromBase64Url(parts[0]))) as MediaUploadClaims;
    return claims.tenant_id === expected.tenant_id
      && claims.media_id === expected.media_id
      && claims.message_type === expected.message_type
      && Number.isSafeInteger(claims.exp)
      && claims.exp > Math.floor(Date.now() / 1000);
  } catch {
    return false;
  }
}
