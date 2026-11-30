import { signMediaUploadToken, verifyMediaUploadToken } from "./media-upload-token.ts";

Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "test-only-signing-key-that-is-long-enough-for-hmac");

const claims = {
  tenant_id: "11111111-1111-4111-8111-111111111111",
  media_id: "123456789012345",
  message_type: "image" as const,
};

Deno.test("uploaded media token verifies for its tenant, media id and type", async () => {
  const token = await signMediaUploadToken(claims);
  const valid = await verifyMediaUploadToken(token, claims);
  if (!valid) throw new Error("Expected matching upload token to verify.");
});

Deno.test("uploaded media token cannot be reused across tenants", async () => {
  const token = await signMediaUploadToken(claims);
  const valid = await verifyMediaUploadToken(token, { ...claims, tenant_id: "22222222-2222-4222-8222-222222222222" });
  if (valid) throw new Error("A token must not authorize another tenant.");
});

Deno.test("uploaded media token cannot be reused for another media id or message type", async () => {
  const token = await signMediaUploadToken(claims);
  const wrongMedia = await verifyMediaUploadToken(token, { ...claims, media_id: "987654321098765" });
  const wrongType = await verifyMediaUploadToken(token, { ...claims, message_type: "document" });
  if (wrongMedia || wrongType) throw new Error("A token must be bound to its media id and message type.");
});

Deno.test("tampered and malformed upload tokens are rejected", async () => {
  const token = await signMediaUploadToken(claims);
  const [payload, signature] = token.split(".");
  const tampered = payload + "." + (signature.startsWith("A") ? "B" : "A") + signature.slice(1);
  if (await verifyMediaUploadToken(tampered, claims)) throw new Error("A tampered token must not verify.");
  if (await verifyMediaUploadToken("not-a-token", claims)) throw new Error("A malformed token must not verify.");
});
