import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveWorkspaceDestination } from "../server/workspace-path";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("resolveWorkspaceDestination", () => {
  it("resolves valid relative paths inside the workspace", async () => {
    const workspace = await makeTempDir("ask-secret-ws-");
    const envDest = await resolveWorkspaceDestination(workspace, ".env");
    expect(envDest.relativePath).toBe(".env");
    expect(envDest.resolvedPath).toBe(path.join(envDest.workspaceRootReal, ".env"));

    const nestedDest = await resolveWorkspaceDestination(workspace, "config/secrets/api.key");
    expect(nestedDest.relativePath).toBe("config/secrets/api.key");
    expect(nestedDest.resolvedPath).toBe(
      path.join(nestedDest.workspaceRootReal, "config", "secrets", "api.key"),
    );
  });

  it("allows workspace cwd itself to be a symlink while containing paths inside it", async () => {
    const root = await makeTempDir("ask-secret-symlink-ws-");
    const realWorkspace = path.join(root, "real-ws");
    const linkedWorkspace = path.join(root, "linked-ws");
    await mkdir(realWorkspace);
    await symlink(realWorkspace, linkedWorkspace);

    const resolved = await resolveWorkspaceDestination(linkedWorkspace, ".env.local");
    expect(resolved.relativePath).toBe(".env.local");
    expect(resolved.resolvedPath).toBe(path.join(realWorkspace, ".env.local"));
  });

  it("rejects empty paths, root directory, null bytes, and absolute paths", async () => {
    const workspace = await makeTempDir("ask-secret-ws-");

    await expect(resolveWorkspaceDestination(workspace, "")).rejects.toThrow(/non-empty/i);
    await expect(resolveWorkspaceDestination(workspace, "   ")).rejects.toThrow(/non-empty/i);
    await expect(resolveWorkspaceDestination(workspace, ".")).rejects.toThrow(/workspace root/i);
    await expect(resolveWorkspaceDestination(workspace, "bad\0path")).rejects.toThrow(/null byte/i);
    await expect(resolveWorkspaceDestination(workspace, "/etc/passwd")).rejects.toThrow(/relative/i);
    await expect(resolveWorkspaceDestination(workspace, path.join(workspace, ".env"))).rejects.toThrow(
      /relative/i,
    );
    await expect(resolveWorkspaceDestination(workspace, "C:\\secrets\\.env")).rejects.toThrow(
      /relative/i,
    );
  });

  it("rejects .. traversal outside the workspace", async () => {
    const workspace = await makeTempDir("ask-secret-ws-");

    await expect(resolveWorkspaceDestination(workspace, "../outside.env")).rejects.toThrow(
      /escapes workspace/i,
    );
    await expect(resolveWorkspaceDestination(workspace, "sub/../../outside.env")).rejects.toThrow(
      /escapes workspace/i,
    );
  });

  it("rejects directory symlink escapes and file symlink escapes", async () => {
    const root = await makeTempDir("ask-secret-escape-");
    const workspace = path.join(root, "workspace");
    const outside = path.join(root, "outside");
    await mkdir(workspace);
    await mkdir(outside);

    await symlink(outside, path.join(workspace, "escape-dir"));
    await expect(
      resolveWorkspaceDestination(workspace, "escape-dir/stolen.env"),
    ).rejects.toThrow(/symlink|escapes workspace/i);

    const outsideFile = path.join(outside, "target.env");
    await writeFile(outsideFile, "FOO=bar\n");
    await symlink(outsideFile, path.join(workspace, ".env"));
    await expect(resolveWorkspaceDestination(workspace, ".env")).rejects.toThrow(
      /symlink|escapes workspace/i,
    );

    await symlink(path.join(outside, "nonexistent.env"), path.join(workspace, "dangling.env"));
    await expect(resolveWorkspaceDestination(workspace, "dangling.env")).rejects.toThrow(
      /symlink|escapes workspace/i,
    );
  });

  it("rejects internal symlinks and existing directories at the destination", async () => {
    const workspace = await makeTempDir("ask-secret-internal-");
    await mkdir(path.join(workspace, "dir-target"));
    await writeFile(path.join(workspace, "real.env"), "A=1\n");
    await symlink(path.join(workspace, "real.env"), path.join(workspace, "alias.env"));

    await expect(resolveWorkspaceDestination(workspace, "dir-target")).rejects.toThrow(/directory/i);
    await expect(resolveWorkspaceDestination(workspace, "alias.env")).rejects.toThrow(/symlink/i);
  });
});
