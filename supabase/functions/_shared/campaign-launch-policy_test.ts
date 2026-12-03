import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { nextCampaignStatus } from "./campaign-launch-policy.ts";

Deno.test("monthly plan quota exhaustion pauses campaign and preserves queued work", () => {
  assertEquals(nextCampaignStatus({ quotaExhausted: true, remaining: 42, failedRecipients: 0 }), "paused");
});

Deno.test("campaign remains running while recipients remain under quota", () => {
  assertEquals(nextCampaignStatus({ quotaExhausted: false, remaining: 42, failedRecipients: 0 }), "running");
});

Deno.test("campaign with unresolved failures is marked failed when queue is empty", () => {
  assertEquals(nextCampaignStatus({ quotaExhausted: false, remaining: 0, failedRecipients: 1 }), "failed");
});

Deno.test("campaign completes only after queue is empty without failures or quota exhaustion", () => {
  assertEquals(nextCampaignStatus({ quotaExhausted: false, remaining: 0, failedRecipients: 0 }), "completed");
});
