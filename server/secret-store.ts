import { randomUUID } from "node:crypto";
import type {
  PendingSecretDestination,
  PendingSecretRequest,
  SecretDestinationInput,
} from "../shared/secrets";

export interface StoredSecretRequest {
  request: PendingSecretRequest;
  workspaceCwd: string;
  destinationInput: SecretDestinationInput;
}

type AgentRequestListener = (requests: PendingSecretRequest[]) => void;

/**
 * Ephemeral in-memory registry of pending secret requests per agent.
 * Never holds submitted secret values and never persists to disk.
 */
export class PendingSecretStore {
  private readonly byAgent = new Map<string, StoredSecretRequest[]>();
  private readonly listeners = new Map<string, Set<AgentRequestListener>>();
  private readonly inFlight = new Set<string>();

  createRequest(input: {
    agentId: string;
    workspaceCwd: string;
    name: string;
    label: string;
    reason: string;
    destination: PendingSecretDestination;
    destinationInput: SecretDestinationInput;
  }): PendingSecretRequest {
    const request: PendingSecretRequest = {
      requestId: randomUUID(),
      agentId: input.agentId,
      name: input.name,
      label: input.label,
      reason: input.reason,
      destination: input.destination,
      createdAt: new Date().toISOString(),
    };
    const existing = this.byAgent.get(input.agentId) ?? [];
    existing.push({
      request,
      workspaceCwd: input.workspaceCwd,
      destinationInput: input.destinationInput,
    });
    this.byAgent.set(input.agentId, existing);
    this.notify(input.agentId);
    return request;
  }

  getPending(agentId: string): PendingSecretRequest[] {
    return (this.byAgent.get(agentId) ?? []).map((entry) => entry.request);
  }

  findRequest(agentId: string, requestId: string): StoredSecretRequest | undefined {
    return (this.byAgent.get(agentId) ?? []).find((entry) => entry.request.requestId === requestId);
  }

  claimInFlight(requestId: string): boolean {
    if (this.inFlight.has(requestId)) {
      return false;
    }
    this.inFlight.add(requestId);
    return true;
  }

  releaseInFlight(requestId: string): void {
    this.inFlight.delete(requestId);
  }

  removeRequest(agentId: string, requestId: string): StoredSecretRequest | undefined {
    const list = this.byAgent.get(agentId);
    if (!list) return undefined;
    const index = list.findIndex((entry) => entry.request.requestId === requestId);
    if (index === -1) return undefined;
    const [removed] = list.splice(index, 1);
    if (list.length === 0) {
      this.byAgent.delete(agentId);
    }
    this.notify(agentId);
    return removed;
  }

  clearAgent(agentId: string): void {
    if (!this.byAgent.has(agentId)) return;
    this.byAgent.delete(agentId);
    this.notify(agentId);
  }

  subscribe(agentId: string, listener: AgentRequestListener): () => void {
    let set = this.listeners.get(agentId);
    if (!set) {
      set = new Set();
      this.listeners.set(agentId, set);
    }
    set.add(listener);
    listener(this.getPending(agentId));
    return () => {
      const current = this.listeners.get(agentId);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) {
        this.listeners.delete(agentId);
      }
    };
  }

  private notify(agentId: string): void {
    const set = this.listeners.get(agentId);
    if (!set) return;
    const snapshot = this.getPending(agentId);
    for (const listener of set) {
      listener(snapshot);
    }
  }
}
