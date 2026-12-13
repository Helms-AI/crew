import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { probeWorkspace } from '../lib/runtime/repo-probe.mts';
import { CrewFacade } from '../lib/core/facade.mts';
import { createEmptyWorkspaceSnapshot } from '../lib/core/types.mts';
import {
  handleAntigravityPreInvocationHook,
  handleClaudeUserPromptHook,
} from '../lib/runtime/hook-runner.mts';
import { loadWorkspaceAndHubRules, translateRulebookSummary } from '../lib/runtime/hub-loader.mts';
import { dispatchMcpTool } from '../lib/runtime/mcp-server.mts';
import {
  delegateDesignerToOpus,
  OPUS_DELEGATE_ENV_FLAG,
  type OpusSpawnRequest,
} from '../lib/runtime/opus-bridge.mts';

const SAMPLE_DESIGNER_OUTPUT = {
  mode: 'helms-console',
  summary: 'Token-backed Atomic Design dashboard panel reusing @helms-ai/ui primitives.',
  mobbinReferences: ['Linear issue inspector split layout'],
  designSystemNotes: ['Uses @helms-ai/tokens dark-first surface hierarchy'],
  tokensAndTheme: ['var(--bg-200)', 'var(--line-200)', 'var(--accent)', 'var(--focus-ring)'],
  atomicComponentTree: {
    atoms: ['RoleBackendBadge'],
    molecules: ['RoutingStepCard', 'RulePolicyPanel'],
    organisms: ['CrewWorkbench'],
    templates: ['CrewSiteTemplate'],
    pages: ['CrewSitePage'],
  },
  layoutWireframe: '[Presets] -> [Prompt Input] -> [Slip Column | Policy Panel] -> [Claude Hook | Antigravity Hook]',
  accessibilityAndFloorChecklist: ['overflow-x: clip', ':focus-visible var(--focus-ring)', 'prefers-reduced-motion'],
  implementationGuidance: ['Keep atoms pure and stateless'],
  caveats: [],
};

describe('Helms package detection', () => {
  for (const scope of ['@helms-ai', '@ryanhelms']) {
    it(`keeps the installed ${scope} packages in the design brief`, () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-design-'));
      try {
        const dependencies = Object.fromEntries(['tokens', 'ui', 'docs'].map(name => [`${scope}/${name}`, '*']));
        fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ dependencies }));
        const workspace = probeWorkspace(root, { includeGitStatus: false });
        const result = new CrewFacade().resolveDesignConflict('Review the UI', workspace);
        assert.equal(result.lockedSystem, `${scope}/tokens + ${scope}/ui + ${scope}/docs`);
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    });
  }
});

describe('Crew Node runtime (opus-bridge, prompt hooks, hub-loader, MCP)', () => {
  it('delegates designer to claude -p --model opus without --bare and validates JSON schema output', async () => {
    const facade = new CrewFacade();
    let capturedReq: OpusSpawnRequest | null = null;
    const result = await delegateDesignerToOpus({
      facade,
      prompt: 'Design an interactive routing workbench for Crew',
      workspaceDir: process.cwd(),
      workspace: {
        ...createEmptyWorkspaceSnapshot('crew'),
        hasHelmsUi: true,
        hasHelmsTokens: true,
        hasSiteDir: true,
      },
      env: { PATH: process.env['PATH'] ?? '' },
      spawner: async (req) => {
        capturedReq = req;
        return {
          exitCode: 0,
          stdout: JSON.stringify({ structured_output: SAMPLE_DESIGNER_OUTPUT }),
          stderr: '',
          timedOut: false,
        };
      },
    });

    assert.equal(result.ok, true);
    assert.ok(capturedReq !== null);
    const req = capturedReq as OpusSpawnRequest;
    assert.equal(req.command, 'claude');
    assert.ok(req.args.includes('-p'));
    assert.equal(req.args[req.args.indexOf('--model') + 1], 'opus');
    assert.equal(req.args[req.args.indexOf('--permission-mode') + 1], 'plan');
    assert.ok(req.args.includes('--json-schema'));
    assert.ok(req.args.includes('--no-session-persistence'));
    assert.ok(!req.args.includes('--bare'), 'must never pass --bare');
    assert.equal(req.env[OPUS_DELEGATE_ENV_FLAG], '1');
    if (result.ok) {
      assert.equal(result.output.mode, 'helms-console');
      assert.equal(result.output.atomicComponentTree.organisms[0], 'CrewWorkbench');
    }
  });

  it('blocks recursive designer delegation when CREW_OPUS_DELEGATE=1 is already active', async () => {
    const facade = new CrewFacade();
    const res = await delegateDesignerToOpus({
      facade,
      prompt: 'Design a page',
      workspaceDir: process.cwd(),
      workspace: createEmptyWorkspaceSnapshot('crew'),
      env: { [OPUS_DELEGATE_ENV_FLAG]: '1' },
    });
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(res.code, 'RECURSION_BLOCKED');
    }
  });

  it('fails closed on non-zero Claude CLI exit and records to DLQ', async () => {
    const facade = new CrewFacade();
    const res = await delegateDesignerToOpus({
      facade,
      prompt: 'Design a modal',
      workspaceDir: process.cwd(),
      workspace: createEmptyWorkspaceSnapshot('crew'),
      env: {},
      spawner: async () => ({ exitCode: 1, stdout: '', stderr: 'opus unavailable', timedOut: false }),
    });
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(res.code, 'PROCESS_FAILED');
    }
    assert.equal(facade.dlq.entries().length, 1);
  });

  it('formats Claude UserPromptSubmit hook, suppresses low-signal prompts, and no-ops under CREW_OPUS_DELEGATE=1', () => {
    const out = handleClaudeUserPromptHook(
      JSON.stringify({
        hook_event_name: 'UserPromptSubmit',
        prompt: 'Design an Atomic Design component and implement strict TypeScript tests',
        cwd: process.cwd(),
      }),
      {},
    );
    assert.equal(out.hookSpecificOutput?.hookEventName, 'UserPromptSubmit');
    assert.match(out.hookSpecificOutput?.additionalContext ?? '', /\[crew\] Routing slip:/);

    const lowSignal = handleClaudeUserPromptHook(
      JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt: 'ok', cwd: process.cwd() }),
      {},
    );
    assert.deepEqual(lowSignal, {});

    const delegated = handleClaudeUserPromptHook(
      JSON.stringify({
        hook_event_name: 'UserPromptSubmit',
        prompt: 'Design an Atomic Design component',
        cwd: process.cwd(),
      }),
      { [OPUS_DELEGATE_ENV_FLAG]: '1' },
    );
    assert.deepEqual(delegated, {});
  });

  it('gates Antigravity PreInvocation on invocationNum === 0 and deduplicates per conversation', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-hook-test-'));
    try {
      const basePayload = {
        conversationId: 'conv-123',
        artifactDirectoryPath: tmpDir,
        cwd: process.cwd(),
        lastUserInput: 'Plan a new strict TypeScript module with GoF patterns',
        invocationNum: 0,
      };
      const first = handleAntigravityPreInvocationHook(JSON.stringify(basePayload), {});
      assert.equal(first.injectSteps?.length, 1);
      assert.equal(first.terminationBehavior, '');
      assert.match(first.injectSteps?.[0]?.systemMessage.systemMessage ?? '', /\[crew\] Routing slip:/);

      // Same prompt in same conversation deduplicates cleanly
      const duplicate = handleAntigravityPreInvocationHook(JSON.stringify(basePayload), {});
      assert.deepEqual(duplicate, {});

      // Subsequent tool rounds in same turn (invocationNum > 0) emit {}
      const toolRound = handleAntigravityPreInvocationHook(
        JSON.stringify({ ...basePayload, invocationNum: 2, lastUserInput: 'Different text' }),
        {},
      );
      assert.deepEqual(toolRound, {});
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('recognizes the public Rulebook source and defaults unlabelled hub and global SPI rules to it', () => {
    const summary = { scope: 'hub', id: 'core', title: 'Core', severity: 'warn' } as const;
    const remote = 'https://github.com/ryanhelms/rulebook-global-hub.git';
    assert.equal(translateRulebookSummary(summary).source, 'rulebook-global-hub');
    assert.equal(translateRulebookSummary({ ...summary, scope: 'global' }).source, 'rulebook-global-hub');
    assert.equal(translateRulebookSummary({ ...summary, source: remote }).source, 'rulebook-global-hub');
    assert.equal(translateRulebookSummary({ ...summary, source: remote, scope: 'workspace' }).source, 'repo-local');
    const custom = translateRulebookSummary({ ...summary, source: 'team-hub' });
    assert.equal(custom.source, 'hub');
    assert.deepEqual(custom.packs, ['team-hub']);
    assert.equal(translateRulebookSummary({ ...summary, source: 'team', scope: 'global' }).source, 'global');
  });

  it('keeps other owners and partial hub names distinct from known Rulebook sources', () => {
    for (const source of [
      'github:other/rulebook-global-hub',
      'https://github.com/other/plugin-site-rulebook-hub.git',
      'github:ryanhelms/plugin-rulebook-hub-backup',
      '.rules/hub/rulebook-global-hub-next/global/shared.md',
      'other/hub/plugin-rulebook-hub/global/shared.md',
      'hub/plugin-site-rulebook-hub/../other/global/shared.md',
    ]) {
      const summary = translateRulebookSummary({ source, scope: 'hub', id: 'shared', title: 'Shared', severity: 'warn' });
      assert.equal(summary.source, 'hub');
      assert.deepEqual(summary.packs, [source]);
    }
  });

  it('prefers the public hub while preserving precedence for legacy materialized sources', async () => {
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-hubs-'));
    try {
      const sources = ['plugin-rulebook-hub', 'plugin-site-rulebook-hub', 'rulebook-global-hub'];
      for (const source of sources) {
        const dir = path.join(tmpRepo, '.rules', 'hub', source, 'global');
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'shared.md'), `# Shared\n\n- ${source}\n`);
      }
      const loaded = await loadWorkspaceAndHubRules(tmpRepo, { HARNESS_SPI_HOME: path.join(tmpRepo, 'spi') });
      assert.deepEqual(loaded.rules.map((rule) => rule.source).sort(), sources);
      const facade = new CrewFacade();
      const workspace = createEmptyWorkspaceSnapshot('mixed');
      const current = facade.compileRolePolicy('planner', workspace, { extraRules: loaded.rules });
      const winner = current.rules.find((entry) => entry.rule.relPath === 'global/shared.md');
      assert.equal(winner?.rule.source, 'rulebook-global-hub');
      assert.equal(winner?.shadowedIds.length, 2);
      const legacy = facade.compileRolePolicy('planner', workspace, {
        extraRules: loaded.rules.filter((rule) => rule.source !== 'rulebook-global-hub'),
      });
      assert.equal(legacy.rules.find((entry) => entry.rule.relPath === 'global/shared.md')?.rule.source, 'plugin-site-rulebook-hub');
      for (const source of sources.slice(0, 2)) {
        fs.unlinkSync(path.join(tmpRepo, '.rules', 'hub', source, 'global', 'shared.md'));
      }
      const afterSync = probeWorkspace(tmpRepo, {
        includeGitStatus: false,
        rulebookHubSource: 'https://github.com/ryanhelms/rulebook-global-hub.git',
      });
      assert.deepEqual(afterSync.subscribedHubs, ['rulebook-global-hub']);
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  it('loads local .rules/ overrides from a target workspace when zero rulebook-engine providers exist', async () => {
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-rules-test-'));
    const tmpSpi = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-spi-empty-'));
    try {
      fs.mkdirSync(path.join(tmpRepo, '.rules'), { recursive: true });
      fs.writeFileSync(
        path.join(tmpRepo, '.rules', 'custom-ts.md'),
        `---\ndescription: "Custom strict TS rule"\nmode: always\npriority: 8\n---\n\n# Custom TS Rule\n\n- Keep exports immutable.\n`,
        'utf8',
      );
      const loaded = await loadWorkspaceAndHubRules(tmpRepo, { HARNESS_SPI_HOME: tmpSpi });
      assert.equal(loaded.rulebookProvider, null);
      assert.equal(loaded.repoLocalRuleCount, 1);
      assert.ok(loaded.rules.some((r) => r.source === 'repo-local' && r.title === 'Custom TS Rule'));
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
      fs.rmSync(tmpSpi, { recursive: true, force: true });
    }
  });

  it('dispatches core MCP tools deterministically', async () => {
    const facade = new CrewFacade();
    const routed = (await dispatchMcpTool(facade, 'crew_route', {
      prompt: 'Audit subprocess token hygiene before release',
      repo_dir: process.cwd(),
      harness: 'codex',
    })) as { routingSlip: { steps: { role: string }[] } };
    assert.ok(routed.routingSlip.steps.some((s) => s.role === 'security-auditor'));

    const status = (await dispatchMcpTool(facade, 'crew_status', { repo_dir: process.cwd() })) as {
      server: { name: string };
      roles: unknown[];
    };
    assert.equal(status.server.name, 'crew');
    assert.equal(status.roles.length, 7);
  });
});
