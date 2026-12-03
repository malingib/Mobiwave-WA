import { classifyMpesaResultCode } from "./mpesa-status.ts";

function assertEquals(actual: unknown, expected: unknown, message: string): void {
  if (actual !== expected) throw new Error(`${message}: expected ${String(expected)}, got ${String(actual)}`);
}

Deno.test("Daraja ResultCode zero is the only successful payment result", () => {
  assertEquals(classifyMpesaResultCode("0"), "completed", "string zero");
  assertEquals(classifyMpesaResultCode(0), "completed", "numeric zero");
});

Deno.test("Daraja non-zero ResultCode is a failed payment", () => {
  assertEquals(classifyMpesaResultCode("1032"), "failed", "string failure code");
  assertEquals(classifyMpesaResultCode(1), "failed", "numeric failure code");
});

Deno.test("missing or malformed ResultCode remains pending", () => {
  assertEquals(classifyMpesaResultCode(undefined), "pending", "missing result");
  assertEquals(classifyMpesaResultCode(null), "pending", "null result");
  assertEquals(classifyMpesaResultCode(""), "pending", "empty result");
  assertEquals(classifyMpesaResultCode("0.0"), "pending", "malformed result");
});
