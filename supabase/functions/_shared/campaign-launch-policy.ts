export function nextCampaignStatus(input: { quotaExhausted: boolean; remaining: number; failedRecipients: number }): "paused" | "running" | "failed" | "completed" {
  if (input.quotaExhausted) return "paused";
  if (input.remaining > 0) return "running";
  if (input.failedRecipients > 0) return "failed";
  return "completed";
}
