import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { SecretDestinationInput } from "../shared/secrets";
import { resolveWorkspaceDestination } from "./workspace-path";

const SAFE_UNQUOTED_ENV_VALUE = /^[A-Za-z0-9_.,:/@+-]+$/;
const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isErrnoWithCode(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === code
  );
}

/** Formats an environment variable value for safe `.env` storage. */
export function formatEnvValue(value: string): string {
  if (value.includes("\0")) {
    throw new Error("Environment variable value cannot contain null bytes");
  }
  if (value.length === 0) {
    return '""';
  }
  if (SAFE_UNQUOTED_ENV_VALUE.test(value)) {
    return value;
  }
  if (!/[\r\n']/.test(value)) {
    return `'${value}'`;
  }
  const escaped = value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n");
  return `"${escaped}"`;
}

/**
 * Upserts `key` in `.env` content while preserving comments, blank lines,
 * `export ` prefixes, unrelated keys, and line endings.
 */
export function upsertEnvContent(existing: string | null, key: string, value: string): string {
  if (!ENV_KEY_PATTERN.test(key)) {
    throw new Error("Invalid environment variable key");
  }
  const formatted = formatEnvValue(value);
  if (existing === null || existing.length === 0) {
    return `${key}=${formatted}\n`;
  }

  const newline = existing.includes("\r\n") ? "\r\n" : "\n";
  const hadTrailingNewline = existing.endsWith("\n") || existing.endsWith("\r");
  const lines = existing.split(/\r?\n/);
  if (hadTrailingNewline && lines.at(-1) === "") {
    lines.pop();
  }

  const keyPattern = new RegExp(`^(\\s*(?:export\\s+)?)${escapeRegExp(key)}(\\s*=.*)$`);
  let replaced = false;
  const nextLines = lines.map((line) => {
    if (replaced) return line;
    const match = keyPattern.exec(line);
    if (!match) return line;
    replaced = true;
    return `${match[1]}${key}=${formatted}`;
  });

  if (!replaced) {
    nextLines.push(`${key}=${formatted}`);
  }

  return `${nextLines.join(newline)}${newline}`;
}

/** Atomically writes a secret file with `0600` permissions. */
export async function atomicWriteSecretFile(
  resolvedPath: string,
  content: string,
): Promise<void> {
  const directory = path.dirname(resolvedPath);
  await mkdir(directory, { recursive: true, mode: 0o700 });

  const base = path.basename(resolvedPath);
  const tempPath = path.join(directory, `.${base}.${randomUUID()}.tmp`);
  try {
    await writeFile(tempPath, content, { encoding: "utf8", mode: 0o600, flag: "wx" });
    await chmod(tempPath, 0o600);
    await rename(tempPath, resolvedPath);
  } catch (error) {
    await unlink(tempPath).catch(() => {});
    const message = error instanceof Error ? error.message : "Failed to write secret file";
    throw new Error(`Failed to write secret file: ${message}`);
  }
}

export async function writeSecretToDestination(
  workspaceCwd: string,
  destination: SecretDestinationInput,
  secret: string,
): Promise<{ relativePath: string; resolvedPath: string; key?: string }> {
  const rawPath = destination.kind === "env-file" ? destination.path : destination.path;
  const { relativePath, resolvedPath } = await resolveWorkspaceDestination(workspaceCwd, rawPath);

  if (destination.kind === "env-file") {
    let existing: string | null = null;
    try {
      existing = await readFile(resolvedPath, "utf8");
    } catch (error) {
      if (!isErrnoWithCode(error, "ENOENT")) {
        throw error;
      }
    }
    const nextContent = upsertEnvContent(existing, destination.key, secret);
    await atomicWriteSecretFile(resolvedPath, nextContent);
    return { relativePath, resolvedPath, key: destination.key };
  }

  await atomicWriteSecretFile(resolvedPath, secret);
  return { relativePath, resolvedPath };
}
