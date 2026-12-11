import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { randomUUID } from 'node:crypto';
import type { Express, Request, Response } from 'express';
import {
  createMcpHandler,
  UnsupportedProtocolVersionError,
  type McpHttpHandler,
} from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { GracefulShutdownService } from '../../../common/scheduler/services/graceful-shutdown.service';
import { ClsContextService } from '../../../common/logger/cls-context.service';
import { toMcpAuthContext, type McpAuthenticatedRequest } from '../auth/mcp-auth.middleware';
import { McpAuthMiddleware } from '../auth/mcp-auth.middleware';
import { firstHeaderValue } from '../http-headers.util';
import { McpInstructionsService } from '../instructions/mcp-instructions.service';
import { MCP_LOG_CONTEXT_KEY, type McpLogContext } from '../observability/mcp-log-context';
import { McpSdkServerFactory } from '../sdk/mcp-sdk-server.factory';

// Above query_data_mart's 3-min deadline so the global socket-idle timeout (SERVER_TIMEOUT_MS)
// doesn't blunt-reset a computing MCP call before it can return a clean query_timeout. LB (1h) caps.
export const MCP_REQUEST_SOCKET_TIMEOUT_MS = 4 * 60_000;

// Modern protocol revisions ODM explicitly promises to serve. Keep this contract literal rather
// than deriving it from the installed SDK: if an SDK upgrade drops one of these revisions, its
// rejection must become an ERROR. Legacy revisions belong to the fallback path and must not page
// when a malformed modern envelope claims one of them.
const REQUIRED_MODERN_PROTOCOL_VERSIONS = new Set<string>(['2026-07-28']);

/**
 * Mounts /mcp directly on the underlying Express app instead of as a NestJS controller.
 * createMcpHandler (protocol 2026-07-28 support, with automatic 2024-2025 fallback via
 * `legacy: 'stateless'`) is a web-standard `{fetch}` handler, not a NestJS-shaped one — see
 * docs/protocol-versions.md and docs/serving/express.md in the modelcontextprotocol/typescript-sdk
 * repo. Auth (McpAuthMiddleware), CLS logging context, the socket-timeout override, and
 * request/response logging are ported here from the retired McpTransportController /
 * McpAuthGuard / McpAuthExceptionFilter, since none of that NestJS wiring reaches a raw-mounted
 * route.
 */
@Injectable()
export class McpHttpEntryService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(McpHttpEntryService.name);
  private handler?: McpHttpHandler;
  private handlerClosePromise?: Promise<void>;

  constructor(
    private readonly adapterHost: HttpAdapterHost,
    private readonly authMiddleware: McpAuthMiddleware,
    private readonly serverFactory: McpSdkServerFactory,
    private readonly instructionsService: McpInstructionsService,
    private readonly clsContextService: ClsContextService,
    private readonly gracefulShutdownService: GracefulShutdownService
  ) {}

  onModuleInit(): void {
    // Idempotent: a second call (double app.init(), hot-reload tooling) would otherwise register a
    // second `/mcp` route that Express never reaches (the first never calls `next()`) while `this.handler`
    // gets reassigned to the new, never-serving instance — silently leaking the one actually in use.
    if (this.handler) {
      return;
    }

    const express = this.adapterHost.httpAdapter.getInstance<Express>();

    this.handler = createMcpHandler(
      ({ authInfo, era }) => {
        const context = toMcpAuthContext(authInfo);
        return this.serverFactory.create(
          context,
          this.instructionsService.getInstructions(context.integration),
          { era, notifyToolsChanged: () => this.handler?.notify.toolsChanged() }
        );
      },
      { onerror: error => this.onTransportError(error) }
    );
    const nodeHandler = toNodeHandler(this.handler, {
      onerror: error => this.onTransportError(error),
    });

    express.all(
      '/mcp',
      this.authMiddleware.handle,
      (request: McpAuthenticatedRequest, response: Response) =>
        this.handleRequest(request, response, nodeHandler)
    );
  }

  async onModuleDestroy(): Promise<void> {
    // Idempotent (a no-op if some other shutdown path already called it): waits for in-flight
    // requests registered with GracefulShutdownService — including MCP calls, see handleRequest
    // below — to finish (or the configured timeout) before this handler is closed, the same
    // guarantee ActiveRequestInterceptor gives every Nest-routed endpoint. Without it, a rolling
    // deploy could abort a multi-minute query_data_mart call mid-query instead of draining it.
    await this.gracefulShutdownService.initiateShutdown();
    await this.closeTransport();
  }

  /**
   * Closes the MCP transport once, terminating long-lived subscription streams and any remaining
   * exchanges. The `owox serve` shutdown path calls this after tracked requests have drained but
   * before awaiting `httpServer.close()`, because an open SSE response otherwise keeps that server
   * promise pending and prevents Nest lifecycle hooks from running.
   */
  async closeTransport(): Promise<void> {
    const handler = this.handler;
    if (!handler) {
      return;
    }

    this.handlerClosePromise ??= Promise.resolve().then(() => handler.close());
    await this.handlerClosePromise;
  }

  private async handleRequest(
    request: McpAuthenticatedRequest,
    response: Response,
    nodeHandler: (req: Request, res: Response, body?: unknown) => Promise<void>
  ): Promise<void> {
    if (typeof request.setTimeout === 'function') {
      request.setTimeout(MCP_REQUEST_SOCKET_TIMEOUT_MS);
    }

    const requestId = randomUUID();
    const requestSessionId = this.getRequestedSessionId(request);
    const mcpContext = toMcpAuthContext(request.auth);

    // /mcp is mounted directly on Express, outside ActiveRequestInterceptor's reach (it only wraps
    // Nest-routed requests) — register ordinary exchanges so shutdown drains tool calls. A modern
    // subscriptions/listen response is intentionally long-lived, however: handler.close() owns
    // terminating those streams after the drain. Registering one here would deadlock shutdown
    // until its timeout because onModuleDestroy() waits for active processes before close().
    const processId = this.isLongLivedSubscription(request.body) ? undefined : `mcp-${requestId}`;
    if (processId) {
      this.gracefulShutdownService.registerActiveProcess(processId);
    }

    try {
      await this.clsContextService.runWithContext(
        MCP_LOG_CONTEXT_KEY,
        {
          projectId: mcpContext.projectId,
          userId: mcpContext.userId,
          clientId: mcpContext.clientId,
          sessionId: requestSessionId,
          requestId,
          protocolVersion: firstHeaderValue(request, 'mcp-protocol-version'),
          userAgent: firstHeaderValue(request, 'user-agent'),
          clientVendor: firstHeaderValue(request, 'x-anthropic-client'),
          traceparent: firstHeaderValue(request, 'traceparent'),
        },
        async () => {
          const startedAt = Date.now();
          const rpc = this.getJsonRpcSummary(request.body);

          this.logger.debug('MCP request received', {
            method: request.method,
            url: request.originalUrl ?? request.url,
            requestSessionId,
            accept: request.headers?.accept,
            contentType: request.headers?.['content-type'],
            rpc,
            projectId: mcpContext.projectId,
            clientId: mcpContext.clientId,
          });

          if (typeof response.once === 'function') {
            response.once('finish', () => {
              const metadata = {
                statusCode: response.statusCode,
                durationMs: Date.now() - startedAt,
                contentType: response.getHeader('content-type'),
                requestSessionId,
                responseSessionId: response.getHeader('mcp-session-id'),
                rpc,
                projectId: mcpContext.projectId,
                userId: mcpContext.userId,
                clientId: mcpContext.clientId,
                requestId,
              };

              if (
                response.statusCode >= 400 &&
                !this.isExpectedStandaloneSseRejection(request, response)
              ) {
                this.logger.warn('MCP response finished with error status', metadata);
                return;
              }

              this.logger.debug('MCP response finished', metadata);
            });
          }

          await nodeHandler(request, response, request.body);
        }
      );
    } finally {
      if (processId) {
        this.gracefulShutdownService.unregisterActiveProcess(processId);
      }
    }
  }

  private isLongLivedSubscription(body: unknown): boolean {
    return (
      !Array.isArray(body) &&
      body !== null &&
      typeof body === 'object' &&
      (body as { method?: unknown }).method === 'subscriptions/listen'
    );
  }

  /**
   * createMcpHandler's onerror is reporting-only (never alters the response). A rejection for a
   * protocol revision ODM is meant to support post-migration is a regression worth paging on —
   * DoD requires ERROR + structured context so existing alerting catches it, unlike the WARN this
   * previously silently accumulated as. A rejection for a genuinely unsupported (future/garbage)
   * revision is expected client behavior and stays at WARN.
   */
  private onTransportError(error: Error): void {
    const isVersionRejection = UnsupportedProtocolVersionError.isInstance(error);
    // onerror fires causally downstream of the runWithContext(...) call in handleRequest (it's
    // invoked while awaiting nodeHandler, which the SDK calls from inside that same async chain),
    // so the CLS context bound there is still readable here — carry it into this alert the same
    // way every other MCP log line already does.
    const logContext = this.clsContextService.get<McpLogContext>(MCP_LOG_CONTEXT_KEY);
    const metadata = {
      message: error.message,
      requestedProtocolVersion: isVersionRejection ? error.requested : undefined,
      supportedProtocolVersions: isVersionRejection ? error.supported : undefined,
      ...logContext,
    };

    if (isVersionRejection && REQUIRED_MODERN_PROTOCOL_VERSIONS.has(error.requested)) {
      this.logger.error('MCP rejected a protocol version it is expected to support', metadata);
      return;
    }

    this.logger.warn('MCP SDK transport error', metadata);
  }

  private getRequestedSessionId(request: Request): string | undefined {
    return firstHeaderValue(request, 'mcp-session-id');
  }

  private isExpectedStandaloneSseRejection(request: Request, response: Response): boolean {
    return request.method === 'GET' && response.statusCode === 405;
  }

  private getJsonRpcSummary(body: unknown): unknown {
    if (Array.isArray(body)) {
      return body.map(item => this.getJsonRpcSummary(item));
    }

    if (!body || typeof body !== 'object') {
      return typeof body;
    }

    const message = body as { id?: unknown; method?: unknown };
    return {
      id: this.toLoggableJsonRpcId(message.id),
      method: typeof message.method === 'string' ? message.method : undefined,
    };
  }

  private toLoggableJsonRpcId(id: unknown): string | number | null | undefined {
    if (typeof id === 'string' || typeof id === 'number' || id === null || id === undefined) {
      return id;
    }

    return '<non-scalar>';
  }
}
