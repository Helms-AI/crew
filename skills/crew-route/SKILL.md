---
name: crew-route
description: "Context-driven master router for Crew Role Skills. Inspects workspace signals, touched files, and task intent to compose an ordered or parallel RoleRoutingSlip (architect, designer, planner, coder, reviewer, security-auditor, docs-steward) using workspace policies and the public rulebook-global-hub default."
---

# Crew Context Router (`crew-route`)

Use `crew-route` whenever starting a non-trivial task, switching phases, or unsure which Crew roles and centralized rulebook hub policies apply.

## Execution Contract

1. **Probe & Route:** Call `crew_route` with the user prompt, target `repo_dir`, active harness (`antigravity`, `claude`, or `codex`), and any explicitly touched paths.
2. **Inspect the Routing Slip:** Review the returned `routingSlip.steps` and `executionPlan` Composite tree:
   - **Stage 1 (Discovery & Design — parallel when both trigger):** `architect` (`crew-architect`) and `designer` (`crew-designer`, **always delegated to Claude Opus** via `crew_delegate_designer`).
   - **Stage 2 (Planning):** `planner` (`crew-planner`) consolidates architectural boundaries, design outputs, and rulebook hub policies into a phased `ExecutionPlan`.
   - **Stage 3 (Implementation):** `coder` (`crew-coder`) executes the approved plan and repo patterns cleanly.
   - **Stage 4 (Verification Gates — parallel):** `reviewer` (`crew-reviewer`), `security-auditor` (`crew-security-auditor`), and `docs-steward` (`crew-docs-steward`).
3. Call `crew_brief` or `crew_compile_rules` for each active stage. Repository overrides take precedence over subscribed hubs, followed by `crew-core`. Crew uses the `plugin-full` pack from `rulebook-global-hub` in this repository.
4. **Audit Handoffs:** Before advancing from one stage to the next on high-risk or public-surface changes, run `crew_audit_handoff` to verify zero secret/path leaks, strict browser-native TS core purity, design floor compliance, and OKF 0.2 docs parity.

## Harness Notes

- **Claude Code & Antigravity:** Lightweight prompt hooks (`hooks/hooks.json` `UserPromptSubmit` and root `hooks.json` `PreInvocation`) automatically inject a compact routing slip at turn start. Follow the injected slip or re-run `crew_route` when scope shifts.
- **OpenAI Codex:** Invoke `crew_route` directly at task start for identical routing and rule compilation.
