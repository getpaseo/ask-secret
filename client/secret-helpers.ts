import type { PendingSecretDestination } from "../shared/secrets";

export function formatDestinationHeadline(destination: PendingSecretDestination): string {
  if (destination.kind === "env-file") {
    return `${destination.key} -> ${destination.relativePath}`;
  }
  return `File -> ${destination.relativePath}`;
}

export function validateSecretDraft(secret: string): string | null {
  if (secret.length === 0) {
    return "Enter a secret value before saving.";
  }
  return null;
}
