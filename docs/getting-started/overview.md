---
type: Overview
title: Crew Overview
description: Context-driven multi-harness Role Skills engine for Google Antigravity, Claude Code, and OpenAI Codex backed by GoF/EIP routing, centralized rulebook hubs, and Claude Opus design delegation.
status: stable
tags: [overview, roles, multi-harness, gof, eip, rulebook]
generated:
  by: crew/0.2.0
  at: "2026-12-13T21:15:05Z"
stale_after: "2027-06-13T21:15:05Z"
---

# Crew Overview

**Crew** is a standalone, zero-dependency multi-harness plugin for **Google Antigravity**, **Claude Code**, and **OpenAI Codex** that dynamically selects, composes, and briefs engineering **Role Skills** from live workspace and prompt context.

## Core Capabilities

- **Dynamic Context Routing:** Inspects prompt intent, touched file globs, repository stack markers (`@helms-ai/ui`, `@helms-ai/tokens`, `DESIGN.md`, `tsconfig.json`, `vendor.json`, `docs/`), and rulebook subscriptions to assemble a sequential/parallel `RoleRoutingSlip`.
- **Centralized Rulebook Compilation:** Queries `rulebook-engine@0.1` via Harness SPI (`fail-open` minimal fallback when zero providers exist) and merges repository-local `.rules/` overrides and plugin-native browser-strict TypeScript + GoF/EIP + Atomic Design rules with deterministic precedence.
- **Guarded Claude Opus `designer` Delegation:** Discovers Claude readiness via `harness-discovery@1`, scrubs egress/ingress payloads through `dlp-sanitizer@0.1` (`fail-closed` on external stage error), and invokes `agent-invocation@0.1` (falling back cleanly to `claude -p --model opus` when zero providers exist) so Antigravity, Codex, and non-Opus Claude sessions share uniform access to Mobbin MCP, `frontend-design`, Hallmark v2.0.0, and `@helms-ai/tokens` + `@helms-ai/ui`.
- **Session Context Provider (`context-provider@1`):** Exposes token-budgeted, secret-scrubbed workspace and role-routing context via `scripts/spi-provider.mts` (`collect`, `spi.ping`).
- **Automatic Prompt Hooks:** Ships lightweight fail-open hooks for Claude Code (`hooks/hooks.json` `UserPromptSubmit`) and Google Antigravity (root `hooks.json` `PreInvocation`, debounced on `invocationNum === 0`) to inject active routing slips automatically at turn start.
- **Browser-Native Strict TypeScript Core:** `lib/core/*.mts` uses `erasableSyntaxOnly` strict TypeScript with zero `node:*` imports, powering both the Node `>=22.18` MCP/CLI runtime and the interactive Atomic Design workbench on `crew.helms.ai`.

## Crew website and workbench

Use [Helms-AI/crew](https://github.com/Helms-AI/crew) as the repository in both `site/plugin.site.json` and `site/deploy.config.json`. The shared packages use the `@helms-ai` scope.

The [Crew homepage](https://crew.helms.ai/) includes the interactive routing workbench. Choose a preset or edit the task prompt, then select a role to inspect its compiled policy. Passing a guide extension to `App` enables custom pages alongside the docs. The workbench remains the default.

The site uses `@helms-ai/tokens` and `@helms-ai/ui` for shared Helms styles and components, and `@helms-ai/docs` for the [documentation browser](https://crew.helms.ai/docs). It serves Space Grotesk, Geist and Geist Mono locally with their SIL Open Font Licenses. The workbench uses the same theme, keyboard focus and reduced-motion settings as the rest of the site.

### Preview dependency updates

From the repository root, use GitHub Packages read access to check for newer `@helms-ai/*` packages.

```sh
npm --prefix site run sync:deps -- --dry-run
```

In `site/deploy.config.json`, `orgDeps.dirs` limits the preview to `site/package.json`. The dry run leaves the manifest and lockfile unchanged. When applying updates, the synchronizer resolves every eligible package before writing the manifest. If a lookup fails or returns an invalid version, check GitHub Packages read access and retry.

Helms AI Site Sync uses the `HELMS_SITE_APP_PRIVATE_KEY` Actions secret to request a token for this repository only. When adding a site, grant the repository access to both the app installation and the organization secret.

Dependabot checks the root package on npmjs.org and uses GitHub Packages for `/site` only.

The `sync-ryanhelms-deps` workflow checks `site/` on package notifications, daily at 07:00 UTC and on manual runs. Regenerating the workflow preserves `orgDeps.dirs` and `orgDeps.commitMode` from `site/deploy.config.json`.

With `orgDeps.commitMode` set to `direct`, the workflow pushes updates to `main` only if installation, type checking, tests and the build all pass and GitHub issues an App token. If verification fails or the token is unavailable, the workflow opens or updates a pull request for review.

## Repository checks

With Crew’s Git hooks installed, the pre-commit hook runs `scripts/check-lifecycle.mts` before the existing documentation checks. It checks staged version changes for consistency and validates the four Plugin Forge metadata files in `.forge/` when they change.

The read-only Plugin Forge workflow checks pull requests, runs every Monday and supports manual runs. Review any reported drift against the recorded baseline before updating it. Crew’s existing workflows still handle deployment and marketplace publishing.

## Related Documentation

- Install Crew across all three harnesses in [Installation](installation.md).
- Study the GoF and EIP routing design in [GoF & EIP Routing Architecture](../architecture/gof-eip-routing.md).
- Explore all seven roles in [Role Catalog](../roles/role-catalog.md) and [Claude Opus Designer Delegation](../roles/designer-opus-delegation.md).
