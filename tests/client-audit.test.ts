import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { formatDestinationHeadline, validateSecretDraft } from "../client/secret-helpers";

const DOM_LEAK_PATTERN = /document\.|window\.|localStorage|navigator\.|<[a-z]+[ >]|className=|onClick=/;

async function collectClientFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectClientFiles(full)));
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      files.push(full);
    }
  }
  return files;
}

describe("client cross-platform audit", () => {
  it("contains zero DOM/HTML leaks in client/ and index.client.tsx", async () => {
    const root = path.resolve(import.meta.dirname, "..");
    const files = [
      path.join(root, "index.client.tsx"),
      ...(await collectClientFiles(path.join(root, "client"))),
    ];
    expect(files.length).toBeGreaterThan(1);

    for (const file of files) {
      const content = await readFile(file, "utf8");
      expect(content, `DOM leak found in ${path.relative(root, file)}`).not.toMatch(DOM_LEAK_PATTERN);
    }
  });

  it("checks addChatFooterItem availability before registering in index.client.tsx", async () => {
    const root = path.resolve(import.meta.dirname, "..");
    const entry = await readFile(path.join(root, "index.client.tsx"), "utf8");
    expect(entry).toMatch(/if\s*\(\s*!client\.addChatFooterItem\s*\)/);
  });

  it("formats env-file and raw file destinations clearly and validates empty drafts", () => {
    expect(
      formatDestinationHeadline({
        kind: "env-file",
        relativePath: ".env.local",
        resolvedPath: "/ws/.env.local",
        key: "STRIPE_KEY",
      }),
    ).toBe("STRIPE_KEY -> .env.local");

    expect(
      formatDestinationHeadline({
        kind: "file",
        relativePath: "certs/dev.pem",
        resolvedPath: "/ws/certs/dev.pem",
      }),
    ).toBe("File -> certs/dev.pem");

    expect(validateSecretDraft("")).toMatch(/enter a secret/i);
    expect(validateSecretDraft("sk_test_123")).toBeNull();
  });
});
