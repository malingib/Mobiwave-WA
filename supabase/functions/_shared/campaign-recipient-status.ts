export type CampaignDeliveryStatus = "sent" | "delivered" | "read" | "failed";

export function isCampaignDeliveryStatus(value: string): value is CampaignDeliveryStatus {
  return value === "sent" || value === "delivered" || value === "read" || value === "failed";
}

const PREVIOUS_STATES: Record<CampaignDeliveryStatus, string[]> = {
  sent: ["accepted"],
  delivered: ["accepted", "sent"],
  read: ["accepted", "sent", "delivered"],
  failed: ["accepted", "sent"],
};

export function campaignRecipientPreviousStates(status: CampaignDeliveryStatus): string[] {
  return [...PREVIOUS_STATES[status]];
}
