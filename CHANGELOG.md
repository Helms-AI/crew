# Changelog

## 0.2.6 (2026-12-14)

- Install commands use the `helms-ai` marketplace name. The marketplace catalog was renamed from `ryanhelms`.

## 0.2.5 (2026-12-13)

- Resolve GitHub shorthand and Rulebook paths before deduplicating SPI rules. The public hub takes precedence over older hubs regardless of provider response order.

## 0.2.4 (2026-12-13)

- Use the public `plugin-full` pack from `ryanhelms/rulebook-global-hub`. Update routing, policy compilation and the workbench while preserving repository overrides and support for older hub names.

## 0.2.3 (2026-12-12)

- Correct the security auditor's deployment guidance for GitHub Actions secrets, repository overrides and native package access.

## 0.2.2 (2026-12-12)

- Recognize the Helms AI design packages in workspace prompts while keeping existing personal-scope installations working.

## 0.2.1 (2026-12-12)

- Updated the plugin and website repository links to Helms-AI/crew after the transfer.

## 0.2.0 (2026-12-11)

- Adopted Harness SPI v0.2 (`capabilities.json` + zero-dependency `lib/runtime/spi-port.mts` & `lib/core/spi-contracts.mts`).
- Decoupled rulebook governance (`lib/runtime/hub-loader.mts`, `lib/runtime/repo-probe.mts`, `lib/core/rules-catalog.mts`) via `rulebook-engine@0.1` (`status` + `effective-rules`), removing all direct reads of private rulebook config files and stale hardcoded hub snapshots while keeping a minimal fail-open fallback when zero providers exist.
- Decoupled Claude detection and Opus designer invocation (`lib/runtime/opus-bridge.mts`) via `harness-discovery@1` and `agent-invocation@0.1` with clean CLI fallbacks when zero providers exist.
- Routed secret scanning and redaction (`lib/core/pipeline.mts`, `lib/runtime/opus-bridge.mts`, `lib/runtime/mcp-server.mts`) through the fail-closed `dlp-sanitizer@0.1` pipeline (`scan-payload` / `redact-payload`) with built-in regex fallback when zero providers exist.
- Registered Crew as a `context-provider@1` SPI provider (`scripts/spi-provider.mts`, `lib/runtime/spi-provider.mts`) implementing token-budgeted `collect` and `spi.ping` (passing `context-provider@1` TCK `6/6`), plus `crew spi register|unregister` CLI subcommands.

## 0.1.0 (2026-12-11)

- Initial release of `crew` multi-harness Role Skills plugin for Google Antigravity, Claude Code, and OpenAI Codex.
- Browser-native strict TypeScript (`erasableSyntaxOnly`) core (`lib/core/*.mts`) implementing GoF Facade, Strategy, Fixed Factory Registry, Chain of Responsibility, Composite, Memento, and Observer alongside EIP Envelope Wrapper, Content-Based Router, Routing Slip, Recipient List, Aggregator, Message Translator, Wire Tap, and Dead Letter Channel.
- 8 multi-harness skills (`crew-route`, `crew-planner`, `crew-coder`, `crew-architect`, `crew-designer`, `crew-reviewer`, `crew-security-auditor`, `crew-docs-steward`) and 6 zero-dependency stdio MCP tools (`crew_route`, `crew_compile_rules`, `crew_brief`, `crew_delegate_designer`, `crew_audit_handoff`, `crew_status`).
- Fail-open prompt hooks for Claude Code (`hooks/hooks.json` `UserPromptSubmit`) and Google Antigravity (root `hooks.json` `PreInvocation`, gated on `invocationNum === 0` with per-conversation dedupe).
- Guarded Claude Opus `designer` subprocess bridge (`lib/runtime/opus-bridge.mts`) with fail-closed `--model opus`, `--json-schema`, `--permission-mode plan` default, `CREW_OPUS_DELEGATE=1` recursion sentinel, secret scrubbing, and Helms System vs. Hallmark v2.0.0 conflict resolution.
- Canonical OKF 0.2 documentation bundle (`docs/`) and Cloudflare static site (`site/`) with an interactive Atomic Design Role Routing Workbench.
