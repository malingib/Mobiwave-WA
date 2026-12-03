import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { classifyMpesaResultCode } from "./mpesa-status.ts";

Deno.test("Daraja ResultCode zero is the only successful payment result", () => {
  assertEquals(classifyMpesaResultCode("0"), "completed");
  assertEquals(classifyMpesaResultCode(0), "completed");
});

Deno.test("Daraja non-zero ResultCode is a failed payment", () => {
  assertEquals(classifyMpesaResultCode("1032"), "failed");
  assertEquals(classifyMpesaResultCode(1), "failed");
});

Deno.test("query ResponseCode must never be treated as the payment result", () => {
  assertEquals(classifyMpesaResultCode(undefined), "pending");
  assertEquals(classifyMpesaResultCode(null), "pending");
  assertEquals(classifyMpesaResultCode(""), "pending");
  assertEquals(classifyMpesaResultCode("0.0"), "pending");
});
