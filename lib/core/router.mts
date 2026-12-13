// GoF Strategy + Fixed Factory Registry (ROLE_REGISTRY) + Composite (RoleCompositeNode)
// + EIP Envelope Wrapper + Content-Based Router + Routing Slip — 100% browser-native strict TS.

import type { CrewEventBus } from './event-bus.mts';
import { ContextSignalPipeline } from './pipeline.mts';
import { inferDesignMode } from './signals.mts';
import {
  DEFAULT_RULEBOOK_HUB,
  ROLE_IDS,
  SCHEMA_VERSION,
  type HarnessId,
  type LeafRoleNode,
  type RoleCompositeNode,
  type RoleExecutionBackend,
  type RoleId,
  type RoleRoutingSlip,
  type RoutingSlipStatus,
  type RoutingSlipStep,
  type TaskEnvelope,
  type WorkspaceSnapshot,
} from './types.mts';

export interface RoleDefinition {
  readonly id: RoleId;
  readonly title: string;
  readonly summary: string;
  readonly backend: RoleExecutionBackend;
  readonly skillName: string;
  readonly stageOrder: number;
  readonly parallelGroup: string | null;
  readonly baseScore: number;
  readonly requiredOutputs: readonly string[];
  readonly verificationCommands: readonly string[];
}

/** GoF Fixed Factory Registry mapping canonical role IDs to immutable strategies. */
export const ROLE_REGISTRY: Readonly<Record<RoleId, RoleDefinition>> = {
  architect: {
    id: 'architect',
    title: 'System Architect',
    summary: 'Enforces GoF patterns, Enterprise Integration Patterns, Atomic Design layering, ADRs, and strict core/runtime boundaries.',
    backend: 'native-harness',
    skillName: 'crew-architect',
    stageOrder: 1,
    parallelGroup: 'discovery-design',
    baseScore: 10,
    requiredOutputs: ['ADR / boundary decision', 'GoF + EIP pattern mapping', 'dependency direction constraints'],
    verificationCommands: ['npm run typecheck'],
  },
  designer: {
    id: 'designer',
    title: 'Visual & UX Designer (Claude Opus)',
    summary: 'Always delegates to a guarded Claude Opus session leveraging Mobbin MCP, frontend-design, Hallmark, and @helms-ai/tokens/ui.',
    backend: 'claude-opus-delegate',
    skillName: 'crew-designer',
    stageOrder: 1,
    parallelGroup: 'discovery-design',
    baseScore: 0,
    requiredOutputs: ['DesignerOutputEnvelope JSON', 'Atomic component tree', 'Tokens & accessibility floor checklist'],
    verificationCommands: ['npm run site:test'],
  },
  planner: {
    id: 'planner',
    title: 'Feature & Execution Planner',
    summary: 'Synthesizes rulebook-hub policies, architectural boundaries, and design outputs into phase-gated execution plans.',
    backend: 'native-harness',
    skillName: 'crew-planner',
    stageOrder: 2,
    parallelGroup: null,
    baseScore: 15,
    requiredOutputs: ['Phased ExecutionPlan', 'Affected files & pattern mapping', 'OKF docs & test matrix'],
    verificationCommands: ['npm run check:rules', 'npm run validate:deploy'],
  },
  coder: {
    id: 'coder',
    title: 'Strict TypeScript Implementer',
    summary: 'Continues approved plans and repo patterns with browser-native strict TS, GoF/EIP discipline, Atomic Design, and regression tests.',
    backend: 'native-harness',
    skillName: 'crew-coder',
    stageOrder: 3,
    parallelGroup: null,
    baseScore: 12,
    requiredOutputs: ['Strict TS implementation', 'Regression tests (*.test.mts / *.spec.tsx)', 'Same-commit docs parity updates'],
    verificationCommands: ['npm run typecheck', 'npm test', 'npm run site:test'],
  },
  reviewer: {
    id: 'reviewer',
    title: 'Diff & Quality Reviewer',
    summary: 'Audits diffs against ExecutionPlan, strict TS invariants, GoF/EIP boundaries, and test quality without weakening assertions.',
    backend: 'native-harness',
    skillName: 'crew-reviewer',
    stageOrder: 4,
    parallelGroup: 'verification-gates',
    baseScore: 0,
    requiredOutputs: ['Severity-ordered findings', 'Test & regression audit', 'Go/No-Go verdict'],
    verificationCommands: ['npm run typecheck', 'npm test'],
  },
  'security-auditor': {
    id: 'security-auditor',
    title: 'Security & Hygiene Auditor',
    summary: 'Verifies secret/personal-path hygiene, SHA-256 pinning, vendor.json boundaries, and safe subprocess/MCP input handling.',
    backend: 'native-harness',
    skillName: 'crew-security-auditor',
    stageOrder: 4,
    parallelGroup: 'verification-gates',
    baseScore: 0,
    requiredOutputs: ['Hygiene & secret scan report', 'Subprocess/MCP threat check', 'vendor.json boundary verification'],
    verificationCommands: ['npm test', 'claude plugin validate --strict .'],
  },
  'docs-steward': {
    id: 'docs-steward',
    title: 'OKF 0.2 & Site Parity Steward',
    summary: 'Enforces OKF 0.2 frontmatter, docs/log.md updates, site/plugin.site.json lockstep metadata, and pre-commit sync gates.',
    backend: 'native-harness',
    skillName: 'crew-docs-steward',
    stageOrder: 4,
    parallelGroup: 'verification-gates',
    baseScore: 0,
    requiredOutputs: ['Updated OKF 0.2 docs/ concepts & docs/log.md', 'Lockstep site/plugin.site.json', 'Zero broken cross-links'],
    verificationCommands: ['npm run check:rules', 'npm run validate:deploy', 'npm run site:build'],
  },
};

export function listRoleDefinitions(): readonly RoleDefinition[] {
  return ROLE_IDS.map((id) => ROLE_REGISTRY[id]);
}

let envelopeCounter = 0;

/** GoF Composite builder converting ordered RoutingSlipSteps into a sequential/parallel tree. */
export function buildRoleExecutionPlan(steps: readonly RoutingSlipStep[]): RoleCompositeNode {
  const byStage = new Map<number, RoutingSlipStep[]>();
  for (const step of steps) {
    const existing = byStage.get(step.stage) ?? [];
    existing.push(step);
    byStage.set(step.stage, existing);
  }

  const stageNumbers = [...byStage.keys()].sort((a, b) => a - b);
  const stageNodes: RoleCompositeNode[] = stageNumbers.map((stageNum) => {
    const groupSteps = byStage.get(stageNum) ?? [];
    const leaves: LeafRoleNode[] = groupSteps.map((s) => ({
      kind: 'role',
      role: s.role,
      backend: s.backend,
      rationale: s.rationale,
    }));
    if (leaves.length === 1 && leaves[0]) {
      return leaves[0];
    }
    return {
      kind: 'parallel',
      label: groupSteps[0]?.parallelGroup ?? `stage-${stageNum}`,
      children: leaves,
    };
  });

  if (stageNodes.length === 1 && stageNodes[0]) {
    return stageNodes[0];
  }
  return {
    kind: 'sequence',
    label: 'crew-routing-slip',
    children: stageNodes,
  };
}

/** Immutable EIP Routing Slip transition helper. */
export function advanceRoutingSlip(
  slip: RoleRoutingSlip,
  role: RoleId,
  status: RoutingSlipStatus,
): RoleRoutingSlip {
  return {
    ...slip,
    steps: slip.steps.map((step) => (step.role === role ? { ...step, status } : step)),
  };
}

export interface RoutingScorePayload {
  readonly scores: Readonly<Record<RoleId, number>>;
}

export interface RouteTaskOptions {
  readonly sourceHarness?: HarnessId | undefined;
  readonly forcedRoles?: readonly RoleId[] | undefined;
  readonly correlationId?: string | undefined;
  readonly causationId?: string | null | undefined;
}

/** EIP Content-Based Router + Envelope Wrapper dynamically composing Crew roles from context. */
export class ContextRoleRouter {
  readonly #signalPipeline: ContextSignalPipeline;
  readonly #bus: CrewEventBus | undefined;

  constructor(options: { readonly signalPipeline?: ContextSignalPipeline | undefined; readonly bus?: CrewEventBus | undefined } = {}) {
    this.#signalPipeline = options.signalPipeline ?? new ContextSignalPipeline();
    this.#bus = options.bus;
  }

  route(prompt: string, workspace: WorkspaceSnapshot, options: RouteTaskOptions = {}): TaskEnvelope<RoutingScorePayload> {
    const signals = this.#signalPipeline.run(prompt, workspace);
    const scores: Record<RoleId, number> = {
      architect: ROLE_REGISTRY.architect.baseScore,
      designer: ROLE_REGISTRY.designer.baseScore,
      planner: ROLE_REGISTRY.planner.baseScore,
      coder: ROLE_REGISTRY.coder.baseScore,
      reviewer: ROLE_REGISTRY.reviewer.baseScore,
      'security-auditor': ROLE_REGISTRY['security-auditor'].baseScore,
      'docs-steward': ROLE_REGISTRY['docs-steward'].baseScore,
    };
    const reasonsByRole: Record<RoleId, string[]> = {
      architect: [],
      designer: [],
      planner: [],
      coder: [],
      reviewer: [],
      'security-auditor': [],
      'docs-steward': [],
    };

    for (const signal of signals) {
      for (const role of signal.roles) {
        scores[role] += signal.weight;
        reasonsByRole[role].push(`${signal.label} (${signal.evidence})`);
      }
    }

    for (const forced of options.forcedRoles ?? []) {
      scores[forced] += 100;
      reasonsByRole[forced].push('Explicitly requested role');
    }

    // Threshold selection: activate roles with strong signal (>= 30) or explicitly forced.
    const activeRoleSet = new Set<RoleId>();
    for (const role of ROLE_IDS) {
      if (scores[role] >= 30) {
        activeRoleSet.add(role);
      }
    }

    // Composition invariants:
    // - Pure planning/architecture prompts stay pre-implementation unless coding is also signaled.
    // - Implementation tasks with architecture or design signals include planner before coder.
    const hasCoding = activeRoleSet.has('coder');
    const hasArchOrDesign = activeRoleSet.has('architect') || activeRoleSet.has('designer');
    const isPlanOnlyPrompt = /\b(plan only|do not execute|plan first|before writing|architectural plan)\b/i.test(prompt);

    if (isPlanOnlyPrompt) {
      activeRoleSet.delete('coder');
      activeRoleSet.add('planner');
    } else if (hasCoding && hasArchOrDesign) {
      activeRoleSet.add('planner');
    }

    // Add docs-steward automatically when coding in a plugin+OKF repo with touched public surfaces.
    if (
      activeRoleSet.has('coder') &&
      workspace.hasDocsDir &&
      workspace.hasVendorJson &&
      workspace.touchedPaths.some((p) => /^(lib\/|scripts\/|skills\/|hooks\/|hooks\.json|\.claude-plugin\/)/.test(p))
    ) {
      activeRoleSet.add('docs-steward');
      reasonsByRole['docs-steward'].push('Same-commit plugin/OKF docs parity requirement');
    }

    // Fallback when prompt is generic: route to planner -> coder (or planner alone if plan-only).
    if (activeRoleSet.size === 0) {
      activeRoleSet.add('planner');
      reasonsByRole.planner.push('Default planning baseline for general task');
      if (!isPlanOnlyPrompt) {
        activeRoleSet.add('coder');
        reasonsByRole.coder.push('Default implementation continuation');
      }
    }

    const orderedRoles = [...activeRoleSet].sort((a, b) => {
      const stageDiff = ROLE_REGISTRY[a].stageOrder - ROLE_REGISTRY[b].stageOrder;
      if (stageDiff !== 0) return stageDiff;
      return scores[b] - scores[a];
    });

    const primaryRole = [...activeRoleSet].sort((a, b) => scores[b] - scores[a])[0] ?? 'planner';
    const designMode = inferDesignMode(prompt, workspace);

    const activePacks = [
      ...(workspace.subscribedHubs.length > 0 ? workspace.subscribedHubs : [DEFAULT_RULEBOOK_HUB]),
      'crew-engineering',
      ...(activeRoleSet.has('designer') ? ['crew-design'] : []),
    ];

    const steps: RoutingSlipStep[] = orderedRoles.map((role, index) => {
      const def = ROLE_REGISTRY[role];
      return {
        role,
        backend: def.backend,
        stage: def.stageOrder,
        parallelGroup: def.parallelGroup,
        status: index === 0 ? 'active' : 'pending',
        rationale: reasonsByRole[role][0] ?? def.summary,
        requiredOutputs: def.requiredOutputs,
      };
    });

    const maxScore = Math.max(...orderedRoles.map((r) => scores[r]), 1);
    const confidence = Math.min(0.99, Number((0.55 + Math.min(maxScore, 100) / 220).toFixed(2)));

    envelopeCounter += 1;
    const id = `crew-env-${Date.now()}-${envelopeCounter}`;
    const correlationId = options.correlationId ?? id;

    const routingSlip: RoleRoutingSlip = {
      id: `slip-${envelopeCounter}`,
      primaryRole,
      steps,
      designMode,
      activePacks,
      confidence,
    };

    const executionPlan = buildRoleExecutionPlan(steps);
    const envelope: TaskEnvelope<RoutingScorePayload> = Object.freeze({
      id,
      correlationId,
      causationId: options.causationId ?? null,
      schemaVersion: SCHEMA_VERSION,
      timestamp: new Date().toISOString(),
      sourceHarness: options.sourceHarness ?? 'cli',
      prompt,
      workspace,
      signals,
      routingSlip,
      executionPlan,
      payload: { scores },
    });

    this.#bus?.emit(
      'task.routed',
      correlationId,
      `Routed to [${orderedRoles.join(' -> ')}] (primary: ${primaryRole}, mode: ${designMode})`,
      { roles: orderedRoles, primaryRole, designMode, signalCount: signals.length },
    );

    return envelope;
  }
}
