// Zero-dependency Harness SPI v0.2 Consumer Port & Pipeline Runner for Crew.
// Supports static, state, exec, ipc (unix/http/https/mcp-bridge), hybrid, and injected DI providers
// with 6-tier precedence, Option C compatibility-epoch SemVer checks, strict descriptor permissions,
// and fail-closed DLP / fail-open discovery semantics.

import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type {
  DlpDecision,
  DlpFinding,
  DlpRedactPayloadParams,
  DlpRedactPayloadResult,
  DlpSanitizerPort,
  DlpScanPayloadParams,
  DlpScanPayloadResult,
  SpiContractChannel,
  SpiError,
  SpiErrorCode,
  SpiInjectedProvider,
  SpiPipelineOutcome,
  SpiPipelineStageOutcome,
  SpiResolutionTier,
  SpiSingletonOutcome,
  SpiTransportKind,
} from '../core/spi-contracts.mts';

export const HARNESS_SPI_VERSION = '0.2' as const;

const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
const CONTRACT_REF_RE =
  /^(?:(?:@[a-z0-9][a-z0-9-]{0,38}|local|[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+)\/)?[a-z][a-z0-9-]{1,62}@(?:[1-9][0-9]*|0\.(?:0|[1-9][0-9]*))$/;
const PROVIDER_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

export interface ParsedSemver {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly pre: readonly string[];
}

export interface ExecTransportConfig {
  readonly command: string;
  readonly args?: readonly string[] | undefined;
  readonly env?: Readonly<Record<string, string>> | undefined;
  readonly timeoutMs?: number | undefined;
}

export interface StateTransportConfig {
  readonly registryFile?: string | undefined;
  readonly workspacesDir?: string | undefined;
  readonly harnessesDir?: string | undefined;
  readonly maxStalenessMs?: number | undefined;
}

export interface IpcTransportConfig {
  readonly protocol: 'unix' | 'pipe' | 'http' | 'https' | 'mcp-bridge';
  readonly socketPath?: string | undefined;
  readonly pipeName?: string | undefined;
  readonly endpoint?: string | undefined;
  readonly allowRemoteHttps?: boolean | undefined;
  readonly tokenFile?: string | undefined;
  readonly tokenEnv?: string | undefined;
  readonly command?: string | undefined;
  readonly args?: readonly string[] | undefined;
  readonly env?: Readonly<Record<string, string>> | undefined;
  readonly opToolMap?: Readonly<Record<string, string>> | undefined;
  readonly timeoutMs?: number | undefined;
}

export interface DescriptorHealthConfig {
  readonly mode?: 'file-exists' | string | undefined;
  readonly path?: string | undefined;
}

export interface ProviderDescriptor {
  readonly spiVersion?: string | undefined;
  readonly contract: string;
  readonly contractVersion?: string | undefined;
  readonly contractUri?: string | undefined;
  readonly id: string;
  readonly name?: string | undefined;
  readonly version?: string | undefined;
  readonly enabled?: boolean | undefined;
  readonly priority?: number | undefined;
  readonly stage?: string | undefined;
  readonly features?: readonly string[] | undefined;
  readonly transport: string;
  readonly static?: Readonly<Record<string, unknown>> | undefined;
  readonly state?: StateTransportConfig | undefined;
  readonly exec?: ExecTransportConfig | undefined;
  readonly ipc?: IpcTransportConfig | undefined;
  readonly transports?: {
    readonly static?: Readonly<Record<string, unknown>> | undefined;
    readonly state?: StateTransportConfig | undefined;
    readonly exec?: ExecTransportConfig | undefined;
    readonly ipc?: IpcTransportConfig | undefined;
  } | undefined;
  readonly opRouting?: Readonly<Record<string, readonly string[]>> | undefined;
  readonly health?: DescriptorHealthConfig | undefined;
  readonly metadata?: Readonly<Record<string, unknown>> | undefined;
}

export interface PermissionCheckResult {
  readonly ok: boolean;
  readonly reason?: string | undefined;
}

export interface HealthCheckResult {
  readonly ok: boolean;
  readonly status: 'healthy' | 'stale' | 'invalid';
  readonly reason?: string | undefined;
}

export interface RegisteredProviderEntry {
  readonly contract: string;
  readonly id: string;
  readonly file: string;
  readonly descriptor: ProviderDescriptor;
  readonly permissions: PermissionCheckResult;
  readonly health: HealthCheckResult;
}

export interface UserContractBinding {
  readonly provider?: string | undefined;
  readonly contractRange?: string | undefined;
  readonly order?: readonly string[] | undefined;
  readonly disabled?: readonly string[] | undefined;
}

export interface UserBindingsFile {
  readonly spiVersion?: string | undefined;
  readonly contracts?: Readonly<Record<string, UserContractBinding>> | undefined;
}

export interface WorkspaceContractBinding {
  readonly preferred?: readonly string[] | undefined;
  readonly provider?: string | undefined;
  readonly contractRange?: string | undefined;
  readonly order?: readonly string[] | undefined;
  readonly disabled?: readonly string[] | undefined;
}

export interface WorkspaceBindingsFile {
  readonly spiVersion?: string | undefined;
  readonly bindings?: Readonly<Record<string, WorkspaceContractBinding>> | undefined;
}

export interface TransportInvokeMeta {
  readonly stale?: boolean | undefined;
  readonly durationMs?: number | undefined;
}

export type TransportInvokeResult<TResult> =
  | {
      readonly ok: true;
      readonly transport: SpiTransportKind;
      readonly result: TResult;
      readonly meta?: TransportInvokeMeta | undefined;
    }
  | {
      readonly ok: false;
      readonly transport: SpiTransportKind;
      readonly error: SpiError;
      readonly meta?: TransportInvokeMeta | undefined;
    };

export interface RegisterProviderResult {
  readonly ok: true;
  readonly file: string;
  readonly descriptor: ProviderDescriptor;
}

export type UnregisterProviderResult =
  | {
      readonly ok: true;
      readonly contract: string;
      readonly id: string;
      readonly removed: string;
    }
  | {
      readonly ok: false;
      readonly error: string;
    };

export interface SpiClientOptions {
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly workspaceRoot?: string | null | undefined;
  readonly caller?: string | undefined;
  readonly defaultTimeoutMs?: number | undefined;
}

export interface SingletonInvokeOptions<TParams, TResult> {
  readonly requiredFeatures?: readonly string[] | undefined;
  readonly contractRange?: string | null | undefined;
  readonly fallback?: ((op: string, params: TParams, reason: string) => Promise<TResult> | TResult) | undefined;
}

export interface PipelineInvokeOptions {
  readonly requiredFeatures?: readonly string[] | undefined;
  readonly contractRange?: string | null | undefined;
}

export interface DlpFallbackEngine {
  scanText(text: string, channel?: string | null): readonly DlpFinding[];
  redactText(text: string, replacement: string): {
    readonly redactedText: string;
    readonly changed: boolean;
    readonly findings: readonly DlpFinding[];
  };
}

export function resolveSpiHome(env: NodeJS.ProcessEnv = process.env): string {
  if (env['HARNESS_SPI_HOME'] && env['HARNESS_SPI_HOME'].trim()) {
    return path.resolve(env['HARNESS_SPI_HOME'].trim());
  }
  if (env['XDG_CONFIG_HOME'] && env['XDG_CONFIG_HOME'].trim()) {
    return path.resolve(env['XDG_CONFIG_HOME'].trim(), 'harness-spi');
  }
  const home = path.resolve(env['HOME'] || env['USERPROFILE'] || os.homedir());
  if (process.platform === 'win32' && env['LOCALAPPDATA']) {
    return path.resolve(env['LOCALAPPDATA'], 'harness-spi');
  }
  return path.join(home, '.config', 'harness-spi');
}

export function expandSpiTilde(val: string, env: NodeJS.ProcessEnv = process.env): string {
  const home = path.resolve(env['HOME'] || env['USERPROFILE'] || os.homedir());
  if (val === '~') return home;
  if (val.startsWith('~/') || val.startsWith('~\\')) return path.join(home, val.slice(2));
  return val;
}

function deepExpandTildeValue<T>(obj: T, env: NodeJS.ProcessEnv): T {
  if (typeof obj === 'string') return expandSpiTilde(obj, env) as unknown as T;
  if (Array.isArray(obj)) return obj.map((item) => deepExpandTildeValue(item, env)) as unknown as T;
  if (obj && typeof obj === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      out[k] = deepExpandTildeValue(v, env);
    }
    return out as T;
  }
  return obj;
}

function readJsonFileSafe<T>(filePath: string | null | undefined): T | null {
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
  } catch {
    return null;
  }
}

export function parseSemver(raw: string): ParsedSemver | null {
  const match = raw.trim().match(SEMVER_RE);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    pre: match[4] ? match[4].split('.') : [],
  };
}

export function compareSemver(a: ParsedSemver, b: ParsedSemver): number {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  if (a.patch !== b.patch) return a.patch - b.patch;
  if (a.pre.length === 0 && b.pre.length === 0) return 0;
  if (a.pre.length === 0) return 1;
  if (b.pre.length === 0) return -1;
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i += 1) {
    const ai = a.pre[i];
    const bi = b.pre[i];
    if (ai === undefined) return -1;
    if (bi === undefined) return 1;
    if (ai === bi) continue;
    const an = /^\d+$/.test(ai);
    const bn = /^\d+$/.test(bi);
    if (an && bn) return Number(ai) - Number(bi);
    if (an) return -1;
    if (bn) return 1;
    return ai < bi ? -1 : 1;
  }
  return 0;
}

function channelDefaultVersion(contractId: string): string {
  const epoch = contractId.slice(contractId.lastIndexOf('@') + 1);
  return epoch.startsWith('0.') ? `${epoch}.0` : `${epoch}.0.0`;
}

function matchesChannelEpoch(contractId: string, sv: ParsedSemver): boolean {
  const epoch = contractId.slice(contractId.lastIndexOf('@') + 1);
  if (epoch.startsWith('0.')) {
    return sv.major === 0 && sv.minor === Number(epoch.slice(2));
  }
  return sv.major === Number(epoch);
}

export function satisfiesSemver(version: string | ParsedSemver, range?: string | null): boolean {
  if (!range || range === '*') return true;
  const sv = typeof version === 'string' ? parseSemver(version) : version;
  if (!sv) return false;
  for (const branch of range.split('||')) {
    const tokens = branch.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) continue;
    let ok = true;
    let preMatch = false;
    for (const tok of tokens) {
      if (tok === '*' || tok === 'x' || tok === 'X') continue;
      const match = tok.match(/^(<=|>=|<|>|=|\^|~)?(.+)$/);
      if (!match) {
        ok = false;
        break;
      }
      const op = match[1] || '=';
      const tv = parseSemver(match[2] ?? '');
      if (!tv) {
        ok = false;
        break;
      }
      if (tv.pre.length > 0 && tv.major === sv.major && tv.minor === sv.minor && tv.patch === sv.patch) {
        preMatch = true;
      }
      if (op === '^') {
        const upper: ParsedSemver =
          tv.major > 0
            ? { major: tv.major + 1, minor: 0, patch: 0, pre: [] }
            : tv.minor > 0
              ? { major: 0, minor: tv.minor + 1, patch: 0, pre: [] }
              : { major: 0, minor: 0, patch: tv.patch + 1, pre: [] };
        if (compareSemver(sv, tv) < 0 || compareSemver(sv, upper) >= 0) ok = false;
      } else if (op === '~') {
        const upper: ParsedSemver = { major: tv.major, minor: tv.minor + 1, patch: 0, pre: [] };
        if (compareSemver(sv, tv) < 0 || compareSemver(sv, upper) >= 0) ok = false;
      } else {
        const cmp = compareSemver(sv, tv);
        if (
          (op === '=' && cmp !== 0) ||
          (op === '>' && cmp <= 0) ||
          (op === '>=' && cmp < 0) ||
          (op === '<' && cmp >= 0) ||
          (op === '<=' && cmp > 0)
        ) {
          ok = false;
        }
      }
      if (!ok) break;
    }
    if (ok && (sv.pre.length === 0 || preMatch)) return true;
  }
  return false;
}

function assertValidContractRef(contractId: string): string {
  if (!CONTRACT_REF_RE.test(contractId)) {
    throw new Error(`Invalid SPI contract ID: "${contractId}"`);
  }
  return contractId;
}

function assertValidProviderId(providerId: string): string {
  if (!PROVIDER_ID_RE.test(providerId)) {
    throw new Error(`Invalid SPI provider ID: "${providerId}"`);
  }
  return providerId;
}

function contractSlug(contractId: string): string {
  return assertValidContractRef(contractId).replace(/\//g, '__');
}

export function contractBindEnvVar(contractId: string): string {
  const at = contractId.lastIndexOf('@');
  const base = contractId.slice(0, at);
  const epoch = contractId.slice(at + 1).replace(/\./g, '_');
  const norm = base.replace(/[^a-z0-9]+/gi, '_').replace(/^_+|_+$/g, '').toUpperCase();
  return `HARNESS_SPI_BIND_${norm}_V${epoch}`;
}

export function checkDescriptorPermissions(filePath: string): PermissionCheckResult {
  if (process.platform === 'win32') return { ok: true };
  try {
    const stat = fs.lstatSync(filePath);
    if (stat.isSymbolicLink()) return { ok: false, reason: 'invalid-permissions: symlink rejected' };
    if (typeof process.getuid === 'function' && stat.uid !== process.getuid()) {
      return { ok: false, reason: 'invalid-permissions: uid mismatch' };
    }
    if ((stat.mode & 0o022) !== 0) {
      return { ok: false, reason: 'invalid-permissions: group/world writable' };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

function extractTransportConfig<TConfig>(descriptor: ProviderDescriptor, kind: 'static' | 'state' | 'exec' | 'ipc'): TConfig | null {
  if (descriptor.transport === kind && descriptor[kind] !== undefined) {
    return descriptor[kind] as unknown as TConfig;
  }
  if (descriptor.transports && descriptor.transports[kind] !== undefined) {
    return descriptor.transports[kind] as unknown as TConfig;
  }
  return null;
}

export function checkDescriptorHealth(descriptor: ProviderDescriptor, env: NodeJS.ProcessEnv = process.env): HealthCheckResult {
  if (descriptor.health?.mode === 'file-exists' && descriptor.health.path) {
    const p = expandSpiTilde(descriptor.health.path, env);
    if (!fs.existsSync(p)) {
      return { ok: false, status: 'stale', reason: `missing file: ${p}` };
    }
  }
  const kinds =
    descriptor.transport === 'hybrid'
      ? (Object.keys(descriptor.transports ?? {}) as Array<'static' | 'state' | 'exec' | 'ipc'>)
      : [descriptor.transport as 'static' | 'state' | 'exec' | 'ipc'];

  let foundAny = false;
  for (const kind of kinds) {
    const cfg = extractTransportConfig<unknown>(descriptor, kind);
    if (cfg !== null) {
      foundAny = true;
      if (descriptor.transport !== 'hybrid') {
        if (kind === 'state') {
          const regFile = (cfg as StateTransportConfig).registryFile;
          if (regFile && !fs.existsSync(expandSpiTilde(regFile, env))) {
            return { ok: false, status: 'stale', reason: `state file missing: ${regFile}` };
          }
        } else if (kind === 'exec') {
          const execCfg = cfg as ExecTransportConfig;
          if (execCfg.command && path.isAbsolute(execCfg.command) && !fs.existsSync(execCfg.command)) {
            return { ok: false, status: 'stale', reason: `executable missing: ${execCfg.command}` };
          }
          const scriptArg = execCfg.args?.[0];
          if (scriptArg && path.isAbsolute(scriptArg) && !fs.existsSync(scriptArg)) {
            return { ok: false, status: 'stale', reason: `script missing: ${scriptArg}` };
          }
        } else if (kind === 'ipc') {
          const ipcCfg = cfg as IpcTransportConfig;
          if (ipcCfg.protocol === 'unix' && ipcCfg.socketPath && !fs.existsSync(expandSpiTilde(ipcCfg.socketPath, env))) {
            return { ok: false, status: 'stale', reason: `unix socket missing: ${ipcCfg.socketPath}` };
          }
        }
      }
    }
  }
  if (!foundAny) {
    return { ok: false, status: 'invalid', reason: 'no transport configuration present' };
  }
  return { ok: true, status: 'healthy' };
}

export function listSpiProviders(
  contractId: string,
  env: NodeJS.ProcessEnv = process.env,
): readonly RegisteredProviderEntry[] {
  const dir = path.join(resolveSpiHome(env), 'contracts', contractSlug(contractId), 'providers');
  if (!fs.existsSync(dir)) return [];
  const entries: RegisteredProviderEntry[] = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!ent.isFile() || !ent.name.endsWith('.json')) continue;
    const file = path.join(dir, ent.name);
    const descriptor = readJsonFileSafe<ProviderDescriptor>(file);
    if (!descriptor || typeof descriptor !== 'object' || !descriptor.id || descriptor.contract !== contractId) {
      continue;
    }
    entries.push({
      contract: contractId,
      id: descriptor.id,
      file,
      descriptor,
      permissions: checkDescriptorPermissions(file),
      health: checkDescriptorHealth(descriptor, env),
    });
  }
  return entries;
}

export function registerSpiProvider(
  descriptor: ProviderDescriptor,
  env: NodeJS.ProcessEnv = process.env,
): RegisterProviderResult {
  assertValidContractRef(descriptor.contract);
  assertValidProviderId(descriptor.id);
  const contractVersion = descriptor.contractVersion?.trim() || channelDefaultVersion(descriptor.contract);
  const parsed = parseSemver(contractVersion);
  if (!parsed || !matchesChannelEpoch(descriptor.contract, parsed)) {
    throw new Error(`Invalid contractVersion "${contractVersion}" for "${descriptor.contract}"`);
  }

  const normalized: ProviderDescriptor = {
    spiVersion: HARNESS_SPI_VERSION,
    contract: descriptor.contract,
    contractVersion,
    ...(descriptor.contractUri ? { contractUri: descriptor.contractUri } : {}),
    id: descriptor.id,
    name: descriptor.name || descriptor.id,
    version: descriptor.version || '0.2.4',
    enabled: descriptor.enabled !== false,
    priority: Number.isFinite(Number(descriptor.priority)) ? Number(descriptor.priority) : 100,
    stage: descriptor.stage || 'default',
    features: Array.isArray(descriptor.features) ? [...new Set(descriptor.features.map(String))] : [],
    transport: descriptor.transport,
    ...(descriptor.static ? { static: descriptor.static } : {}),
    ...(descriptor.state ? { state: descriptor.state } : {}),
    ...(descriptor.exec ? { exec: descriptor.exec } : {}),
    ...(descriptor.ipc ? { ipc: descriptor.ipc } : {}),
    ...(descriptor.transports ? { transports: descriptor.transports } : {}),
    ...(descriptor.opRouting ? { opRouting: descriptor.opRouting } : {}),
    ...(descriptor.health ? { health: descriptor.health } : {}),
    metadata: {
      ...(descriptor.metadata ?? {}),
      registeredAt: new Date().toISOString(),
    },
  };

  const dir = path.join(resolveSpiHome(env), 'contracts', contractSlug(normalized.contract), 'providers');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, `${normalized.id}.json`);
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(normalized, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, file);
  if (process.platform !== 'win32') {
    try {
      fs.chmodSync(file, 0o600);
    } catch {
      // ignore chmod failures on restricted filesystems
    }
  }
  return { ok: true, file, descriptor: normalized };
}

export function unregisterSpiProvider(
  contractId: string,
  providerId: string,
  env: NodeJS.ProcessEnv = process.env,
): UnregisterProviderResult {
  assertValidContractRef(contractId);
  assertValidProviderId(providerId);
  const file = path.join(resolveSpiHome(env), 'contracts', contractSlug(contractId), 'providers', `${providerId}.json`);
  if (!fs.existsSync(file)) {
    return { ok: false, error: `Provider "${providerId}" not found for ${contractId}` };
  }
  fs.unlinkSync(file);
  return { ok: true, contract: contractId, id: providerId, removed: file };
}

function workspaceHash(repoRoot: string): string {
  return crypto.createHash('sha256').update(path.resolve(repoRoot), 'utf8').digest('hex').slice(0, 12);
}

function isSpiErrorCode(value: unknown): value is SpiErrorCode {
  return (
    value === 'INVALID_REQUEST' ||
    value === 'INVALID_PARAMS' ||
    value === 'UNSUPPORTED_OP' ||
    value === 'PERMISSION_DENIED' ||
    value === 'UNAVAILABLE' ||
    value === 'TIMEOUT' ||
    value === 'SCHEMA_MISMATCH' ||
    value === 'INTERNAL'
  );
}

function normalizeWireError(raw: unknown, fallbackMessage: string): SpiError {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>;
    const code = isSpiErrorCode(rec['code']) ? rec['code'] : 'INTERNAL';
    const message = typeof rec['message'] === 'string' && rec['message'] ? rec['message'] : fallbackMessage;
    return { code, message, ...(typeof rec['retryable'] === 'boolean' ? { retryable: rec['retryable'] } : {}) };
  }
  return { code: 'INTERNAL', message: fallbackMessage };
}

async function invokeStaticTransport<TResult>(
  descriptor: ProviderDescriptor,
  cfg: Readonly<Record<string, unknown>>,
  op: string,
  params: Readonly<Record<string, unknown>>,
  env: NodeJS.ProcessEnv,
): Promise<TransportInvokeResult<TResult>> {
  const expanded = deepExpandTildeValue(cfg, env);
  if (Object.prototype.hasOwnProperty.call(expanded, op)) {
    return { ok: true, transport: 'static', result: expanded[op] as TResult };
  }
  if (descriptor.contract === 'harness-discovery@1') {
    const detectBlock = expanded['detect'] as
      | { readonly harnesses?: Readonly<Record<string, { readonly configDir?: string }>>; readonly updatedAt?: string }
      | undefined;
    if (op === 'resolve-homes' && detectBlock?.harnesses) {
      const homes: Record<string, string> = {};
      for (const [k, v] of Object.entries(detectBlock.harnesses)) {
        if (v?.configDir) homes[k] = v.configDir;
      }
      return {
        ok: true,
        transport: 'static',
        result: { homes, updatedAt: detectBlock.updatedAt ?? null } as TResult,
      };
    }
    if (op === 'get-harness' && detectBlock?.harnesses) {
      const targetId = typeof params['id'] === 'string' ? params['id'] : '';
      return {
        ok: true,
        transport: 'static',
        result: { harness: detectBlock.harnesses[targetId] ?? null } as TResult,
      };
    }
  }
  return {
    ok: false,
    transport: 'static',
    error: { code: 'UNSUPPORTED_OP', message: `Static provider "${descriptor.id}" has no entry for "${op}"` },
  };
}

async function invokeStateTransport<TResult>(
  descriptor: ProviderDescriptor,
  cfg: StateTransportConfig,
  op: string,
  params: Readonly<Record<string, unknown>>,
  env: NodeJS.ProcessEnv,
): Promise<TransportInvokeResult<TResult>> {
  const regFile = cfg.registryFile ? expandSpiTilde(cfg.registryFile, env) : null;
  if (!regFile || !fs.existsSync(regFile)) {
    return {
      ok: false,
      transport: 'state',
      error: { code: 'UNAVAILABLE', message: `State file missing: ${String(regFile)}` },
    };
  }
  let stale = false;
  if (cfg.maxStalenessMs) {
    try {
      const age = Date.now() - fs.statSync(regFile).mtimeMs;
      if (age > Number(cfg.maxStalenessMs)) stale = true;
    } catch {
      // ignore stat errors
    }
  }

  const reg = readJsonFileSafe<Record<string, unknown>>(regFile);
  if (!reg) {
    return {
      ok: false,
      transport: 'state',
      error: { code: 'INTERNAL', message: `Unreadable JSON state file: ${regFile}` },
    };
  }

  if (descriptor.contract === 'harness-discovery@1') {
    const harnesses = deepExpandTildeValue((reg['harnesses'] as Record<string, Record<string, unknown>>) || {}, env);
    if (op === 'detect') {
      const detected = new Set<string>(Array.isArray(reg['detectedIds']) ? (reg['detectedIds'] as string[]) : []);
      const repoRoot = typeof params['repoRoot'] === 'string' ? params['repoRoot'] : null;
      if (params['scope'] === 'project' && repoRoot && cfg.workspacesDir) {
        const wsFile = path.join(expandSpiTilde(cfg.workspacesDir, env), `${workspaceHash(repoRoot)}.json`);
        const ws = readJsonFileSafe<{
          readonly detectedIds?: readonly string[];
          readonly harnesses?: Readonly<Record<string, Record<string, unknown>>>;
        }>(wsFile);
        if (ws && Array.isArray(ws.detectedIds)) {
          for (const id of ws.detectedIds) detected.add(id);
          if (ws.harnesses && typeof ws.harnesses === 'object') {
            for (const [k, v] of Object.entries(ws.harnesses)) {
              harnesses[k] = { ...(harnesses[k] ?? {}), ...deepExpandTildeValue(v, env) };
            }
          }
        }
      }
      return {
        ok: true,
        transport: 'state',
        meta: { stale },
        result: {
          detectedIds: [...detected],
          harnesses,
          updatedAt: typeof reg['updatedAt'] === 'string' ? reg['updatedAt'] : null,
        } as TResult,
      };
    }
    if (op === 'resolve-homes') {
      const homes: Record<string, string> = {};
      for (const [id, h] of Object.entries(harnesses)) {
        if (typeof h?.['configDir'] === 'string') homes[id] = h['configDir'];
      }
      return {
        ok: true,
        transport: 'state',
        meta: { stale },
        result: {
          homes,
          updatedAt: typeof reg['updatedAt'] === 'string' ? reg['updatedAt'] : null,
        } as TResult,
      };
    }
    if (op === 'get-harness') {
      const targetId = typeof params['id'] === 'string' ? params['id'] : '';
      const detailDir = cfg.harnessesDir ? expandSpiTilde(cfg.harnessesDir, env) : null;
      const detail =
        detailDir && targetId
          ? readJsonFileSafe<Record<string, unknown>>(path.join(detailDir, `${targetId}.json`))
          : null;
      return {
        ok: true,
        transport: 'state',
        meta: { stale },
        result: {
          harness: deepExpandTildeValue(detail ?? harnesses[targetId] ?? null, env),
        } as TResult,
      };
    }
  }

  if (Object.prototype.hasOwnProperty.call(reg, op)) {
    return {
      ok: true,
      transport: 'state',
      meta: { stale },
      result: deepExpandTildeValue(reg[op], env) as TResult,
    };
  }
  return {
    ok: false,
    transport: 'state',
    error: { code: 'UNSUPPORTED_OP', message: `State transport cannot satisfy op "${op}"` },
  };
}

function invokeExecTransport<TResult>(
  descriptor: ProviderDescriptor,
  cfg: ExecTransportConfig,
  op: string,
  params: Readonly<Record<string, unknown>>,
  caller: string,
  workspaceRoot: string | null,
  env: NodeJS.ProcessEnv,
  defaultTimeoutMs: number,
): Promise<TransportInvokeResult<TResult>> {
  if (!cfg.command) {
    return Promise.resolve({
      ok: false,
      transport: 'exec',
      error: { code: 'UNAVAILABLE', message: 'exec transport not configured' },
    });
  }

  const timeoutMs = Math.max(100, Number(cfg.timeoutMs) || defaultTimeoutMs);
  const reqEnvelope = {
    spi: HARNESS_SPI_VERSION,
    id: `req_${crypto.randomBytes(6).toString('hex')}`,
    contract: descriptor.contract,
    contractVersion: descriptor.contractVersion,
    op,
    params,
    context: {
      caller,
      workspace: workspaceRoot ? path.resolve(workspaceRoot) : null,
      traceId: `tr_${crypto.randomBytes(4).toString('hex')}`,
      deadlineMs: timeoutMs,
    },
  };
  const started = Date.now();

  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (val: TransportInvokeResult<TResult>): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(val);
    };

    const child = spawn(cfg.command, cfg.args ? [...cfg.args] : [], {
      env: { ...env, ...(cfg.env ?? {}), HARNESS_SPI_VERSION },
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
      windowsHide: true,
    });

    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore kill error
      }
      finish({
        ok: false,
        transport: 'exec',
        error: { code: 'TIMEOUT', message: `Provider "${descriptor.id}" timed out after ${timeoutMs}ms`, retryable: true },
      });
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (err) => {
      finish({
        ok: false,
        transport: 'exec',
        error: { code: 'UNAVAILABLE', message: err.message, retryable: true },
      });
    });
    child.on('close', (code) => {
      const durationMs = Date.now() - started;
      const trimmed = stdout.trim();
      if (!trimmed) {
        finish({
          ok: false,
          transport: 'exec',
          error: {
            code: 'INTERNAL',
            message: `Provider "${descriptor.id}" exited (${String(code)}) with empty stdout${stderr ? `: ${stderr.trim()}` : ''}`,
          },
          meta: { durationMs },
        });
        return;
      }
      let parsed: Record<string, unknown>;
      try {
        const lines = trimmed.split('\n').filter(Boolean);
        parsed = JSON.parse(lines[lines.length - 1] ?? '') as Record<string, unknown>;
      } catch (err) {
        finish({
          ok: false,
          transport: 'exec',
          error: {
            code: 'SCHEMA_MISMATCH',
            message: `Invalid JSON response from "${descriptor.id}": ${err instanceof Error ? err.message : String(err)}`,
          },
          meta: { durationMs },
        });
        return;
      }

      if (parsed['ok'] === false) {
        finish({
          ok: false,
          transport: 'exec',
          error: normalizeWireError(parsed['error'], `Provider "${descriptor.id}" returned ok:false`),
          meta: { durationMs },
        });
        return;
      }
      if (parsed['ok'] !== true) {
        finish({
          ok: false,
          transport: 'exec',
          error: { code: 'SCHEMA_MISMATCH', message: 'Response envelope missing boolean "ok"' },
          meta: { durationMs },
        });
        return;
      }
      finish({
        ok: true,
        transport: 'exec',
        result: parsed['result'] as TResult,
        meta: { durationMs },
      });
    });

    child.stdin.end(`${JSON.stringify(reqEnvelope)}\n`);
  });
}

function invokeUnixSocketIpc<TResult>(
  socketTarget: string,
  descriptor: ProviderDescriptor,
  op: string,
  params: Readonly<Record<string, unknown>>,
  caller: string,
  workspaceRoot: string | null,
  timeoutMs: number,
): Promise<TransportInvokeResult<TResult>> {
  const reqEnvelope = {
    spi: HARNESS_SPI_VERSION,
    id: `req_${crypto.randomBytes(6).toString('hex')}`,
    contract: descriptor.contract,
    contractVersion: descriptor.contractVersion,
    op,
    params,
    context: {
      caller,
      workspace: workspaceRoot ? path.resolve(workspaceRoot) : null,
      traceId: `tr_${crypto.randomBytes(4).toString('hex')}`,
      deadlineMs: timeoutMs,
    },
  };
  const started = Date.now();

  return new Promise((resolve) => {
    let buf = '';
    let settled = false;
    const sock = net.createConnection(socketTarget);
    const finish = (val: TransportInvokeResult<TResult>): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        sock.destroy();
      } catch {
        // ignore destroy errors
      }
      resolve(val);
    };

    const timer = setTimeout(() => {
      finish({
        ok: false,
        transport: 'ipc',
        error: { code: 'TIMEOUT', message: `IPC socket timed out after ${timeoutMs}ms`, retryable: true },
      });
    }, timeoutMs);

    sock.on('connect', () => {
      sock.write(`${JSON.stringify(reqEnvelope)}\n`);
    });
    sock.on('data', (chunk: Buffer) => {
      buf += chunk.toString('utf8');
      const idx = buf.indexOf('\n');
      if (idx === -1) return;
      const line = buf.slice(0, idx).trim();
      try {
        const parsed = JSON.parse(line) as Record<string, unknown>;
        if (parsed['ok'] === true) {
          finish({
            ok: true,
            transport: 'ipc',
            result: parsed['result'] as TResult,
            meta: { durationMs: Date.now() - started },
          });
        } else {
          finish({
            ok: false,
            transport: 'ipc',
            error: normalizeWireError(parsed['error'], 'IPC error'),
            meta: { durationMs: Date.now() - started },
          });
        }
      } catch (err) {
        finish({
          ok: false,
          transport: 'ipc',
          error: { code: 'SCHEMA_MISMATCH', message: err instanceof Error ? err.message : String(err) },
        });
      }
    });
    sock.on('error', (err) => {
      finish({ ok: false, transport: 'ipc', error: { code: 'UNAVAILABLE', message: err.message, retryable: true } });
    });
  });
}

function invokeHttpIpc<TResult>(
  cfg: IpcTransportConfig,
  descriptor: ProviderDescriptor,
  op: string,
  params: Readonly<Record<string, unknown>>,
  caller: string,
  workspaceRoot: string | null,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
): Promise<TransportInvokeResult<TResult>> {
  let url: URL;
  try {
    url = new URL(cfg.endpoint ?? '');
  } catch {
    return Promise.resolve({ ok: false, transport: 'ipc', error: { code: 'INVALID_REQUEST', message: 'Invalid IPC URL' } });
  }
  const isLoopback = ['127.0.0.1', '::1', '[::1]', 'localhost'].includes(url.hostname);
  if (url.protocol === 'http:' && !isLoopback) {
    return Promise.resolve({
      ok: false,
      transport: 'ipc',
      error: { code: 'PERMISSION_DENIED', message: 'Plaintext HTTP IPC is restricted strictly to loopback hosts' },
    });
  }
  if (url.protocol === 'https:' && !isLoopback && !cfg.allowRemoteHttps) {
    return Promise.resolve({
      ok: false,
      transport: 'ipc',
      error: { code: 'PERMISSION_DENIED', message: 'Remote HTTPS IPC requires allowRemoteHttps: true' },
    });
  }
  let token = '';
  if (cfg.tokenFile) {
    const tf = expandSpiTilde(cfg.tokenFile, env);
    if (fs.existsSync(tf)) token = fs.readFileSync(tf, 'utf8').trim();
  } else if (cfg.tokenEnv && env[cfg.tokenEnv]) {
    token = String(env[cfg.tokenEnv]).trim();
  }
  const bodyStr = JSON.stringify({
    spi: HARNESS_SPI_VERSION,
    id: `req_${crypto.randomBytes(6).toString('hex')}`,
    contract: descriptor.contract,
    contractVersion: descriptor.contractVersion,
    op,
    params,
    context: {
      caller,
      workspace: workspaceRoot ? path.resolve(workspaceRoot) : null,
      traceId: `tr_${crypto.randomBytes(4).toString('hex')}`,
      deadlineMs: timeoutMs,
    },
  });
  const started = Date.now();
  const client = url.protocol === 'https:' ? https : http;

  return new Promise((resolve) => {
    const req = client.request(
      url,
      {
        method: 'POST',
        timeout: timeoutMs,
        headers: {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(bodyStr),
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
      },
      (res) => {
        let body = '';
        res.on('data', (d: Buffer) => {
          body += d.toString('utf8');
        });
        res.on('end', () => {
          try {
            const parsed = JSON.parse(body) as Record<string, unknown>;
            if (parsed['ok'] === true) {
              resolve({
                ok: true,
                transport: 'ipc',
                result: parsed['result'] as TResult,
                meta: { durationMs: Date.now() - started },
              });
            } else {
              resolve({
                ok: false,
                transport: 'ipc',
                error: normalizeWireError(parsed['error'], `HTTP ${String(res.statusCode)}`),
              });
            }
          } catch (err) {
            resolve({
              ok: false,
              transport: 'ipc',
              error: { code: 'SCHEMA_MISMATCH', message: err instanceof Error ? err.message : String(err) },
            });
          }
        });
      },
    );
    req.on('timeout', () => {
      req.destroy();
      resolve({ ok: false, transport: 'ipc', error: { code: 'TIMEOUT', message: `HTTP IPC timed out after ${timeoutMs}ms`, retryable: true } });
    });
    req.on('error', (err) => {
      resolve({ ok: false, transport: 'ipc', error: { code: 'UNAVAILABLE', message: err.message, retryable: true } });
    });
    req.end(bodyStr);
  });
}

async function invokeIpcTransport<TResult>(
  descriptor: ProviderDescriptor,
  cfg: IpcTransportConfig,
  op: string,
  params: Readonly<Record<string, unknown>>,
  caller: string,
  workspaceRoot: string | null,
  env: NodeJS.ProcessEnv,
  defaultTimeoutMs: number,
): Promise<TransportInvokeResult<TResult>> {
  const timeoutMs = Math.max(100, Number(cfg.timeoutMs) || defaultTimeoutMs);
  if (cfg.protocol === 'unix' && cfg.socketPath) {
    return invokeUnixSocketIpc<TResult>(expandSpiTilde(cfg.socketPath, env), descriptor, op, params, caller, workspaceRoot, timeoutMs);
  }
  if (cfg.protocol === 'pipe' && cfg.pipeName) {
    return invokeUnixSocketIpc<TResult>(cfg.pipeName, descriptor, op, params, caller, workspaceRoot, timeoutMs);
  }
  if (cfg.protocol === 'http' || cfg.protocol === 'https') {
    return invokeHttpIpc<TResult>(cfg, descriptor, op, params, caller, workspaceRoot, env, timeoutMs);
  }
  return {
    ok: false,
    transport: 'ipc',
    error: { code: 'UNSUPPORTED_OP', message: `IPC protocol "${cfg.protocol}" unsupported in lightweight port` },
  };
}

interface SelectedCandidate {
  readonly kind: 'injected' | 'registry';
  readonly id: string;
  readonly contractVersion: string;
  readonly priority: number;
  readonly features: readonly string[];
  readonly injected?: SpiInjectedProvider<unknown, unknown> | undefined;
  readonly registry?: RegisteredProviderEntry | undefined;
}

interface ResolutionPlan {
  readonly tier: SpiResolutionTier;
  readonly directive: string;
  readonly disabled: boolean;
  readonly selected: readonly SelectedCandidate[];
}

/**
 * GoF IoC/DI Container + Strategy/Chain-of-Responsibility Port for Harness SPI v0.2 contracts.
 */
export class SpiClientContainer {
  readonly env: NodeJS.ProcessEnv;
  readonly workspaceRoot: string | null;
  readonly caller: string;
  readonly defaultTimeoutMs: number;
  readonly #injected = new Map<SpiContractChannel, readonly SpiInjectedProvider<unknown, unknown>[]>();

  constructor(options: SpiClientOptions = {}) {
    this.env = options.env ?? process.env;
    this.workspaceRoot = options.workspaceRoot ?? null;
    this.caller = options.caller ?? 'crew@0.2.4';
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 3000;
  }

  inject<TParams, TResult>(
    contractId: SpiContractChannel,
    provider: SpiInjectedProvider<TParams, TResult> | readonly SpiInjectedProvider<TParams, TResult>[],
  ): this {
    const list = Array.isArray(provider) ? provider : [provider];
    this.#injected.set(
      contractId,
      list as readonly SpiInjectedProvider<unknown, unknown>[],
    );
    return this;
  }

  private resolveCandidates(
    contractId: SpiContractChannel,
    cardinality: 'singleton' | 'collection' | 'pipeline',
    requiredFeatures: readonly string[],
    contractRange: string | null,
  ): ResolutionPlan {
    const envVar = contractBindEnvVar(contractId);
    const envRaw = this.env[envVar]?.trim() || null;

    const wsData = this.workspaceRoot
      ? readJsonFileSafe<WorkspaceBindingsFile>(path.join(path.resolve(this.workspaceRoot), '.harness-spi.json'))
      : null;
    const wsBind = wsData?.bindings?.[contractId] ?? null;
    const userBindings = readJsonFileSafe<UserBindingsFile>(path.join(resolveSpiHome(this.env), 'bindings.json'));
    const userBind = userBindings?.contracts?.[contractId] ?? null;

    const activeRanges = [contractRange, wsBind?.contractRange, userBind?.contractRange].filter(
      (r): r is string => Boolean(r && r.trim()),
    );
    const checkRanges = (ver: string): boolean => activeRanges.every((r) => satisfiesSemver(ver, r));

    // Tier 1: Programmatic injected DI
    const injected = this.#injected.get(contractId);
    if (injected && injected.length > 0) {
      const selected: SelectedCandidate[] = [];
      for (const item of injected) {
        const ver = item.contractVersion?.trim() || channelDefaultVersion(contractId);
        const parsed = parseSemver(ver);
        if (!parsed || !matchesChannelEpoch(contractId, parsed) || !checkRanges(ver)) continue;
        const feats = item.features ?? [];
        if (requiredFeatures.some((f) => feats.length > 0 && !feats.includes(f))) continue;
        selected.push({
          kind: 'injected',
          id: item.id,
          contractVersion: ver,
          priority: item.priority ?? 1000,
          features: feats,
          injected: item,
        });
      }
      return {
        tier: 'injected',
        directive: selected.map((s) => s.id).join(',') || 'none',
        disabled: false,
        selected: cardinality === 'singleton' ? selected.slice(0, 1) : selected,
      };
    }

    // Tier 2: Environment override directive
    if (envRaw === 'builtin' || envRaw === 'disabled') {
      return {
        tier: 'env',
        directive: envRaw,
        disabled: envRaw === 'disabled',
        selected: [],
      };
    }

    const disabledSet = new Set<string>([...(userBind?.disabled ?? []), ...(wsBind?.disabled ?? [])]);
    const discovered = listSpiProviders(contractId, this.env);
    const eligible: SelectedCandidate[] = [];

    for (const entry of discovered) {
      const { descriptor, permissions, health } = entry;
      const ver = descriptor.contractVersion?.trim() || channelDefaultVersion(contractId);
      const parsed = parseSemver(ver);
      if (!parsed || !matchesChannelEpoch(contractId, parsed)) continue;
      if (descriptor.enabled === false || disabledSet.has(descriptor.id)) continue;
      const needsStrictPerms = ['exec', 'ipc', 'hybrid'].includes(descriptor.transport);
      if (needsStrictPerms && !permissions.ok) continue;
      if (!health.ok) continue;
      if (!checkRanges(ver)) continue;
      const feats = descriptor.features ?? [];
      if (requiredFeatures.some((f) => !feats.includes(f))) continue;

      eligible.push({
        kind: 'registry',
        id: descriptor.id,
        contractVersion: ver,
        priority: Number(descriptor.priority ?? 100),
        features: feats,
        registry: entry,
      });
    }

    eligible.sort((a, b) => {
      if (b.priority !== a.priority) return b.priority - a.priority;
      const pa = parseSemver(a.contractVersion);
      const pb = parseSemver(b.contractVersion);
      if (pa && pb) {
        const cmp = compareSemver(pb, pa);
        if (cmp !== 0) return cmp;
      }
      return a.id.localeCompare(b.id);
    });

    if (cardinality === 'singleton') {
      if (envRaw) {
        const hit = eligible.find((e) => e.id === envRaw);
        if (hit) return { tier: 'env', directive: envRaw, disabled: false, selected: [hit] };
      }
      if (wsBind) {
        const pref = Array.isArray(wsBind.preferred)
          ? wsBind.preferred
          : wsBind.provider
            ? [wsBind.provider]
            : [];
        for (const id of pref) {
          if (id === 'builtin' || id === 'disabled') {
            return { tier: 'workspace', directive: id, disabled: id === 'disabled', selected: [] };
          }
          const hit = eligible.find((e) => e.id === id);
          if (hit) return { tier: 'workspace', directive: id, disabled: false, selected: [hit] };
        }
      }
      if (userBind?.provider) {
        if (userBind.provider === 'builtin' || userBind.provider === 'disabled') {
          return {
            tier: 'user-binding',
            directive: userBind.provider,
            disabled: userBind.provider === 'disabled',
            selected: [],
          };
        }
        const hit = eligible.find((e) => e.id === userBind.provider);
        if (hit) return { tier: 'user-binding', directive: userBind.provider, disabled: false, selected: [hit] };
      }
      if (eligible[0]) {
        return { tier: 'auto-priority', directive: eligible[0].id, disabled: false, selected: [eligible[0]] };
      }
      return { tier: 'fallback', directive: 'builtin', disabled: false, selected: [] };
    }

    const explicitOrder = envRaw
      ? envRaw.split(',').map((s) => s.trim()).filter(Boolean)
      : wsBind?.order && wsBind.order.length > 0
        ? wsBind.order
        : userBind?.order && userBind.order.length > 0
          ? userBind.order
          : null;

    let ordered = [...eligible];
    let tier: SpiResolutionTier = ordered.length > 0 ? 'auto-priority' : 'fallback';
    if (explicitOrder) {
      tier = envRaw ? 'env' : wsBind?.order?.length ? 'workspace' : 'user-binding';
      const byId = new Map(eligible.map((e) => [e.id, e]));
      const pinned = explicitOrder.map((id) => byId.get(id)).filter((e): e is SelectedCandidate => Boolean(e));
      const pinnedIds = new Set(pinned.map((e) => e.id));
      const rest = eligible.filter((e) => !pinnedIds.has(e.id));
      ordered = [...pinned, ...rest];
    }

    return {
      tier,
      directive: ordered.map((e) => e.id).join(',') || 'builtin',
      disabled: false,
      selected: ordered,
    };
  }

  private async runCandidate<TParams extends object, TResult>(
    contractId: SpiContractChannel,
    candidate: SelectedCandidate,
    op: string,
    params: TParams,
  ): Promise<TransportInvokeResult<TResult>> {
    if (candidate.kind === 'injected' && candidate.injected) {
      const started = Date.now();
      try {
        const result = (await candidate.injected.invoke(op, params, {
          op,
          contract: contractId,
          workspaceRoot: this.workspaceRoot,
          env: this.env,
        })) as TResult;
        return { ok: true, transport: 'injected', result, meta: { durationMs: Date.now() - started } };
      } catch (err) {
        return {
          ok: false,
          transport: 'injected',
          error: { code: 'INTERNAL', message: err instanceof Error ? err.message : String(err) },
          meta: { durationMs: Date.now() - started },
        };
      }
    }

    const entry = candidate.registry;
    if (!entry) {
      return { ok: false, transport: 'builtin', error: { code: 'UNAVAILABLE', message: 'Missing registry entry' } };
    }
    const { descriptor } = entry;
    const route =
      descriptor.transport === 'hybrid'
        ? [...(descriptor.opRouting?.[op] ?? Object.keys(descriptor.transports ?? {}))]
        : [descriptor.transport];

    const paramRecord = params as unknown as Readonly<Record<string, unknown>>;
    let lastError: SpiError = { code: 'UNAVAILABLE', message: `No usable transport for "${op}"` };
    let lastTransport: SpiTransportKind = 'exec';

    for (const kind of route) {
      if (kind === 'static') {
        lastTransport = 'static';
        const cfg = extractTransportConfig<Readonly<Record<string, unknown>>>(descriptor, 'static');
        if (!cfg) continue;
        const res = await invokeStaticTransport<TResult>(descriptor, cfg, op, paramRecord, this.env);
        if (res.ok) return res;
        lastError = res.error;
      } else if (kind === 'state') {
        lastTransport = 'state';
        const cfg = extractTransportConfig<StateTransportConfig>(descriptor, 'state');
        if (!cfg) continue;
        const res = await invokeStateTransport<TResult>(descriptor, cfg, op, paramRecord, this.env);
        if (res.ok) {
          if (res.meta?.stale && route.length > 1) {
            const idx = route.indexOf(kind);
            if (idx >= 0 && idx + 1 < route.length) continue;
          }
          return res;
        }
        lastError = res.error;
      } else if (kind === 'exec') {
        lastTransport = 'exec';
        const cfg = extractTransportConfig<ExecTransportConfig>(descriptor, 'exec');
        if (!cfg) continue;
        const res = await invokeExecTransport<TResult>(
          descriptor,
          cfg,
          op,
          paramRecord,
          this.caller,
          this.workspaceRoot,
          this.env,
          this.defaultTimeoutMs,
        );
        if (res.ok) return res;
        lastError = res.error;
        if (lastError.code === 'INVALID_PARAMS') break;
      } else if (kind === 'ipc') {
        lastTransport = 'ipc';
        const cfg = extractTransportConfig<IpcTransportConfig>(descriptor, 'ipc');
        if (!cfg) continue;
        const res = await invokeIpcTransport<TResult>(
          descriptor,
          cfg,
          op,
          paramRecord,
          this.caller,
          this.workspaceRoot,
          this.env,
          this.defaultTimeoutMs,
        );
        if (res.ok) return res;
        lastError = res.error;
        if (lastError.code === 'INVALID_PARAMS') break;
      }
    }

    return { ok: false, transport: lastTransport, error: lastError };
  }

  async invokeSingleton<TParams extends object, TResult>(
    contractId: SpiContractChannel,
    op: string,
    params: TParams,
    options: SingletonInvokeOptions<TParams, TResult> = {},
  ): Promise<SpiSingletonOutcome<TResult>> {
    const plan = this.resolveCandidates(
      contractId,
      'singleton',
      options.requiredFeatures ?? [],
      options.contractRange ?? null,
    );
    if (plan.disabled) {
      return {
        ok: false,
        disabled: true,
        provider: null,
        tier: plan.tier,
        error: { code: 'UNAVAILABLE', message: `Contract ${contractId} disabled by binding` },
      };
    }

    const winner = plan.selected[0];
    if (winner) {
      const outcome = await this.runCandidate<TParams, TResult>(contractId, winner, op, params);
      if (outcome.ok) {
        return {
          ok: true,
          provider: winner.id,
          contractVersion: winner.contractVersion,
          tier: plan.tier,
          transport: outcome.transport,
          features: winner.features,
          result: outcome.result,
        };
      }
      if (options.fallback) {
        const fbResult = await options.fallback(op, params, `provider-error:${outcome.error.message}`);
        return {
          ok: true,
          provider: 'builtin-fallback',
          contractVersion: winner.contractVersion,
          tier: 'fallback',
          transport: 'builtin',
          features: [],
          result: fbResult,
        };
      }
      return {
        ok: false,
        provider: winner.id,
        tier: plan.tier,
        error: outcome.error,
      };
    }

    if (options.fallback) {
      const fbResult = await options.fallback(op, params, 'no-provider');
      return {
        ok: true,
        provider: 'builtin-fallback',
        contractVersion: channelDefaultVersion(contractId),
        tier: plan.tier,
        transport: 'builtin',
        features: [],
        result: fbResult,
      };
    }
    return {
      ok: false,
      provider: null,
      tier: plan.tier,
      error: { code: 'UNAVAILABLE', message: `No provider registered for ${contractId}` },
    };
  }

  hasProviders(contractId: SpiContractChannel, requiredFeatures: readonly string[] = []): boolean {
    const plan = this.resolveCandidates(contractId, 'pipeline', requiredFeatures, null);
    return !plan.disabled && plan.selected.length > 0;
  }

  async invokeDlpScanPipeline(
    params: DlpScanPayloadParams,
    fallback: DlpFallbackEngine,
    options: PipelineInvokeOptions = {},
  ): Promise<SpiPipelineOutcome<DlpScanPayloadResult>> {
    const plan = this.resolveCandidates(
      'dlp-sanitizer@0.1',
      'pipeline',
      options.requiredFeatures ?? ['scan-payload'],
      options.contractRange ?? '^0.1.0',
    );

    if (plan.disabled) {
      return {
        ok: true,
        contract: 'dlp-sanitizer@0.1',
        tier: plan.tier,
        disabled: true,
        shortCircuited: false,
        failClosed: false,
        stages: [],
        verdict: {
          decision: 'allow',
          clean: true,
          findings: [],
          findingCount: 0,
          reason: 'Contract disabled by binding',
          provider: null,
          failClosed: false,
        },
      };
    }

    if (plan.selected.length === 0) {
      const text = params.text ?? (params.payload ? JSON.stringify(params.payload) : '');
      const findings = fallback.scanText(text, params.channel);
      const decision: DlpDecision = findings.length > 0 ? 'deny' : 'allow';
      const verdict: DlpScanPayloadResult = {
        decision,
        clean: findings.length === 0,
        findings,
        findingCount: findings.length,
        reason: findings.length > 0 ? `Built-in DLP detected ${findings.length} leak(s)` : null,
        provider: 'builtin-regex-dlp',
        failClosed: true,
      };
      return {
        ok: true,
        contract: 'dlp-sanitizer@0.1',
        tier: plan.tier,
        shortCircuited: decision === 'deny',
        failClosed: true,
        stages: [{ provider: 'builtin-regex-dlp', ok: true, transport: 'builtin', result: verdict }],
        verdict,
      };
    }

    const stages: SpiPipelineStageOutcome<DlpScanPayloadResult>[] = [];
    const aggregatedFindings: DlpFinding[] = [];
    let highestDecision: DlpDecision = 'allow';
    let topReason: string | null = null;
    let topProvider: string | null = null;

    for (const candidate of plan.selected) {
      const res = await this.runCandidate<DlpScanPayloadParams, DlpScanPayloadResult>(
        'dlp-sanitizer@0.1',
        candidate,
        'scan-payload',
        params,
      );

      if (!res.ok) {
        const failReason = `DLP stage "${candidate.id}" failed closed (${res.error.code}): ${res.error.message}`;
        const failVerdict: DlpScanPayloadResult = {
          decision: 'deny',
          clean: false,
          findings: aggregatedFindings,
          findingCount: aggregatedFindings.length,
          reason: failReason,
          provider: candidate.id,
          failClosed: true,
        };
        stages.push({
          provider: candidate.id,
          ok: false,
          transport: res.transport,
          error: res.error,
          result: failVerdict,
          durationMs: res.meta?.durationMs,
        });
        return {
          ok: true,
          contract: 'dlp-sanitizer@0.1',
          tier: plan.tier,
          shortCircuited: true,
          failClosed: true,
          stages,
          verdict: failVerdict,
        };
      }

      const stageResult = res.result;
      stages.push({
        provider: candidate.id,
        ok: true,
        transport: res.transport,
        result: stageResult,
        durationMs: res.meta?.durationMs,
      });
      aggregatedFindings.push(...stageResult.findings);

      if (stageResult.decision === 'deny') {
        const denyVerdict: DlpScanPayloadResult = {
          decision: 'deny',
          clean: false,
          findings: aggregatedFindings,
          findingCount: aggregatedFindings.length,
          reason: stageResult.reason ?? `Blocked by DLP stage "${candidate.id}"`,
          provider: candidate.id,
          failClosed: true,
        };
        return {
          ok: true,
          contract: 'dlp-sanitizer@0.1',
          tier: plan.tier,
          shortCircuited: true,
          failClosed: true,
          stages,
          verdict: denyVerdict,
        };
      }

      if (stageResult.decision === 'ask' && highestDecision === 'allow') {
        highestDecision = 'ask';
        topReason = stageResult.reason ?? `Escalated by DLP stage "${candidate.id}"`;
        topProvider = candidate.id;
      } else if (!topProvider) {
        topProvider = candidate.id;
      }
    }

    const clean = highestDecision === 'allow' && aggregatedFindings.length === 0;
    return {
      ok: true,
      contract: 'dlp-sanitizer@0.1',
      tier: plan.tier,
      shortCircuited: false,
      failClosed: true,
      stages,
      verdict: {
        decision: highestDecision,
        clean,
        findings: aggregatedFindings,
        findingCount: aggregatedFindings.length,
        reason: topReason,
        provider: topProvider,
        failClosed: true,
      },
    };
  }

  async invokeDlpRedactPipeline(
    params: DlpRedactPayloadParams,
    fallback: DlpFallbackEngine,
    options: PipelineInvokeOptions = {},
  ): Promise<SpiPipelineOutcome<DlpRedactPayloadResult>> {
    const plan = this.resolveCandidates(
      'dlp-sanitizer@0.1',
      'pipeline',
      options.requiredFeatures ?? ['redact-payload'],
      options.contractRange ?? '^0.1.0',
    );
    const replacement = params.replacement ?? '[REDACTED]';

    if (plan.disabled) {
      return {
        ok: true,
        contract: 'dlp-sanitizer@0.1',
        tier: plan.tier,
        disabled: true,
        shortCircuited: false,
        failClosed: false,
        stages: [],
        verdict: {
          clean: true,
          changed: false,
          redactedText: params.text ?? null,
          redactedPayload: params.payload ?? null,
          findings: [],
          findingCount: 0,
          provider: null,
        },
      };
    }

    if (plan.selected.length === 0) {
      const inputText = params.text ?? '';
      const out = fallback.redactText(inputText, replacement);
      const verdict: DlpRedactPayloadResult = {
        clean: out.findings.length === 0,
        changed: out.changed,
        redactedText: params.text !== undefined && params.text !== null ? out.redactedText : null,
        redactedPayload: params.payload ?? null,
        findings: out.findings,
        findingCount: out.findings.length,
        provider: 'builtin-regex-dlp',
      };
      return {
        ok: true,
        contract: 'dlp-sanitizer@0.1',
        tier: plan.tier,
        shortCircuited: false,
        failClosed: true,
        stages: [{ provider: 'builtin-regex-dlp', ok: true, transport: 'builtin', result: verdict }],
        verdict,
      };
    }

    const stages: SpiPipelineStageOutcome<DlpRedactPayloadResult>[] = [];
    const allFindings: DlpFinding[] = [];
    let currentText: string | null | undefined = params.text;
    let currentPayload: Readonly<Record<string, unknown>> | null | undefined = params.payload;
    let anyChanged = false;
    let lastProvider: string | null = null;

    for (const candidate of plan.selected) {
      const stageParams: DlpRedactPayloadParams = {
        ...(currentText !== undefined ? { text: currentText } : {}),
        ...(currentPayload !== undefined ? { payload: currentPayload } : {}),
        replacement,
        ...(params.direction !== undefined ? { direction: params.direction } : {}),
        ...(params.channel !== undefined ? { channel: params.channel } : {}),
      };

      const res = await this.runCandidate<DlpRedactPayloadParams, DlpRedactPayloadResult>(
        'dlp-sanitizer@0.1',
        candidate,
        'redact-payload',
        stageParams,
      );

      if (!res.ok) {
        const errMsg = `DLP redact stage "${candidate.id}" failed closed (${res.error.code}): ${res.error.message}`;
        const failVerdict: DlpRedactPayloadResult = {
          clean: false,
          changed: false,
          redactedText: null,
          redactedPayload: null,
          findings: allFindings,
          findingCount: allFindings.length,
          provider: candidate.id,
          failClosed: true,
          error: errMsg,
        };
        stages.push({
          provider: candidate.id,
          ok: false,
          transport: res.transport,
          error: res.error,
          result: failVerdict,
          durationMs: res.meta?.durationMs,
        });
        return {
          ok: false,
          contract: 'dlp-sanitizer@0.1',
          tier: plan.tier,
          shortCircuited: true,
          failClosed: true,
          stages,
          verdict: failVerdict,
        };
      }

      const stageResult = res.result;
      stages.push({
        provider: candidate.id,
        ok: true,
        transport: res.transport,
        result: stageResult,
        durationMs: res.meta?.durationMs,
      });
      allFindings.push(...stageResult.findings);
      if (stageResult.changed) anyChanged = true;
      if (typeof stageResult.redactedText === 'string') {
        currentText = stageResult.redactedText;
      }
      if (stageResult.redactedPayload !== undefined && stageResult.redactedPayload !== null) {
        currentPayload = stageResult.redactedPayload;
      }
      lastProvider = candidate.id;
    }

    return {
      ok: true,
      contract: 'dlp-sanitizer@0.1',
      tier: plan.tier,
      shortCircuited: false,
      failClosed: true,
      stages,
      verdict: {
        clean: allFindings.length === 0,
        changed: anyChanged,
        redactedText: currentText ?? null,
        redactedPayload: currentPayload ?? null,
        findings: allFindings,
        findingCount: allFindings.length,
        provider: lastProvider,
        failClosed: true,
      },
    };
  }
}

export function createSpiClientContainer(options: SpiClientOptions = {}): SpiClientContainer {
  return new SpiClientContainer(options);
}

export function createRuntimeDlpSanitizerPort(
  container: SpiClientContainer,
  fallback: DlpFallbackEngine,
): DlpSanitizerPort {
  return {
    scanPayload(params: DlpScanPayloadParams): Promise<SpiPipelineOutcome<DlpScanPayloadResult>> {
      return container.invokeDlpScanPipeline(params, fallback);
    },
    redactPayload(params: DlpRedactPayloadParams): Promise<SpiPipelineOutcome<DlpRedactPayloadResult>> {
      return container.invokeDlpRedactPipeline(params, fallback);
    },
  };
}
