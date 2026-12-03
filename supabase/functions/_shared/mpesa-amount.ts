export function toDarajaAmount(amount: unknown): number {
  if (typeof amount !== "number" || !Number.isSafeInteger(amount) || amount < 1) {
    throw new RangeError("Daraja STK Push amount must be a positive whole number of KES.");
  }
  return amount;
}
