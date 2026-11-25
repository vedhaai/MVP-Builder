# Decisions

Short records. Format: date, decision, why.

- 2026-11-25: Approved by user: GitHub first through M9, Azure DevOps after; test-integrity guard also covers mvpb.json, CI files and test/lint config (mvpb.json read from baseline main); the user approves the design artifacts (not only the reviewer); package name `mvp-builder` for now.
- 2026-11-25: GitHub OAuth App created by user (device flow). Client ID `Ov23lissrmqiWMNBVCOt` (public identifier, no secret). CLI reads it from config/env `MVPB_GITHUB_CLIENT_ID`, with this as the dev default. Azure DevOps Entra app registration deferred until after M9.
- 2026-11-25: Spec wins over the product design PDF where they differ (GitHub OAuth App, local final testing, no `board sync`/`pr open` commands).
- 2026-11-25: M0: TypeScript pinned to 5.x because typescript-eslint does not yet support TS 7. No bundler: CLI built with tsc. pnpm 12, Node >=22. npm name `mvp-builder` is unclaimed (404 on registry).
