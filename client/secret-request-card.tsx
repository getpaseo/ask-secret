import {
  type PluginChatFooterItemProps,
  useRpc,
  useSubscription,
} from "@getpaseo/plugin/client";
import { Icon, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  declineSecretRpc,
  pendingSecretsSubscription,
  submitSecretRpc,
  type PendingSecretRequest,
} from "../shared/secrets";
import { formatDestinationHeadline, validateSecretDraft } from "./secret-helpers";

type OptionalMessage = string | null;

interface SecretRequestCardProps {
  request: PendingSecretRequest;
  theme: PluginChatFooterItemProps["theme"];
  layout: PluginChatFooterItemProps["layout"];
}

function SecretRequestCard({ request, theme, layout }: SecretRequestCardProps) {
  const toast = useToast();
  const submitSecret = useRpc(submitSecretRpc);
  const declineSecret = useRpc(declineSecretRpc);

  const [secret, setSecret] = useState("");
  const [revealed, setRevealed] = useState(false);
  const [validationError, setValidationError] = useState<OptionalMessage>(null);

  const styles = useMemo(() => createStyles(theme, layout), [theme, layout]);

  const submitMutation = useMutation({
    mutationFn: async (value: string) =>
      await submitSecret({
        agentId: request.agentId,
        requestId: request.requestId,
        secret: value,
      }),
    onSuccess: (result) => {
      setSecret("");
      setRevealed(false);
      setValidationError(null);
      if (result.warning) {
        toast.show(result.warning, { variant: "warning" });
      }
    },
  });

  const declineMutation = useMutation({
    mutationFn: async () =>
      await declineSecret({
        agentId: request.agentId,
        requestId: request.requestId,
      }),
    onSuccess: (result) => {
      setSecret("");
      setRevealed(false);
      setValidationError(null);
      if (result.warning) {
        toast.show(result.warning, { variant: "warning" });
      }
    },
  });

  const isBusy = submitMutation.isPending || declineMutation.isPending;

  const handleChangeSecret = useCallback(
    (value: string) => {
      setSecret(value);
      if (validationError) {
        setValidationError(null);
      }
      if (submitMutation.error) {
        submitMutation.reset();
      }
    },
    [submitMutation, validationError],
  );

  const handleToggleReveal = useCallback(() => {
    setRevealed((current) => !current);
  }, []);

  const handleSubmit = useCallback(() => {
    if (isBusy) return;
    const error = validateSecretDraft(secret);
    if (error) {
      setValidationError(error);
      return;
    }
    setValidationError(null);
    submitMutation.mutate(secret);
  }, [isBusy, secret, submitMutation]);

  const handleDecline = useCallback(() => {
    if (isBusy) return;
    setValidationError(null);
    declineMutation.mutate();
  }, [declineMutation, isBusy]);

  const errorMessage =
    validationError ??
    (submitMutation.error instanceof Error
      ? submitMutation.error.message
      : declineMutation.error instanceof Error
        ? declineMutation.error.message
        : null);

  return (
    <View style={styles.card} testID={`ask-secret-card-${request.requestId}`}>
      <View style={styles.headerRow}>
        <View style={styles.headerTitleGroup}>
          <Icon name="KeyRound" size={16} color={theme.colors.accent} />
          <Text style={styles.title} numberOfLines={2}>
            {request.label}
          </Text>
        </View>
        {request.name !== request.label ? (
          <View style={styles.namePill}>
            <Text style={styles.namePillText} numberOfLines={1}>
              {request.name}
            </Text>
          </View>
        ) : null}
      </View>

      <Text style={styles.reason}>{request.reason}</Text>

      <View style={styles.destinationBox}>
        <View style={styles.destinationHeader}>
          <Icon name="FileKey" size={14} color={theme.colors.foregroundMuted} />
          <Text style={styles.destinationHeadline} selectable>
            {formatDestinationHeadline(request.destination)}
          </Text>
        </View>
        <Text style={styles.destinationResolved} selectable>
          {request.destination.resolvedPath}
        </Text>
      </View>

      <View
        style={[
          styles.inputRow,
          errorMessage ? { borderColor: theme.colors.statusDanger } : null,
        ]}
      >
        <TextInput
          value={secret}
          onChangeText={handleChangeSecret}
          secureTextEntry={!revealed}
          placeholder={`Enter ${request.name}`}
          placeholderTextColor={theme.colors.foregroundMuted}
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="off"
          editable={!isBusy}
          returnKeyType="done"
          onSubmitEditing={handleSubmit}
          accessibilityLabel={`${request.label} value`}
          style={styles.input}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={revealed ? "Hide secret" : "Show secret"}
          onPress={handleToggleReveal}
          disabled={isBusy}
          style={styles.revealButton}
        >
          <Icon
            name={revealed ? "EyeOff" : "Eye"}
            size={16}
            color={theme.colors.foregroundMuted}
          />
        </Pressable>
      </View>

      {errorMessage ? <Text style={styles.errorText}>{errorMessage}</Text> : null}

      <View style={styles.actionsRow}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Decline ${request.label}`}
          onPress={handleDecline}
          disabled={isBusy}
          style={({ pressed }) => [
            styles.secondaryButton,
            pressed && !isBusy ? styles.pressed : null,
            isBusy ? styles.disabled : null,
          ]}
        >
          <Text style={styles.secondaryButtonText}>
            {declineMutation.isPending ? "Declining..." : "Decline"}
          </Text>
        </Pressable>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Save ${request.label}`}
          onPress={handleSubmit}
          disabled={isBusy}
          style={({ pressed }) => [
            styles.primaryButton,
            pressed && !isBusy ? styles.pressed : null,
            isBusy || secret.length === 0 ? styles.disabled : null,
          ]}
        >
          <Text style={styles.primaryButtonText}>
            {submitMutation.isPending ? "Saving..." : "Save secret"}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

function AgentSecretFooter({ agentId, theme, layout }: PluginChatFooterItemProps) {
  const [requests, setRequests] = useState<PendingSecretRequest[]>([]);

  useSubscription(
    pendingSecretsSubscription,
    { agentId },
    (event) => {
      if (event.type === "snapshot") {
        setRequests(event.requests);
      }
    },
  );

  if (requests.length === 0) {
    return null;
  }

  return (
    <View style={stackStyles.stack}>
      {requests.map((request) => (
        <SecretRequestCard
          key={request.requestId}
          request={request}
          theme={theme}
          layout={layout}
        />
      ))}
    </View>
  );
}

export function SecretRequestFooter(props: PluginChatFooterItemProps) {
  return <AgentSecretFooter key={props.agentId} {...props} />;
}

const stackStyles = StyleSheet.create({
  stack: {
    marginTop: 8,
    gap: 10,
  },
});

function createStyles(
  theme: PluginChatFooterItemProps["theme"],
  layout: PluginChatFooterItemProps["layout"],
) {
  const monoFont = layout.platform === "ios" ? "Menlo" : "monospace";
  const buttonHeight = layout.compact ? 38 : 34;

  return StyleSheet.create({
    card: {
      padding: layout.compact ? 12 : 14,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: theme.colors.border,
      backgroundColor: theme.colors.surface1,
      gap: 10,
    },
    headerRow: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: 8,
    },
    headerTitleGroup: {
      flex: 1,
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      minWidth: 0,
    },
    title: {
      flex: 1,
      color: theme.colors.foreground,
      fontSize: 14,
      fontWeight: "600",
    },
    namePill: {
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: 6,
      backgroundColor: theme.colors.surface2,
      borderWidth: 1,
      borderColor: theme.colors.border,
      maxWidth: "45%",
    },
    namePillText: {
      color: theme.colors.foregroundMuted,
      fontSize: 11,
      fontFamily: monoFont,
    },
    reason: {
      color: theme.colors.foregroundMuted,
      fontSize: 13,
      lineHeight: 18,
    },
    destinationBox: {
      paddingHorizontal: 10,
      paddingVertical: 8,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: theme.colors.border,
      backgroundColor: theme.colors.surface2,
      gap: 4,
    },
    destinationHeader: {
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
    },
    destinationHeadline: {
      flex: 1,
      color: theme.colors.foreground,
      fontSize: 12,
      fontWeight: "600",
      fontFamily: monoFont,
    },
    destinationResolved: {
      color: theme.colors.foregroundMuted,
      fontSize: 11,
      fontFamily: monoFont,
    },
    inputRow: {
      flexDirection: "row",
      alignItems: "center",
      borderRadius: 8,
      borderWidth: 1,
      borderColor: theme.colors.border,
      backgroundColor: theme.colors.surface0,
      paddingLeft: 10,
      paddingRight: 4,
      minHeight: 40,
      gap: 4,
    },
    input: {
      flex: 1,
      color: theme.colors.foreground,
      fontSize: 14,
      paddingVertical: 8,
      minWidth: 0,
    },
    revealButton: {
      minWidth: 32,
      minHeight: 32,
      alignItems: "center",
      justifyContent: "center",
      borderRadius: 6,
    },
    errorText: {
      color: theme.colors.statusDanger,
      fontSize: 12,
      lineHeight: 16,
    },
    actionsRow: {
      flexDirection: "row",
      justifyContent: "flex-end",
      alignItems: "center",
      gap: 8,
    },
    secondaryButton: {
      minHeight: buttonHeight,
      paddingHorizontal: 12,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: theme.colors.border,
      backgroundColor: theme.colors.surface0,
      alignItems: "center",
      justifyContent: "center",
    },
    secondaryButtonText: {
      color: theme.colors.foreground,
      fontSize: 13,
      fontWeight: "500",
    },
    primaryButton: {
      minHeight: buttonHeight,
      paddingHorizontal: 14,
      borderRadius: 8,
      backgroundColor: theme.colors.accent,
      alignItems: "center",
      justifyContent: "center",
    },
    primaryButtonText: {
      color: theme.colors.accentForeground,
      fontSize: 13,
      fontWeight: "600",
    },
    pressed: {
      opacity: 0.85,
    },
    disabled: {
      opacity: 0.5,
    },
  });
}
