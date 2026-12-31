import { SmSecretLink } from "../shared/secrets-manager.models";

/**
 * - `settle`: both sides are as they should be, the server only has to know
 * - `copyToSecret`: the entry has a new value and the secret doesn't
 * - `ask`: only a person can say which value is right
 */
export type SyncStep = "nothing" | "settle" | "copyToSecret" | "ask";

/** Whether the values have to be compared. The server only knows dates. */
export const mayDiffer = (link: SmSecretLink | null): link is SmSecretLink =>
  link != null && !link.entryInTrash && (link.state !== "synced" || link.entryTouched);

/** The values are `null` when the secret is damaged, or when the entry has no such value (any more). */
export function nextStep(
  link: SmSecretLink,
  secretValue: string | null,
  vaultValue: string | null,
): SyncStep {
  if (secretValue == null) {
    return "nothing";
  }
  if (secretValue === vaultValue) {
    return "settle";
  }
  if (link.state === "secretChanged" || link.state === "bothChanged") {
    return "ask";
  }
  // An emptied field is no new password for a machine
  if (vaultValue == null) {
    return "nothing";
  }
  if (!link.keptDifferent) {
    return "copyToSecret";
  }
  // Somebody decided that they stay different, so this can still be the old value
  if (link.passwordDateKnown) {
    return link.state === "vaultChanged" ? "copyToSecret" : "settle";
  }
  return "ask";
}
