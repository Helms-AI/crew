// Core immutable domain types for Crew (100% browser-native strict TypeScript — zero Node imports).

export const SCHEMA_VERSION = '1.0.0';

export const ROLE_IDS = [
  'architect',
  'designer',
  'planner',
  'coder',
  'reviewer',
  'security-auditor',
  'docs-steward',
] as const;

export type RoleId = (typeof ROLE_IDS)[number];

export const HARNESS_IDS = ['antigravity', 'claude', 'codex', 'cli', 'browser'] as const;
export type HarnessId = (typeof HARNESS_IDS)[number];

export const DESIGN_MODES = ['helms-console', 'bespoke-hallmark', 'redesign', 'audit'] as const;
export type DesignMode = (typeof DESIGN_MODES)[number];

export const DEFAULT_RULEBOOK_HUB = 'rulebook-global-hub';

export type RuleSourceKind =
  | 'repo-local'
  | typeof DEFAULT_RULEBOOK_HUB
  | 'hub'
  | 'global'
  | 'plugin-site-rulebook-hub'
  | 'plugin-rulebook-hub'
  | 'crew-core';

export type RuleMode = 'always' | 'glob' | 'on-demand' | 'manual';

export type RoleExecutionBackend = 'native-harness' | 'claude-opus-delegate';

export type RoutingSlipStatus = 'pending' | 'active' | 'completed' | 'skipped' | 'failed';

export type DesignerPermissionMode = 'plan' | 'acceptEdits';

export type OpusEffortLevel = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface WorkspaceSnapshot {
  readonly repoName: string;
  readonly hasPackageJson: boolean;
  readonly hasTsConfig: boolean;
  readonly hasVendorJson: boolean;
  readonly hasSiteDir: boolean;
  readonly hasDocsDir: boolean;
  readonly hasRulesDir: boolean;
  readonly hasDesignMd: boolean;
  readonly hasHelmsUi: boolean;
  readonly hasHelmsTokens: boolean;
  readonly hasHelmsDocs: boolean;
  readonly hasPreCommitHook: boolean;
  readonly subscribedHubs: readonly string[];
  readonly touchedPaths: readonly string[];
  readonly dependencies: readonly string[];
}

export interface ContextSignal {
  readonly id: string;
  readonly source: 'intent' | 'path' | 'stack' | 'design-system' | 'override';
  readonly label: string;
  readonly weight: number;
  readonly roles: readonly RoleId[];
  readonly tags: readonly string[];
  readonly evidence: string;
}

export interface RuleDocument {
  readonly id: string;
  readonly relPath: string;
  readonly title: string;
  readonly description: string;
  readonly source: RuleSourceKind;
  readonly mode: RuleMode;
  readonly priority: number;
  readonly paths: readonly string[];
  readonly roles: readonly RoleId[];
  readonly packs: readonly string[];
  readonly tags: readonly string[];
  readonly overrides?: string | undefined;
  readonly directives: readonly string[];
}

export interface CompiledRuleEntry {
  readonly rule: RuleDocument;
  readonly effectivePrecedence: number;
  readonly matchedReason: string;
  readonly shadowedIds: readonly string[];
}

export interface CompiledRolePolicy {
  readonly role: RoleId;
  readonly rules: readonly CompiledRuleEntry[];
  readonly packsApplied: readonly string[];
  readonly sourcesUsed: readonly RuleSourceKind[];
  readonly overrideCount: number;
  readonly summaryDirectives: readonly string[];
}

export interface RoutingSlipStep {
  readonly role: RoleId;
  readonly backend: RoleExecutionBackend;
  readonly stage: number;
  readonly parallelGroup: string | null;
  readonly status: RoutingSlipStatus;
  readonly rationale: string;
  readonly requiredOutputs: readonly string[];
}

export interface RoleRoutingSlip {
  readonly id: string;
  readonly primaryRole: RoleId;
  readonly steps: readonly RoutingSlipStep[];
  readonly designMode: DesignMode;
  readonly activePacks: readonly string[];
  readonly confidence: number;
}

export interface LeafRoleNode {
  readonly kind: 'role';
  readonly role: RoleId;
  readonly backend: RoleExecutionBackend;
  readonly rationale: string;
}

export interface CompositeStageNode {
  readonly kind: 'sequence' | 'parallel';
  readonly label: string;
  readonly children: readonly RoleCompositeNode[];
}

export type RoleCompositeNode = LeafRoleNode | CompositeStageNode;

export interface TaskEnvelope<TPayload = unknown> {
  readonly id: string;
  readonly correlationId: string;
  readonly causationId: string | null;
  readonly schemaVersion: string;
  readonly timestamp: string;
  readonly sourceHarness: HarnessId;
  readonly prompt: string;
  readonly workspace: WorkspaceSnapshot;
  readonly signals: readonly ContextSignal[];
  readonly routingSlip: RoleRoutingSlip;
  readonly executionPlan: RoleCompositeNode;
  readonly payload: TPayload;
}

export interface RoleBriefing {
  readonly role: RoleId;
  readonly title: string;
  readonly backend: RoleExecutionBackend;
  readonly objective: string;
  readonly policy: CompiledRolePolicy;
  readonly inheritedArtifacts: readonly string[];
  readonly requiredDeliverables: readonly string[];
  readonly verificationCommands: readonly string[];
  readonly designMode?: DesignMode | undefined;
}

export interface DesignerDelegationOptions {
  readonly mode?: DesignMode | undefined;
  readonly permissionMode?: DesignerPermissionMode | undefined;
  readonly effort?: OpusEffortLevel | undefined;
  readonly maxBudgetUsd?: number | undefined;
  readonly timeoutMs?: number | undefined;
  readonly runSloplint?: boolean | undefined;
  readonly targetPaths?: readonly string[] | undefined;
}

export interface DesignConflictResolution {
  readonly strategyId: 'helms-system-first' | 'hallmark-bespoke-first';
  readonly mode: DesignMode;
  readonly lockedSystem: string | null;
  readonly preservedFloorRules: readonly string[];
  readonly explicitWaivers: readonly string[];
  readonly activeSkillChain: readonly string[];
}

export interface DesignerBriefEnvelope {
  readonly correlationId: string;
  readonly mode: DesignMode;
  readonly permissionMode: DesignerPermissionMode;
  readonly effort: OpusEffortLevel;
  readonly maxBudgetUsd: number;
  readonly conflictResolution: DesignConflictResolution;
  readonly systemPromptAppend: string;
  readonly userPrompt: string;
  readonly outputJsonSchema: Readonly<Record<string, unknown>>;
}

export interface DesignerAtomicSpec {
  readonly atoms: readonly string[];
  readonly molecules: readonly string[];
  readonly organisms: readonly string[];
  readonly templates: readonly string[];
  readonly pages: readonly string[];
}

export interface DesignerOutputEnvelope {
  readonly mode: DesignMode;
  readonly summary: string;
  readonly mobbinReferences: readonly string[];
  readonly designSystemNotes: readonly string[];
  readonly tokensAndTheme: readonly string[];
  readonly atomicComponentTree: DesignerAtomicSpec;
  readonly layoutWireframe: string;
  readonly accessibilityAndFloorChecklist: readonly string[];
  readonly hallmarkPicks?: string | undefined;
  readonly sloplintStatus?: string | undefined;
  readonly implementationGuidance: readonly string[];
  readonly caveats: readonly string[];
}

export interface HandoffMemento {
  readonly id: string;
  readonly correlationId: string;
  readonly createdAt: string;
  readonly fromRole: RoleId;
  readonly toRole: RoleId | null;
  readonly summary: string;
  readonly artifacts: Readonly<Record<string, unknown>>;
}

export interface HygieneFinding {
  readonly rule: string;
  readonly source: string;
  readonly excerpt: string;
}

export interface AuditIssue {
  readonly code: string;
  readonly severity: 'error' | 'warning';
  readonly gate: string;
  readonly message: string;
}

export interface HandoffAuditResult {
  readonly ok: boolean;
  readonly role: RoleId;
  readonly issues: readonly AuditIssue[];
  readonly hygieneFindings: readonly HygieneFinding[];
  readonly checkedGates: readonly string[];
}

export interface DeadLetterEntry {
  readonly id: string;
  readonly timestamp: string;
  readonly channel: string;
  readonly reason: string;
  readonly payloadSummary: string;
}

export interface CrewDomainEvent {
  readonly id: string;
  readonly timestamp: string;
  readonly type:
    | 'task.routed'
    | 'rules.compiled'
    | 'brief.created'
    | 'designer.prepared'
    | 'designer.validated'
    | 'handoff.audited'
    | 'memento.captured'
    | 'dlq.recorded';
  readonly correlationId: string;
  readonly summary: string;
  readonly meta?: Readonly<Record<string, unknown>> | undefined;
}

export function isRoleId(value: unknown): value is RoleId {
  return typeof value === 'string' && (ROLE_IDS as readonly string[]).includes(value);
}

export function isHarnessId(value: unknown): value is HarnessId {
  return typeof value === 'string' && (HARNESS_IDS as readonly string[]).includes(value);
}

export function isDesignMode(value: unknown): value is DesignMode {
  return typeof value === 'string' && (DESIGN_MODES as readonly string[]).includes(value);
}

export type HelmsComponent = 'ui' | 'tokens' | 'docs';

/** Preserve the package already installed by the project while preferring the organization scope. */
export function helmsPackage(dependencies: WorkspaceSnapshot['dependencies'], component: HelmsComponent): string {
  const preferred = `@helms-ai/${component}`;
  const legacy = `@ryanhelms/${component}`;
  return dependencies.includes(legacy) && !dependencies.includes(preferred) ? legacy : preferred;
}

export function createEmptyWorkspaceSnapshot(repoName = 'workspace'): WorkspaceSnapshot {
  return {
    repoName,
    hasPackageJson: false,
    hasTsConfig: false,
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
    touchedPaths: [],
    dependencies: [],
  };
}
