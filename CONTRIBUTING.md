# Contributing

Thanks for helping. This project builds software with coding agents, so changes here tend to touch security and state handling; small, well-tested pull requests are easiest to review.

## Setup

You need Node 22.12 or newer and [pnpm](https://pnpm.io) (the version is pinned in `package.json`, and Corepack picks it up).

```bash
pnpm install
pnpm build          # packages build before the CLI that uses them
pnpm lint
pnpm typecheck
pnpm test           # add test:coverage to enforce the coverage thresholds
```

To try the CLI from source: `pnpm build`, then `node apps/cli/dist/index.js --help`.

## Where things are

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). In short: pure logic in `packages/core`, the CLI commands in `apps/cli/src/commands`, provider code behind the `Provider` interface in `packages/providers`, and the generated app stacks in `packages/templates`.

## Before you open a pull request

- **Tests:** add or update tests for what you changed. Coverage thresholds in each package's `vitest.config.ts` are a ratchet: raise them when coverage grows, don't lower them to make a run pass.
- **Checks pass:** `pnpm lint`, `pnpm typecheck` and `pnpm test` are green. CI also runs the tests on Windows.
- **Decisions:** read [docs/DECISIONS.md](docs/DECISIONS.md) before changing behavior, and add a dated line when you decide something that someone could later wonder about.
- **Changelog:** for anything a user would notice, add a line under `## Unreleased` in [CHANGELOG.md](CHANGELOG.md). A release is blocked until its version has a section there.
- **README:** `apps/cli/README.md` is generated from the root README by `scripts/sync-readme.mjs`. Edit the root one and run `node scripts/sync-readme.mjs`.
- **Dependencies:** keep production dependencies few. CI fails on a known high or critical advisory in anything that ships.
- **Commits:** conventional style (`feat:`, `fix:`, `docs:`, `test:`, `chore:`), one logical change per commit.

## Security

Never open a public issue for a vulnerability. Follow [SECURITY.md](SECURITY.md). Changes that touch the agent sandbox, redaction, the keychain, git push or the generated apps' security headers get extra scrutiny and should come with a test that fails without the change.

## Conduct

Everyone taking part is expected to follow the [Code of Conduct](CODE_OF_CONDUCT.md).
