/** "Mark as verified" per contact, on this device only. The stored value is the safety number that was checked, so a key change un-verifies. */
const KEY = "relay.verifiedKeys";

function read(): Record<string, string> {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, string>) : {};
  } catch {
    return {};
  }
}

export type VerifyState = "verified" | "changed" | "unverified";

export function verifyState(username: string, number: string): VerifyState {
  const saved = read()[username.toLowerCase()];
  return saved === undefined ? "unverified" : saved === number ? "verified" : "changed";
}

export function markVerified(username: string, number: string): void {
  const all = read();
  all[username.toLowerCase()] = number;
  localStorage.setItem(KEY, JSON.stringify(all));
}

export function clearVerified(username: string): void {
  const all = read();
  delete all[username.toLowerCase()];
  localStorage.setItem(KEY, JSON.stringify(all));
}
