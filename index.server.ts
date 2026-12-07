import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  ASK_SECRET_SYSTEM_PROMPT,
  createAskSecretTool,
  handleDeclineSecret,
  handleSubmitSecret,
} from "./server/ask-secret-service";
import { PendingSecretStore } from "./server/secret-store";
import {
  declineSecretRpc,
  pendingSecretsSubscription,
  submitSecretRpc,
} from "./shared/secrets";

export default function contribute(server: PluginServerContext) {
  const store = new PendingSecretStore();
  const askSecretTool = createAskSecretTool(store, server.notifications);

  const unhookOpen = server.addHook("agent.open.before", async ({ request }) => {
    if (request.background || request.purpose === "history") {
      return;
    }
    return {
      ...request,
      appendSystemPrompt: [...(request.appendSystemPrompt ?? []), ASK_SECRET_SYSTEM_PROMPT],
      tools: [...request.tools, askSecretTool],
    };
  });

  const unhookClose = server.addHook("agent.close.after", async ({ agent }) => {
    store.clearAgent(agent.id);
  });

  const unhookArchive = server.addHook("agent.archive.after", async ({ agent }) => {
    store.clearAgent(agent.id);
  });

  server.handle(pendingSecretsSubscription, ({ agentId }, { push, signal }) => {
    const unsubscribe = store.subscribe(agentId, (requests) => {
      void push({ type: "snapshot", requests }).catch(() => {});
    });
    signal.addEventListener("abort", unsubscribe, { once: true });
  });

  server.handle(submitSecretRpc, async (input, { paseo }) => {
    return await handleSubmitSecret(store, input, paseo);
  });

  server.handle(declineSecretRpc, async (input, { paseo }) => {
    return await handleDeclineSecret(store, input, paseo);
  });

  return () => {
    unhookOpen();
    unhookClose();
    unhookArchive();
  };
}
