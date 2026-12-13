// Runtime Rulebook Hub Loader:
// Consumes `rulebook-engine@0.1` via Harness SPI (`status` + `effective-rules`) to load
// governed hub rules without reading private rulebook configuration files, then merges
// target repository `.rules/hub/*/` and `.rules/*.md` overrides (fail-open minimal fallback
// when zero `rulebook-engine@0.1` providers exist).

import fs from 'node:fs';
import path from 'node:path';
import type {
  RulebookEffectiveRulesParams,
  RulebookEffectiveRulesResult,
  RulebookRuleSummary,
  RulebookStatusParams,
  RulebookStatusResult,
} from '../core/spi-contracts.mts';
import { DEFAULT_RULEBOOK_HUB, type RoleId, type RuleDocument, type RuleMode, type RuleSourceKind } from '../core/types.mts';
import { createSpiClientContainer, type SpiClientContainer } from './spi-port.mts';

const ALL_ROLES: readonly RoleId[] = [
  'architect',
  'designer',
  'planner',
  'coder',
  'reviewer',
  'security-auditor',
  'docs-steward',
];

interface ParsedFrontmatter {
  readonly description: string;
  readonly mode: RuleMode;
  readonly priority: number;
  readonly paths: readonly string[];
  readonly overrides?: string | undefined;
}

interface ParsedRuleMarkdown {
  readonly frontmatter: ParsedFrontmatter;
  readonly title: string;
  readonly directives: readonly string[];
}

interface InferredRuleRolesAndTags {
  readonly roles: readonly RoleId[];
  readonly tags: readonly string[];
}

function stripQuotes(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseRuleMarkdown(raw: string): ParsedRuleMarkdown {
  let body = raw;
  let description = '';
  let mode: RuleMode = 'always';
  let priority = 50;
  const paths: string[] = [];
  let overrides: string | undefined;

  if (raw.startsWith('---\n') || raw.startsWith('---\r\n')) {
    const endIdx = raw.indexOf('\n---', 4);
    if (endIdx > 0) {
      const fmBlock = raw.slice(4, endIdx);
      body = raw.slice(endIdx + 4).trimStart();
      let inPaths = false;
      for (const line of fmBlock.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        if (inPaths && trimmed.startsWith('- ')) {
          paths.push(stripQuotes(trimmed.slice(2)));
          continue;
        }
        inPaths = false;
        const colonIdx = trimmed.indexOf(':');
        if (colonIdx <= 0) continue;
        const key = trimmed.slice(0, colonIdx).trim();
        const val = trimmed.slice(colonIdx + 1).trim();
        if (key === 'description') {
          description = stripQuotes(val);
        } else if (key === 'mode') {
          const cleaned = stripQuotes(val);
          if (cleaned === 'always' || cleaned === 'glob' || cleaned === 'on-demand' || cleaned === 'manual') {
            mode = cleaned;
          }
        } else if (key === 'priority') {
          const parsed = Number.parseInt(val, 10);
          if (Number.isFinite(parsed)) priority = parsed;
        } else if (key === 'overrides') {
          overrides = stripQuotes(val);
        } else if (key === 'paths') {
          if (val.startsWith('[') && val.endsWith(']')) {
            for (const part of val.slice(1, -1).split(',')) {
              const p = stripQuotes(part);
              if (p) paths.push(p);
            }
          } else {
            inPaths = true;
          }
        }
      }
    }
  }

  const headingMatch = /^#\s+(.+)$/m.exec(body);
  const title = headingMatch?.[1]?.trim() ?? 'Rule';

  const directives: string[] = [];
  for (const line of body.split(/\r?\n/)) {
    const bulletMatch = /^\s*(?:-|\d+\.)\s+(.+)$/.exec(line);
    if (bulletMatch?.[1]) {
      directives.push(bulletMatch[1].trim());
    }
    if (directives.length >= 12) break;
  }

  return {
    frontmatter: {
      description,
      mode,
      priority,
      paths,
      ...(overrides ? { overrides } : {}),
    },
    title,
    directives,
  };
}

function inferRolesAndTags(relPath: string, text: string): InferredRuleRolesAndTags {
  const combined = `${relPath}\n${text}`.toLowerCase();
  const roles = new Set<RoleId>();
  const tags = new Set<string>();

  if (/security|secret|vault|sha-256|token/.test(combined)) {
    roles.add('security-auditor');
    roles.add('reviewer');
    roles.add('planner');
    roles.add('coder');
    tags.add('security');
    tags.add('secrets');
  }
  if (/helms-console-ui|@(?:helms-ai|ryanhelms)\/tokens|@(?:helms-ai|ryanhelms)\/ui|accessibility|css/.test(combined)) {
    roles.add('designer');
    roles.add('architect');
    roles.add('coder');
    roles.add('planner');
    tags.add('helms-ui');
    tags.add('ui');
    tags.add('tokens');
  }
  if (/okf|docs-code-parity|documentation|pre-commit|rulebook-sync/.test(combined)) {
    roles.add('docs-steward');
    roles.add('planner');
    roles.add('coder');
    roles.add('reviewer');
    tags.add('docs');
    tags.add('okf');
    tags.add('parity');
  }
  if (/plugin-authoring|vendor\.json|marketplace/.test(combined)) {
    roles.add('architect');
    roles.add('coder');
    roles.add('docs-steward');
    roles.add('security-auditor');
    tags.add('plugin');
  }
  if (/react-vite|vitest|cloudflare/.test(combined)) {
    roles.add('coder');
    roles.add('planner');
    roles.add('designer');
    tags.add('vite');
    tags.add('site');
  }
  if (/typescript|strict|erasable/.test(combined)) {
    roles.add('architect');
    roles.add('planner');
    roles.add('coder');
    roles.add('reviewer');
    tags.add('typescript');
  }
  if (/gof|eip|atomic|architect/.test(combined)) {
    roles.add('architect');
    roles.add('planner');
    roles.add('coder');
    roles.add('reviewer');
    tags.add('architecture');
  }

  if (roles.size === 0) {
    for (const r of ALL_ROLES) roles.add(r);
    tags.add('core');
  }

  return { roles: [...roles], tags: [...tags] };
}

function walkMarkdownFiles(dir: string, rootDir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (ent.name === 'hub' || ent.name === '.git' || ent.name === 'node_modules') continue;
      walkMarkdownFiles(full, rootDir, out);
    } else if (ent.isFile() && ent.name.endsWith('.md')) {
      out.push(path.relative(rootDir, full).replace(/\\/g, '/'));
    }
  }
  return out;
}

function loadRulesFromDir(
  rulesRoot: string,
  source: RuleSourceKind,
  packName: string,
): RuleDocument[] {
  const files = walkMarkdownFiles(rulesRoot, rulesRoot);
  const docs: RuleDocument[] = [];
  for (const relPath of files) {
    const absPath = path.join(rulesRoot, relPath);
    try {
      const raw = fs.readFileSync(absPath, 'utf8');
      const parsed = parseRuleMarkdown(raw);
      const inferred = inferRolesAndTags(relPath, `${parsed.title}\n${parsed.frontmatter.description}`);
      docs.push({
        id: `${source}:${relPath}`,
        relPath,
        title: parsed.title,
        description: parsed.frontmatter.description || parsed.title,
        source,
        mode: parsed.frontmatter.mode,
        priority: parsed.frontmatter.priority,
        paths: parsed.frontmatter.paths,
        roles: inferred.roles,
        packs: [packName],
        tags: inferred.tags,
        ...(parsed.frontmatter.overrides ? { overrides: parsed.frontmatter.overrides } : {}),
        directives: parsed.directives,
      });
    } catch {
      // skip unreadable rule files cleanly
    }
  }
  return docs;
}

// Identify a known hub before deduplicating SPI rules by source and relative path.
export function knownHubSource(source: string): RuleSourceKind | undefined {
  const normalized = source.trim().toLowerCase().replace(/\/$/, '');
  const materialized = /^(?:\.rules\/)?hub\/([\w-]+)(?:\/[\w-][\w.-]*)*$/.exec(normalized);
  const name = materialized?.[1] ?? normalized.replace(/\.git$/, '')
    .replace(/^(?:github:|https:\/\/github\.com\/|git@github\.com:)?ryanhelms\//, '');
  if (name === DEFAULT_RULEBOOK_HUB || name === 'plugin-site-rulebook-hub' || name === 'plugin-rulebook-hub') {
    return name;
  }
  return undefined;
}

function mapRuleSourceKind(summary: RulebookRuleSummary): RuleSourceKind {
  const src = (summary.source ?? '').toLowerCase();
  const scope = summary.scope.toLowerCase();
  if (scope === 'workspace' || scope === 'repo-local' || src === 'repo-local') {
    return 'repo-local';
  }
  const known = knownHubSource(src);
  if (known) return known;
  // Keep other named providers distinct from the public default, including when paths collide.
  if (scope === 'hub' || scope === 'global') return src ? scope : DEFAULT_RULEBOOK_HUB;
  return 'crew-core';
}

function mapRuleSeverityPriority(severity: RulebookRuleSummary['severity']): number {
  if (severity === 'error') return 12;
  if (severity === 'warn') return 25;
  return 40;
}

/** EIP Message Translator converting `rulebook-engine@0.1` summaries into `RuleDocument[]`. */
export function translateRulebookSummary(summary: RulebookRuleSummary): RuleDocument {
  const source = mapRuleSourceKind(summary);
  const relPath = summary.id.includes('/') ? summary.id : `${summary.scope}/${summary.id}.md`;
  const inferred = inferRolesAndTags(relPath, `${summary.title} ${(summary.tags ?? []).join(' ')}`);
  const mergedTags = [...new Set([...(summary.tags ?? []), ...inferred.tags])];

  return {
    id: `${source}:${relPath}`,
    relPath,
    title: summary.title,
    description: summary.title,
    source,
    mode: 'always',
    priority: mapRuleSeverityPriority(summary.severity),
    paths: [],
    roles: inferred.roles,
    packs: [summary.source ?? source],
    tags: mergedTags,
    directives: [summary.title],
  };
}

export interface DiscoveredHubInfo {
  readonly name: string;
  readonly location: string;
  readonly ruleCount: number;
  readonly provider?: string | undefined;
}

export interface LoadedHubContext {
  readonly rules: readonly RuleDocument[];
  readonly discoveredHubs: readonly DiscoveredHubInfo[];
  readonly repoLocalRuleCount: number;
  readonly rulebookProvider: string | null;
  readonly rulebookStatus: RulebookStatusResult | null;
}

export interface LoadHubRulesOptions {
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly harness?: string | null | undefined;
  readonly spi?: SpiClientContainer | undefined;
}

function isProcessEnv(value: LoadHubRulesOptions | NodeJS.ProcessEnv | undefined): value is NodeJS.ProcessEnv {
  if (!value) return false;
  return !('env' in value) && !('harness' in value) && !('spi' in value);
}

export async function loadWorkspaceAndHubRules(
  repoDir: string,
  optionsOrEnv: LoadHubRulesOptions | NodeJS.ProcessEnv = process.env,
): Promise<LoadedHubContext> {
  const absRepo = path.resolve(repoDir);
  const opts: LoadHubRulesOptions = isProcessEnv(optionsOrEnv) ? { env: optionsOrEnv } : optionsOrEnv;
  const env = opts.env ?? process.env;
  const spi = opts.spi ?? createSpiClientContainer({ env, workspaceRoot: absRepo });

  const rules: RuleDocument[] = [];
  const discoveredHubs: DiscoveredHubInfo[] = [];
  const seenIds = new Set<string>();
  let rulebookProvider: string | null = null;
  let rulebookStatus: RulebookStatusResult | null = null;

  // 1. Query `rulebook-engine@0.1` SPI provider (fail-open when zero providers exist)
  const statusOutcome = await spi.invokeSingleton<RulebookStatusParams, RulebookStatusResult>(
    'rulebook-engine@0.1',
    'status',
    { repoRoot: absRepo },
    { requiredFeatures: ['status'], contractRange: '^0.1.0' },
  );

  if (statusOutcome.ok) {
    rulebookProvider = statusOutcome.provider;
    rulebookStatus = statusOutcome.result;
  }

  const effectiveOutcome = await spi.invokeSingleton<RulebookEffectiveRulesParams, RulebookEffectiveRulesResult>(
    'rulebook-engine@0.1',
    'effective-rules',
    { repoRoot: absRepo, harness: opts.harness ?? null, scope: 'merged' },
    { requiredFeatures: ['effective-rules'], contractRange: '^0.1.0' },
  );

  if (effectiveOutcome.ok) {
    rulebookProvider = effectiveOutcome.provider;
    const translated = effectiveOutcome.result.rules.map(translateRulebookSummary);
    for (const doc of translated) {
      if (!seenIds.has(doc.id)) {
        seenIds.add(doc.id);
        rules.push(doc);
      }
    }
    const hub = rulebookStatus?.hubSource?.trim() || effectiveOutcome.result.rules.find(
      (rule) => rule.scope === 'hub' && rule.source,
    )?.source;
    if (hub || translated.some((rule) => rule.source === DEFAULT_RULEBOOK_HUB)) {
      discoveredHubs.push({
        name: hub ? knownHubSource(hub) ?? hub : DEFAULT_RULEBOOK_HUB,
        location: `spi:${effectiveOutcome.provider}`,
        ruleCount: translated.length,
        provider: effectiveOutcome.provider,
      });
    }
  }

  // 2. Materialized hubs inside target repo `.rules/hub/<name>/`
  const materializedHubRoot = path.join(absRepo, '.rules', 'hub');
  if (fs.existsSync(materializedHubRoot)) {
    for (const ent of fs.readdirSync(materializedHubRoot, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      const source = knownHubSource(ent.name) ?? 'hub';
      const loaded = loadRulesFromDir(path.join(materializedHubRoot, ent.name), source, ent.name);
      for (const doc of loaded) {
        if (!seenIds.has(doc.id)) {
          seenIds.add(doc.id);
          rules.push(doc);
        }
      }
      if (loaded.length > 0 && !discoveredHubs.some((h) => h.name === ent.name)) {
        discoveredHubs.push({
          name: ent.name,
          location: '.rules/hub',
          ruleCount: loaded.length,
        });
      }
    }
  }

  // 3. Target repo local `.rules/*.md` (highest precedence, including overrides)
  const repoLocalDir = path.join(absRepo, '.rules');
  const repoLocalRules = fs.existsSync(repoLocalDir)
    ? loadRulesFromDir(repoLocalDir, 'repo-local', 'repo-local')
    : [];
  for (const doc of repoLocalRules) {
    if (!seenIds.has(doc.id)) {
      seenIds.add(doc.id);
      rules.push(doc);
    }
  }

  return {
    rules,
    discoveredHubs,
    repoLocalRuleCount: repoLocalRules.length,
    rulebookProvider,
    rulebookStatus,
  };
}
