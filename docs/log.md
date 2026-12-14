# Documentation Log

## 2026-12-14

- Version 0.2.6 uses the `helms-ai` marketplace name in install commands. The catalog was renamed from `ryanhelms`.

- Adopted `OperationSpec v1` (`operations.spec.json`), unified zero-dependency in-process `MCP / CLI -> API` operation dispatch (`lib/runtime/operations.mts`) with `x-mcp-read-only` / `CREW_READ_ONLY=true` support, and added the 5-layer conformance test suite (`test/mcp-kit-conformance.test.mts`) covering strict TypeScript, coverage, black-box stdio TCK (`Content-Length` + NDJSON + CLI ↔ MCP parity), golden tool schema parity, and real `.mcp.json` launcher smoke testing.

## 2026-12-13

- Updated GitHub links and setup examples for the repositories now owned by Helms-AI. The installed marketplace alias remains `ryanhelms`.

- Added [Plugin Forge checks](getting-started/overview.md#repository-checks) for staged changes and pull requests.
- Version 0.2.5 preserves [Rulebook precedence](architecture/rulebook-compilation.md) when SPI providers identify hubs by GitHub shorthand or rule paths. The public default stays the same.
- Version 0.2.4 switches [Rulebook compilation](architecture/rulebook-compilation.md) and the workbench to `rulebook-global-hub`. The project and site use the public `plugin-full` pack, with refreshed lockfile and projections. Older hub inputs and repository overrides remain supported.

## 2026-12-12

- Version 0.2.3 updates the [security auditor](roles/role-catalog.md) to check GitHub Actions access, deployment boundaries and native package reads.
- Scoped [Dependabot registry access](getting-started/overview.md) to npm directories configured for GitHub Packages.
- Updated [site dependency sync](getting-started/overview.md) and its workflow generator to request a repository-scoped token from Helms AI Site Sync.
- Version 0.2.2 updates [package setup](getting-started/overview.md) to use the `@helms-ai` scope on GitHub Packages. Other dependencies continue to install from npm.
- [Version 0.2.1](getting-started/overview.md) — Updated the plugin and website repository links to Helms-AI/crew after the transfer.
- Updated the [website configuration](getting-started/overview.md) to point to `Helms-AI/crew` after the GitHub transfer.
- Updated the [Crew Overview](getting-started/overview.md) to cover the shared Helms design, locally served fonts and licenses, and optional guide pages. The interactive workbench remains the default.
- Documented the dependency sync dry run, how lookup failures prevent manifest writes, and the verification and GitHub App token requirements for direct updates.
- Aligned the local dependency preview with the workflow. Both check only `site/`. Regenerating the workflow preserves that scope and `direct` mode.

## 2026-12-11

- Released Crew `v0.2.0` with Harness SPI v0.2 decoupling (`capabilities.json`, `lib/core/spi-contracts.mts`, `lib/runtime/spi-port.mts`, `lib/runtime/spi-provider.mts`, `scripts/spi-provider.mts`):
  - Replaced direct private rulebook config reads and hardcoded hub rule snapshots with a zero-dep `rulebook-engine@0.1` consumer (`fail-open` minimal fallback).
  - Replaced duplicate Claude binary/home probing and direct CLI spawning in `opus-bridge.mts` with `harness-discovery@1` and `agent-invocation@0.1` SPI consumers (with clean CLI fallback).
  - Routed secret scanning and redaction through `dlp-sanitizer@0.1` (`fail-closed` on external stage errors, built-in regex fallback when zero providers exist).
  - Registered `crew` as a `context-provider@1` provider (`collect`, `spi.ping`) passing the `6/6` TCK and updated OKF 0.2 concept docs and `site/plugin.site.json`.
- Initialized Crew (`v0.1.0`) canonical OKF 0.2 documentation bundle, GoF/EIP browser-native strict TypeScript routing architecture, rulebook-hub compiler, prompt hooks (`UserPromptSubmit` for Claude Code and `PreInvocation` for Antigravity), 8 role skills, 6 `crew_*` MCP tools, and Atomic Design Cloudflare site.
