export type MpesaPaymentStatus = "completed" | "failed" | "pending";

// Daraja's ResponseCode describes acceptance of the query request. The STK
// payment outcome is ResultCode: 0 is success, a numeric non-zero value is a
// completed failure, and a missing/non-numeric value is still pending.
export function classifyMpesaResultCode(value: unknown): MpesaPaymentStatus {
  if (value === 0 || value === "0") return "completed";
  if (typeof value === "number" && Number.isInteger(value) && value > 0) return "failed";
  if (typeof value === "string" && /^\d+$/.test(value) && Number(value) > 0) return "failed";
  return "pending";
}
