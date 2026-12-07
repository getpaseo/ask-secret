import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const EnvKeySchema = z
  .string()
  .trim()
  .regex(
    /^[A-Za-z_][A-Za-z0-9_]*$/,
    "Environment variable key must match [A-Za-z_][A-Za-z0-9_]*",
  );

export const SecretDestinationInputSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("env-file"),
    path: z
      .string()
      .min(1)
      .default(".env")
      .describe("Relative workspace path to the .env file (defaults to .env)."),
    key: EnvKeySchema.describe("Environment variable key to upsert in the .env file."),
  }),
  z.object({
    kind: z.literal("file"),
    path: z
      .string()
      .min(1)
      .describe("Relative workspace path where the raw secret value will be written."),
  }),
]);

export type SecretDestinationInput = z.infer<typeof SecretDestinationInputSchema>;

export const PendingSecretDestinationSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("env-file"),
    relativePath: z.string(),
    resolvedPath: z.string(),
    key: z.string(),
  }),
  z.object({
    kind: z.literal("file"),
    relativePath: z.string(),
    resolvedPath: z.string(),
  }),
]);

export type PendingSecretDestination = z.infer<typeof PendingSecretDestinationSchema>;

export const PendingSecretRequestSchema = z.object({
  requestId: z.string(),
  agentId: z.string(),
  name: z.string(),
  label: z.string(),
  reason: z.string(),
  destination: PendingSecretDestinationSchema,
  createdAt: z.string(),
});

export type PendingSecretRequest = z.infer<typeof PendingSecretRequestSchema>;

export const pendingSecretsSubscription = defineSubscription({
  name: "secrets.pending",
  input: z.object({
    agentId: z.string().min(1),
  }),
  event: z.object({
    type: z.literal("snapshot"),
    requests: z.array(PendingSecretRequestSchema),
  }),
});

export const submitSecretRpc = defineRpc({
  name: "secrets.submit",
  input: z.object({
    agentId: z.string().min(1),
    requestId: z.string().min(1),
    secret: z.string().min(1, "Enter a secret value before submitting."),
  }),
  output: z.object({
    relativePath: z.string(),
    warning: z.string().optional(),
  }),
});

export const declineSecretRpc = defineRpc({
  name: "secrets.decline",
  input: z.object({
    agentId: z.string().min(1),
    requestId: z.string().min(1),
  }),
  output: z.object({
    declined: z.literal(true),
    warning: z.string().optional(),
  }),
});
