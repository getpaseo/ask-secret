import type { PluginClientContext } from "@getpaseo/plugin/client";
import { SecretRequestFooter } from "./client/secret-request-card";

export default function contribute(client: PluginClientContext) {
  if (!client.addChatFooterItem) {
    return () => {};
  }
  return client.addChatFooterItem({
    id: "ask-secret",
    Component: SecretRequestFooter,
  });
}
