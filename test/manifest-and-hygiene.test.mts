import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { scanTextForLeaks } from '../lib/core/pipeline.mts';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));

const MANIFEST_PATHS = [
  '.claude-plugin/plugin.json',
  '.codex-plugin/plugin.json',
  '.antigravity-plugin/plugin.json',
  'capabilities.json',
  'package.json',
  'site/package.json',
  'site/plugin.site.json',
] as const;

const EXPECTED_SKILLS = [
  'crew-route',
  'crew-planner',
  'crew-coder',
  'crew-architect',
  'crew-designer',
  'crew-reviewer',
  'crew-security-auditor',
  'crew-docs-steward',
] as const;

function walkRepoFiles(dir: string, out: string[] = []): string[] {
  const skip = new Set(['.git', 'node_modules', 'dist', '.wrangler']);
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (skip.has(ent.name)) continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      walkRepoFiles(full, out);
    } else if (ent.isFile() && /\.(?:mts|mjs|ts|tsx|json|md|css|yml|yaml|jsonc)$/.test(ent.name)) {
      out.push(full);
    }
  }
  return out;
}

describe('Crew manifests, vendor boundary, skills, and repository hygiene', () => {
  it('keeps SemVer version strictly identical across all 7 manifests', () => {
    const versions = new Set<string>();
    for (const rel of MANIFEST_PATHS) {
      const json = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8')) as { version?: string };
      assert.ok(json.version, `${rel} missing version`);
      versions.add(json.version);
    }
    assert.equal(versions.size, 1, `Manifest versions disagree: ${[...versions].join(', ')}`);
  });

  it('audits native site access and separates deployment from package reads', () => {
    const guide = fs.readFileSync(path.join(REPO_ROOT, 'skills/crew-security-auditor/SKILL.md'), 'utf8');
    assert.match(guide, /selected organization access/);
    assert.match(guide, /repository secrets for private or personal sites/);
    assert.match(guide, /CLOUDFLARE_API_TOKEN.*CLOUDFLARE_ACCOUNT_ID.*Wrangler step/);
    assert.match(guide, /github\.token.*packages: read.*Dependabot/);
    assert.doesNotMatch(guide, /deploy(?:ment)?[- ]vault|provision-repo\.yml|PACKAGES_READ_TOKEN/i);
  });

  it('ships zero runtime dependencies in root package.json and excludes dev folders from vendor.json', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')) as Record<string, unknown>;
    assert.equal(pkg['dependencies'], undefined);
    assert.equal(pkg['devDependencies'], undefined);

    const vendor = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'vendor.json'), 'utf8')) as {
      enabled: boolean;
      output: string[];
    };
    assert.equal(vendor.enabled, true);
    for (const forbidden of ['bin', 'site', 'test', 'docs', '.rules', '.githooks']) {
      assert.ok(!vendor.output.includes(forbidden), `vendor.json must not include ${forbidden}`);
    }
    for (const required of ['hooks.json', 'hooks', 'capabilities.json', '.mcp.json', 'mcp_config.json', 'lib', 'scripts', 'skills']) {
      assert.ok(vendor.output.includes(required), `vendor.json must include ${required}`);
    }
  });

  it('ships all 8 skills with matching frontmatter names and valid Claude + Antigravity hook files', () => {
    for (const skill of EXPECTED_SKILLS) {
      const skillPath = path.join(REPO_ROOT, 'skills', skill, 'SKILL.md');
      assert.ok(fs.existsSync(skillPath), `Missing skill ${skill}`);
      const raw = fs.readFileSync(skillPath, 'utf8');
      assert.match(raw, new RegExp(`^name:\\s*${skill}\\s*$`, 'm'));
    }

    const claudeHooks = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'hooks', 'hooks.json'), 'utf8')) as {
      hooks?: { UserPromptSubmit?: unknown[] };
    };
    assert.ok(Array.isArray(claudeHooks.hooks?.UserPromptSubmit), 'Claude UserPromptSubmit hook missing');

    const agyHooks = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'hooks.json'), 'utf8')) as {
      'crew-role-router'?: { PreInvocation?: unknown[] };
    };
    assert.ok(Array.isArray(agyHooks['crew-role-router']?.PreInvocation), 'Antigravity PreInvocation hook missing');
  });

  it('contains zero personal paths or secret-shaped tokens across tracked repository files', () => {
    const files = walkRepoFiles(REPO_ROOT);
    const leaks: string[] = [];
    for (const filePath of files) {
      const rel = path.relative(REPO_ROOT, filePath);
      const content = fs.readFileSync(filePath, 'utf8');
      for (const finding of scanTextForLeaks(content, rel)) {
        leaks.push(`${rel}: ${finding.rule} (${finding.excerpt})`);
      }
    }
    assert.deepEqual(leaks, [], `Hygiene findings:\n${leaks.join('\n')}`);
  });

  it('contains zero direct reads of private rulebook config files in lib/ and scripts/', () => {
    const codeDirs = [path.join(REPO_ROOT, 'lib'), path.join(REPO_ROOT, 'scripts')];
    const dotConfigRulebook = ['.config', 'rulebook'].join('/');
    const rulesConfigJson = ['.rules', 'config.json'].join('/');
    const forbiddenPatterns: readonly { readonly label: string; readonly regex: RegExp }[] = [
      { label: dotConfigRulebook, regex: new RegExp(`${dotConfigRulebook.replace('.', '\\.')}|['"]rulebook['"],\\s*['"]config\\.json['"]`) },
      { label: 'RULEBOOK_HOME', regex: /RULEBOOK_HOME/ },
      { label: rulesConfigJson, regex: new RegExp(`['"]\\.rules['"],\\s*['"]config\\.json['"]|${rulesConfigJson.replace(/\./g, '\\.')}`) },
    ];
    const violations: string[] = [];
    for (const dir of codeDirs) {
      for (const filePath of walkRepoFiles(dir)) {
        const rel = path.relative(REPO_ROOT, filePath);
        const content = fs.readFileSync(filePath, 'utf8');
        // Forge 0.14.0 lists this baseline path in managed() without reading the config.
        // A changed helper must pass the full scan until reviewed again.
        const reviewedHelper = rel === path.join('scripts', 'check-lifecycle.mts')
          && createHash('sha256').update(content).digest('hex') === '90b67132692798b1a18e885f36c78a27dfbd3dbfb07818d83312705477e7f098';
        for (const pat of forbiddenPatterns) {
          if (reviewedHelper && pat.label === rulesConfigJson) continue;
          if (pat.regex.test(content)) {
            violations.push(`${rel}: matched forbidden pattern ${pat.label}`);
          }
        }
      }
    }
    assert.deepEqual(violations, [], `Rulebook coupling violations:\n${violations.join('\n')}`);
  });
});
