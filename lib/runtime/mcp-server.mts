// Zero-dependency JSON-RPC 2.0 stdio MCP server exposing Crew's 6 `crew_*` tools
// across Claude Code, OpenAI Codex, and Google Antigravity.

import { CrewFacade } from '../core/facade.mts';
import {
  redactTextWithBuiltinRegex,
  scanTextForDlpFindings,
} from '../core/pipeline.mts';
import {
  isDesignMode,
  isHarnessId,
  isRoleId,
  ROLE_IDS,
  type DesignerPermissionMode,
  type OpusEffortLevel,
  type RoleId,
} from '../core/types.mts';
import { loadWorkspaceAndHubRules } from './hub-loader.mts';
import { delegateDesignerToOpus, probeDesignerEnvironment } from './opus-bridge.mts';
import { probeWorkspaceWithSpi } from './repo-probe.mts';
import { createRuntimeDlpSanitizerPort, createSpiClientContainer } from './spi-port.mts';

const SERVER_NAME = 'crew';
const SERVER_VERSION = '0.2.5';
const PROTOCOL_VERSION = '2024-11-05';

interface JsonRpcRequest {
  readonly jsonrpc?: string;
  readonly id?: string | number | null;
  readonly method: string;
  readonly params?: Record<string, unknown>;
}

const TOOL_DEFINITIONS = [
  {
    name: 'crew_route',
    description:
      'Analyze workspace signals, touched files, and task intent to produce a TaskEnvelope, dynamic RoleRoutingSlip, execution Composite plan, and DesignMode (helms-console vs bespoke-hallmark).',
    inputSchema: {
      type: 'object',
      required: ['prompt'],
      properties: {
        prompt: { type: 'string', description: 'Task description or user prompt.' },
        repo_dir: { type: 'string', description: 'Absolute path to target repository (defaults to cwd).' },
        harness: { type: 'string', enum: ['antigravity', 'claude', 'codex', 'cli', 'browser'] },
        touched_paths: { type: 'array', items: { type: 'string' } },
        force_roles: { type: 'array', items: { type: 'string', enum: [...ROLE_IDS] } },
      },
    },
  },
  {
    name: 'crew_compile_rules',
    description:
      'Compile the effective policy for a Crew role from repo .rules/, subscribed hubs (default rulebook-global-hub), and crew-core engineering packs.',
    inputSchema: {
      type: 'object',
      required: ['role'],
      properties: {
        role: { type: 'string', enum: [...ROLE_IDS] },
        repo_dir: { type: 'string', description: 'Target repository path (defaults to cwd).' },
        touched_paths: { type: 'array', items: { type: 'string' } },
      },
    },
  },
  {
    name: 'crew_brief',
    description:
      'Produce an executable RoleBriefing with compiled hub/core directives, required deliverables, inherited mementos, and verification commands for a Crew role.',
    inputSchema: {
      type: 'object',
      required: ['role', 'prompt'],
      properties: {
        role: { type: 'string', enum: [...ROLE_IDS] },
        prompt: { type: 'string' },
        repo_dir: { type: 'string' },
        correlation_id: { type: 'string' },
        touched_paths: { type: 'array', items: { type: 'string' } },
      },
    },
  },
  {
    name: 'crew_delegate_designer',
    description:
      'Delegate visual/UI design to an isolated Claude Opus session (Mobbin MCP + frontend-design + Hallmark + @helms-ai/tokens/ui) and return a schema-validated DesignerOutputEnvelope JSON.',
    inputSchema: {
      type: 'object',
      required: ['prompt'],
      properties: {
        prompt: { type: 'string', description: 'UI/UX design brief or target screen/component description.' },
        repo_dir: { type: 'string', description: 'Target repository path (defaults to cwd).' },
        mode: { type: 'string', enum: ['helms-console', 'bespoke-hallmark', 'redesign', 'audit'] },
        permission_mode: {
          type: 'string',
          enum: ['plan', 'acceptEdits'],
          description: 'Defaults to "plan" (spec-only read-only). Set "acceptEdits" to allow file edits + sloplint.',
        },
        effort: { type: 'string', enum: ['low', 'medium', 'high', 'xhigh', 'max'] },
        max_budget_usd: { type: 'number', description: 'Maximum USD budget cap (defaults to 2.00).' },
        run_sloplint: { type: 'boolean', description: 'Request sloplint.mjs --render verification in edit mode.' },
        target_paths: { type: 'array', items: { type: 'string' } },
      },
    },
  },
  {
    name: 'crew_audit_handoff',
    description:
      'Run Crew GoF Admission Chain checks (secret/personal-path hygiene, browser-native strict TS core purity, design floor invariants, and code-to-docs parity) on a role artifact or diff summary.',
    inputSchema: {
      type: 'object',
      required: ['role', 'content'],
      properties: {
        role: { type: 'string', enum: [...ROLE_IDS] },
        content: { type: 'string' },
        repo_dir: { type: 'string' },
        touched_paths: { type: 'array', items: { type: 'string' } },
      },
    },
  },
  {
    name: 'crew_status',
    description:
      'Inspect workspace markers, discovered rulebook hubs, Crew role registry, and Claude Opus designer environment readiness (CLI, Mobbin MCP, frontend-design, Hallmark).',
    inputSchema: {
      type: 'object',
      properties: {
        repo_dir: { type: 'string', description: 'Target repository path (defaults to cwd).' },
      },
    },
  },
] as const;

function asStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((item): item is string => typeof item === 'string');
}

export async function dispatchMcpTool(
  facade: CrewFacade,
  toolName: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  const repoDir = typeof args['repo_dir'] === 'string' && args['repo_dir'].trim() ? args['repo_dir'] : process.cwd();
  const touchedPaths = asStringArray(args['touched_paths']);

  switch (toolName) {
    case 'crew_route': {
      const prompt = typeof args['prompt'] === 'string' ? args['prompt'] : '';
      if (!prompt.trim()) throw new Error('prompt is required');
      const workspace = await probeWorkspaceWithSpi(repoDir, { extraTouchedPaths: touchedPaths });
      const forcedRoles = (asStringArray(args['force_roles']) ?? []).filter(isRoleId);
      const harness = isHarnessId(args['harness']) ? args['harness'] : 'cli';
      return facade.routeTask(prompt, workspace, { sourceHarness: harness, forcedRoles });
    }

    case 'crew_compile_rules': {
      const roleRaw = args['role'];
      if (!isRoleId(roleRaw)) throw new Error(`Invalid role. Expected one of: ${ROLE_IDS.join(', ')}`);
      const workspace = await probeWorkspaceWithSpi(repoDir, { extraTouchedPaths: touchedPaths });
      const loaded = await loadWorkspaceAndHubRules(repoDir);
      return {
        policy: facade.compileRolePolicy(roleRaw, workspace, {
          extraRules: loaded.rules,
          touchedPaths: touchedPaths ?? workspace.touchedPaths,
        }),
        discoveredHubs: loaded.discoveredHubs,
        repoLocalRuleCount: loaded.repoLocalRuleCount,
        rulebookProvider: loaded.rulebookProvider,
      };
    }

    case 'crew_brief': {
      const roleRaw = args['role'];
      const prompt = typeof args['prompt'] === 'string' ? args['prompt'] : '';
      if (!isRoleId(roleRaw)) throw new Error(`Invalid role. Expected one of: ${ROLE_IDS.join(', ')}`);
      if (!prompt.trim()) throw new Error('prompt is required');
      const workspace = await probeWorkspaceWithSpi(repoDir, { extraTouchedPaths: touchedPaths });
      const loaded = await loadWorkspaceAndHubRules(repoDir);
      return facade.createRoleBrief({
        role: roleRaw,
        prompt,
        workspace,
        extraRules: loaded.rules,
        correlationId: typeof args['correlation_id'] === 'string' ? args['correlation_id'] : undefined,
      });
    }

    case 'crew_delegate_designer': {
      const prompt = typeof args['prompt'] === 'string' ? args['prompt'] : '';
      if (!prompt.trim()) throw new Error('prompt is required');
      const targetPaths = asStringArray(args['target_paths']);
      const workspace = await probeWorkspaceWithSpi(repoDir, { extraTouchedPaths: targetPaths });
      const loaded = await loadWorkspaceAndHubRules(repoDir);
      const permissionRaw = args['permission_mode'];
      const permissionMode: DesignerPermissionMode | undefined =
        permissionRaw === 'plan' || permissionRaw === 'acceptEdits' ? permissionRaw : undefined;
      const effortRaw = args['effort'];
      const effort: OpusEffortLevel | undefined =
        effortRaw === 'low' ||
        effortRaw === 'medium' ||
        effortRaw === 'high' ||
        effortRaw === 'xhigh' ||
        effortRaw === 'max'
          ? effortRaw
          : undefined;

      return delegateDesignerToOpus({
        facade,
        prompt,
        workspaceDir: repoDir,
        workspace,
        extraRules: loaded.rules,
        options: {
          mode: isDesignMode(args['mode']) ? args['mode'] : undefined,
          permissionMode,
          effort,
          maxBudgetUsd: typeof args['max_budget_usd'] === 'number' ? args['max_budget_usd'] : undefined,
          runSloplint: typeof args['run_sloplint'] === 'boolean' ? args['run_sloplint'] : undefined,
          targetPaths,
        },
      });
    }

    case 'crew_audit_handoff': {
      const roleRaw = args['role'];
      const content = typeof args['content'] === 'string' ? args['content'] : '';
      if (!isRoleId(roleRaw)) throw new Error(`Invalid role. Expected one of: ${ROLE_IDS.join(', ')}`);
      const workspace = await probeWorkspaceWithSpi(repoDir, { extraTouchedPaths: touchedPaths });
      const spi = createSpiClientContainer({ workspaceRoot: repoDir });
      const dlpPort = createRuntimeDlpSanitizerPort(spi, {
        scanText: (text, channel) => scanTextForDlpFindings(text, channel),
        redactText: (text, replacement) => redactTextWithBuiltinRegex(text, replacement),
      });
      return facade.auditHandoffWithDlp(
        {
          role: roleRaw as RoleId,
          content,
          touchedPaths: touchedPaths ?? workspace.touchedPaths,
          workspace,
        },
        dlpPort,
      );
    }

    case 'crew_status': {
      const workspace = await probeWorkspaceWithSpi(repoDir);
      const loaded = await loadWorkspaceAndHubRules(repoDir);
      const designerEnv = await probeDesignerEnvironment();
      return {
        server: { name: SERVER_NAME, version: SERVER_VERSION },
        workspace,
        roles: facade.listRoles().map((r) => ({ id: r.id, title: r.title, backend: r.backend, skill: r.skillName })),
        discoveredHubs: loaded.discoveredHubs,
        repoLocalRuleCount: loaded.repoLocalRuleCount,
        rulebookProvider: loaded.rulebookProvider,
        designerEnvironment: designerEnv,
      };
    }

    default:
      throw new Error(`Unknown tool: ${toolName}`);
  }
}

export function startMcpServer(): void {
  const facade = new CrewFacade();
  let buffer = Buffer.alloc(0);
  let framingMode: 'unknown' | 'content-length' | 'ndjson' = 'unknown';

  const sendMessage = (payload: Record<string, unknown>): void => {
    const json = JSON.stringify(payload);
    if (framingMode === 'ndjson') {
      process.stdout.write(`${json}\n`);
    } else {
      const byteLength = Buffer.byteLength(json, 'utf8');
      process.stdout.write(`Content-Length: ${byteLength}\r\n\r\n${json}`);
    }
  };

  const handleRequest = async (req: JsonRpcRequest): Promise<void> => {
    const id = req.id ?? null;
    if (req.method === 'notifications/initialized' || req.method === 'notifications/cancelled') {
      return;
    }
    try {
      if (req.method === 'initialize') {
        sendMessage({
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: PROTOCOL_VERSION,
            capabilities: { tools: {} },
            serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
          },
        });
        return;
      }
      if (req.method === 'ping') {
        sendMessage({ jsonrpc: '2.0', id, result: {} });
        return;
      }
      if (req.method === 'tools/list') {
        sendMessage({ jsonrpc: '2.0', id, result: { tools: TOOL_DEFINITIONS } });
        return;
      }
      if (req.method === 'tools/call') {
        const params = req.params ?? {};
        const name = typeof params['name'] === 'string' ? params['name'] : '';
        const toolArgs =
          params['arguments'] && typeof params['arguments'] === 'object' && !Array.isArray(params['arguments'])
            ? (params['arguments'] as Record<string, unknown>)
            : {};
        const result = await dispatchMcpTool(facade, name, toolArgs);
        sendMessage({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
          },
        });
        return;
      }
      sendMessage({
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Method not found: ${req.method}` },
      });
    } catch (err) {
      sendMessage({
        jsonrpc: '2.0',
        id,
        error: { code: -32000, message: err instanceof Error ? err.message : String(err) },
      });
    }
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
          void handleRequest(parsed);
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
          void handleRequest(parsed);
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
