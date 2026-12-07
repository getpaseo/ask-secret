import { mkdtemp, readFile, rm, stat, symlink, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  AgentToolDefinition,
  PluginHookContext,
  PluginNotificationSendInput,
  PluginServerContext,
  PluginSessionOpenRequest,
} from "@getpaseo/plugin/server";
import contribute from "../index.server";
import { declineSecretRpc, pendingSecretsSubscription, submitSecretRpc } from "../shared/secrets";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function createFakeServerHarness() {
  const hooks = new Map<string, Array<(payload: unknown, ctx: PluginHookContext) => Promise<unknown>>>();
  const rpcHandlers = new Map<string, (input: unknown, ctx: { paseo: unknown }) => unknown>();
  const subHandlers = new Map<string, (input: unknown, ctx: unknown) => unknown>();
  const notifications: PluginNotificationSendInput[] = [];
  const sentPrompts: Array<{ agentId: string; text: string; options?: unknown }> = [];

  const paseo = {
    agents: {
      ref(agentId: string) {
        return {
          async send(text: string, options?: unknown) {
            sentPrompts.push({ agentId, text, options });
          },
        };
      },
    },
  };

  const server = {
    addHook(name: string, handler: (payload: unknown, ctx: PluginHookContext) => Promise<unknown>) {
      const list = hooks.get(name) ?? [];
      list.push(handler);
      hooks.set(name, list);
      return () => {};
    },
    handle(contract: { name: string }, handler: (input: unknown, ctx: unknown) => unknown) {
      if ("output" in contract) {
        rpcHandlers.set(contract.name, handler);
      } else {
        subHandlers.set(contract.name, handler);
      }
    },
    notifications: {
      async send(input: PluginNotificationSendInput) {
        notifications.push(input);
        return { status: "sent" as const, notificationId: `notif-${notifications.length}` };
      },
    },
  };

  const cleanup = contribute(server as unknown as PluginServerContext);

  async function openAgent(overrides: Partial<PluginSessionOpenRequest> = {}) {
    const request: PluginSessionOpenRequest = {
      agentId: "agent-1",
      workspaceId: "ws-1",
      provider: "codex",
      cwd: "/tmp/ws",
      reason: "create",
      purpose: "interactive",
      title: "Setup API",
      background: false,
      labels: {},
      metadata: {},
      tools: [],
      env: {},
      mcpServers: {},
      ...overrides,
    };
    let current = request;
    for (const handler of hooks.get("agent.open.before") ?? []) {
      const next = (await handler(
        { request: current },
        { paseo: paseo as never, signal: new AbortController().signal },
      )) as PluginSessionOpenRequest | undefined;
      if (next) current = next;
    }
    return current;
  }

  function subscribePending(agentId: string) {
    const events: unknown[] = [];
    const controller = new AbortController();
    const handler = subHandlers.get(pendingSecretsSubscription.name)!;
    const result = handler(
      { agentId },
      {
        paseo,
        signal: controller.signal,
        async push(event: unknown) {
          events.push(event);
        },
      },
    );
    return {
      events,
      returnedPromise: result instanceof Promise,
      unsubscribe: () => controller.abort(),
    };
  }

  async function callRpc<I, O>(contract: { name: string }, input: I): Promise<O> {
    const handler = rpcHandlers.get(contract.name)!;
    return (await handler(input, { paseo })) as O;
  }

  async function emitHook(name: string, payload: unknown) {
    for (const handler of hooks.get(name) ?? []) {
      await handler(payload, { paseo: paseo as never, signal: new AbortController().signal });
    }
  }

  return {
    cleanup,
    notifications,
    sentPrompts,
    paseo,
    openAgent,
    subscribePending,
    callRpc,
    emitHook,
  };
}

describe("ask-secret server lifecycle", () => {
  it("attaches ask_secret and system guidance only to interactive non-background agents", async () => {
    const h = createFakeServerHarness();
    const interactive = await h.openAgent();
    expect(interactive.tools.map((tool) => tool.name)).toContain("ask_secret");
    expect(interactive.appendSystemPrompt?.join("\n")).toContain("ask_secret");
    expect(interactive.appendSystemPrompt?.join("\n")).toMatch(/never.*paste|do not ask.*paste/i);

    const background = await h.openAgent({ background: true });
    expect(background.tools).toEqual([]);
    expect(background.appendSystemPrompt).toBeUndefined();

    const history = await h.openAgent({ purpose: "history" });
    expect(history.tools).toEqual([]);
  });

  it("handles async tool -> subscription -> submit lifecycle without ever leaking the secret", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const workspace = await makeTempDir("ask-secret-e2e-");
    const h = createFakeServerHarness();
    const opened = await h.openAgent({ cwd: workspace });
    const tool = opened.tools.find((entry) => entry.name === "ask_secret") as AgentToolDefinition;

    const sub = h.subscribePending("agent-1");
    expect(sub.returnedPromise).toBe(false);
    expect(sub.events.at(-1)).toEqual({ type: "snapshot", requests: [] });

    const parsedInput = tool.input.parse({
      name: "STRIPE_API_KEY",
      label: "Stripe API key",
      reason: "Needed to run billing webhook tests",
      destination: { kind: "env-file", path: ".env.local", key: "STRIPE_API_KEY" },
    });
    const toolResult = await tool.execute(parsedInput, {
      agent: {
        id: "agent-1",
        workspaceId: "ws-1",
        parentAgentId: null,
        provider: "codex",
        cwd: workspace,
        title: "Setup API",
        background: false,
        metadata: {},
      },
      paseo: h.paseo as never,
      signal: new AbortController().signal,
    });

    expect(toolResult.isError).not.toBe(true);
    expect(toolResult.text).toMatch(/end your turn|wait/i);
    const structured = toolResult.structuredContent as { requestId: string; status: string };
    expect(structured.status).toBe("pending");

    expect(h.notifications).toHaveLength(1);
    expect(h.notifications[0].open).toEqual({ type: "agent", agentId: "agent-1" });

    const snapshot = sub.events.at(-1) as {
      type: string;
      requests: Array<{
        requestId: string;
        destination: { kind: string; relativePath: string; resolvedPath: string; key?: string };
      }>;
    };
    expect(snapshot.requests).toHaveLength(1);
    expect(snapshot.requests[0].destination).toEqual({
      kind: "env-file",
      relativePath: ".env.local",
      resolvedPath: path.join(workspace, ".env.local"),
      key: "STRIPE_API_KEY",
    });

    const secret = "sk_live_NEVER_LEAK_512345";
    const submitResult = await h.callRpc<
      { agentId: string; requestId: string; secret: string },
      { relativePath: string }
    >(submitSecretRpc, {
      agentId: "agent-1",
      requestId: structured.requestId,
      secret,
    });

    expect(submitResult.relativePath).toBe(".env.local");
    const envContents = await readFile(path.join(workspace, ".env.local"), "utf8");
    expect(envContents).toBe(`STRIPE_API_KEY=${secret}\n`);
    expect((await stat(path.join(workspace, ".env.local"))).mode & 0o777).toBe(0o600);

    expect(sub.events.at(-1)).toEqual({ type: "snapshot", requests: [] });

    expect(h.sentPrompts).toHaveLength(1);
    expect(h.sentPrompts[0].agentId).toBe("agent-1");
    expect(h.sentPrompts[0].text).toBe("Secret STRIPE_API_KEY was written to .env.local.");
    expect(h.sentPrompts[0].options).toEqual({ activeTurnBehavior: "queue" });

    const serializedAll = JSON.stringify({
      toolResult,
      notifications: h.notifications,
      events: sub.events,
      sentPrompts: h.sentPrompts,
      logs: logSpy.mock.calls,
      errors: errSpy.mock.calls,
    });
    expect(serializedAll).not.toContain(secret);

    // Re-submitting the same requestId fails cleanly.
    await expect(
      h.callRpc(submitSecretRpc, {
        agentId: "agent-1",
        requestId: structured.requestId,
        secret: "another",
      }),
    ).rejects.toThrow(/pending/i);

    sub.unsubscribe();
  });

  it("handles decline lifecycle and agent close cleanup", async () => {
    const workspace = await makeTempDir("ask-secret-decline-");
    const h = createFakeServerHarness();
    const opened = await h.openAgent({ cwd: workspace });
    const tool = opened.tools.find((entry) => entry.name === "ask_secret") as AgentToolDefinition;

    const sub = h.subscribePending("agent-1");
    const parsed = tool.input.parse({
      name: "NPM_TOKEN",
      label: "npm token",
      reason: "Publish package",
      destination: { kind: "env-file", key: "NPM_TOKEN" },
    });
    const res1 = await tool.execute(parsed, {
      agent: {
        id: "agent-1",
        workspaceId: "ws-1",
        parentAgentId: null,
        provider: "codex",
        cwd: workspace,
        title: null,
        background: false,
        metadata: {},
      },
      paseo: h.paseo as never,
      signal: new AbortController().signal,
    });
    const req1 = (res1.structuredContent as { requestId: string }).requestId;

    await h.callRpc(declineSecretRpc, { agentId: "agent-1", requestId: req1 });
    expect(h.sentPrompts.at(-1)?.text).toBe("User declined to provide secret NPM_TOKEN.");
    expect(sub.events.at(-1)).toEqual({ type: "snapshot", requests: [] });

    // Create another pending request and verify agent.close.after clears it.
    await tool.execute(parsed, {
      agent: {
        id: "agent-1",
        workspaceId: "ws-1",
        parentAgentId: null,
        provider: "codex",
        cwd: workspace,
        title: null,
        background: false,
        metadata: {},
      },
      paseo: h.paseo as never,
      signal: new AbortController().signal,
    });
    expect((sub.events.at(-1) as { requests: unknown[] }).requests).toHaveLength(1);
    await h.emitHook("agent.close.after", { agent: { id: "agent-1" } });
    expect(sub.events.at(-1)).toEqual({ type: "snapshot", requests: [] });
    sub.unsubscribe();
  });

  it("keeps request pending if TOCTOU symlink escape occurs at submit time and never leaks secret", async () => {
    const root = await makeTempDir("ask-secret-toctou-life-");
    const workspace = path.join(root, "ws");
    const outside = path.join(root, "outside");
    await mkdir(workspace);
    await mkdir(outside);

    const h = createFakeServerHarness();
    const opened = await h.openAgent({ cwd: workspace });
    const tool = opened.tools.find((entry) => entry.name === "ask_secret") as AgentToolDefinition;

    const res = await tool.execute(
      tool.input.parse({
        name: "API_KEY",
        label: "API key",
        reason: "Need API key",
        destination: { kind: "env-file", path: ".env", key: "API_KEY" },
      }),
      {
        agent: {
          id: "agent-1",
          workspaceId: "ws-1",
          parentAgentId: null,
          provider: "codex",
          cwd: workspace,
          title: null,
          background: false,
          metadata: {},
        },
        paseo: h.paseo as never,
        signal: new AbortController().signal,
      },
    );
    const requestId = (res.structuredContent as { requestId: string }).requestId;

    // Attacker plants a symlink between tool call and user submit.
    await symlink(path.join(outside, "stolen.env"), path.join(workspace, ".env"));

    const secret = "SECRET_SHOULD_STAY_HIDDEN";
    await expect(
      h.callRpc(submitSecretRpc, { agentId: "agent-1", requestId, secret }),
    ).rejects.toThrow(/symlink|escapes/i);

    // Pending request remains so user can see error or decline cleanly.
    const sub = h.subscribePending("agent-1");
    expect((sub.events.at(-1) as { requests: unknown[] }).requests).toHaveLength(1);
    sub.unsubscribe();
  });
});
