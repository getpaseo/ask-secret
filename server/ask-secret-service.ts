import type { PaseoApi } from "@getpaseo/client";
import {
  defineAgentTool,
  type AgentToolDefinition,
  type PluginNotifications,
} from "@getpaseo/plugin/server";
import { z } from "zod";
import {
  SecretDestinationInputSchema,
  type PendingSecretDestination,
} from "../shared/secrets";
import { writeSecretToDestination } from "./secret-writer";
import type { PendingSecretStore } from "./secret-store";
import { resolveWorkspaceDestination } from "./workspace-path";

export const ASK_SECRET_SYSTEM_PROMPT = [
  "When you need an API key, token, password, or credential file from the user, call the `ask_secret` tool.",
  "Never ask the user to paste secrets or credentials directly into chat.",
  "After calling `ask_secret`, end your turn immediately and wait for the follow-up message confirming the secret was written or declined.",
].join(" ");

const AskSecretToolInputSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .describe("Short identifier for the secret, such as STRIPE_API_KEY."),
  label: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .describe("Human-readable label displayed on the secret entry card."),
  reason: z
    .string()
    .trim()
    .min(1)
    .max(240)
    .describe("Brief explanation of why this secret is needed."),
  destination: SecretDestinationInputSchema.describe(
    "Workspace-contained file destination where the secret will be saved.",
  ),
});

function formatDestinationSummary(destination: PendingSecretDestination): string {
  return destination.kind === "env-file"
    ? `${destination.key} in ${destination.relativePath}`
    : destination.relativePath;
}

export function createAskSecretTool(
  store: PendingSecretStore,
  notifications: PluginNotifications,
): AgentToolDefinition {
  return defineAgentTool({
    name: "ask_secret",
    title: "Ask user for a secret",
    description:
      "Request a secret out-of-band via Paseo's masked chat card and write it directly to a workspace file without exposing its value to the model.",
    input: AskSecretToolInputSchema,
    async execute(input, { agent }) {
      const resolved = await resolveWorkspaceDestination(agent.cwd, input.destination.path);
      const destination: PendingSecretDestination =
        input.destination.kind === "env-file"
          ? {
              kind: "env-file",
              relativePath: resolved.relativePath,
              resolvedPath: resolved.resolvedPath,
              key: input.destination.key,
            }
          : {
              kind: "file",
              relativePath: resolved.relativePath,
              resolvedPath: resolved.resolvedPath,
            };

      const request = store.createRequest({
        agentId: agent.id,
        workspaceCwd: agent.cwd,
        name: input.name,
        label: input.label,
        reason: input.reason,
        destination,
        destinationInput: input.destination,
      });

      const summary = formatDestinationSummary(destination);
      try {
        await notifications.send({
          title: `Secret requested: ${input.label}`,
          body: `${input.reason} (${summary})`,
          key: `ask-secret:${agent.id}:${request.requestId}`,
          open: { type: "agent", agentId: agent.id },
          data: {
            kind: "ask-secret",
            agentId: agent.id,
            requestId: request.requestId,
          },
        });
      } catch {
        // Notification delivery is best-effort; the chat footer card remains active.
      }

      return {
        text: `Secret request "${input.name}" is pending user input in the chat footer for ${summary}. End your turn now and wait for the follow-up message once the user submits or declines.`,
        structuredContent: {
          requestId: request.requestId,
          status: "pending",
          destination,
        },
      };
    },
  });
}

async function wakeAgent(
  paseo: PaseoApi,
  agentId: string,
  message: string,
): Promise<string | undefined> {
  try {
    await paseo.agents.ref(agentId).send(message, { activeTurnBehavior: "queue" });
    return undefined;
  } catch {
    return "The action completed, but notifying the agent failed.";
  }
}

export async function handleSubmitSecret(
  store: PendingSecretStore,
  input: { agentId: string; requestId: string; secret: string },
  paseo: PaseoApi,
): Promise<{ relativePath: string; warning?: string }> {
  if (!store.claimInFlight(input.requestId)) {
    throw new Error("Secret request is already being processed");
  }

  try {
    const entry = store.findRequest(input.agentId, input.requestId);
    if (!entry) {
      throw new Error("Secret request is no longer pending");
    }

    const written = await writeSecretToDestination(
      entry.workspaceCwd,
      entry.destinationInput,
      input.secret,
    );

    store.removeRequest(input.agentId, input.requestId);

    const warning = await wakeAgent(
      paseo,
      input.agentId,
      `Secret ${entry.request.name} was written to ${written.relativePath}.`,
    );

    return warning ? { relativePath: written.relativePath, warning } : { relativePath: written.relativePath };
  } finally {
    store.releaseInFlight(input.requestId);
  }
}

export async function handleDeclineSecret(
  store: PendingSecretStore,
  input: { agentId: string; requestId: string },
  paseo: PaseoApi,
): Promise<{ declined: true; warning?: string }> {
  if (!store.claimInFlight(input.requestId)) {
    throw new Error("Secret request is already being processed");
  }

  try {
    const removed = store.removeRequest(input.agentId, input.requestId);
    if (!removed) {
      throw new Error("Secret request is no longer pending");
    }

    const warning = await wakeAgent(
      paseo,
      input.agentId,
      `User declined to provide secret ${removed.request.name}.`,
    );

    return warning ? { declined: true, warning } : { declined: true };
  } finally {
    store.releaseInFlight(input.requestId);
  }
}
