const headers = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
};

Deno.serve((request) => {
  if (request.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed." }), {
      status: 405,
      headers: { ...headers, "Allow": "POST" },
    });
  }

  // The former handler trusted an unsigned callback's ResultCode and could
  // activate a subscription without verifying the payment with Daraja.
  // Billing now uses the independently verified Paystack settlement flow.
  return new Response(JSON.stringify({
    error: "This legacy M-Pesa payment callback has been disabled.",
    code: "LEGACY_PAYMENT_CALLBACK_DISABLED",
  }), {
    status: 410,
    headers,
  });
});
