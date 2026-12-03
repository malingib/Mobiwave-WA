import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { campaignRecipientPreviousStates } from "./campaign-recipient-status.ts";

Deno.test("sent advances only Meta-accepted recipients", () => {
  assertEquals(campaignRecipientPreviousStates("sent"), ["accepted"]);
});

Deno.test("delivery advances only earlier non-terminal states", () => {
  assertEquals(campaignRecipientPreviousStates("delivered"), ["accepted", "sent"]);
  assertEquals(campaignRecipientPreviousStates("read"), ["accepted", "sent", "delivered"]);
});

Deno.test("failed status cannot regress delivered or read recipients", () => {
  assertEquals(campaignRecipientPreviousStates("failed"), ["accepted", "sent"]);
});
