# Changelog

User-visible changes to `@vedhaai/mvp-builder`. Decisions and their reasons are in [docs/DECISIONS.md](docs/DECISIONS.md).

## Unreleased
- Continue support: `mvpb init --agent continue` writes `/mvpb-*` prompts and rules under `.continue/`; with `--ollama` it also writes a local Ollama model block, so the VS Code Continue extension (Agent mode) can drive a build.
- Local models: `mvpb init --ollama [model]` and `mvpb run --ollama [model]` use a model from your Ollama server with Claude Code or Codex, no API key needed.
- Generated projects no longer fail on every branch: the coder is told that deploy workflows are manual (or main-only and self-skipping) and that a "docker" CI job needs a verified Dockerfile; the integrity guard flags any workflow that uses cloud credentials or secrets on push/PR.
- CI now also runs on pushes to `master`.
- A release workflow publishes to npm with provenance when a `v*` tag is pushed.
- Agent environment: one shared blocklist that also drops registry, cloud and git-auth credentials.
- Internal: setup, checks, board, preview, test, ci and review commands moved out of program.ts.
- Test that the role prompt names every file the production-readiness gate requires.

## 0.7.1
- Do not wait for a CI check on a new project's design PR.
- Production standards, production profile questions and the readiness gate.
