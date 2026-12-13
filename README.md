# Crew

Crew routes tasks to role skills in **Google Antigravity**, **Claude Code**, and **OpenAI Codex**. It combines browser-native strict TypeScript, automatic prompt hooks and guarded Claude Opus `designer` delegation. Crew uses the public `plugin-full` pack from [ryanhelms/rulebook-global-hub](https://github.com/ryanhelms/rulebook-global-hub) and honors each workspace’s own rules.

**Documentation:** [crew.helms.ai/docs](https://crew.helms.ai/docs) · [Knowledge Graph](https://crew.helms.ai/docs/graph) · [`/llms.txt`](https://crew.helms.ai/llms.txt)

## Install

### Claude Code

```bash
/plugin install crew --marketplace ryanhelms/marketplace
```

### OpenAI Codex

```bash
codex plugin marketplace add https://github.com/ryanhelms/marketplace
# Then enable crew@ryanhelms via /plugins
```

### Google Antigravity

```bash
cp -R plugins/crew ~/.gemini/config/plugins/crew
```

## Quick Commands

```bash
node scripts/crew.mts status --repo .
node scripts/crew.mts route "Plan and implement a new strict TypeScript module with OKF docs" --repo .
node scripts/crew.mts compile architect --repo .
npm run typecheck && npm test && npm run site:test
```
