import { lstat, realpath } from "node:fs/promises";
import path from "node:path";

export interface ResolvedWorkspaceDestination {
  workspaceRootReal: string;
  relativePath: string;
  resolvedPath: string;
}

function isOutsideRoot(rootReal: string, targetPath: string): boolean {
  const rel = path.relative(rootReal, targetPath);
  return rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);
}

function isErrnoWithCode(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === code
  );
}

/**
 * Resolves a workspace-relative destination path and enforces strict containment
 * inside `workspaceCwd`'s canonical root, rejecting traversal, absolute paths,
 * symlink escapes, dangling symlinks, and directory targets.
 */
export async function resolveWorkspaceDestination(
  workspaceCwd: string,
  rawRelativePath: string,
): Promise<ResolvedWorkspaceDestination> {
  if (rawRelativePath.includes("\0")) {
    throw new Error("Destination path cannot contain null bytes");
  }
  const trimmed = rawRelativePath.trim();
  if (!trimmed) {
    throw new Error("Destination path must be a non-empty relative path");
  }
  if (path.isAbsolute(trimmed) || /^[A-Za-z]:[\\/]/.test(trimmed)) {
    throw new Error("Destination path must be relative to the workspace root");
  }

  const workspaceRootReal = await realpath(workspaceCwd);
  const candidate = path.resolve(workspaceRootReal, trimmed);
  const lexicalRelative = path.relative(workspaceRootReal, candidate);

  if (lexicalRelative === "") {
    throw new Error("Destination path cannot be the workspace root directory");
  }
  if (isOutsideRoot(workspaceRootReal, candidate)) {
    throw new Error("Destination path escapes workspace root");
  }

  const segments = lexicalRelative.split(path.sep);
  let current = workspaceRootReal;
  for (let index = 0; index < segments.length; index += 1) {
    current = path.join(current, segments[index]!);
    const isFinal = index === segments.length - 1;
    let info;
    try {
      info = await lstat(current);
    } catch (error) {
      if (isErrnoWithCode(error, "ENOENT")) {
        break;
      }
      throw error;
    }

    if (info.isSymbolicLink()) {
      let realTarget: string;
      try {
        realTarget = await realpath(current);
      } catch {
        throw new Error("Destination path escapes workspace root via dangling symlink");
      }
      if (isOutsideRoot(workspaceRootReal, realTarget)) {
        throw new Error("Destination path escapes workspace root via symlink");
      }
      if (isFinal) {
        throw new Error("Destination path must not be a symlink");
      }
      const targetInfo = await lstat(realTarget);
      if (!targetInfo.isDirectory()) {
        throw new Error("Destination parent is not a directory");
      }
      continue;
    }

    if (isFinal) {
      if (info.isDirectory()) {
        throw new Error("Destination path is a directory");
      }
    } else if (!info.isDirectory()) {
      throw new Error("Destination parent is not a directory");
    }
  }

  return {
    workspaceRootReal,
    relativePath: lexicalRelative.split(path.sep).join("/"),
    resolvedPath: candidate,
  };
}
