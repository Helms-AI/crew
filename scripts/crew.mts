#!/usr/bin/env node
// Unified zero-dependency CLI & MCP entrypoint for Crew (Node >= 22.18 native type stripping).
// Dispatches all 6 core operations through the shared in-process CrewOperationRegistry (`MCP / CLI -> API`).

import { CrewFacade } from '../lib/core/facade.mts';
import { ROLE_IDS } from '../lib/core/types.mts';
import {
  handleAntigravityPreInvocationHook,
  handleClaudeUserPromptHook,
  MAX_HOOK_INPUT_BYTES,
} from '../lib/runtime/hook-runner.mts';
import { startMcpServer } from '../lib/runtime/mcp-server.mts';
import { CrewOperationRegistry } from '../lib/runtime/operations.mts';
import { registerCrewContextProvider, unregisterCrewContextProvider } from '../lib/runtime/spi-provider.mts';

interface ParsedFlags {
  readonly positional: readonly string[];
  readonly flags: Readonly<Record<string, string | boolean>>;
}

function parseFlags(argv: readonly string[]): ParsedFlags {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i] ?? '';
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        flags[key] = next;
        i += 1;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(token);
    }
  }
  return { positional, flags };
}

function readFlagString(flags: Readonly<Record<string, string | boolean>>, key: string): string | undefined {
  const val = flags[key];
  return typeof val === 'string' ? val : undefined;
}

function splitCsv(raw: string | undefined): readonly string[] | undefined {
  if (!raw) return undefined;
  return raw
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

async function readStdinBounded(maxBytes: number): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of process.stdin) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) return '';
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function printHelp(): void {
  console.log(`crew — context-driven multi-harness Role Skills engine

Usage:
  crew mcp
  crew status [--repo <dir>]
  crew route "<prompt>" [--repo <dir>] [--harness claude|antigravity|codex|cli] [--paths a,b] [--roles r1,r2]
  crew compile <role> [--repo <dir>] [--paths a,b]
  crew brief <role> "<prompt>" [--repo <dir>] [--paths a,b] [--correlation-id <id>]
  crew design "<prompt>" [--repo <dir>] [--mode helms-console|bespoke-hallmark|redesign|audit] [--permission plan|acceptEdits] [--effort high|xhigh] [--budget 2.00]
  crew audit <role> --content "<text>" [--repo <dir>] [--paths a,b]
  crew hook <claude-user-prompt|antigravity-pre-invocation>
  crew spi <register|unregister>

Roles: ${ROLE_IDS.join(', ')}`);
}

function buildCliOperationArgs(
  command: string,
  parsed: ParsedFlags,
  repoDir: string,
): Readonly<Record<string, unknown>> {
  const touchedPaths = splitCsv(readFlagString(parsed.flags, 'paths'));

  switch (command) {
    case 'status':
      return { repo_dir: repoDir };

    case 'route': {
      const prompt = parsed.positional.join(' ').trim();
      if (!prompt) throw new Error('Usage: crew route "<prompt>"');
      return {
        prompt,
        repo_dir: repoDir,
        harness: readFlagString(parsed.flags, 'harness'),
        touched_paths: touchedPaths,
        force_roles: splitCsv(readFlagString(parsed.flags, 'roles')),
      };
    }

    case 'compile':
      return {
        role: parsed.positional[0],
        repo_dir: repoDir,
        touched_paths: touchedPaths,
      };

    case 'brief': {
      const role = parsed.positional[0];
      const prompt = parsed.positional.slice(1).join(' ').trim();
      if (!role || !prompt) throw new Error('Usage: crew brief <role> "<prompt>"');
      return {
        role,
        prompt,
        repo_dir: repoDir,
        correlation_id: readFlagString(parsed.flags, 'correlation-id'),
        touched_paths: touchedPaths,
      };
    }

    case 'design': {
      const prompt = parsed.positional.join(' ').trim();
      if (!prompt) throw new Error('Usage: crew design "<prompt>"');
      const budgetRaw = readFlagString(parsed.flags, 'budget');
      return {
        prompt,
        repo_dir: repoDir,
        mode: readFlagString(parsed.flags, 'mode'),
        permission_mode: readFlagString(parsed.flags, 'permission'),
        effort: readFlagString(parsed.flags, 'effort'),
        max_budget_usd: budgetRaw ? Number.parseFloat(budgetRaw) : undefined,
        run_sloplint: Boolean(parsed.flags['sloplint']),
        target_paths: touchedPaths,
      };
    }

    case 'audit':
      return {
        role: parsed.positional[0],
        content: readFlagString(parsed.flags, 'content') ?? '',
        repo_dir: repoDir,
        touched_paths: touchedPaths,
      };

    default:
      throw new Error(`Unknown command: ${command}`);
  }
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  if (!command || command === '--help' || command === '-h') {
    printHelp();
    return;
  }

  if (command === 'mcp') {
    startMcpServer();
    return;
  }

  if (command === 'spi') {
    const sub = rest[0];
    if (sub === 'register') {
      console.log(JSON.stringify(registerCrewContextProvider(), null, 2));
      return;
    }
    if (sub === 'unregister') {
      console.log(JSON.stringify(unregisterCrewContextProvider(), null, 2));
      return;
    }
    throw new Error('Usage: crew spi <register|unregister>');
  }

  if (command === 'hook') {
    const hookKind = rest[0];
    const stdinText = await readStdinBounded(MAX_HOOK_INPUT_BYTES);
    if (hookKind === 'claude-user-prompt') {
      process.stdout.write(`${JSON.stringify(handleClaudeUserPromptHook(stdinText))}\n`);
      return;
    }
    if (hookKind === 'antigravity-pre-invocation') {
      process.stdout.write(`${JSON.stringify(handleAntigravityPreInvocationHook(stdinText))}\n`);
      return;
    }
    process.stdout.write('{}\n');
    return;
  }

  const parsed = parseFlags(rest);
  const repoDir = readFlagString(parsed.flags, 'repo') ?? process.cwd();
  const registry = new CrewOperationRegistry(new CrewFacade());
  const args = buildCliOperationArgs(command, parsed, repoDir);
  const result = await registry.invokeByCliPath([command], args, {
    cwd: repoDir,
    env: process.env,
  });

  console.log(JSON.stringify(result, null, 2));
  if (
    (command === 'design' || command === 'audit') &&
    typeof result === 'object' &&
    result !== null &&
    'ok' in result &&
    result.ok === false
  ) {
    process.exitCode = 1;
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
