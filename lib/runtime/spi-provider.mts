// Harness SPI v0.2 Provider (`context-provider@1`) for Crew.
// Implements `collect` (token-budgeted, secret-scrubbed workspace & Crew context) and `spi.ping`.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { helmsPackage } from '../core/types.mts';
import { CrewFacade } from '../core/facade.mts';
import { scrubSecrets } from '../core/pipeline.mts';
import type {
  ContextProviderCollectParams,
  ContextProviderCollectResult,
  ContextProviderItem,
  SpiErrorCode,
} from '../core/spi-contracts.mts';
import { probeWorkspace } from './repo-probe.mts';
import {
  HARNESS_SPI_VERSION,
  registerSpiProvider,
  unregisterSpiProvider,
  type RegisterProviderResult,
  type UnregisterProviderResult,
} from './spi-port.mts';

export const CREW_CONTEXT_PROVIDER_ID = 'crew' as const;
export const CREW_CONTEXT_CONTRACT_ID = 'context-provider@1' as const;
export const CREW_CONTEXT_CONTRACT_VERSION = '1.0.0' as const;
export const CREW_PLUGIN_VERSION = '0.2.4' as const;

const PLUGIN_ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));

export interface CrewSpiWireContext {
  readonly caller?: string | undefined;
  readonly workspace?: string | null | undefined;
  readonly traceId?: string | undefined;
  readonly deadlineMs?: number | undefined;
}

export interface CrewSpiWireRequest {
  readonly spi?: string | undefined;
  readonly id?: string | undefined;
  readonly contract?: string | undefined;
  readonly contractVersion?: string | undefined;
  readonly op?: string | undefined;
  readonly params?: Readonly<Record<string, unknown>> | undefined;
  readonly context?: CrewSpiWireContext | undefined;
}

export interface CrewSpiWireError {
  readonly code: SpiErrorCode;
  readonly message: string;
  readonly retryable: boolean;
}

export type CrewSpiWireResponse<TResult> =
  | {
      readonly spi: string;
      readonly id: string;
      readonly provider: string;
      readonly ok: true;
      readonly result: TResult;
    }
  | {
      readonly spi: string;
      readonly id: string;
      readonly provider: string;
      readonly ok: false;
      readonly error: CrewSpiWireError;
    };

export interface CrewSpiPingResult {
  readonly pong: true;
  readonly provider: string;
  readonly contract: string;
  readonly version: string;
}

function estimateTokens(markdown: string): number {
  return Math.max(1, Math.ceil(markdown.length / 4));
}

function truncateToTokenBudget(markdown: string, maxTokens: number): string {
  const maxChars = Math.max(24, maxTokens * 4 - 4);
  if (markdown.length <= maxChars) return markdown;
  return `${markdown.slice(0, maxChars).trimEnd()}...`;
}

function buildContextCandidates(repoRoot: string, harness: string | null): readonly ContextProviderItem[] {
  const workspace = probeWorkspace(repoRoot, { includeGitStatus: false });
  const facade = new CrewFacade();
  const designConflict = facade.resolveDesignConflict('Inspect workspace context', workspace);

  const stackFlags = [
    workspace.hasTsConfig ? 'typescript' : null,
    workspace.hasSiteDir ? 'site/' : null,
    workspace.hasDocsDir ? 'okf-docs' : null,
    workspace.hasRulesDir ? '.rules/' : null,
    workspace.hasVendorJson ? 'vendor.json' : null,
    workspace.hasHelmsUi ? helmsPackage(workspace.dependencies, 'ui') : null,
    workspace.hasHelmsTokens ? helmsPackage(workspace.dependencies, 'tokens') : null,
    workspace.hasHelmsDocs ? helmsPackage(workspace.dependencies, 'docs') : null,
    workspace.hasDesignMd ? 'DESIGN.md' : null,
  ].filter((x): x is string => x !== null);

  const workspaceMd = scrubSecrets(
    [
      `## Crew Workspace Context (${workspace.repoName})`,
      `- **Stack Markers:** ${stackFlags.length > 0 ? stackFlags.join(', ') : 'none detected'}`,
      `- **Design Strategy:** ${designConflict.strategyId} (mode=\`${designConflict.mode}\`${designConflict.lockedSystem ? `, locked=${designConflict.lockedSystem}` : ''})`,
      ...(workspace.subscribedHubs.length > 0
        ? [`- **Rule Hubs:** ${workspace.subscribedHubs.join(', ')}`]
        : []),
      ...(harness ? [`- **Active Harness:** ${harness}`] : []),
    ].join('\n'),
  );

  const routingMd = scrubSecrets(
    [
      '## Crew Role Skills & Delegation',
      '- **Roles:** `architect`, `designer` (Opus/agent-invocation@0.1), `planner`, `coder`, `reviewer`, `security-auditor`, `docs-steward`.',
      '- **MCP Tools:** `crew_route`, `crew_compile_rules`, `crew_brief`, `crew_delegate_designer`, `crew_audit_handoff`, `crew_status`.',
    ].join('\n'),
  );

  const guardMd = scrubSecrets(
    [
      '## Crew Design & Security Guardrails',
      '- Delegate UI design tasks through `crew_delegate_designer` (`agent-invocation@0.1` / Opus spec-only default) and validate outputs via `crew_audit_handoff` (`dlp-sanitizer@0.1`).',
    ].join('\n'),
  );

  const rawItems: ContextProviderItem[] = [
    {
      id: 'crew:workspace-context',
      priority: 88,
      tokens: estimateTokens(workspaceMd),
      markdown: workspaceMd,
    },
    {
      id: 'crew:role-routing',
      priority: 76,
      tokens: estimateTokens(routingMd),
      markdown: routingMd,
    },
    ...(workspace.hasSiteDir || workspace.hasHelmsUi || workspace.hasDesignMd
      ? [
          {
            id: 'crew:designer-guardrails',
            priority: 64,
            tokens: estimateTokens(guardMd),
            markdown: guardMd,
          },
        ]
      : []),
  ];

  return rawItems.sort((a, b) => b.priority - a.priority);
}

export function collectCrewContext(params: ContextProviderCollectParams = {}): ContextProviderCollectResult {
  const repoRoot =
    typeof params.repoRoot === 'string' && params.repoRoot.trim() ? path.resolve(params.repoRoot) : process.cwd();
  const harness = typeof params.harness === 'string' && params.harness.trim() ? params.harness.trim() : null;
  const maxTokens = typeof params.maxTokens === 'number' ? params.maxTokens : 2000;

  if (maxTokens <= 0) {
    return { items: [] };
  }

  const candidates = buildContextCandidates(repoRoot, harness);
  const selected: ContextProviderItem[] = [];
  let usedTokens = 0;

  for (const item of candidates) {
    if (usedTokens + item.tokens <= maxTokens) {
      selected.push(item);
      usedTokens += item.tokens;
      continue;
    }
    const remaining = maxTokens - usedTokens;
    if (selected.length === 0 && remaining >= 12) {
      const truncatedMd = truncateToTokenBudget(item.markdown, remaining);
      const truncatedTokens = Math.min(remaining, estimateTokens(truncatedMd));
      selected.push({
        id: item.id,
        priority: item.priority,
        tokens: truncatedTokens,
        markdown: truncatedMd,
      });
      usedTokens += truncatedTokens;
      break;
    }
  }

  return { items: selected };
}

export function handleCrewSpiRequest(
  req: CrewSpiWireRequest,
  fallbackCwd: string = process.cwd(),
): CrewSpiWireResponse<ContextProviderCollectResult | CrewSpiPingResult> {
  const reqId = typeof req.id === 'string' && req.id ? req.id : 'req';
  const op = typeof req.op === 'string' ? req.op : '';
  const params = req.params ?? {};

  if (op === 'spi.ping') {
    return {
      spi: HARNESS_SPI_VERSION,
      id: reqId,
      provider: CREW_CONTEXT_PROVIDER_ID,
      ok: true,
      result: {
        pong: true,
        provider: CREW_CONTEXT_PROVIDER_ID,
        contract: CREW_CONTEXT_CONTRACT_ID,
        version: CREW_PLUGIN_VERSION,
      },
    };
  }

  if (op === 'collect') {
    const rawMaxTokens = params['maxTokens'];
    if (
      rawMaxTokens !== undefined &&
      rawMaxTokens !== null &&
      (typeof rawMaxTokens !== 'number' || !Number.isFinite(rawMaxTokens) || rawMaxTokens < 0)
    ) {
      return {
        spi: HARNESS_SPI_VERSION,
        id: reqId,
        provider: CREW_CONTEXT_PROVIDER_ID,
        ok: false,
        error: {
          code: 'INVALID_PARAMS',
          message: 'maxTokens must be a non-negative finite number.',
          retryable: false,
        },
      };
    }

    const rawRepoRoot = params['repoRoot'];
    if (rawRepoRoot !== undefined && rawRepoRoot !== null && typeof rawRepoRoot !== 'string') {
      return {
        spi: HARNESS_SPI_VERSION,
        id: reqId,
        provider: CREW_CONTEXT_PROVIDER_ID,
        ok: false,
        error: {
          code: 'INVALID_PARAMS',
          message: 'repoRoot must be a string or null.',
          retryable: false,
        },
      };
    }

    const rawHarness = params['harness'];
    if (rawHarness !== undefined && rawHarness !== null && typeof rawHarness !== 'string') {
      return {
        spi: HARNESS_SPI_VERSION,
        id: reqId,
        provider: CREW_CONTEXT_PROVIDER_ID,
        ok: false,
        error: {
          code: 'INVALID_PARAMS',
          message: 'harness must be a string or null.',
          retryable: false,
        },
      };
    }

    const resolvedRoot =
      typeof rawRepoRoot === 'string' && rawRepoRoot.trim()
        ? rawRepoRoot
        : typeof req.context?.workspace === 'string' && req.context.workspace.trim()
          ? req.context.workspace
          : fallbackCwd;

    const result = collectCrewContext({
      repoRoot: resolvedRoot,
      harness: typeof rawHarness === 'string' ? rawHarness : null,
      maxTokens: typeof rawMaxTokens === 'number' ? Math.floor(rawMaxTokens) : 2000,
    });

    return {
      spi: HARNESS_SPI_VERSION,
      id: reqId,
      provider: CREW_CONTEXT_PROVIDER_ID,
      ok: true,
      result,
    };
  }

  return {
    spi: HARNESS_SPI_VERSION,
    id: reqId,
    provider: CREW_CONTEXT_PROVIDER_ID,
    ok: false,
    error: {
      code: 'UNSUPPORTED_OP',
      message: `Unsupported op "${op}" on ${CREW_CONTEXT_CONTRACT_ID}`,
      retryable: false,
    },
  };
}

export interface RegisterCrewProviderOptions {
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly pluginRoot?: string | undefined;
}

function assertSafeRegistrationEnv(env: NodeJS.ProcessEnv): void {
  const hasExplicitSpiHome = Boolean(env['HARNESS_SPI_HOME']?.trim());
  const isCustomTestEnv = env !== process.env && !hasExplicitSpiHome && !env['XDG_CONFIG_HOME'] && !env['HOME'];
  if (isCustomTestEnv) {
    throw new Error('Refusing to register globally when a custom env omits HARNESS_SPI_HOME/XDG_CONFIG_HOME/HOME.');
  }
}

export function registerCrewContextProvider(options: RegisterCrewProviderOptions = {}): RegisterProviderResult {
  const env = options.env ?? process.env;
  assertSafeRegistrationEnv(env);
  const pluginRoot = path.resolve(options.pluginRoot ?? PLUGIN_ROOT);
  const scriptPath = path.join(pluginRoot, 'scripts', 'spi-provider.mts');
  if (!fs.existsSync(scriptPath)) {
    throw new Error(`Missing Crew SPI provider entrypoint: ${scriptPath}`);
  }

  return registerSpiProvider(
    {
      spiVersion: HARNESS_SPI_VERSION,
      contract: CREW_CONTEXT_CONTRACT_ID,
      contractVersion: CREW_CONTEXT_CONTRACT_VERSION,
      id: CREW_CONTEXT_PROVIDER_ID,
      name: 'Crew Session Context',
      version: CREW_PLUGIN_VERSION,
      enabled: true,
      priority: 90,
      stage: 'default',
      features: ['collect', 'budget-aware'],
      transport: 'exec',
      exec: {
        command: process.execPath,
        args: [scriptPath],
        timeoutMs: 3000,
      },
      health: {
        mode: 'file-exists',
        path: scriptPath,
      },
      metadata: {
        registeredBy: `ryanhelms/crew@${CREW_PLUGIN_VERSION}`,
      },
    },
    env,
  );
}

export function unregisterCrewContextProvider(options: RegisterCrewProviderOptions = {}): UnregisterProviderResult {
  const env = options.env ?? process.env;
  assertSafeRegistrationEnv(env);
  return unregisterSpiProvider(CREW_CONTEXT_CONTRACT_ID, CREW_CONTEXT_PROVIDER_ID, env);
}
