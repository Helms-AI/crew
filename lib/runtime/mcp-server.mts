// Zero-dependency JSON-RPC 2.0 stdio MCP server exposing Crew's OperationSpec v1 tools
// across Claude Code, OpenAI Codex, and Google Antigravity via the unified CrewOperationRegistry.

import { CrewFacade } from '../core/facade.mts';
import {
  CrewOperationRegistry,
  isReadOnlyEnv,
  type CrewOperationCallContext,
} from './operations.mts';

const PROTOCOL_VERSION = '2024-11-05';

export interface JsonRpcRequest {
  readonly jsonrpc?: string | undefined;
  readonly id?: string | number | null | undefined;
  readonly method: string;
  readonly params?: Readonly<Record<string, unknown>> | undefined;
}

export interface JsonRpcErrorObject {
  readonly code: number;
  readonly message: string;
}

export interface JsonRpcResponse {
  readonly jsonrpc: '2.0';
  readonly id: string | number | null;
  readonly result?: Readonly<Record<string, unknown>> | undefined;
  readonly error?: JsonRpcErrorObject | undefined;
}

export interface McpServerOptions {
  readonly facade?: CrewFacade | undefined;
  readonly registry?: CrewOperationRegistry | undefined;
  readonly cwd?: string | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly readOnly?: boolean | undefined;
}

export async function dispatchMcpTool(
  facade: CrewFacade,
  toolName: string,
  args: Readonly<Record<string, unknown>>,
  ctx?: Partial<CrewOperationCallContext>,
): Promise<unknown> {
  const registry = new CrewOperationRegistry(facade);
  return registry.invokeByMcpName(toolName, args, ctx);
}

export async function handleMcpJsonRpcRequest(
  req: JsonRpcRequest,
  registry: CrewOperationRegistry,
  ctx: CrewOperationCallContext,
): Promise<JsonRpcResponse | null> {
  const id = req.id ?? null;
  if (req.method === 'notifications/initialized' || req.method === 'notifications/cancelled') {
    return null;
  }

  try {
    if (req.method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: {
            name: registry.spec.service.name,
            version: registry.spec.service.version,
          },
        },
      };
    }

    if (req.method === 'ping') {
      return { jsonrpc: '2.0', id, result: {} };
    }

    if (req.method === 'tools/list') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          tools: registry.listMcpTools({ readOnly: ctx.readOnly }),
        },
      };
    }

    if (req.method === 'tools/call') {
      const params = req.params ?? {};
      const name = typeof params['name'] === 'string' ? params['name'] : '';
      const toolArgs =
        params['arguments'] && typeof params['arguments'] === 'object' && !Array.isArray(params['arguments'])
          ? (params['arguments'] as Readonly<Record<string, unknown>>)
          : {};
      const result = await registry.invokeByMcpName(name, toolArgs, ctx);
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
          structuredContent: result as unknown as Readonly<Record<string, unknown>>,
        },
      };
    }

    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${req.method}` },
    };
  } catch (err) {
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32000, message: err instanceof Error ? err.message : String(err) },
    };
  }
}

export function startMcpServer(options: McpServerOptions = {}): void {
  const facade = options.facade ?? new CrewFacade();
  const registry = options.registry ?? new CrewOperationRegistry(facade);
  const env = options.env ?? process.env;
  const ctx: CrewOperationCallContext = {
    cwd: options.cwd ?? process.cwd(),
    env,
    readOnly: options.readOnly ?? isReadOnlyEnv(env),
  };

  let buffer = Buffer.alloc(0);
  let framingMode: 'unknown' | 'content-length' | 'ndjson' = 'unknown';

  const sendMessage = (payload: JsonRpcResponse): void => {
    const json = JSON.stringify(payload);
    if (framingMode === 'ndjson') {
      process.stdout.write(`${json}\n`);
    } else {
      const byteLength = Buffer.byteLength(json, 'utf8');
      process.stdout.write(`Content-Length: ${byteLength}\r\n\r\n${json}`);
    }
  };

  const dispatchParsed = (req: JsonRpcRequest): void => {
    void handleMcpJsonRpcRequest(req, registry, ctx).then((response) => {
      if (response) {
        sendMessage(response);
      }
    });
  };

  const processBuffer = (): void => {
    while (buffer.length > 0) {
      const text = buffer.toString('utf8');
      if (framingMode === 'unknown') {
        if (/^Content-Length:/i.test(text.trimStart())) {
          framingMode = 'content-length';
        } else if (text.trimStart().startsWith('{')) {
          framingMode = 'ndjson';
        } else {
          return;
        }
      }

      if (framingMode === 'ndjson') {
        const nl = buffer.indexOf(0x0a);
        if (nl < 0) return;
        const line = buffer.subarray(0, nl).toString('utf8').trim();
        buffer = buffer.subarray(nl + 1);
        if (!line) continue;
        try {
          const parsed = JSON.parse(line) as JsonRpcRequest;
          dispatchParsed(parsed);
        } catch {
          // ignore malformed line
        }
      } else {
        const headerEnd = buffer.indexOf('\r\n\r\n');
        if (headerEnd < 0) return;
        const header = buffer.subarray(0, headerEnd).toString('utf8');
        const match = /Content-Length:\s*(\d+)/i.exec(header);
        if (!match?.[1]) {
          buffer = buffer.subarray(headerEnd + 4);
          continue;
        }
        const contentLength = Number.parseInt(match[1], 10);
        const totalLength = headerEnd + 4 + contentLength;
        if (buffer.length < totalLength) return;
        const body = buffer.subarray(headerEnd + 4, totalLength).toString('utf8');
        buffer = buffer.subarray(totalLength);
        try {
          const parsed = JSON.parse(body) as JsonRpcRequest;
          dispatchParsed(parsed);
        } catch {
          // ignore malformed json
        }
      }
    }
  };

  process.stdin.on('data', (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    processBuffer();
  });
}
