import { corsHeaders, json } from "../_shared/cors.ts";

// The former M-Pesa subscription flow writes to a retired billing schema and
// can change legacy tenant subscription state outside the Paystack invoice
// settlement process. Preserve historical records, but do not accept new
// payment/configuration actions through this retired endpoint.
Deno.serve((request: Request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
  return json({
    error: "Legacy M-Pesa subscription billing is retired. Pay MobiWave WA invoices through Paystack.",
    code: "legacy_payment_method_retired",
  }, 410);
});
