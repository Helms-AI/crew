// EIP Recipient List + Aggregator for compiling effective per-role rule policies.
// Merges repo-local .rules/, public and legacy hub sources, and crew-core packs
// with deterministic precedence, glob matching, and override resolution.
// 100% browser-native strict TypeScript — zero Node imports.

import type { CrewEventBus } from './event-bus.mts';
import { defaultRuleCatalog } from './rules-catalog.mts';
import {
  DEFAULT_RULEBOOK_HUB,
  type CompiledRolePolicy,
  type CompiledRuleEntry,
  type RoleId,
  type RuleDocument,
  type RuleSourceKind,
  type WorkspaceSnapshot,
} from './types.mts';

const SOURCE_PRECEDENCE: Readonly<Record<RuleSourceKind, number>> = {
  'crew-core': 100,
  'global': 200,
  'plugin-rulebook-hub': 200,
  'hub': 300,
  'plugin-site-rulebook-hub': 300,
  [DEFAULT_RULEBOOK_HUB]: 350,
  'repo-local': 400,
};

const ROLE_REQUIRED_TAGS: Readonly<Record<RoleId, readonly string[]>> = {
  architect: ['architecture', 'gof', 'eip', 'typescript', 'atomic-design', 'plugin', 'vendor-boundary'],
  designer: ['design', 'helms-ui', 'atomic-design', 'tokens', 'accessibility', 'ui', 'vite'],
  planner: ['core', 'architecture', 'typescript', 'docs', 'parity', 'security', 'git', 'pre-commit'],
  coder: ['core', 'typescript', 'architecture', 'atomic-design', 'security', 'git', 'parity', 'pre-commit'],
  reviewer: ['core', 'typescript', 'architecture', 'security', 'parity', 'pre-commit', 'plugin'],
  'security-auditor': ['security', 'secrets', 'hygiene', 'vault', 'plugin', 'cloudflare', 'vendor'],
  'docs-steward': ['docs', 'okf', 'parity', 'pre-commit', 'site', 'rulebook', 'plugin'],
};

function escapeRegexChar(ch: string): string {
  return /[.+^${}()|[\]\\]/.test(ch) ? `\\${ch}` : ch;
}

/** Browser-native glob matcher supporting *, **, and ? without Node path dependencies. */
export function matchGlob(pattern: string, rawPath: string): boolean {
  const normalizedPattern = pattern.replace(/^\/+/, '').replace(/\\/g, '/');
  const normalizedPath = rawPath.replace(/^\.\//, '').replace(/^\/+/, '').replace(/\\/g, '/');
  let regexText = '^';
  for (let i = 0; i < normalizedPattern.length; i += 1) {
    const ch = normalizedPattern[i] ?? '';
    const next = normalizedPattern[i + 1];
    const afterNext = normalizedPattern[i + 2];
    if (ch === '*' && next === '*') {
      if (afterNext === '/') {
        regexText += '(?:.*/)?';
        i += 2;
      } else {
        regexText += '.*';
        i += 1;
      }
    } else if (ch === '*') {
      regexText += '[^/]*';
    } else if (ch === '?') {
      regexText += '[^/]';
    } else {
      regexText += escapeRegexChar(ch);
    }
  }
  regexText += '$';
  return new RegExp(regexText).test(normalizedPath);
}

function ruleAppliesToWorkspace(
  rule: RuleDocument,
  role: RoleId,
  workspace: WorkspaceSnapshot,
  touchedPaths: readonly string[],
): string | null {
  const roleMatches =
    rule.roles.includes(role) ||
    rule.tags.some((t) => ROLE_REQUIRED_TAGS[role].includes(t));

  if (!roleMatches) return null;

  if (rule.mode === 'always') {
    return `always-on (${rule.source})`;
  }

  if (rule.mode === 'glob') {
    if (touchedPaths.length === 0) {
      // Activate stack globs when workspace markers indicate the stack is present.
      if (rule.tags.includes('helms-ui') && (workspace.hasHelmsUi || workspace.hasSiteDir)) {
        return 'workspace-stack-marker (helms-ui/site)';
      }
      if (rule.tags.includes('vite') && workspace.hasSiteDir) {
        return 'workspace-stack-marker (site/)';
      }
      if (rule.tags.includes('plugin') && workspace.hasVendorJson) {
        return 'workspace-stack-marker (vendor.json)';
      }
      if (rule.tags.includes('typescript') && workspace.hasTsConfig) {
        return 'workspace-stack-marker (tsconfig.json)';
      }
      if (rule.tags.includes('okf') && workspace.hasDocsDir) {
        return 'workspace-stack-marker (docs/)';
      }
      if (rule.roles.includes(role) && role === 'designer' && rule.tags.includes('atomic-design')) {
        return 'role-baseline (designer)';
      }
      return null;
    }
    for (const filePath of touchedPaths) {
      for (const pattern of rule.paths) {
        if (matchGlob(pattern, filePath)) {
          return `glob:${pattern} matched ${filePath}`;
        }
      }
    }
    return null;
  }

  // on-demand or manual: include when explicitly bound to this role
  if (rule.roles.includes(role)) {
    return `role-bound (${rule.mode})`;
  }
  return null;
}

function normalizeOverrideKey(target: string): string {
  return target
    .replace(/^hub\/[^/]+\//, '')
    .replace(/^[^:]+:/, '')
    .replace(/^\/+/, '');
}

/** EIP Recipient List + Aggregator compiling a conflict-free effective rule policy per role. */
export class PolicyAggregator {
  readonly #bus: CrewEventBus | undefined;

  constructor(bus?: CrewEventBus) {
    this.#bus = bus;
  }

  compile(
    role: RoleId,
    workspace: WorkspaceSnapshot,
    options: {
      readonly extraRules?: readonly RuleDocument[] | undefined;
      readonly touchedPaths?: readonly string[] | undefined;
      readonly correlationId?: string | undefined;
    } = {},
  ): CompiledRolePolicy {
    const allRules: readonly RuleDocument[] = [
      ...defaultRuleCatalog(),
      ...(options.extraRules ?? []),
    ];
    const paths = options.touchedPaths ?? workspace.touchedPaths;

    // Collect explicit overrides declared by higher-precedence rules (e.g. repo-local overrides: "hub/...")
    const overriddenRelPaths = new Map<string, string>();
    for (const rule of allRules) {
      if (rule.overrides) {
        overriddenRelPaths.set(normalizeOverrideKey(rule.overrides), rule.id);
      }
    }

    // Recipient List selection & deduplication keyed by normalized relPath
    const winnersByRelPath = new Map<
      string,
      { rule: RuleDocument; effectivePrecedence: number; matchedReason: string; shadowedIds: string[] }
    >();

    for (const rule of allRules) {
      const reason = ruleAppliesToWorkspace(rule, role, workspace, paths);
      if (!reason) continue;

      const relKey = normalizeOverrideKey(rule.relPath);
      const overridingId = overriddenRelPaths.get(relKey);
      if (overridingId && overridingId !== rule.id && rule.source !== 'repo-local') {
        continue;
      }

      const effectivePrecedence = SOURCE_PRECEDENCE[rule.source] * 1000 - rule.priority;
      const existing = winnersByRelPath.get(relKey);
      if (!existing) {
        winnersByRelPath.set(relKey, {
          rule,
          effectivePrecedence,
          matchedReason: reason,
          shadowedIds: [],
        });
      } else if (effectivePrecedence > existing.effectivePrecedence) {
        winnersByRelPath.set(relKey, {
          rule,
          effectivePrecedence,
          matchedReason: reason,
          shadowedIds: [...existing.shadowedIds, existing.rule.id],
        });
      } else {
        existing.shadowedIds.push(rule.id);
      }
    }

    const compiledEntries: CompiledRuleEntry[] = [...winnersByRelPath.values()]
      .sort((a, b) => {
        if (a.rule.priority !== b.rule.priority) return a.rule.priority - b.rule.priority;
        return b.effectivePrecedence - a.effectivePrecedence;
      })
      .map((entry) => ({
        rule: entry.rule,
        effectivePrecedence: entry.effectivePrecedence,
        matchedReason: entry.matchedReason,
        shadowedIds: entry.shadowedIds,
      }));

    const packsApplied = [...new Set(compiledEntries.flatMap((e) => e.rule.packs))].sort();
    const sourcesUsed = [...new Set(compiledEntries.map((e) => e.rule.source))];
    const overrideCount = compiledEntries.reduce((sum, e) => sum + e.shadowedIds.length, 0);
    const summaryDirectives = compiledEntries
      .flatMap((e) => e.rule.directives)
      .filter((d, idx, arr) => arr.indexOf(d) === idx);

    const policy: CompiledRolePolicy = {
      role,
      rules: compiledEntries,
      packsApplied,
      sourcesUsed,
      overrideCount,
      summaryDirectives,
    };

    this.#bus?.emit(
      'rules.compiled',
      options.correlationId ?? `compile-${role}`,
      `Compiled ${compiledEntries.length} rules (${overrideCount} overrides) for role ${role}`,
      { role, packsApplied, sourcesUsed },
    );

    return policy;
  }
}
