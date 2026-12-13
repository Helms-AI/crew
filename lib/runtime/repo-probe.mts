// Fast, bounded Node workspace probe building a browser-native WorkspaceSnapshot.
// Queries `rulebook-engine@0.1` SPI (`status`) instead of reading private rulebook config files.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { RulebookStatusParams, RulebookStatusResult } from '../core/spi-contracts.mts';
import { helmsPackage, type WorkspaceSnapshot } from '../core/types.mts';
import { knownHubSource } from './hub-loader.mts';
import { createSpiClientContainer, type SpiClientContainer } from './spi-port.mts';

function readJsonSafe(filePath: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function collectDependencies(pkg: Record<string, unknown> | null): string[] {
  if (!pkg) return [];
  const names = new Set<string>();
  for (const field of ['dependencies', 'devDependencies', 'peerDependencies']) {
    const section = pkg[field];
    if (section && typeof section === 'object' && !Array.isArray(section)) {
      for (const dep of Object.keys(section as Record<string, unknown>)) {
        names.add(dep);
      }
    }
  }
  return [...names].sort();
}

function collectSubscribedHubs(repoDir: string, rulebookHubSource?: string | null): string[] {
  const hubs = new Set<string>();

  if (rulebookHubSource && rulebookHubSource.trim()) {
    hubs.add(knownHubSource(rulebookHubSource) ?? rulebookHubSource.trim());
  }

  const hubDir = path.join(repoDir, '.rules', 'hub');
  if (fs.existsSync(hubDir)) {
    try {
      for (const ent of fs.readdirSync(hubDir, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        // A sync can remove all rules from a retired hub but leave its empty subdirectories.
        const entries = fs.readdirSync(path.join(hubDir, ent.name), { withFileTypes: true, recursive: true });
        if (entries.some((file) => file.isFile() && /\.(?:md|json)$/.test(file.name))) hubs.add(ent.name);
      }
    } catch {
      // ignore unreadable directory
    }
  }

  const deployConfig = readJsonSafe(path.join(repoDir, 'site', 'deploy.config.json'));
  const rulebookMeta = deployConfig?.['rulebook'];
  if (
    rulebookMeta &&
    typeof rulebookMeta === 'object' &&
    typeof (rulebookMeta as Record<string, unknown>)['hub'] === 'string'
  ) {
    hubs.add(String((rulebookMeta as Record<string, unknown>)['hub']));
  }

  return [...hubs].sort();
}

function probeGitTouchedPaths(repoDir: string, timeoutMs = 600): string[] {
  try {
    const out = execFileSync('git', ['status', '--porcelain=v1'], {
      cwd: repoDir,
      encoding: 'utf8',
      timeout: timeoutMs,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const paths: string[] = [];
    for (const line of out.split(/\r?\n/)) {
      if (line.length < 4) continue;
      const rawPath = line.slice(3).trim();
      const arrowIdx = rawPath.indexOf(' -> ');
      const cleaned = (arrowIdx >= 0 ? rawPath.slice(arrowIdx + 4) : rawPath).replace(/^"|"$/g, '');
      if (cleaned) paths.push(cleaned);
    }
    return paths.slice(0, 60);
  } catch {
    return [];
  }
}

export interface ProbeWorkspaceOptions {
  readonly includeGitStatus?: boolean | undefined;
  readonly extraTouchedPaths?: readonly string[] | undefined;
  readonly rulebookHubSource?: string | null | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly spi?: SpiClientContainer | undefined;
}

export function probeWorkspace(repoDir: string, options: ProbeWorkspaceOptions = {}): WorkspaceSnapshot {
  const absDir = path.resolve(repoDir);
  const rootPkg = readJsonSafe(path.join(absDir, 'package.json'));
  const sitePkg = readJsonSafe(path.join(absDir, 'site', 'package.json'));

  const dependencies = [...new Set([...collectDependencies(rootPkg), ...collectDependencies(sitePkg)])].sort();
  const gitPaths = options.includeGitStatus === false ? [] : probeGitTouchedPaths(absDir);
  const touchedPaths = [...new Set([...(options.extraTouchedPaths ?? []), ...gitPaths])];

  const hasHelmsUi = dependencies.includes(helmsPackage(dependencies, 'ui'));
  const hasHelmsTokens = dependencies.includes(helmsPackage(dependencies, 'tokens'));
  const hasHelmsDocs = dependencies.includes(helmsPackage(dependencies, 'docs'));

  return {
    repoName: typeof rootPkg?.['name'] === 'string' ? rootPkg['name'] : path.basename(absDir),
    hasPackageJson: rootPkg !== null,
    hasTsConfig:
      fs.existsSync(path.join(absDir, 'tsconfig.json')) ||
      fs.existsSync(path.join(absDir, 'site', 'tsconfig.json')),
    hasVendorJson: fs.existsSync(path.join(absDir, 'vendor.json')),
    hasSiteDir: fs.existsSync(path.join(absDir, 'site')),
    hasDocsDir: fs.existsSync(path.join(absDir, 'docs')),
    hasRulesDir: fs.existsSync(path.join(absDir, '.rules')),
    hasDesignMd:
      fs.existsSync(path.join(absDir, 'DESIGN.md')) || fs.existsSync(path.join(absDir, 'design.md')),
    hasHelmsUi,
    hasHelmsTokens,
    hasHelmsDocs,
    hasPreCommitHook: fs.existsSync(path.join(absDir, '.githooks', 'pre-commit')),
    subscribedHubs: collectSubscribedHubs(absDir, options.rulebookHubSource),
    touchedPaths,
    dependencies,
  };
}

export async function probeWorkspaceWithSpi(
  repoDir: string,
  options: ProbeWorkspaceOptions = {},
): Promise<WorkspaceSnapshot> {
  const absDir = path.resolve(repoDir);
  const env = options.env ?? process.env;
  const spi = options.spi ?? createSpiClientContainer({ env, workspaceRoot: absDir });

  let hubSource = options.rulebookHubSource ?? null;
  if (!hubSource) {
    const statusRes = await spi.invokeSingleton<RulebookStatusParams, RulebookStatusResult>(
      'rulebook-engine@0.1',
      'status',
      { repoRoot: absDir },
      { requiredFeatures: ['status'], contractRange: '^0.1.0' },
    );
    if (statusRes.ok && statusRes.result.hubSource) {
      hubSource = statusRes.result.hubSource;
    }
  }

  return probeWorkspace(absDir, { ...options, rulebookHubSource: hubSource });
}
