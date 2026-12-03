export type CampaignDeliveryStatus = "sent" | "delivered" | "read" | "failed";

const PREVIOUS_STATES: Record<CampaignDeliveryStatus, string[]> = {
  sent: ["accepted"],
  delivered: ["accepted", "sent"],
  read: ["accepted", "sent", "delivered"],
  failed: ["accepted", "sent"],
};

export function campaignRecipientPreviousStates(status: CampaignDeliveryStatus): string[] {
  return [...PREVIOUS_STATES[status]];
}
