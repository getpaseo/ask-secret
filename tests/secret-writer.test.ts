import { chmod, mkdtemp, mkdir, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  formatEnvValue,
  upsertEnvContent,
  writeSecretToDestination,
} from "../server/secret-writer";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("formatEnvValue", () => {
  it("keeps simple values unquoted and quotes values with special characters safely", () => {
    expect(formatEnvValue("sk_live_abc123")).toBe("sk_live_abc123");
    expect(formatEnvValue("")).toBe('""');
    expect(formatEnvValue("hello world")).toBe("'hello world'");
    expect(formatEnvValue("secret#withhash")).toBe("'secret#withhash'");
    expect(formatEnvValue("p@ss$WORD!123")).toBe("'p@ss$WORD!123'");
    expect(formatEnvValue(" leading")).toBe("' leading'");
    expect(formatEnvValue("it's\nmultiline\"quoted\\slash")).toBe(
      '"it\'s\\nmultiline\\"quoted\\\\slash"',
    );
  });

  it("rejects null bytes in env values", () => {
    expect(() => formatEnvValue("abc\0def")).toThrow(/null byte/i);
  });
});

describe("upsertEnvContent", () => {
  it("creates new .env content when file does not exist", () => {
    expect(upsertEnvContent(null, "API_KEY", "secret_123")).toBe("API_KEY=secret_123\n");
  });

  it("upserts existing keys in place while preserving comments, blank lines, and export prefixes", () => {
    const existing = [
      "# App config",
      "",
      "PORT=3000",
      "export STRIPE_KEY=old_value",
      "# End of file",
      "",
    ].join("\n");

    const updated = upsertEnvContent(existing, "STRIPE_KEY", "sk_test_new value");
    expect(updated).toBe(
      [
        "# App config",
        "",
        "PORT=3000",
        "export STRIPE_KEY='sk_test_new value'",
        "# End of file",
        "",
      ].join("\n"),
    );
  });

  it("appends a new key cleanly even when existing file has no trailing newline", () => {
    const existing = "# Existing\nPORT=3000";
    expect(upsertEnvContent(existing, "TOKEN", "tok_123")).toBe(
      "# Existing\nPORT=3000\nTOKEN=tok_123\n",
    );
  });

  it("preserves CRLF line endings when present", () => {
    const existing = "A=1\r\nB=2\r\n";
    expect(upsertEnvContent(existing, "B", "3")).toBe("A=1\r\nB=3\r\n");
  });
});

describe("writeSecretToDestination", () => {
  it("writes new and existing .env files atomically with 0600 permissions", async () => {
    const workspace = await makeTempDir("ask-secret-writer-");
    const envPath = path.join(workspace, ".env");
    await writeFile(envPath, "# keep me\nOTHER=1\n", { mode: 0o644 });
    await chmod(envPath, 0o644);

    const result = await writeSecretToDestination(
      workspace,
      { kind: "env-file", path: ".env", key: "OPENAI_API_KEY" },
      "sk-super-secret-value",
    );

    expect(result.relativePath).toBe(".env");
    expect(result.key).toBe("OPENAI_API_KEY");
    expect(await readFile(envPath, "utf8")).toBe(
      "# keep me\nOTHER=1\nOPENAI_API_KEY=sk-super-secret-value\n",
    );
    const info = await stat(envPath);
    expect(info.mode & 0o777).toBe(0o600);
    expect(await readdir(workspace)).toEqual([".env"]);
  });

  it("writes raw file destinations inside nested directories with 0600 permissions", async () => {
    const workspace = await makeTempDir("ask-secret-raw-");
    const pem = "-----BEGIN PRIVATE KEY-----\nABC\n-----END PRIVATE KEY-----\n";

    const result = await writeSecretToDestination(
      workspace,
      { kind: "file", path: "certs/dev/key.pem" },
      pem,
    );

    const targetPath = path.join(workspace, "certs/dev/key.pem");
    expect(result.relativePath).toBe("certs/dev/key.pem");
    expect(await readFile(targetPath, "utf8")).toBe(pem);
    expect((await stat(targetPath)).mode & 0o777).toBe(0o600);
  });

  it("re-checks symlink containment at write time and never leaks the secret in errors", async () => {
    const root = await makeTempDir("ask-secret-toctou-");
    const workspace = path.join(root, "ws");
    const outside = path.join(root, "outside");
    await mkdir(workspace);
    await mkdir(outside);
    await symlink(outside, path.join(workspace, "evil"));

    const secret = "ULTRA_SECRET_DO_NOT_LEAK_999";
    let caught: Error | undefined;
    try {
      await writeSecretToDestination(workspace, { kind: "file", path: "evil/out.txt" }, secret);
    } catch (error) {
      caught = error as Error;
    }
    expect(caught).toBeDefined();
    expect(caught?.message).not.toContain(secret);
    expect(await readdir(outside)).toEqual([]);
  });
});
