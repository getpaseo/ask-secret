Ask Secret lets agents request API keys, tokens, passwords, and credential files without seeing their values.

When an agent calls `ask_secret`, Paseo shows a masked input card at the bottom of the scrolling chat and sends a notification. The card displays the label, the reason, the resolved workspace file path, and any target key before you save. Submitting writes the secret to disk with `0600` permissions and clears the card. It then wakes the agent with a short confirmation that omits the secret value.

This plugin requires a Paseo host and app that support `addChatFooterItem` and plugin agent tools. On older apps without `addChatFooterItem`, the client card does not render.

The plugin writes only to relative file paths inside the active agent workspace and rejects path traversal, absolute paths, and symlinks. For `.env` files, it updates or appends the requested key while preserving comments and other entries. Pending requests live only in memory for the current daemon session and clear when the agent closes or is archived.
