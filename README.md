# Ask Secret

Ask Secret is an official Paseo plugin that keeps secrets out of model context, chat logs, and plugin storage.

## How it works

The plugin attaches an `ask_secret` tool and system prompt guidance when an interactive agent opens.

1. An agent calls `ask_secret` with a name, a label, a reason, and a workspace destination.
2. The plugin resolves the destination path inside the agent workspace, stores the pending request in memory, and sends a notification.
3. The tool returns immediately so the agent ends its turn and waits.
4. A masked input card appears at the bottom of the scrolling chat through `client.addChatFooterItem`.
5. You inspect the resolved destination path and key, type the secret, and select Save secret or Decline.
6. The daemon writes the secret to disk with `0600` permissions, removes the card, and wakes the agent with a non-secret confirmation.

## Security guarantees

The submitted secret value stays between the Paseo app input and the daemon file writer.

- The plugin never returns the secret from `ask_secret`, never includes it in agent follow-up messages, and never logs it.
- Pending requests stay in memory only and never persist secret values to disk.
- Destination validation resolves canonical paths and rejects `..` traversal, absolute paths, symlink escapes, dangling symlinks, and directory targets.
- File writes use a temporary file in the target directory with `0600` permissions before replacing the destination atomically.
- Updates to `.env` files preserve comments, blank lines, `export` prefixes, and unrelated keys while quoting special characters safely.
- The chat footer card shows the exact resolved file path and key before you submit.

## Tool contract

The `ask_secret` tool accepts two destination shapes inside the agent workspace.

```json
{
  "name": "STRIPE_API_KEY",
  "label": "Stripe API key",
  "reason": "Needed to verify Stripe webhook signatures in tests",
  "destination": {
    "kind": "env-file",
    "path": ".env.local",
    "key": "STRIPE_API_KEY"
  }
}
```

Use `{ "kind": "file", "path": "certs/dev.pem" }` when the agent needs a raw credential file instead of a `.env` entry. For `env-file`, `path` defaults to `.env`.

## Compatibility and SDK dependency

This plugin uses the scrolling `client.addChatFooterItem` API introduced alongside Paseo chat footer support.

- If a Paseo app does not provide `client.addChatFooterItem`, `index.client.tsx` exits without registering the card.
- Because `addChatFooterItem` is not yet published in the npm `@getpaseo/plugin` package, `package.json` keeps the released SDK range clean.
- To typecheck locally before that SDK release lands on npm, pack `@getpaseo/plugin` from the Paseo chat footer branch. Then install the tarball with `npm install --no-save`.

## Development

Run the following commands from the repository root to install dependencies, typecheck, and run tests.

1. Install dependencies with `npm install`.
2. If your installed `@getpaseo/plugin` package predates `addChatFooterItem`, install a packed local SDK tarball with `npm install --no-save <path-to-tarball>`.
3. Run `npm run typecheck`.
4. Run `npm test`.
5. Install the local directory into a Paseo daemon with `paseo plugin install /absolute/path/to/ask-secret`.
