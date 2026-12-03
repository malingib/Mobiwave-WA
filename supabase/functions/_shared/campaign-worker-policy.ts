export function shouldPauseCampaignAfterLaunchFailure(status: number, responseBody: string): boolean {
  if (status === 402 || status === 403) return true;
  if (status !== 429) return false;

  try {
    const payload = JSON.parse(responseBody) as { error_code?: unknown; error?: unknown };
    if (payload.error_code === "monthly_limit_reached") return true;
    return typeof payload.error === "string" && /monthly message limit/i.test(payload.error);
  } catch {
    return /monthly message limit/i.test(responseBody);
  }
}
