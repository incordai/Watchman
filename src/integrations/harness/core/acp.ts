// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  JsonRpcClient,
  type JsonRpcHandlers,
  type JsonRpcId,
  type JsonRpcMessage,
} from "./jsonRpc";
import type { PromptPart } from "./types";

export type { JsonRpcMessage };

export type AcpHandlers = {
  onNotification?: (method: string, params: unknown) => void;
  onRequest?: (
    id: number,
    method: string,
    params: unknown,
  ) => void | Promise<void>;
};

/** ACP JSON-RPC client — thin wrapper preserving the Cursor numeric-id API. */
export class AcpClient {
  private readonly rpc: JsonRpcClient;
  private readonly rawIds = new Map<number, JsonRpcId>();
  private nextRequestId = 1;

  constructor(
    sessionId: string,
    private readonly handlers: AcpHandlers,
  ) {
    const rpcHandlers: JsonRpcHandlers = {
      onNotification: (method, params) =>
        this.handlers.onNotification?.(method, params),
      onRequest: (id, method, params) => {
        if (this.handlers.onRequest) {
          const numeric = this.toNumericId(id);
          void this.handlers.onRequest(numeric, method, params);
          return;
        }
        void this.rpc
          .respondError(id, {
            code: -32601,
            message: `Method not found: ${method}`,
          })
          .catch(() => undefined);
      },
    };
    this.rpc = new JsonRpcClient(sessionId, rpcHandlers, {
      includeJsonrpc: true,
      label: "acp",
    });
  }

  private toNumericId(id: JsonRpcId): number {
    if (typeof id === "number" && Number.isFinite(id) && !this.rawIds.has(id)) {
      this.rawIds.set(id, id);
      return id;
    }
    while (this.rawIds.has(this.nextRequestId)) {
      this.nextRequestId += 1;
    }
    const numeric = this.nextRequestId++;
    this.rawIds.set(numeric, id);
    return numeric;
  }

  pushLine(line: string) {
    this.rpc.pushLine(line);
  }

  close(error?: Error) {
    this.rawIds.clear();
    this.rpc.close(error);
  }

  rejectPending(error?: Error) {
    this.rpc.rejectPending(error);
  }

  /**
   * `origin` says who wrote each part of a prompt, or who decided an answer, for the session
   * event log (`JsonRpcClient.request`); left out, the write is logged as Watchman's own.
   */
  request<T>(
    method: string,
    params?: unknown,
    timeoutMs = 0,
    origin?: PromptPart[],
  ): Promise<T> {
    return this.rpc.request<T>(method, params, timeoutMs, origin);
  }

  notify(method: string, params?: unknown, origin?: PromptPart[]): Promise<void> {
    return this.rpc.notify(method, params, origin);
  }

  respond(id: number, result: unknown, origin?: PromptPart[]): Promise<void> {
    const wireId = this.rawIds.get(id) ?? id;
    this.rawIds.delete(id);
    return this.rpc.respond(wireId, result, origin);
  }

  respondError(
    id: number,
    error: { code: number; message: string; data?: unknown },
  ): Promise<void> {
    const wireId = this.rawIds.get(id) ?? id;
    this.rawIds.delete(id);
    return this.rpc.respondError(wireId, error);
  }
}
