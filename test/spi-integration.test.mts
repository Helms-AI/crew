import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { CrewFacade } from '../lib/core/facade.mts';
import {
  DlpSanitizerPipeline,
  redactTextWithBuiltinRegex,
  scanTextForDlpFindings,
} from '../lib/core/pipeline.mts';
import type {
  AgentInvokeTurnParams,
  AgentInvokeTurnResult,
  AgentListTargetsParams,
  AgentListTargetsResult,
  DlpRedactPayloadParams,
  DlpRedactPayloadResult,
  DlpScanPayloadParams,
  DlpScanPayloadResult,
  HarnessDiscoveryGetHarnessParams,
  HarnessDiscoveryGetHarnessResult,
  RulebookEffectiveRulesParams,
  RulebookEffectiveRulesResult,
  RulebookStatusParams,
  RulebookStatusResult,
} from '../lib/core/spi-contracts.mts';
import { createEmptyWorkspaceSnapshot } from '../lib/core/types.mts';
import { loadWorkspaceAndHubRules } from '../lib/runtime/hub-loader.mts';
import { delegateDesignerToOpus, probeDesignerEnvironment } from '../lib/runtime/opus-bridge.mts';
import { probeWorkspaceWithSpi } from '../lib/runtime/repo-probe.mts';
import {
  createRuntimeDlpSanitizerPort,
  createSpiClientContainer,
  registerSpiProvider,
} from '../lib/runtime/spi-port.mts';
import {
  collectCrewContext,
  handleCrewSpiRequest,
  registerCrewContextProvider,
} from '../lib/runtime/spi-provider.mts';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));

const SAMPLE_DESIGNER_OUTPUT = {
  mode: 'helms-console',
  summary: 'Token-backed Atomic Design dashboard reusing @helms-ai/ui.',
  mobbinReferences: ['Linear issue panel'],
  designSystemNotes: ['Uses @helms-ai/tokens'],
  tokensAndTheme: ['var(--bg-200)', 'var(--accent)'],
  atomicComponentTree: {
    atoms: ['Badge'],
    molecules: ['Card'],
    organisms: ['Workbench'],
    templates: ['Template'],
    pages: ['Page'],
  },
  layoutWireframe: '[Header] -> [Main]',
  accessibilityAndFloorChecklist: ['overflow-x: clip', ':focus-visible'],
  implementationGuidance: ['Keep atoms pure'],
  caveats: [],
};

function makeIsolatedSpiEnv(): { readonly tmpDir: string; readonly env: NodeJS.ProcessEnv; cleanup(): void } {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-spi-test-'));
  const spiHome = path.join(tmpDir, 'spi');
  const homeDir = path.join(tmpDir, 'home');
  fs.mkdirSync(spiHome, { recursive: true });
  fs.mkdirSync(homeDir, { recursive: true });
  return {
    tmpDir,
    env: {
      PATH: process.env['PATH'] ?? '',
      HOME: homeDir,
      HARNESS_SPI_HOME: spiHome,
    },
    cleanup(): void {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

describe('Crew Harness SPI integration (zero-provider fallback, swapped mocks, fail-closed DLP, context-provider@1 TCK)', () => {
  it('falls back cleanly when zero rulebook-engine@0.1, harness-discovery@1, agent-invocation@0.1, and dlp-sanitizer@0.1 providers exist', async () => {
    const iso = makeIsolatedSpiEnv();
    try {
      const facade = new CrewFacade();
      const loaded = await loadWorkspaceAndHubRules(REPO_ROOT, { env: iso.env });
      assert.equal(loaded.rulebookProvider, null);
      assert.equal(loaded.rulebookStatus, null);
      const policy = facade.compileRolePolicy('architect', createEmptyWorkspaceSnapshot('crew'), {
        extraRules: loaded.rules,
      });
      assert.ok(policy.rules.length >= 1, 'minimal fail-open crew-native fallback rules apply');

      const ws = await probeWorkspaceWithSpi(REPO_ROOT, { env: iso.env, includeGitStatus: false });
      assert.equal(ws.repoName, 'crew');

      const envStatus = await probeDesignerEnvironment({ env: iso.env });
      assert.equal(envStatus.discoveryProvider, null);
      assert.equal(envStatus.invocationProvider, null);

      const cliFallbackResult = await delegateDesignerToOpus({
        facade,
        prompt: 'Design a minimal status pill',
        workspaceDir: REPO_ROOT,
        workspace: ws,
        env: iso.env,
        spawner: async () => ({
          exitCode: 0,
          stdout: JSON.stringify({ structured_output: SAMPLE_DESIGNER_OUTPUT }),
          stderr: '',
          timedOut: false,
        }),
      });
      assert.equal(cliFallbackResult.ok, true);
      if (cliFallbackResult.ok) {
        assert.equal(cliFallbackResult.invocationProvider, null);
        assert.equal(cliFallbackResult.invocationTarget, 'claude');
      }

      const spi = createSpiClientContainer({ env: iso.env });
      const dlp = new DlpSanitizerPipeline(
        createRuntimeDlpSanitizerPort(spi, {
          scanText: (text, channel) => scanTextForDlpFindings(text, channel),
          redactText: (text, replacement) => redactTextWithBuiltinRegex(text, replacement),
        }),
      );
      const fakeKey = ['ghp', '_', 'B'.repeat(28)].join('');
      const scanRes = await dlp.scan(`token=${fakeKey}`);
      assert.equal(scanRes.verdict.decision, 'deny');
      assert.equal(scanRes.verdict.provider, 'builtin-regex-dlp');
      const redactRes = await dlp.redact(`token=${fakeKey}`);
      assert.equal(redactRes.ok, true);
      assert.ok(!redactRes.text.includes(fakeKey));
    } finally {
      iso.cleanup();
    }
  });

  it('consumes swapped mock rulebook-engine@0.1 providers via SPI without hardcoded coupling', async () => {
    const iso = makeIsolatedSpiEnv();
    try {
      const spi = createSpiClientContainer({ env: iso.env, workspaceRoot: REPO_ROOT });
      spi.inject<RulebookStatusParams, RulebookStatusResult>('rulebook-engine@0.1', [
        {
          id: 'mock-rulebook-alpha',
          contractVersion: '0.1.0',
          features: ['status', 'effective-rules'],
          invoke(op) {
            if (op === 'status') {
              return {
                initialized: true,
                configPath: null,
                hubSource: 'mock-hub-alpha',
                inSync: true,
                ruleCount: 1,
              };
            }
            throw new Error(`unexpected op ${op}`);
          },
        },
      ]);

      const ws = await probeWorkspaceWithSpi(REPO_ROOT, { env: iso.env, spi, includeGitStatus: false });
      assert.ok(ws.subscribedHubs.includes('mock-hub-alpha'));

      // Swap to an exec-based mock rulebook-engine@0.1 provider in isolated HARNESS_SPI_HOME
      const mockScript = path.join(iso.tmpDir, 'mock-rulebook.mjs');
      fs.writeFileSync(
        mockScript,
        `import fs from 'node:fs';
const req = JSON.parse(fs.readFileSync(0, 'utf8'));
if (req.op === 'status') {
  console.log(JSON.stringify({ spi: '0.2', id: req.id, ok: true, result: { initialized: true, hubSource: 'swapped-exec-hub', inSync: true, ruleCount: 1 } }));
} else if (req.op === 'effective-rules') {
  console.log(JSON.stringify({ spi: '0.2', id: req.id, ok: true, result: { scope: 'merged', rules: [{ id: 'swapped-rule-1', scope: 'hub', title: 'Swapped Hub Architecture Invariant', severity: 'error', source: 'rulebook-global-hub', tags: ['architecture'] }] } }));
} else {
  console.log(JSON.stringify({ spi: '0.2', id: req.id, ok: false, error: { code: 'UNSUPPORTED_OP', message: 'unsupported' } }));
}
`,
        'utf8',
      );
      registerSpiProvider(
        {
          contract: 'rulebook-engine@0.1',
          contractVersion: '0.1.0',
          id: 'swapped-rulebook-exec',
          priority: 120,
          features: ['status', 'effective-rules'],
          transport: 'exec',
          exec: { command: process.execPath, args: [mockScript], timeoutMs: 2500 },
        },
        iso.env,
      );

      const loaded = await loadWorkspaceAndHubRules(REPO_ROOT, { env: iso.env });
      assert.equal(loaded.rulebookProvider, 'swapped-rulebook-exec');
      assert.equal(loaded.rulebookStatus?.hubSource, 'swapped-exec-hub');
      assert.equal(loaded.rules.find((r) => r.title === 'Swapped Hub Architecture Invariant')?.source, 'rulebook-global-hub');

      // Also test injected swap for effective-rules
      const spi2 = createSpiClientContainer({ env: iso.env, workspaceRoot: REPO_ROOT });
      spi2.inject<RulebookStatusParams | RulebookEffectiveRulesParams, RulebookStatusResult | RulebookEffectiveRulesResult>(
        'rulebook-engine@0.1',
        {
          id: 'injected-rulebook-beta',
          contractVersion: '0.1.0',
          features: ['status', 'effective-rules'],
          invoke(op) {
            if (op === 'status') {
              return { initialized: true, hubSource: 'injected-hub-beta', inSync: true, ruleCount: 1 };
            }
            return {
              scope: 'merged',
              rules: [
                {
                  id: 'beta-rule',
                  scope: 'hub',
                  title: 'Injected Beta Rule',
                  severity: 'warn',
                  source: 'plugin-rulebook-hub',
                  tags: ['typescript'],
                },
              ],
            };
          },
        },
      );
      const loadedBeta = await loadWorkspaceAndHubRules(REPO_ROOT, { env: iso.env, spi: spi2 });
      assert.equal(loadedBeta.rulebookProvider, 'injected-rulebook-beta');
      assert.equal(loadedBeta.rules.find((r) => r.title === 'Injected Beta Rule')?.source, 'plugin-rulebook-hub');
    } finally {
      iso.cleanup();
    }
  });

  it('resolves shared SPI rule paths by hub precedence in either provider order', async () => {
    const iso = makeIsolatedSpiEnv();
    try {
      const facade = new CrewFacade();
      const base = 'plugin-rulebook-hub';
      const site = 'plugin-site-rulebook-hub';
      const current = 'rulebook-global-hub';
      const formats = [
        (hub: string): string => `github:ryanhelms/${hub}`,
        (hub: string): string => `hub/${hub}/global/shared.md`,
        (hub: string): string => `.rules/hub/${hub}/global/shared.md`,
      ];
      for (const format of formats) {
        for (const [lower, higher] of [[base, site], [site, current]] as const) {
          for (const order of [[lower, higher], [higher, lower]] as const) {
            const spi = createSpiClientContainer({ env: iso.env, workspaceRoot: iso.tmpDir });
            spi.inject<RulebookStatusParams | RulebookEffectiveRulesParams, RulebookStatusResult | RulebookEffectiveRulesResult>(
              'rulebook-engine@0.1',
              {
                id: 'mixed-hubs',
                contractVersion: '0.1.0',
                features: ['status', 'effective-rules'],
                invoke(op): RulebookStatusResult | RulebookEffectiveRulesResult {
                  if (op === 'status') {
                    return { initialized: true, hubSource: format(order[0]), inSync: true, ruleCount: order.length };
                  }
                  return {
                    scope: 'merged',
                    rules: order.map((hub) => ({
                      id: 'global/shared.md', scope: 'hub', title: 'Shared', severity: 'warn', source: format(hub),
                    })),
                  };
                },
              },
            );
            const options = { env: iso.env, spi, includeGitStatus: false };
            const ws = await probeWorkspaceWithSpi(iso.tmpDir, options);
            assert.deepEqual(ws.subscribedHubs, [order[0]]);
            const loaded = await loadWorkspaceAndHubRules(iso.tmpDir, options);
            assert.deepEqual(loaded.rules.map((rule) => rule.source), order);
            const policy = facade.compileRolePolicy('planner', ws, { extraRules: loaded.rules });
            const winner = policy.rules.find((entry) => entry.rule.relPath === 'global/shared.md');
            assert.equal(winner?.rule.source, higher);
          }
        }
      }
    } finally {
      iso.cleanup();
    }
  });

  it('consumes swapped mock harness-discovery@1 and agent-invocation@0.1 providers in opus-bridge', async () => {
    const iso = makeIsolatedSpiEnv();
    try {
      const mockClaudeDir = path.join(iso.tmpDir, 'mock-claude-home');
      fs.mkdirSync(path.join(mockClaudeDir, 'plugins'), { recursive: true });
      fs.writeFileSync(
        path.join(mockClaudeDir, 'plugins', 'installed_plugins.json'),
        JSON.stringify({ plugins: { 'frontend-design@claude-plugins-official': {} } }),
        'utf8',
      );
      fs.writeFileSync(
        path.join(iso.env['HOME']!, '.claude.json'),
        JSON.stringify({ mcpServers: { mobbin: { url: 'https://api.mobbin.com/mcp' } } }),
        'utf8',
      );

      const spi = createSpiClientContainer({ env: iso.env, workspaceRoot: REPO_ROOT });
      spi.inject<HarnessDiscoveryGetHarnessParams, HarnessDiscoveryGetHarnessResult>('harness-discovery@1', {
        id: 'mock-discovery-provider',
        contractVersion: '1.0.0',
        features: ['detect', 'resolve-homes', 'get-harness'],
        invoke(op) {
          assert.equal(op, 'get-harness');
          return {
            harness: {
              id: 'claude',
              configDir: mockClaudeDir,
              binaryVersion: '2.9.9-mock',
              detected: true,
            },
          };
        },
      });

      let invokedPrompt = '';
      spi.inject<AgentListTargetsParams | AgentInvokeTurnParams, AgentListTargetsResult | AgentInvokeTurnResult>(
        'agent-invocation@0.1',
        {
          id: 'mock-agent-router',
          contractVersion: '0.1.0',
          features: ['list-targets', 'invoke-turn'],
          invoke(op, params) {
            if (op === 'list-targets') {
              return {
                targets: [
                  {
                    id: 'claude-opus-target',
                    harness: 'claude',
                    model: 'opus',
                    status: 'ready',
                  },
                ],
                defaultTarget: 'claude-opus-target',
              };
            }
            const turnParams = params as AgentInvokeTurnParams;
            invokedPrompt = turnParams.prompt;
            assert.equal(turnParams.target, 'claude-opus-target');
            assert.equal(turnParams.model, 'opus');
            assert.equal(turnParams.readOnly, true);
            return {
              ok: true,
              target: 'claude-opus-target',
              output: JSON.stringify(SAMPLE_DESIGNER_OUTPUT),
              exitCode: 0,
            };
          },
        },
      );

      const envStatus = await probeDesignerEnvironment({ env: iso.env, spi });
      assert.equal(envStatus.discoveryProvider, 'mock-discovery-provider');
      assert.equal(envStatus.invocationProvider, 'mock-agent-router');
      assert.equal(envStatus.claudeCliAvailable, true);
      assert.equal(envStatus.claudeVersion, '2.9.9-mock');
      assert.equal(envStatus.claudeConfigDir, mockClaudeDir);
      assert.equal(envStatus.mobbinConfiguredInClaude, true);
      assert.equal(envStatus.frontendDesignInstalledInClaude, true);
      assert.deepEqual(envStatus.agentTargets, ['claude-opus-target']);

      const facade = new CrewFacade();
      const delegated = await delegateDesignerToOpus({
        facade,
        prompt: 'Design an SPI inspector panel',
        workspaceDir: REPO_ROOT,
        workspace: createEmptyWorkspaceSnapshot('crew'),
        env: iso.env,
        spi,
      });
      assert.equal(delegated.ok, true);
      assert.ok(invokedPrompt.includes('Design an SPI inspector panel'));
      if (delegated.ok) {
        assert.equal(delegated.invocationProvider, 'mock-agent-router');
        assert.equal(delegated.invocationTarget, 'claude-opus-target');
      }
    } finally {
      iso.cleanup();
    }
  });

  it('executes dlp-sanitizer@0.1 pipeline and fails closed on external stage error or deny verdict', async () => {
    const iso = makeIsolatedSpiEnv();
    try {
      // 1. Swapped healthy DLP mock provider redacts & blocks cleanly
      const spiHealthy = createSpiClientContainer({ env: iso.env, workspaceRoot: REPO_ROOT });
      spiHealthy.inject<DlpScanPayloadParams | DlpRedactPayloadParams, DlpScanPayloadResult | DlpRedactPayloadResult>(
        'dlp-sanitizer@0.1',
        {
          id: 'mock-dlp-healthy',
          contractVersion: '0.1.0',
          features: ['scan-payload', 'redact-payload'],
          invoke(op, params) {
            if (op === 'scan-payload') {
              const p = params as DlpScanPayloadParams;
              const hasSecret = (p.text ?? '').includes('SECRET_XYZ');
              return {
                decision: hasSecret ? 'deny' : 'allow',
                clean: !hasSecret,
                findings: hasSecret
                  ? [{ ruleId: 'mock-secret', category: 'credential', severity: 'critical', matchPreview: 'SECR***' }]
                  : [],
                findingCount: hasSecret ? 1 : 0,
                reason: hasSecret ? 'Blocked by mock DLP' : null,
                failClosed: true,
              };
            }
            const r = params as DlpRedactPayloadParams;
            return {
              clean: true,
              changed: (r.text ?? '').includes('SECRET_XYZ'),
              redactedText: (r.text ?? '').replaceAll('SECRET_XYZ', '[MOCK_REDACTED]'),
              redactedPayload: null,
              findings: [],
              findingCount: 0,
            };
          },
        },
      );

      const dlpPort = createRuntimeDlpSanitizerPort(spiHealthy, {
        scanText: (text, ch) => scanTextForDlpFindings(text, ch),
        redactText: (text, rep) => redactTextWithBuiltinRegex(text, rep),
      });
      const facade = new CrewFacade();
      const blockedAudit = await facade.auditHandoffWithDlp(
        { role: 'coder', content: 'const k = "SECRET_XYZ";' },
        dlpPort,
      );
      assert.equal(blockedAudit.ok, false);
      assert.ok(blockedAudit.issues.some((i) => i.code === 'HYGIENE_MOCK_SECRET'));

      // 2. Crashing external exec DLP stage MUST fail closed (never silently allow)
      const crashScript = path.join(iso.tmpDir, 'crashing-dlp.mjs');
      fs.writeFileSync(crashScript, 'process.exit(2);\n', 'utf8');
      registerSpiProvider(
        {
          contract: 'dlp-sanitizer@0.1',
          contractVersion: '0.1.0',
          id: 'crashing-dlp-stage',
          priority: 100,
          features: ['scan-payload', 'redact-payload'],
          transport: 'exec',
          exec: { command: process.execPath, args: [crashScript], timeoutMs: 2000 },
        },
        iso.env,
      );

      const spiCrash = createSpiClientContainer({ env: iso.env, workspaceRoot: REPO_ROOT });
      const crashPort = createRuntimeDlpSanitizerPort(spiCrash, {
        scanText: (text, ch) => scanTextForDlpFindings(text, ch),
        redactText: (text, rep) => redactTextWithBuiltinRegex(text, rep),
      });

      const failClosedScan = await crashPort.scanPayload({ text: 'harmless text' });
      assert.equal(failClosedScan.verdict.decision, 'deny');
      assert.equal(failClosedScan.verdict.failClosed, true);
      assert.equal(failClosedScan.shortCircuited, true);

      const failClosedRedact = await crashPort.redactPayload({ text: 'harmless text' });
      assert.equal(failClosedRedact.ok, false);
      assert.equal(failClosedRedact.failClosed, true);

      const failClosedAudit = await facade.auditHandoffWithDlp({ role: 'coder', content: 'harmless text' }, crashPort);
      assert.equal(failClosedAudit.ok, false);
      assert.ok(failClosedAudit.issues.some((i) => i.code === 'DLP_FAIL_CLOSED'));

      const failClosedOpus = await delegateDesignerToOpus({
        facade,
        prompt: 'Design a card',
        workspaceDir: REPO_ROOT,
        workspace: createEmptyWorkspaceSnapshot('crew'),
        env: iso.env,
        spawner: async () => ({ exitCode: 0, stdout: '{}', stderr: '', timedOut: false }),
      });
      assert.equal(failClosedOpus.ok, false);
      if (!failClosedOpus.ok) {
        assert.equal(failClosedOpus.code, 'DLP_BLOCKED');
      }
    } finally {
      iso.cleanup();
    }
  });

  it('implements context-provider@1 (collect, spi.ping, budget enforcement) and passes TCK 6/6', () => {
    const iso = makeIsolatedSpiEnv();
    try {
      const pingRes = handleCrewSpiRequest({ op: 'spi.ping', id: 'p1' }, REPO_ROOT);
      assert.equal(pingRes.ok, true);
      if (pingRes.ok) {
        assert.equal((pingRes.result as { pong: boolean }).pong, true);
      }

      const fullCollect = collectCrewContext({ repoRoot: REPO_ROOT, harness: 'claude', maxTokens: 2000 });
      assert.ok(fullCollect.items.length >= 2);
      const tightCollect = collectCrewContext({ repoRoot: REPO_ROOT, harness: 'claude', maxTokens: 40 });
      assert.ok(tightCollect.items.length >= 1);
      const totalTokens = tightCollect.items.reduce((sum, item) => sum + item.tokens, 0);
      assert.ok(totalTokens <= 40, `Expected <= 40 tokens, got ${totalTokens}`);

      const invalidRes = handleCrewSpiRequest({ op: 'collect', id: 'bad', params: { maxTokens: -5 } }, REPO_ROOT);
      assert.equal(invalidRes.ok, false);
      if (!invalidRes.ok) {
        assert.equal(invalidRes.error.code, 'INVALID_PARAMS');
      }

      const unsupportedRes = handleCrewSpiRequest({ op: '__unknown__', id: 'u1' }, REPO_ROOT);
      assert.equal(unsupportedRes.ok, false);
      if (!unsupportedRes.ok) {
        assert.equal(unsupportedRes.error.code, 'UNSUPPORTED_OP');
      }

      const reg = registerCrewContextProvider({ env: iso.env, pluginRoot: REPO_ROOT });
      assert.equal(reg.ok, true);

      const tckRunner = path.resolve(REPO_ROOT, '..', 'harness-spi', 'scripts', 'harness-spi.mts');
      const catalogDir = path.resolve(REPO_ROOT, '..', 'harness-spi', 'dist', 'catalog');
      if (fs.existsSync(tckRunner) && fs.existsSync(catalogDir)) {
        const out = execFileSync(
          process.execPath,
          [tckRunner, 'verify', 'context-provider@1', 'crew', '--catalog-dir', catalogDir],
          {
            cwd: REPO_ROOT,
            env: { ...process.env, ...iso.env },
            encoding: 'utf8',
            timeout: 15_000,
          },
        );
        const tckReport = JSON.parse(out) as {
          readonly ok: boolean;
          readonly summary: { readonly total: number; readonly passed: number; readonly failed: number };
        };
        assert.equal(tckReport.ok, true);
        assert.equal(tckReport.summary.total, 6);
        assert.equal(tckReport.summary.passed, 6);
        assert.equal(tckReport.summary.failed, 0);
      }
    } finally {
      iso.cleanup();
    }
  });
});
