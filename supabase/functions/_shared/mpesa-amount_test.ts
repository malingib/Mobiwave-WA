import { assertEquals, assertThrows } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { toDarajaAmount } from "./mpesa-amount.ts";

Deno.test("Daraja amount is sent as whole KES without cents conversion", () => {
  assertEquals(toDarajaAmount(1), 1);
  assertEquals(toDarajaAmount(1250), 1250);
});

Deno.test("Daraja amount rejects decimals, strings, zero, negatives and unsafe values", () => {
  for (const amount of [1.5, "1250", 0, -1, Number.MAX_SAFE_INTEGER + 1, null]) {
    assertThrows(() => toDarajaAmount(amount), RangeError);
  }
});
