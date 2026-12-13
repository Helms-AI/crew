---
type: Guide
title: Installation & Quickstart
description: Install Crew in Claude Code, OpenAI Codex, and Google Antigravity, run CLI/MCP diagnostics, and verify prompt hook readiness.
status: stable
tags: [installation, quickstart, claude-code, codex, antigravity]
generated:
  by: crew/0.1.0
  at: "2026-12-13T22:08:00Z"
stale_after: "2027-06-13T22:08:00Z"
---

# Installation & Quickstart

Crew ships lockstep manifests for Claude Code (`.claude-plugin/plugin.json`), OpenAI Codex (`.codex-plugin/plugin.json`), and Google Antigravity (`.antigravity-plugin/plugin.json`), with zero external npm runtime dependencies (`node >= 22.18`).

## Claude Code

```bash
/plugin install crew --marketplace Helms-AI/marketplace
```

Or via the CLI:

```bash
claude plugin marketplace add Helms-AI/marketplace
claude plugin install crew@ryanhelms
```

Restart Claude Code after installation so the `crew` stdio MCP server (`.mcp.json`) and `UserPromptSubmit` hook (`hooks/hooks.json`) register cleanly.

## OpenAI Codex

```bash
codex plugin marketplace add https://github.com/Helms-AI/marketplace
```

Then enable `crew@ryanhelms` in `/plugins`. Codex uses Crew's inline root-resolving `.mcp.json` launcher and native `skills/` directory with zero local hook trust prompts.

## Google Antigravity

Copy `plugins/crew` from `Helms-AI/marketplace` into `~/.gemini/config/plugins/crew` (or register the repo path in `~/.gemini/config/plugins.json`). Native `.antigravity-plugin/plugin.json`, `mcp_config.json`, and root `hooks.json` (`PreInvocation`) are included.

## Verify Your Setup

```bash
node scripts/crew.mts status --repo .
node scripts/crew.mts route "Design a new Atomic Design dashboard widget and add strict TS tests" --repo .
```

## Related Documentation

- Read the [Crew Overview](overview.md).
- Inspect all 6 MCP tools and prompt hook contracts in [Hooks, CLI & MCP Reference](../architecture/hooks-and-mcp.md).
