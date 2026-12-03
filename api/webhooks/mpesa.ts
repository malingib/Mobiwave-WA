export const config = { runtime: "edge" };

const headers = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "Allow": "POST",
};

// Subscription billing is handled through the verified Paystack flow.
// The former callback accepted unsigned Daraja payloads and could mark
// subscriptions paid without independently verifying the transaction.
export default function handler(request: Request): Response {
  if (request.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed." }), {
      status: 405,
      headers,
    });
  }
  return new Response(JSON.stringify({
    error: "This legacy M-Pesa payment callback has been disabled. Use the MobiWave WA Paystack billing flow.",
    code: "LEGACY_PAYMENT_CALLBACK_DISABLED",
  }), {
    status: 410,
    headers,
  });
}
