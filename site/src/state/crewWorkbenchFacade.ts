// Browser state facade connecting Crew's browser-native GoF/EIP core (lib/core/facade.mts)
// directly to the Atomic Design Role Routing Workbench.

import { CrewFacade } from '../../../lib/core/facade.mts';
import type {
  AntigravityPreInvocationHookOutput,
  ClaudeUserPromptHookOutput,
} from '../../../lib/core/hook-formatter.mts';
import {
  DEFAULT_RULEBOOK_HUB,
  type CompiledRolePolicy,
  type DesignConflictResolution,
  type RoleId,
  type TaskEnvelope,
  type WorkspaceSnapshot,
} from '../../../lib/core/types.mts';

export interface WorkbenchPreset {
  readonly id: string;
  readonly label: string;
  readonly prompt: string;
  readonly workspace: WorkspaceSnapshot;
}

const HELMS_PLUGIN_WORKSPACE: WorkspaceSnapshot = {
  repoName: 'crew',
  hasPackageJson: true,
  hasTsConfig: true,
  hasVendorJson: true,
  hasSiteDir: true,
  hasDocsDir: true,
  hasRulesDir: true,
  hasDesignMd: false,
  hasHelmsUi: true,
  hasHelmsTokens: true,
  hasHelmsDocs: true,
  hasPreCommitHook: true,
  subscribedHubs: [DEFAULT_RULEBOOK_HUB],
  touchedPaths: ['lib/core/router.mts', 'site/src/components/organisms/CrewWorkbench.tsx', 'docs/roles/role-catalog.md'],
  dependencies: ['@helms-ai/docs', '@helms-ai/tokens', '@helms-ai/ui', 'react', 'typescript', 'vite'],
};

const GREENFIELD_APP_WORKSPACE: WorkspaceSnapshot = {
  repoName: 'studio-showcase',
  hasPackageJson: true,
  hasTsConfig: true,
  hasVendorJson: false,
  hasSiteDir: false,
  hasDocsDir: false,
  hasRulesDir: false,
  hasDesignMd: false,
  hasHelmsUi: false,
  hasHelmsTokens: false,
  hasHelmsDocs: false,
  hasPreCommitHook: false,
  subscribedHubs: [],
  touchedPaths: ['src/pages/Landing.tsx', 'src/styles/hero.css'],
  dependencies: ['react', 'typescript', 'vite'],
};

export const WORKBENCH_PRESETS: readonly WorkbenchPreset[] = [
  {
    id: 'helms-ui-feature',
    label: 'Helms UI + Strict TS Feature',
    prompt: 'Design a new Atomic Design dashboard widget, wire strict TypeScript routing, and update OKF docs',
    workspace: HELMS_PLUGIN_WORKSPACE,
  },
  {
    id: 'architecture-plan',
    label: 'GoF / EIP Architecture Plan',
    prompt: 'Plan first (do not execute): architect a GoF Strategy + EIP Routing Slip refactor with ADR boundaries',
    workspace: { ...HELMS_PLUGIN_WORKSPACE, touchedPaths: ['lib/core/router.mts', 'tsconfig.json'] },
  },
  {
    id: 'greenfield-hallmark',
    label: 'Bespoke Hallmark Landing',
    prompt: 'Design a bespoke editorial landing page for a hardware audio synth using Hallmark and Mobbin patterns',
    workspace: GREENFIELD_APP_WORKSPACE,
  },
  {
    id: 'security-hooks-audit',
    label: 'Security & Hooks Audit',
    prompt: 'Audit subprocess token hygiene, SHA-256 workflow pinning, and prompt hooks before release',
    workspace: { ...HELMS_PLUGIN_WORKSPACE, touchedPaths: ['hooks/hooks.json', 'hooks.json', 'lib/runtime/opus-bridge.mts'] },
  },
];

export interface WorkbenchState {
  readonly presetId: string;
  readonly prompt: string;
  readonly selectedRole: RoleId;
  readonly envelope: TaskEnvelope<{ readonly scores: Readonly<Record<RoleId, number>> }>;
  readonly policy: CompiledRolePolicy;
  readonly designConflict: DesignConflictResolution;
  readonly claudeHook: ClaudeUserPromptHookOutput;
  readonly antigravityHook: AntigravityPreInvocationHookOutput;
  readonly eventCount: number;
}

export class CrewWorkbenchFacade {
  readonly #core: CrewFacade;
  #preset: WorkbenchPreset;
  #prompt: string;
  #selectedRole: RoleId;

  constructor() {
    this.#core = new CrewFacade();
    this.#preset = WORKBENCH_PRESETS[0]!;
    this.#prompt = this.#preset.prompt;
    this.#selectedRole = 'architect';
  }

  snapshot(): WorkbenchState {
    const envelope = this.#core.routeTask(this.#prompt, this.#preset.workspace, {
      sourceHarness: 'browser',
    });
    const activeRole = envelope.routingSlip.steps.some((s) => s.role === this.#selectedRole)
      ? this.#selectedRole
      : envelope.routingSlip.primaryRole;
    this.#selectedRole = activeRole;

    const policy = this.#core.compileRolePolicy(activeRole, this.#preset.workspace);
    const designConflict = this.#core.resolveDesignConflict(this.#prompt, this.#preset.workspace);
    const claudeHook = this.#core.formatClaudeHook(this.#prompt, this.#preset.workspace);
    const antigravityHook = this.#core.formatAntigravityHook(this.#prompt, this.#preset.workspace, {
      invocationNum: 0,
    });

    return {
      presetId: this.#preset.id,
      prompt: this.#prompt,
      selectedRole: activeRole,
      envelope,
      policy,
      designConflict,
      claudeHook,
      antigravityHook,
      eventCount: this.#core.wireTap.entries().length,
    };
  }

  selectPreset(presetId: string): WorkbenchState {
    const found = WORKBENCH_PRESETS.find((p) => p.id === presetId);
    if (found) {
      this.#preset = found;
      this.#prompt = found.prompt;
    }
    return this.snapshot();
  }

  setPrompt(prompt: string): WorkbenchState {
    this.#prompt = prompt;
    return this.snapshot();
  }

  selectRole(role: RoleId): WorkbenchState {
    this.#selectedRole = role;
    return this.snapshot();
  }
}
