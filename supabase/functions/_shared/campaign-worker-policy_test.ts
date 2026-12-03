import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { shouldPauseCampaignAfterLaunchFailure } from "./campaign-worker-policy.ts";

Deno.test("pauses campaigns when billing or campaign feature access is denied", () => {
  assertEquals(shouldPauseCampaignAfterLaunchFailure(402, ""), true);
  assertEquals(shouldPauseCampaignAfterLaunchFailure(403, ""), true);
});

Deno.test("pauses campaigns on monthly message quota exhaustion", () => {
  assertEquals(shouldPauseCampaignAfterLaunchFailure(429, JSON.stringify({
    error_code: "monthly_limit_reached",
    error: "This workspace has reached its configured monthly message limit.",
  })), true);
});

Deno.test("does not pause for unrelated throttling or transient errors", () => {
  assertEquals(shouldPauseCampaignAfterLaunchFailure(429, JSON.stringify({
    error_code: "rate_limit_exceeded",
    error: "Too many requests.",
  })), false);
  assertEquals(shouldPauseCampaignAfterLaunchFailure(503, "Service unavailable"), false);
  assertEquals(shouldPauseCampaignAfterLaunchFailure(500, "Internal server error"), false);
});

Deno.test("recognizes monthly quota message from legacy response bodies", () => {
  assertEquals(shouldPauseCampaignAfterLaunchFailure(429, "Monthly message limit reached"), true);
});
