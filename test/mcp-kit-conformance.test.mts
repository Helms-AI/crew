import assert from 'node:assert/strict';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { CrewFacade } from '../lib/core/facade.mts';
import { ROLE_IDS } from '../lib/core/types.mts';
import { handleMcpJsonRpcRequest, type JsonRpcResponse } from '../lib/runtime/mcp-server.mts';
import {
  CREW_READ_ONLY_ENV,
  CrewOperationRegistry,
  isReadOnlyEnv,
  loadCrewOperationSpec,
  OperationSpecValidationError,
  validateOperationSpec,
  type McpToolDescriptor,
} from '../lib/runtime/operations.mts';
import { OPUS_DELEGATE_ENV_FLAG } from '../lib/runtime/opus-bridge.mts';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const CREW_ENTRY = path.join(REPO_ROOT, 'scripts', 'crew.mts');

type FramingMode = 'content-length' | 'ndjson';

interface StdioRpcClient {
  readonly request: (method: string, params?: Readonly<Record<string, unknown>>) => Promise<JsonRpcResponse>;
  readonly notify: (method: string, params?: Readonly<Record<string, unknown>>) => void;
  readonly close: () => Promise<void>;
}

function createStdioRpcClient(
  command: string,
  args: readonly string[],
  framing: FramingMode,
  options: { readonly cwd?: string; readonly env?: NodeJS.ProcessEnv } = {},
): StdioRpcClient {
  const child: ChildProcessWithoutNullStreams = spawn(command, [...args], {
    cwd: options.cwd ?? REPO_ROOT,
    env: options.env ?? process.env,
    stdio: ['pipe', 'pipe', 'pipe'],
    shell: false,
  });

  let nextId = 1;
  let buffer = Buffer.alloc(0);
  let stderrLog = '';
  const pending = new Map<
    number,
    { readonly resolve: (res: JsonRpcResponse) => void; readonly reject: (err: Error) => void; readonly timer: NodeJS.Timeout }
  >();

  const rejectAll = (err: Error): void => {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(err);
    }
    pending.clear();
  };

  const deliverMessage = (rawJson: string): void => {
    const parsed = JSON.parse(rawJson) as JsonRpcResponse;
    if (typeof parsed.id === 'number') {
      const entry = pending.get(parsed.id);
      if (entry) {
        clearTimeout(entry.timer);
        pending.delete(parsed.id);
        entry.resolve(parsed);
      }
    }
  };

  child.stdout.on('data', (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    if (framing === 'ndjson') {
      let nl = buffer.indexOf(0x0a);
      while (nl >= 0) {
        const line = buffer.subarray(0, nl).toString('utf8').trim();
        buffer = buffer.subarray(nl + 1);
        if (line) deliverMessage(line);
        nl = buffer.indexOf(0x0a);
      }
    } else {
      while (buffer.length > 0) {
        const headerEnd = buffer.indexOf('\r\n\r\n');
        if (headerEnd < 0) return;
        const header = buffer.subarray(0, headerEnd).toString('utf8');
        const match = /Content-Length:\s*(\d+)/i.exec(header);
        if (!match?.[1]) {
          buffer = buffer.subarray(headerEnd + 4);
          continue;
        }
        const length = Number.parseInt(match[1], 10);
        const total = headerEnd + 4 + length;
        if (buffer.length < total) return;
        const body = buffer.subarray(headerEnd + 4, total).toString('utf8');
        buffer = buffer.subarray(total);
        deliverMessage(body);
      }
    }
  });

  child.stderr.on('data', (chunk: Buffer) => {
    stderrLog += chunk.toString('utf8');
  });

  child.on('error', (err) => rejectAll(err));
  child.on('close', (code) => {
    if (pending.size > 0) {
      rejectAll(new Error(`MCP process exited early (code=${String(code)}): ${stderrLog}`));
    }
  });

  const writePayload = (payload: Readonly<Record<string, unknown>>): void => {
    const json = JSON.stringify(payload);
    if (framing === 'ndjson') {
      child.stdin.write(`${json}\n`);
    } else {
      const len = Buffer.byteLength(json, 'utf8');
      child.stdin.write(`Content-Length: ${len}\r\n\r\n${json}`);
    }
  };

  return {
    request(method, params) {
      const id = nextId++;
      return new Promise<JsonRpcResponse>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`Timed out waiting for MCP response to ${method} (stderr: ${stderrLog})`));
        }, 10_000);
        pending.set(id, { resolve, reject, timer });
        writePayload({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) });
      });
    },
    notify(method, params) {
      writePayload({ jsonrpc: '2.0', method, ...(params ? { params } : {}) });
    },
    async close() {
      try {
        child.stdin.end();
      } catch {
        // ignore
      }
      if (child.exitCode === null) {
        await new Promise<void>((resolve) => {
          const grace = setTimeout(() => {
            if (child.exitCode === null) {
              child.kill('SIGTERM');
            }
          }, 500);
          const hard = setTimeout(() => {
            clearTimeout(grace);
            resolve();
          }, 1_500);
          child.once('close', () => {
            clearTimeout(grace);
            clearTimeout(hard);
            resolve();
          });
        });
      }
    },
  };
}

function runCrewCli(
  argv: readonly string[],
  options: { readonly cwd?: string; readonly env?: NodeJS.ProcessEnv } = {},
): Promise<{ readonly exitCode: number; readonly stdout: string; readonly stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CREW_ENTRY, ...argv], {
      cwd: options.cwd ?? REPO_ROOT,
      env: options.env ?? process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('close', (code) => {
      resolve({ exitCode: code ?? 1, stdout, stderr });
    });
  });
}

function createIsolatedEnv(tmpDir: string, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    ...process.env,
    HARNESS_SPI_HOME: path.join(tmpDir, 'spi-empty'),
    ...extra,
  };
}

describe('Crew OperationSpec v1, Unified Registry & 5-Layer Testing Gate', () => {
  it('Layer 4: validates operations.spec.json against OperationSpec v1 and enforces golden tool schema parity', () => {
    const spec = loadCrewOperationSpec();
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')) as { version: string };

    assert.equal(spec.specVersion, '1.0.0');
    assert.equal(spec.service.name, 'crew');
    assert.equal(spec.service.toolPrefix, 'crew_');
    assert.equal(spec.service.version, pkg.version);
    assert.equal(spec.operations.length, 6);

    const goldenSnapshot = [
      {
        id: 'crew.route',
        mcpName: 'crew_route',
        cliPath: ['route'],
        access: 'read',
        required: ['prompt'],
        properties: ['prompt', 'repo_dir', 'harness', 'touched_paths', 'force_roles'],
      },
      {
        id: 'crew.compile-rules',
        mcpName: 'crew_compile_rules',
        cliPath: ['compile'],
        access: 'read',
        required: ['role'],
        properties: ['role', 'repo_dir', 'touched_paths'],
      },
      {
        id: 'crew.brief',
        mcpName: 'crew_brief',
        cliPath: ['brief'],
        access: 'read',
        required: ['role', 'prompt'],
        properties: ['role', 'prompt', 'repo_dir', 'correlation_id', 'touched_paths'],
      },
      {
        id: 'crew.delegate-designer',
        mcpName: 'crew_delegate_designer',
        cliPath: ['design'],
        access: 'write',
        required: ['prompt'],
        properties: [
          'prompt',
          'repo_dir',
          'mode',
          'permission_mode',
          'effort',
          'max_budget_usd',
          'run_sloplint',
          'target_paths',
        ],
      },
      {
        id: 'crew.audit-handoff',
        mcpName: 'crew_audit_handoff',
        cliPath: ['audit'],
        access: 'read',
        required: ['role', 'content'],
        properties: ['role', 'content', 'repo_dir', 'touched_paths'],
      },
      {
        id: 'crew.status',
        mcpName: 'crew_status',
        cliPath: ['status'],
        access: 'read',
        required: [],
        properties: ['repo_dir'],
      },
    ] as const;

    const actualSnapshot = spec.operations.map((op) => {
      const schemaProps = op.inputSchema['properties'] as Record<string, unknown>;
      const required = Array.isArray(op.inputSchema['required']) ? (op.inputSchema['required'] as string[]) : [];
      return {
        id: op.id,
        mcpName: op.mcp.name,
        cliPath: [...op.cli.path],
        access: op.policy.access,
        required,
        properties: Object.keys(schemaProps),
      };
    });

    assert.deepEqual(actualSnapshot, goldenSnapshot);

    // Verify role enums stay aligned with canonical ROLE_IDS
    for (const op of spec.operations) {
      const props = op.inputSchema['properties'] as Record<string, { enum?: string[]; items?: { enum?: string[] } }>;
      if (props['role']?.enum) {
        assert.deepEqual(props['role'].enum, [...ROLE_IDS]);
      }
      if (props['force_roles']?.items?.enum) {
        assert.deepEqual(props['force_roles'].items.enum, [...ROLE_IDS]);
      }
    }
  });

  it('Layer 4: validateOperationSpec rejects malformed specs with structured OperationSpecValidationError', () => {
    assert.throws(() => validateOperationSpec(null), OperationSpecValidationError);
    assert.throws(
      () =>
        validateOperationSpec({
          specVersion: '2.0.0',
          extraField: true,
          service: { name: 'Bad_Name', toolPrefix: '123', version: '', description: 42 },
          operations: [],
        }),
      (err: unknown) => {
        assert.ok(err instanceof OperationSpecValidationError);
        assert.ok(err.errors.length >= 5);
        return true;
      },
    );

    const validOp = loadCrewOperationSpec().operations[0]!;
    assert.throws(
      () =>
        validateOperationSpec({
          specVersion: '1.0.0',
          service: { name: 'crew', toolPrefix: 'crew_', version: '0.2.6' },
          operations: [
            validOp,
            validOp,
            {
              id: 'Bad ID',
              cli: { path: ['Bad_Path'], summary: 123 },
              mcp: { name: 'other_tool', title: '', description: '', readOnlyDescription: 99 },
              policy: { access: 'admin', audit: 'yes', idempotent: 'no' },
              inputSchema: null,
              outputSchema: null,
              compaction: { returnsRecord: 'no', maxBytes: 10 },
            },
          ],
        }),
      OperationSpecValidationError,
    );
  });

  it('Unit: exercises CrewOperationRegistry lookups, read-only guards, validation errors, and in-process JSON-RPC', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-reg-unit-'));
    try {
      const env = createIsolatedEnv(tmpDir);
      const registry = new CrewOperationRegistry(new CrewFacade());

      assert.equal(registry.findById('crew.status')?.mcp.name, 'crew_status');
      assert.equal(registry.findByMcpName('crew_route')?.id, 'crew.route');
      assert.equal(registry.findByCliPath(['compile'])?.id, 'crew.compile-rules');
      assert.equal(registry.findById('crew.nonexistent'), undefined);

      assert.equal(isReadOnlyEnv({}), false);
      assert.equal(isReadOnlyEnv({ [CREW_READ_ONLY_ENV]: 'true' }), true);
      assert.equal(isReadOnlyEnv({ [CREW_READ_ONLY_ENV]: '1' }), true);
      assert.equal(isReadOnlyEnv({ [CREW_READ_ONLY_ENV]: 'false' }), false);

      // Read-only listing strips write ops and uses readOnlyDescription
      const roTools = registry.listMcpTools({ readOnly: true });
      assert.equal(roTools.length, 5);
      assert.ok(!roTools.some((t) => t.name === 'crew_delegate_designer'));
      for (const tool of roTools) {
        assert.equal(tool._meta['x-mcp-read-only'], true);
        assert.equal(tool.annotations.readOnlyHint, true);
        assert.match(tool.description, /^Read-only /);
      }

      // Write op blocked in read-only mode
      await assert.rejects(
        () => registry.invokeByMcpName('crew_delegate_designer', { prompt: 'Design a card' }, { cwd: tmpDir, env, readOnly: true }),
        /disabled in read-only mode/,
      );

      // Delegate designer recursion guard via registry (fast, zero external spawn)
      const recursionBlocked = await registry.invoke(
        'crew.delegate-designer',
        { prompt: 'Design a card', mode: 'helms-console', permission_mode: 'plan', effort: 'high', max_budget_usd: 1.5, run_sloplint: false },
        { cwd: tmpDir, env: { ...env, [OPUS_DELEGATE_ENV_FLAG]: '1' }, readOnly: false },
      );
      assert.equal(recursionBlocked.ok, false);
      if (!recursionBlocked.ok) {
        assert.equal(recursionBlocked.code, 'RECURSION_BLOCKED');
      }

      // Validation errors
      await assert.rejects(() => registry.invokeByMcpName('crew_unknown', {}, { cwd: tmpDir, env }), /Unknown tool/);
      await assert.rejects(() => registry.invokeByCliPath(['unknown'], {}, { cwd: tmpDir, env }), /Unknown command/);
      await assert.rejects(() => registry.invoke('crew.route', { prompt: '   ' }, { cwd: tmpDir, env }), /prompt is required/);
      await assert.rejects(() => registry.invoke('crew.compile-rules', { role: 'bogus' }, { cwd: tmpDir, env }), /Invalid role/);
      await assert.rejects(() => registry.invoke('crew.brief', { role: 'coder', prompt: '' }, { cwd: tmpDir, env }), /prompt is required/);
      await assert.rejects(() => registry.invoke('crew.brief', { role: 'bogus', prompt: 'hi' }, { cwd: tmpDir, env }), /Invalid role/);
      await assert.rejects(() => registry.invoke('crew.delegate-designer', { prompt: '' }, { cwd: tmpDir, env }), /prompt is required/);
      await assert.rejects(() => registry.invoke('crew.audit-handoff', { role: 'bogus', content: 'x' }, { cwd: tmpDir, env }), /Invalid role/);

      // In-process JSON-RPC happy + notification + error paths
      const ctx = { cwd: tmpDir, env, readOnly: false };
      const initInProc = await handleMcpJsonRpcRequest({ jsonrpc: '2.0', id: 1, method: 'initialize' }, registry, ctx);
      assert.equal((initInProc?.result?.['serverInfo'] as { name: string }).name, 'crew');
      const pingInProc = await handleMcpJsonRpcRequest({ jsonrpc: '2.0', id: 2, method: 'ping' }, registry, ctx);
      assert.deepEqual(pingInProc?.result, {});
      const listInProc = await handleMcpJsonRpcRequest({ jsonrpc: '2.0', id: 3, method: 'tools/list' }, registry, ctx);
      assert.equal((listInProc?.result?.['tools'] as unknown[]).length, 6);
      const callInProc = await handleMcpJsonRpcRequest(
        { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'crew_status', arguments: { repo_dir: tmpDir } } },
        registry,
        ctx,
      );
      assert.equal(callInProc?.error, undefined);
      assert.ok(callInProc?.result?.['structuredContent']);
      assert.equal(await handleMcpJsonRpcRequest({ jsonrpc: '2.0', method: 'notifications/initialized' }, registry, ctx), null);
      assert.equal(await handleMcpJsonRpcRequest({ jsonrpc: '2.0', method: 'notifications/cancelled' }, registry, ctx), null);
      const unknownMethod = await handleMcpJsonRpcRequest({ jsonrpc: '2.0', id: 9, method: 'resources/list' }, registry, ctx);
      assert.equal(unknownMethod?.error?.code, -32601);
      const unknownTool = await handleMcpJsonRpcRequest(
        { jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'crew_missing', arguments: {} } },
        registry,
        ctx,
      );
      assert.equal(unknownTool?.error?.code, -32000);

      // Valid spec with optional compaction + custom loadCrewOperationSpec path
      const customSpecPath = path.join(tmpDir, 'custom.spec.json');
      const baseSpec = loadCrewOperationSpec();
      const withCompaction = {
        ...baseSpec,
        operations: baseSpec.operations.map((op, idx) =>
          idx === 0 ? { ...op, compaction: { returnsRecord: true, maxBytes: 4096 } } : op,
        ),
      };
      fs.writeFileSync(customSpecPath, JSON.stringify(withCompaction, null, 2));
      const loadedCustom = loadCrewOperationSpec(customSpecPath);
      assert.equal(loadedCustom.operations[0]?.compaction?.maxBytes, 4096);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  for (const framing of ['content-length', 'ndjson'] as const) {
    it(`Layer 3 (Black-Box TCK — ${framing}): verifies initialize, ping, tools/list, tools/call, and metadata invariants`, async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `crew-tck-${framing}-`));
      const env = createIsolatedEnv(tmpDir);
      const client = createStdioRpcClient(process.execPath, [CREW_ENTRY, 'mcp'], framing, { cwd: tmpDir, env });
      try {
        const init = await client.request('initialize', {
          protocolVersion: '2024-11-05',
          clientInfo: { name: 'crew-tck', version: '1.0.0' },
        });
        assert.equal(init.error, undefined);
        assert.equal((init.result?.['serverInfo'] as { name: string }).name, 'crew');
        assert.equal((init.result?.['serverInfo'] as { version: string }).version, '0.2.6');
        assert.ok(init.result?.['capabilities']);

        client.notify('notifications/initialized');

        const ping = await client.request('ping');
        assert.deepEqual(ping.result, {});

        const list = await client.request('tools/list');
        const tools = list.result?.['tools'] as McpToolDescriptor[];
        assert.equal(tools.length, 6);

        for (const tool of tools) {
          const isReadOnly = tool._meta['x-mcp-read-only'];
          assert.equal(typeof isReadOnly, 'boolean');
          assert.equal(tool.annotations.readOnlyHint, isReadOnly);
          if (!isReadOnly) {
            assert.ok(tool.description.startsWith('[WRITE]'), `${tool.name} must start with [WRITE]`);
          } else {
            assert.ok(!tool.description.startsWith('[WRITE]'), `${tool.name} must not start with [WRITE]`);
          }
        }

        const statusRes = await client.request('tools/call', {
          name: 'crew_status',
          arguments: { repo_dir: tmpDir },
        });
        assert.equal(statusRes.error, undefined);
        const statusContent = (statusRes.result?.['content'] as { text: string }[])[0]!.text;
        const parsedStatus = JSON.parse(statusContent) as { server: { name: string }; roles: unknown[] };
        assert.equal(parsedStatus.server.name, 'crew');
        assert.equal(parsedStatus.roles.length, 7);

        const routeRes = await client.request('tools/call', {
          name: 'crew_route',
          arguments: { prompt: 'Audit secret hygiene before release', repo_dir: tmpDir, harness: 'codex' },
        });
        assert.equal(routeRes.error, undefined);
        const parsedRoute = JSON.parse((routeRes.result?.['content'] as { text: string }[])[0]!.text) as {
          routingSlip: { steps: { role: string }[] };
        };
        assert.ok(parsedRoute.routingSlip.steps.some((s) => s.role === 'security-auditor'));
      } finally {
        await client.close();
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });
  }

  it('Layer 3 (Black-Box TCK — Read-Only Mode): CREW_READ_ONLY=true strips write tools, applies readOnlyDescription, and blocks write calls', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-tck-ro-'));
    const env = createIsolatedEnv(tmpDir, { [CREW_READ_ONLY_ENV]: 'true' });
    const client = createStdioRpcClient(process.execPath, [CREW_ENTRY, 'mcp'], 'ndjson', { cwd: tmpDir, env });
    try {
      await client.request('initialize');
      const list = await client.request('tools/list');
      const tools = list.result?.['tools'] as McpToolDescriptor[];
      assert.equal(tools.length, 5);
      assert.ok(!tools.some((t) => t.name === 'crew_delegate_designer'));
      for (const tool of tools) {
        assert.equal(tool._meta['x-mcp-read-only'], true);
        assert.match(tool.description, /^Read-only /);
      }

      const blocked = await client.request('tools/call', {
        name: 'crew_delegate_designer',
        arguments: { prompt: 'Design a page', repo_dir: tmpDir },
      });
      assert.ok(blocked.error, 'write tool must fail in read-only mode');
      assert.match(blocked.error.message, /read-only mode/);

      const allowed = await client.request('tools/call', {
        name: 'crew_status',
        arguments: { repo_dir: tmpDir },
      });
      assert.equal(allowed.error, undefined);
    } finally {
      await client.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('Layer 3 (Black-Box TCK — CLI ↔ MCP Parity): verifies identical in-process results across CLI and MCP surfaces', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-tck-parity-'));
    fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({ name: 'parity-fixture', version: '1.0.0' }));
    const env = createIsolatedEnv(tmpDir);
    const client = createStdioRpcClient(process.execPath, [CREW_ENTRY, 'mcp'], 'ndjson', { cwd: tmpDir, env });
    try {
      await client.request('initialize');

      // 1. status parity
      const [cliStatus, mcpStatusResp] = await Promise.all([
        runCrewCli(['status', '--repo', tmpDir], { cwd: tmpDir, env }),
        client.request('tools/call', { name: 'crew_status', arguments: { repo_dir: tmpDir } }),
      ]);
      assert.equal(cliStatus.exitCode, 0, cliStatus.stderr);
      const cliStatusJson = JSON.parse(cliStatus.stdout) as Record<string, unknown>;
      const mcpStatusJson = JSON.parse((mcpStatusResp.result?.['content'] as { text: string }[])[0]!.text) as Record<string, unknown>;
      assert.deepEqual(cliStatusJson, mcpStatusJson);

      // 2. route parity (excluding volatile correlationId/createdAt/id)
      const [cliRoute, mcpRouteResp] = await Promise.all([
        runCrewCli(['route', 'Audit token hygiene in runtime', '--repo', tmpDir, '--harness', 'codex'], { cwd: tmpDir, env }),
        client.request('tools/call', {
          name: 'crew_route',
          arguments: { prompt: 'Audit token hygiene in runtime', repo_dir: tmpDir, harness: 'codex' },
        }),
      ]);
      assert.equal(cliRoute.exitCode, 0, cliRoute.stderr);
      const cliRouteJson = JSON.parse(cliRoute.stdout) as {
        sourceHarness: string;
        workspace: unknown;
        routingSlip: { primaryRole: string; steps: unknown; designMode: string; activePacks: unknown };
        payload: unknown;
      };
      const mcpRouteJson = JSON.parse((mcpRouteResp.result?.['content'] as { text: string }[])[0]!.text) as typeof cliRouteJson;
      assert.equal(cliRouteJson.sourceHarness, mcpRouteJson.sourceHarness);
      assert.deepEqual(cliRouteJson.workspace, mcpRouteJson.workspace);
      assert.deepEqual(cliRouteJson.routingSlip.primaryRole, mcpRouteJson.routingSlip.primaryRole);
      assert.deepEqual(cliRouteJson.routingSlip.steps, mcpRouteJson.routingSlip.steps);
      assert.deepEqual(cliRouteJson.routingSlip.designMode, mcpRouteJson.routingSlip.designMode);
      assert.deepEqual(cliRouteJson.routingSlip.activePacks, mcpRouteJson.routingSlip.activePacks);
      assert.deepEqual(cliRouteJson.payload, mcpRouteJson.payload);

      // 3. compile parity
      const [cliCompile, mcpCompileResp] = await Promise.all([
        runCrewCli(['compile', 'coder', '--repo', tmpDir], { cwd: tmpDir, env }),
        client.request('tools/call', { name: 'crew_compile_rules', arguments: { role: 'coder', repo_dir: tmpDir } }),
      ]);
      assert.equal(cliCompile.exitCode, 0, cliCompile.stderr);
      assert.deepEqual(
        JSON.parse(cliCompile.stdout),
        JSON.parse((mcpCompileResp.result?.['content'] as { text: string }[])[0]!.text),
      );

      // 4. brief parity
      const [cliBrief, mcpBriefResp] = await Promise.all([
        runCrewCli(['brief', 'planner', 'Plan rollout', '--repo', tmpDir, '--correlation-id', 'parity-corr-1'], { cwd: tmpDir, env }),
        client.request('tools/call', {
          name: 'crew_brief',
          arguments: { role: 'planner', prompt: 'Plan rollout', repo_dir: tmpDir, correlation_id: 'parity-corr-1' },
        }),
      ]);
      assert.equal(cliBrief.exitCode, 0, cliBrief.stderr);
      assert.deepEqual(
        JSON.parse(cliBrief.stdout),
        JSON.parse((mcpBriefResp.result?.['content'] as { text: string }[])[0]!.text),
      );

      // 5. audit parity
      const [cliAudit, mcpAuditResp] = await Promise.all([
        runCrewCli(['audit', 'coder', '--content', 'Clean strict TypeScript summary', '--repo', tmpDir], { cwd: tmpDir, env }),
        client.request('tools/call', {
          name: 'crew_audit_handoff',
          arguments: { role: 'coder', content: 'Clean strict TypeScript summary', repo_dir: tmpDir },
        }),
      ]);
      assert.equal(cliAudit.exitCode, 0, cliAudit.stderr);
      assert.deepEqual(
        JSON.parse(cliAudit.stdout),
        JSON.parse((mcpAuditResp.result?.['content'] as { text: string }[])[0]!.text),
      );
    } finally {
      await client.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('Layer 5 (Real .mcp.json Launcher Smoke Test): executes .mcp.json command and verifies live initialize + tools/list', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-mcp-launcher-'));
    const mcpJson = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, '.mcp.json'), 'utf8')) as {
      mcpServers: {
        crew: {
          command: string;
          args: string[];
          env_vars?: string[];
        };
      };
    };

    const serverCfg = mcpJson.mcpServers.crew;
    assert.ok(serverCfg, '.mcp.json must declare mcpServers.crew');
    assert.ok(serverCfg.env_vars?.includes(CREW_READ_ONLY_ENV), '.mcp.json env_vars must include CREW_READ_ONLY');

    const resolvedArgs = serverCfg.args.map((arg) => arg.replace('${CLAUDE_PLUGIN_ROOT}', REPO_ROOT));
    const env = createIsolatedEnv(tmpDir, { CREW_PLUGIN_ROOT: REPO_ROOT });
    const client = createStdioRpcClient(serverCfg.command, resolvedArgs, 'content-length', { cwd: tmpDir, env });
    try {
      const init = await client.request('initialize', {
        protocolVersion: '2024-11-05',
        clientInfo: { name: 'mcp-json-smoke', version: '1.0.0' },
      });
      assert.equal(init.error, undefined);
      assert.equal((init.result?.['serverInfo'] as { name: string }).name, 'crew');

      const list = await client.request('tools/list');
      const tools = list.result?.['tools'] as McpToolDescriptor[];
      assert.equal(tools.length, 6);
      assert.deepEqual(
        tools.map((t) => t.name),
        ['crew_route', 'crew_compile_rules', 'crew_brief', 'crew_delegate_designer', 'crew_audit_handoff', 'crew_status'],
      );
    } finally {
      await client.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
