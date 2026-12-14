// Unified zero-dependency OperationSpec v1 registry & in-process `MCP / CLI -> API` dispatcher for Crew.
// Modeled on harness-spi's `ts-zero-dep` codegen contract with strict TypeScript & GoF Command/Registry patterns.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CrewFacade } from '../core/facade.mts';
import { redactTextWithBuiltinRegex, scanTextForDlpFindings } from '../core/pipeline.mts';
import type { RoutingScorePayload } from '../core/router.mts';
import {
  isDesignMode,
  isHarnessId,
  isRoleId,
  ROLE_IDS,
  type CompiledRolePolicy,
  type DesignerPermissionMode,
  type DesignMode,
  type HandoffAuditResult,
  type HarnessId,
  type OpusEffortLevel,
  type RoleBriefing,
  type RoleExecutionBackend,
  type RoleId,
  type TaskEnvelope,
  type WorkspaceSnapshot,
} from '../core/types.mts';
import { loadWorkspaceAndHubRules, type DiscoveredHubInfo } from './hub-loader.mts';
import {
  delegateDesignerToOpus,
  probeDesignerEnvironment,
  type DesignerDelegationResult,
  type DesignerEnvironmentStatus,
} from './opus-bridge.mts';
import { probeWorkspaceWithSpi } from './repo-probe.mts';
import { createRuntimeDlpSanitizerPort, createSpiClientContainer } from './spi-port.mts';

export const CREW_READ_ONLY_ENV = 'CREW_READ_ONLY' as const;
export const OPERATION_SPEC_VERSION = '1.0.0' as const;

export type OperationAccessLevel = 'read' | 'write' | 'destructive';

export type JsonSchemaObject = Readonly<Record<string, unknown>>;

export interface OperationServiceSpecV1 {
  readonly name: string;
  readonly toolPrefix: string;
  readonly version: string;
  readonly description?: string | undefined;
}

export interface OperationCliSpecV1 {
  readonly path: readonly string[];
  readonly summary?: string | undefined;
}

export interface OperationMcpSpecV1 {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly readOnlyDescription?: string | undefined;
}

export interface OperationPolicySpecV1 {
  readonly access: OperationAccessLevel;
  readonly audit?: boolean | undefined;
  readonly idempotent?: boolean | undefined;
}

export interface OperationCompactionSpecV1 {
  readonly returnsRecord?: boolean | undefined;
  readonly maxBytes?: number | undefined;
}

export interface OperationSpecEntryV1 {
  readonly id: string;
  readonly cli: OperationCliSpecV1;
  readonly mcp: OperationMcpSpecV1;
  readonly policy: OperationPolicySpecV1;
  readonly inputSchema: JsonSchemaObject;
  readonly outputSchema: JsonSchemaObject;
  readonly compaction?: OperationCompactionSpecV1 | undefined;
}

export interface OperationSpecV1 {
  readonly specVersion: typeof OPERATION_SPEC_VERSION;
  readonly service: OperationServiceSpecV1;
  readonly operations: readonly OperationSpecEntryV1[];
}

export class OperationSpecValidationError extends Error {
  readonly errors: readonly string[];

  constructor(errors: readonly string[]) {
    super(`Invalid OperationSpec v1 (${errors.length} error${errors.length === 1 ? '' : 's'}): ${errors.join('; ')}`);
    this.name = 'OperationSpecValidationError';
    this.errors = errors;
  }
}

export interface McpToolAnnotations {
  readonly readOnlyHint: boolean;
  readonly destructiveHint: boolean;
  readonly idempotentHint: boolean;
  readonly openWorldHint: boolean;
}

export interface McpToolMeta {
  readonly 'x-mcp-read-only': boolean;
}

export interface McpToolDescriptor {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly inputSchema: JsonSchemaObject;
  readonly annotations: McpToolAnnotations;
  readonly _meta: McpToolMeta;
}

export interface CrewOperationCallContext {
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly readOnly: boolean;
}

export interface CrewListOptions {
  readonly readOnly?: boolean | undefined;
}

export interface CrewRouteInput {
  readonly prompt: string;
  readonly repo_dir?: string | undefined;
  readonly harness?: HarnessId | undefined;
  readonly touched_paths?: readonly string[] | undefined;
  readonly force_roles?: readonly RoleId[] | undefined;
}

export interface CrewCompileRulesInput {
  readonly role: RoleId;
  readonly repo_dir?: string | undefined;
  readonly touched_paths?: readonly string[] | undefined;
}

export interface CrewCompileRulesResult {
  readonly policy: CompiledRolePolicy;
  readonly discoveredHubs: readonly DiscoveredHubInfo[];
  readonly repoLocalRuleCount: number;
  readonly rulebookProvider: string | null;
}

export interface CrewBriefInput {
  readonly role: RoleId;
  readonly prompt: string;
  readonly repo_dir?: string | undefined;
  readonly correlation_id?: string | undefined;
  readonly touched_paths?: readonly string[] | undefined;
}

export interface CrewDelegateDesignerInput {
  readonly prompt: string;
  readonly repo_dir?: string | undefined;
  readonly mode?: DesignMode | undefined;
  readonly permission_mode?: DesignerPermissionMode | undefined;
  readonly effort?: OpusEffortLevel | undefined;
  readonly max_budget_usd?: number | undefined;
  readonly run_sloplint?: boolean | undefined;
  readonly target_paths?: readonly string[] | undefined;
}

export interface CrewAuditHandoffInput {
  readonly role: RoleId;
  readonly content: string;
  readonly repo_dir?: string | undefined;
  readonly touched_paths?: readonly string[] | undefined;
}

export interface CrewStatusInput {
  readonly repo_dir?: string | undefined;
}

export interface CrewRoleSummary {
  readonly id: RoleId;
  readonly title: string;
  readonly backend: RoleExecutionBackend;
  readonly skill: string;
}

export interface CrewStatusResult {
  readonly server: {
    readonly name: string;
    readonly version: string;
  };
  readonly workspace: WorkspaceSnapshot;
  readonly roles: readonly CrewRoleSummary[];
  readonly discoveredHubs: readonly DiscoveredHubInfo[];
  readonly repoLocalRuleCount: number;
  readonly rulebookProvider: string | null;
  readonly designerEnvironment: DesignerEnvironmentStatus;
}

export interface CrewOperationContractMap {
  readonly 'crew.route': {
    readonly input: CrewRouteInput;
    readonly output: TaskEnvelope<RoutingScorePayload>;
  };
  readonly 'crew.compile-rules': {
    readonly input: CrewCompileRulesInput;
    readonly output: CrewCompileRulesResult;
  };
  readonly 'crew.brief': {
    readonly input: CrewBriefInput;
    readonly output: RoleBriefing;
  };
  readonly 'crew.delegate-designer': {
    readonly input: CrewDelegateDesignerInput;
    readonly output: DesignerDelegationResult;
  };
  readonly 'crew.audit-handoff': {
    readonly input: CrewAuditHandoffInput;
    readonly output: HandoffAuditResult;
  };
  readonly 'crew.status': {
    readonly input: CrewStatusInput;
    readonly output: CrewStatusResult;
  };
}

export type CrewOperationId = keyof CrewOperationContractMap;
export type CrewOperationOutput = CrewOperationContractMap[CrewOperationId]['output'];

export type CrewOperationHandler<TInput, TOutput> = (
  input: TInput,
  ctx: CrewOperationCallContext,
) => Promise<TOutput>;

const SERVICE_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const TOOL_PREFIX_RE = /^[a-z][a-z0-9_]*$/;
const OPERATION_ID_RE = /^[a-z][a-z0-9]*(?:\.[a-z][a-z0-9_-]*)*$/;
const CLI_SEGMENT_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MCP_NAME_RE = /^[a-z][a-z0-9_]*$/;
const ACCESS_LEVELS = new Set<string>(['read', 'write', 'destructive']);

const ROOT_KEYS = new Set(['specVersion', 'service', 'operations']);
const SERVICE_KEYS = new Set(['name', 'toolPrefix', 'version', 'description']);
const OP_KEYS = new Set(['id', 'cli', 'mcp', 'policy', 'inputSchema', 'outputSchema', 'compaction']);
const CLI_KEYS = new Set(['path', 'summary']);
const MCP_KEYS = new Set(['name', 'title', 'description', 'readOnlyDescription']);
const POLICY_KEYS = new Set(['access', 'audit', 'idempotent']);
const COMPACTION_KEYS = new Set(['returnsRecord', 'maxBytes']);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function checkUnknownKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  prefix: string,
  errors: string[],
): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      errors.push(`${prefix}.${key} is not allowed by OperationSpec v1`);
    }
  }
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function asStringArray(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((item): item is string => typeof item === 'string');
}

function isOpusEffortLevel(value: unknown): value is OpusEffortLevel {
  return value === 'low' || value === 'medium' || value === 'high' || value === 'xhigh' || value === 'max';
}

function isDesignerPermissionMode(value: unknown): value is DesignerPermissionMode {
  return value === 'plan' || value === 'acceptEdits';
}

export function isReadOnlyEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env[CREW_READ_ONLY_ENV];
  if (!raw) return false;
  const normalized = raw.trim().toLowerCase();
  return normalized === 'true' || normalized === '1';
}

export function validateOperationSpec(raw: unknown): OperationSpecV1 {
  const errors: string[] = [];
  if (!isPlainRecord(raw)) {
    throw new OperationSpecValidationError(['Root spec must be a JSON object']);
  }

  checkUnknownKeys(raw, ROOT_KEYS, 'root', errors);

  if (raw['specVersion'] !== OPERATION_SPEC_VERSION) {
    errors.push(`specVersion must be "${OPERATION_SPEC_VERSION}" (received ${JSON.stringify(raw['specVersion'])})`);
  }

  const serviceRaw = raw['service'];
  let service: OperationServiceSpecV1 | null = null;
  if (!isPlainRecord(serviceRaw)) {
    errors.push('service must be an object with name, toolPrefix, and version');
  } else {
    checkUnknownKeys(serviceRaw, SERVICE_KEYS, 'service', errors);
    const name = asNonEmptyString(serviceRaw['name']);
    const toolPrefix = asNonEmptyString(serviceRaw['toolPrefix']);
    const version = asNonEmptyString(serviceRaw['version']);
    const descriptionRaw = serviceRaw['description'];

    if (!name || !SERVICE_NAME_RE.test(name)) {
      errors.push(`service.name must match ${SERVICE_NAME_RE.source}`);
    }
    if (!toolPrefix || !TOOL_PREFIX_RE.test(toolPrefix)) {
      errors.push(`service.toolPrefix must match ${TOOL_PREFIX_RE.source}`);
    }
    if (!version) {
      errors.push('service.version must be a non-empty string');
    }
    if (descriptionRaw !== undefined && typeof descriptionRaw !== 'string') {
      errors.push('service.description must be a string');
    }
    if (name && toolPrefix && version) {
      service = {
        name,
        toolPrefix,
        version,
        ...(typeof descriptionRaw === 'string' ? { description: descriptionRaw } : {}),
      };
    }
  }

  const opsRaw = raw['operations'];
  const validatedOps: OperationSpecEntryV1[] = [];
  if (!Array.isArray(opsRaw) || opsRaw.length === 0) {
    errors.push('operations must be a non-empty array');
  } else {
    const seenIds = new Set<string>();
    const seenMcpNames = new Set<string>();
    const seenCliPaths = new Set<string>();

    for (let i = 0; i < opsRaw.length; i += 1) {
      const item = opsRaw[i];
      const prefix = `operations[${i}]`;
      if (!isPlainRecord(item)) {
        errors.push(`${prefix} must be an object`);
        continue;
      }
      checkUnknownKeys(item, OP_KEYS, prefix, errors);

      const id = asNonEmptyString(item['id']);
      if (!id || !OPERATION_ID_RE.test(id)) {
        errors.push(`${prefix}.id must match ${OPERATION_ID_RE.source}`);
      } else if (seenIds.has(id)) {
        errors.push(`${prefix}.id "${id}" is duplicated`);
      } else {
        seenIds.add(id);
      }

      const cliRaw = item['cli'];
      let cli: OperationCliSpecV1 | null = null;
      if (!isPlainRecord(cliRaw)) {
        errors.push(`${prefix}.cli must be an object`);
      } else {
        checkUnknownKeys(cliRaw, CLI_KEYS, `${prefix}.cli`, errors);
        const pathRaw = cliRaw['path'];
        const summaryRaw = cliRaw['summary'];
        if (!Array.isArray(pathRaw) || pathRaw.length === 0) {
          errors.push(`${prefix}.cli.path must be a non-empty array of kebab-case segments`);
        } else {
          const segments: string[] = [];
          for (let j = 0; j < pathRaw.length; j += 1) {
            const seg = pathRaw[j];
            if (typeof seg !== 'string' || !CLI_SEGMENT_RE.test(seg)) {
              errors.push(`${prefix}.cli.path[${j}] must match ${CLI_SEGMENT_RE.source}`);
            } else {
              segments.push(seg);
            }
          }
          const cliKey = segments.join(' ');
          if (segments.length === pathRaw.length) {
            if (seenCliPaths.has(cliKey)) {
              errors.push(`${prefix}.cli.path "${cliKey}" is duplicated`);
            } else {
              seenCliPaths.add(cliKey);
              cli = {
                path: segments,
                ...(typeof summaryRaw === 'string' ? { summary: summaryRaw } : {}),
              };
            }
          }
        }
        if (summaryRaw !== undefined && typeof summaryRaw !== 'string') {
          errors.push(`${prefix}.cli.summary must be a string`);
        }
      }

      const mcpRaw = item['mcp'];
      let mcp: OperationMcpSpecV1 | null = null;
      if (!isPlainRecord(mcpRaw)) {
        errors.push(`${prefix}.mcp must be an object`);
      } else {
        checkUnknownKeys(mcpRaw, MCP_KEYS, `${prefix}.mcp`, errors);
        const name = asNonEmptyString(mcpRaw['name']);
        const title = asNonEmptyString(mcpRaw['title']);
        const description = asNonEmptyString(mcpRaw['description']);
        const readOnlyDescriptionRaw = mcpRaw['readOnlyDescription'];

        if (!name || !MCP_NAME_RE.test(name)) {
          errors.push(`${prefix}.mcp.name must match ${MCP_NAME_RE.source}`);
        } else if (seenMcpNames.has(name)) {
          errors.push(`${prefix}.mcp.name "${name}" is duplicated`);
        } else {
          seenMcpNames.add(name);
          if (service && !name.startsWith(service.toolPrefix)) {
            errors.push(`${prefix}.mcp.name "${name}" must start with service.toolPrefix "${service.toolPrefix}"`);
          }
        }
        if (!title) errors.push(`${prefix}.mcp.title must be a non-empty string`);
        if (!description) errors.push(`${prefix}.mcp.description must be a non-empty string`);
        if (readOnlyDescriptionRaw !== undefined && typeof readOnlyDescriptionRaw !== 'string') {
          errors.push(`${prefix}.mcp.readOnlyDescription must be a string`);
        }
        if (name && title && description) {
          mcp = {
            name,
            title,
            description,
            ...(typeof readOnlyDescriptionRaw === 'string' ? { readOnlyDescription: readOnlyDescriptionRaw } : {}),
          };
        }
      }

      const policyRaw = item['policy'];
      let policy: OperationPolicySpecV1 | null = null;
      if (!isPlainRecord(policyRaw)) {
        errors.push(`${prefix}.policy must be an object`);
      } else {
        checkUnknownKeys(policyRaw, POLICY_KEYS, `${prefix}.policy`, errors);
        const accessRaw = policyRaw['access'];
        const auditRaw = policyRaw['audit'];
        const idempotentRaw = policyRaw['idempotent'];
        if (typeof accessRaw !== 'string' || !ACCESS_LEVELS.has(accessRaw)) {
          errors.push(`${prefix}.policy.access must be "read", "write", or "destructive"`);
        }
        if (auditRaw !== undefined && typeof auditRaw !== 'boolean') {
          errors.push(`${prefix}.policy.audit must be a boolean`);
        }
        if (idempotentRaw !== undefined && typeof idempotentRaw !== 'boolean') {
          errors.push(`${prefix}.policy.idempotent must be a boolean`);
        }
        if (typeof accessRaw === 'string' && ACCESS_LEVELS.has(accessRaw)) {
          policy = {
            access: accessRaw as OperationAccessLevel,
            ...(typeof auditRaw === 'boolean' ? { audit: auditRaw } : {}),
            ...(typeof idempotentRaw === 'boolean' ? { idempotent: idempotentRaw } : {}),
          };
        }
      }

      const inputSchemaRaw = item['inputSchema'];
      if (!isPlainRecord(inputSchemaRaw)) {
        errors.push(`${prefix}.inputSchema must be a JSON Schema object`);
      }

      const outputSchemaRaw = item['outputSchema'];
      if (!isPlainRecord(outputSchemaRaw)) {
        errors.push(`${prefix}.outputSchema must be a JSON Schema object`);
      }

      let compaction: OperationCompactionSpecV1 | undefined;
      if (item['compaction'] !== undefined) {
        const compRaw = item['compaction'];
        if (!isPlainRecord(compRaw)) {
          errors.push(`${prefix}.compaction must be an object`);
        } else {
          checkUnknownKeys(compRaw, COMPACTION_KEYS, `${prefix}.compaction`, errors);
          const returnsRecordRaw = compRaw['returnsRecord'];
          const maxBytesRaw = compRaw['maxBytes'];
          if (returnsRecordRaw !== undefined && typeof returnsRecordRaw !== 'boolean') {
            errors.push(`${prefix}.compaction.returnsRecord must be a boolean`);
          }
          if (maxBytesRaw !== undefined && (typeof maxBytesRaw !== 'number' || !Number.isInteger(maxBytesRaw) || maxBytesRaw < 256)) {
            errors.push(`${prefix}.compaction.maxBytes must be an integer >= 256`);
          }
          compaction = {
            ...(typeof returnsRecordRaw === 'boolean' ? { returnsRecord: returnsRecordRaw } : {}),
            ...(typeof maxBytesRaw === 'number' ? { maxBytes: maxBytesRaw } : {}),
          };
        }
      }

      if (id && cli && mcp && policy && isPlainRecord(inputSchemaRaw) && isPlainRecord(outputSchemaRaw)) {
        validatedOps.push({
          id,
          cli,
          mcp,
          policy,
          inputSchema: inputSchemaRaw,
          outputSchema: outputSchemaRaw,
          ...(compaction ? { compaction } : {}),
        });
      }
    }
  }

  if (errors.length > 0 || !service) {
    throw new OperationSpecValidationError(errors);
  }

  return {
    specVersion: OPERATION_SPEC_VERSION,
    service,
    operations: validatedOps,
  };
}

const DEFAULT_SPEC_PATH = path.resolve(fileURLToPath(new URL('../../operations.spec.json', import.meta.url)));
let cachedSpec: OperationSpecV1 | null = null;

export function loadCrewOperationSpec(specPath: string = DEFAULT_SPEC_PATH): OperationSpecV1 {
  if (specPath === DEFAULT_SPEC_PATH && cachedSpec) {
    return cachedSpec;
  }
  const raw = JSON.parse(fs.readFileSync(specPath, 'utf8')) as unknown;
  const validated = validateOperationSpec(raw);
  if (specPath === DEFAULT_SPEC_PATH) {
    cachedSpec = validated;
  }
  return validated;
}

function resolveRepoDir(rawArgs: Readonly<Record<string, unknown>>, cwd: string): string {
  const repoDirRaw = rawArgs['repo_dir'];
  return typeof repoDirRaw === 'string' && repoDirRaw.trim().length > 0 ? repoDirRaw.trim() : cwd;
}

function parseRouteInput(rawArgs: Readonly<Record<string, unknown>>): CrewRouteInput {
  const prompt = typeof rawArgs['prompt'] === 'string' ? rawArgs['prompt'] : '';
  if (!prompt.trim()) throw new Error('prompt is required');
  const touchedPaths = asStringArray(rawArgs['touched_paths']);
  const forcedRolesRaw = asStringArray(rawArgs['force_roles']);
  const forcedRoles = forcedRolesRaw ? forcedRolesRaw.filter(isRoleId) : undefined;
  const harness = isHarnessId(rawArgs['harness']) ? rawArgs['harness'] : undefined;
  const repoDir = asNonEmptyString(rawArgs['repo_dir']);
  return {
    prompt,
    ...(repoDir ? { repo_dir: repoDir } : {}),
    ...(harness ? { harness } : {}),
    ...(touchedPaths ? { touched_paths: touchedPaths } : {}),
    ...(forcedRoles ? { force_roles: forcedRoles } : {}),
  };
}

function parseCompileRulesInput(rawArgs: Readonly<Record<string, unknown>>): CrewCompileRulesInput {
  const roleRaw = rawArgs['role'];
  if (!isRoleId(roleRaw)) throw new Error(`Invalid role. Expected one of: ${ROLE_IDS.join(', ')}`);
  const repoDir = asNonEmptyString(rawArgs['repo_dir']);
  const touchedPaths = asStringArray(rawArgs['touched_paths']);
  return {
    role: roleRaw,
    ...(repoDir ? { repo_dir: repoDir } : {}),
    ...(touchedPaths ? { touched_paths: touchedPaths } : {}),
  };
}

function parseBriefInput(rawArgs: Readonly<Record<string, unknown>>): CrewBriefInput {
  const roleRaw = rawArgs['role'];
  const prompt = typeof rawArgs['prompt'] === 'string' ? rawArgs['prompt'] : '';
  if (!isRoleId(roleRaw)) throw new Error(`Invalid role. Expected one of: ${ROLE_IDS.join(', ')}`);
  if (!prompt.trim()) throw new Error('prompt is required');
  const repoDir = asNonEmptyString(rawArgs['repo_dir']);
  const correlationId = asNonEmptyString(rawArgs['correlation_id']);
  const touchedPaths = asStringArray(rawArgs['touched_paths']);
  return {
    role: roleRaw,
    prompt,
    ...(repoDir ? { repo_dir: repoDir } : {}),
    ...(correlationId ? { correlation_id: correlationId } : {}),
    ...(touchedPaths ? { touched_paths: touchedPaths } : {}),
  };
}

function parseDelegateDesignerInput(rawArgs: Readonly<Record<string, unknown>>): CrewDelegateDesignerInput {
  const prompt = typeof rawArgs['prompt'] === 'string' ? rawArgs['prompt'] : '';
  if (!prompt.trim()) throw new Error('prompt is required');
  const repoDir = asNonEmptyString(rawArgs['repo_dir']);
  const mode = isDesignMode(rawArgs['mode']) ? rawArgs['mode'] : undefined;
  const permissionMode = isDesignerPermissionMode(rawArgs['permission_mode']) ? rawArgs['permission_mode'] : undefined;
  const effort = isOpusEffortLevel(rawArgs['effort']) ? rawArgs['effort'] : undefined;
  const maxBudgetUsd =
    typeof rawArgs['max_budget_usd'] === 'number' && Number.isFinite(rawArgs['max_budget_usd'])
      ? rawArgs['max_budget_usd']
      : undefined;
  const runSloplint = typeof rawArgs['run_sloplint'] === 'boolean' ? rawArgs['run_sloplint'] : undefined;
  const targetPaths = asStringArray(rawArgs['target_paths']);
  return {
    prompt,
    ...(repoDir ? { repo_dir: repoDir } : {}),
    ...(mode ? { mode } : {}),
    ...(permissionMode ? { permission_mode: permissionMode } : {}),
    ...(effort ? { effort } : {}),
    ...(maxBudgetUsd !== undefined ? { max_budget_usd: maxBudgetUsd } : {}),
    ...(runSloplint !== undefined ? { run_sloplint: runSloplint } : {}),
    ...(targetPaths ? { target_paths: targetPaths } : {}),
  };
}

function parseAuditHandoffInput(rawArgs: Readonly<Record<string, unknown>>): CrewAuditHandoffInput {
  const roleRaw = rawArgs['role'];
  if (!isRoleId(roleRaw)) throw new Error(`Invalid role. Expected one of: ${ROLE_IDS.join(', ')}`);
  const content = typeof rawArgs['content'] === 'string' ? rawArgs['content'] : '';
  const repoDir = asNonEmptyString(rawArgs['repo_dir']);
  const touchedPaths = asStringArray(rawArgs['touched_paths']);
  return {
    role: roleRaw,
    content,
    ...(repoDir ? { repo_dir: repoDir } : {}),
    ...(touchedPaths ? { touched_paths: touchedPaths } : {}),
  };
}

function parseStatusInput(rawArgs: Readonly<Record<string, unknown>>): CrewStatusInput {
  const repoDir = asNonEmptyString(rawArgs['repo_dir']);
  return {
    ...(repoDir ? { repo_dir: repoDir } : {}),
  };
}

interface RegisteredOperation<TInput, TOutput> {
  readonly spec: OperationSpecEntryV1;
  readonly parse: (rawArgs: Readonly<Record<string, unknown>>) => TInput;
  readonly execute: CrewOperationHandler<TInput, TOutput>;
}

export class CrewOperationRegistry {
  readonly spec: OperationSpecV1;
  readonly #facade: CrewFacade;
  readonly #byId: Map<string, OperationSpecEntryV1>;
  readonly #byMcpName: Map<string, OperationSpecEntryV1>;
  readonly #byCliPath: Map<string, OperationSpecEntryV1>;
  readonly #handlers: { readonly [K in CrewOperationId]: RegisteredOperation<CrewOperationContractMap[K]['input'], CrewOperationContractMap[K]['output']> };

  constructor(facade: CrewFacade, spec: OperationSpecV1 = loadCrewOperationSpec()) {
    this.#facade = facade;
    this.spec = spec;
    this.#byId = new Map(spec.operations.map((op) => [op.id, op]));
    this.#byMcpName = new Map(spec.operations.map((op) => [op.mcp.name, op]));
    this.#byCliPath = new Map(spec.operations.map((op) => [op.cli.path.join(' '), op]));

    const requireSpec = (id: CrewOperationId): OperationSpecEntryV1 => {
      const entry = this.#byId.get(id);
      if (!entry) {
        throw new Error(`OperationSpec is missing required operation "${id}"`);
      }
      return entry;
    };

    this.#handlers = {
      'crew.route': {
        spec: requireSpec('crew.route'),
        parse: parseRouteInput,
        execute: async (input, ctx) => {
          const repoDir = input.repo_dir ?? ctx.cwd;
          const workspace = await probeWorkspaceWithSpi(repoDir, {
            extraTouchedPaths: input.touched_paths,
            env: ctx.env,
          });
          return this.#facade.routeTask(input.prompt, workspace, {
            sourceHarness: input.harness ?? 'cli',
            forcedRoles: input.force_roles,
          });
        },
      },
      'crew.compile-rules': {
        spec: requireSpec('crew.compile-rules'),
        parse: parseCompileRulesInput,
        execute: async (input, ctx) => {
          const repoDir = input.repo_dir ?? ctx.cwd;
          const workspace = await probeWorkspaceWithSpi(repoDir, {
            extraTouchedPaths: input.touched_paths,
            env: ctx.env,
          });
          const loaded = await loadWorkspaceAndHubRules(repoDir, ctx.env);
          return {
            policy: this.#facade.compileRolePolicy(input.role, workspace, {
              extraRules: loaded.rules,
              touchedPaths: input.touched_paths ?? workspace.touchedPaths,
            }),
            discoveredHubs: loaded.discoveredHubs,
            repoLocalRuleCount: loaded.repoLocalRuleCount,
            rulebookProvider: loaded.rulebookProvider,
          };
        },
      },
      'crew.brief': {
        spec: requireSpec('crew.brief'),
        parse: parseBriefInput,
        execute: async (input, ctx) => {
          const repoDir = input.repo_dir ?? ctx.cwd;
          const workspace = await probeWorkspaceWithSpi(repoDir, {
            extraTouchedPaths: input.touched_paths,
            env: ctx.env,
          });
          const loaded = await loadWorkspaceAndHubRules(repoDir, ctx.env);
          return this.#facade.createRoleBrief({
            role: input.role,
            prompt: input.prompt,
            workspace,
            extraRules: loaded.rules,
            correlationId: input.correlation_id,
          });
        },
      },
      'crew.delegate-designer': {
        spec: requireSpec('crew.delegate-designer'),
        parse: parseDelegateDesignerInput,
        execute: async (input, ctx) => {
          const repoDir = input.repo_dir ?? ctx.cwd;
          const workspace = await probeWorkspaceWithSpi(repoDir, {
            extraTouchedPaths: input.target_paths,
            env: ctx.env,
          });
          const loaded = await loadWorkspaceAndHubRules(repoDir, ctx.env);
          return delegateDesignerToOpus({
            facade: this.#facade,
            prompt: input.prompt,
            workspaceDir: repoDir,
            workspace,
            extraRules: loaded.rules,
            env: ctx.env,
            options: {
              mode: input.mode,
              permissionMode: input.permission_mode,
              effort: input.effort,
              maxBudgetUsd: input.max_budget_usd,
              runSloplint: input.run_sloplint,
              targetPaths: input.target_paths,
            },
          });
        },
      },
      'crew.audit-handoff': {
        spec: requireSpec('crew.audit-handoff'),
        parse: parseAuditHandoffInput,
        execute: async (input, ctx) => {
          const repoDir = input.repo_dir ?? ctx.cwd;
          const workspace = await probeWorkspaceWithSpi(repoDir, {
            extraTouchedPaths: input.touched_paths,
            env: ctx.env,
          });
          const spi = createSpiClientContainer({ workspaceRoot: repoDir, env: ctx.env });
          const dlpPort = createRuntimeDlpSanitizerPort(spi, {
            scanText: (text, channel) => scanTextForDlpFindings(text, channel),
            redactText: (text, replacement) => redactTextWithBuiltinRegex(text, replacement),
          });
          return this.#facade.auditHandoffWithDlp(
            {
              role: input.role,
              content: input.content,
              touchedPaths: input.touched_paths ?? workspace.touchedPaths,
              workspace,
            },
            dlpPort,
          );
        },
      },
      'crew.status': {
        spec: requireSpec('crew.status'),
        parse: parseStatusInput,
        execute: async (input, ctx) => {
          const repoDir = input.repo_dir ?? ctx.cwd;
          const workspace = await probeWorkspaceWithSpi(repoDir, { env: ctx.env });
          const loaded = await loadWorkspaceAndHubRules(repoDir, ctx.env);
          const designerEnvironment = await probeDesignerEnvironment({ env: ctx.env });
          return {
            server: {
              name: this.spec.service.name,
              version: this.spec.service.version,
            },
            workspace,
            roles: this.#facade.listRoles().map((r) => ({
              id: r.id,
              title: r.title,
              backend: r.backend,
              skill: r.skillName,
            })),
            discoveredHubs: loaded.discoveredHubs,
            repoLocalRuleCount: loaded.repoLocalRuleCount,
            rulebookProvider: loaded.rulebookProvider,
            designerEnvironment,
          };
        },
      },
    };
  }

  listOperations(options: CrewListOptions = {}): readonly OperationSpecEntryV1[] {
    if (options.readOnly) {
      return this.spec.operations.filter((op) => op.policy.access === 'read');
    }
    return this.spec.operations;
  }

  listMcpTools(options: CrewListOptions = {}): readonly McpToolDescriptor[] {
    const readOnlyMode = Boolean(options.readOnly);
    return this.listOperations({ readOnly: readOnlyMode }).map((op) => {
      const isReadOnly = op.policy.access === 'read';
      const description =
        readOnlyMode && op.mcp.readOnlyDescription
          ? op.mcp.readOnlyDescription
          : op.mcp.description;
      return {
        name: op.mcp.name,
        title: op.mcp.title,
        description,
        inputSchema: op.inputSchema,
        annotations: {
          readOnlyHint: isReadOnly,
          destructiveHint: op.policy.access === 'destructive',
          idempotentHint: op.policy.idempotent ?? isReadOnly,
          openWorldHint: op.id === 'crew.delegate-designer',
        },
        _meta: {
          'x-mcp-read-only': isReadOnly,
        },
      };
    });
  }

  findById(id: string): OperationSpecEntryV1 | undefined {
    return this.#byId.get(id);
  }

  findByMcpName(name: string): OperationSpecEntryV1 | undefined {
    return this.#byMcpName.get(name);
  }

  findByCliPath(cliPath: readonly string[]): OperationSpecEntryV1 | undefined {
    return this.#byCliPath.get(cliPath.join(' '));
  }

  #normalizeContext(ctx?: Partial<CrewOperationCallContext>): CrewOperationCallContext {
    const env = ctx?.env ?? process.env;
    return {
      cwd: ctx?.cwd ?? process.cwd(),
      env,
      readOnly: ctx?.readOnly ?? isReadOnlyEnv(env),
    };
  }

  async invoke<K extends CrewOperationId>(
    id: K,
    rawArgs: Readonly<Record<string, unknown>>,
    ctx?: Partial<CrewOperationCallContext>,
  ): Promise<CrewOperationContractMap[K]['output']> {
    const resolvedCtx = this.#normalizeContext(ctx);
    const entry = this.#handlers[id];
    if (resolvedCtx.readOnly && entry.spec.policy.access !== 'read') {
      throw new Error(
        `Operation "${entry.spec.mcp.name}" is disabled in read-only mode (${CREW_READ_ONLY_ENV}=true)`,
      );
    }
    const repoDir = resolveRepoDir(rawArgs, resolvedCtx.cwd);
    const parsed = entry.parse({ ...rawArgs, repo_dir: repoDir });
    return entry.execute(parsed, resolvedCtx);
  }

  async invokeByMcpName(
    toolName: string,
    rawArgs: Readonly<Record<string, unknown>>,
    ctx?: Partial<CrewOperationCallContext>,
  ): Promise<CrewOperationOutput> {
    const op = this.#byMcpName.get(toolName);
    if (!op || !(op.id in this.#handlers)) {
      throw new Error(`Unknown tool: ${toolName}`);
    }
    return this.invoke(op.id as CrewOperationId, rawArgs, ctx);
  }

  async invokeByCliPath(
    cliPath: readonly string[],
    rawArgs: Readonly<Record<string, unknown>>,
    ctx?: Partial<CrewOperationCallContext>,
  ): Promise<CrewOperationOutput> {
    const op = this.#byCliPath.get(cliPath.join(' '));
    if (!op || !(op.id in this.#handlers)) {
      throw new Error(`Unknown command: ${cliPath.join(' ')}`);
    }
    return this.invoke(op.id as CrewOperationId, rawArgs, ctx);
  }
}
