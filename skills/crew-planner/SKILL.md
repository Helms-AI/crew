---
name: crew-planner
description: "Plan features and refactors with the public rulebook-global-hub plugin-full pack, browser-native strict TypeScript, GoF and Enterprise Integration Patterns, Atomic Design, security hygiene, OKF 0.2 docs parity, and verification gates."
---

# Crew Planner (`crew-planner`)

Use `crew-planner` before writing code on any new feature, architectural change, multi-file refactor, or plugin/website addition.

## Workflow

1. Run `crew_brief(role: "planner", prompt, repo_dir)` to merge the target repository’s `.rules/`, subscribed hubs and `crew-core`. Crew defaults to `rulebook-global-hub`.
2. **Audit Existing Reality First:** Inspect actual manifests, `tsconfig.json`, `vendor.json`, `site/deploy.config.json`, existing modules, and tests before proposing new abstractions. Never duplicate existing utilities or UI primitives.
3. **Compose Required Upstream Inputs:**
   - If module/system boundaries, state, IPC, or routing patterns change, pair with `crew-architect` first.
   - If visual layout, tokens, stylesheets, or UI components change, pair with `crew-designer` (`crew_delegate_designer` -> Claude Opus) first.
4. **Produce a Phased ExecutionPlan Covering:**
   - **Scope & Boundaries:** Exact files to add or edit, keeping `lib/core/` 100% browser-native (`zero node:* imports`, `erasableSyntaxOnly`) and runtime adapters under `lib/runtime/`.
   - **Patterns:** Explicit GoF and EIP roles (Facade, Strategy, Fixed Registry, Chain of Responsibility, Composite, Memento, Observer; Envelope, Content-Based Router, Routing Slip, Recipient List, Aggregator, Message Translator, Dead Letter Channel) and Atomic Design layers (`atoms -> molecules -> organisms -> templates -> pages`).
   - **Code-to-Docs & Site Parity:** Exact `docs/` OKF 0.2 concepts, `docs/log.md` dated entry, `site/plugin.site.json` updates, and lockstep manifest versions needed in the same commit.
   - **Security & Hygiene Pre-Checks:** Zero secrets/tokens/personal paths, pinned SHA-256 checksums, explicit `vendor.json` runtime boundary (never `bin/`).
   - **Verification Matrix:** Concrete commands (`npm run typecheck`, `npm test`, `npm run site:test`, `npm run check:rules`, `npm run validate:deploy`, `claude plugin validate --strict .`).
5. **Gate Before Handoff:** Run `crew_audit_handoff(role: "planner", content, touched_paths)` to verify the plan carries zero secret/path leaks or parity omissions before handing off to `crew-coder`.
