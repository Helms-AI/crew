---
type: Specification
title: Rulebook Hub Compilation
description: How Crew merges repository overrides, the public plugin-full pack and built-in engineering rules while supporting older hub names.
status: stable
tags: [rulebook, hubs, precedence, compilation, overrides]
generated:
  by: crew/0.2.5
  at: "2026-12-13T06:15:44Z"
stale_after: "2027-06-13T06:15:44Z"
---

# Rulebook Hub Compilation

Crew subscribes to the public `plugin-full` pack from [ryanhelms/rulebook-global-hub](https://github.com/ryanhelms/rulebook-global-hub) in `.rules/config.json` and `site/deploy.config.json`. The lockfile pins the upstream commit and file hashes. The marketplace package excludes the repository’s `.rules/` directory and generated instructions.

For a target workspace, `loadWorkspaceAndHubRules` asks the `rulebook-engine@0.1` provider for `status` and `effective-rules` via Harness SPI. It also reads rules under `.rules/hub/` and local Markdown rules in `.rules/`. `PolicyAggregator` combines the available rules into a `CompiledRolePolicy` for each role.

The router lists the workspace’s subscriptions once per known hub and ignores empty directories left after a sync. When no hubs are discovered, the router defaults to `rulebook-global-hub`. This fallback does not download rules or change the workspace.

Crew recognizes known hub names in SPI responses, including GitHub shorthand such as `github:ryanhelms/rulebook-global-hub` and rule paths under `hub/<name>/` or `.rules/hub/<name>/`. It identifies the source before comparing rules with the same relative path. When an older hub and the public hub both supply a rule, the public rule wins regardless of response order. Other GitHub owners and partial names retain their original labels.

## Precedence Hierarchy (Highest Wins)

1. **`repo-local` (weight `400`)** — Target repository `.rules/*.md`, including explicit `overrides: "hub/<hub>/<relPath>"` directives.
2. **`rulebook-global-hub` (weight `350`)** — Rules returned by the provider or materialized under `.rules/hub/rulebook-global-hub/`.
3. **Other sources** — Crew retains weights `300` for other named hubs and `200` for other global sources, including the older site and plugin hubs respectively. When both old and new sources supply the same path, the current hub takes precedence.
4. **`crew-core` (weight `100`)** — Plugin-native engineering rules (`strict-typescript-browser.md`, `architecture-gof-eip.md`, `atomic-design-ui.md`, `designer-opus-delegation.md`) plus minimal fail-open baseline (`fail-open-baseline.md`) when zero `rulebook-engine@0.1` providers are installed.

## Glob & Stack Activation

- `mode: always` rules activate unconditionally for matching roles.
- `mode: glob` rules activate when `touchedPaths` match a rule's glob patterns (evaluated by a pure browser-native `matchGlob` matcher) **or** when repository stack markers indicate the stack (`tsconfig.json`, `site/`, `vendor.json`, `docs/`, `@helms-ai/ui`).
- `mode: on-demand` rules activate when explicitly bound to the requested role.

## Related Documentation

- Review the core engine in [GoF & EIP Routing Architecture](gof-eip-routing.md).
- Inspect the 7 role policies in [Role Catalog](../roles/role-catalog.md).
