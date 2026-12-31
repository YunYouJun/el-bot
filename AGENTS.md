# AGENTS.md

## Project overview

el-bot is a TypeScript bot framework targeting official platforms (Official QQ Bot API
via `qq-sdk` / `@el-bot/plugin-qq` and Official WeCom AI Bot / Webhook via
`@el-bot/plugin-wecom`), plus the local `el-bot agent` / `el-bot codex` CLI
(Codex / CodeBuddy / dsh / Antigravity `agy`), local headless `el-bot daemon`
(WeCom + SQLite + Paseo), `el-bot runner`, and the native SwiftUI 6 macOS console
(`apps/macos`, `ElBot.app`). The monorepo conventions follow YunYouJun/starter-monorepo.

## Commands

```bash
pnpm install
pnpm build
pnpm dev:lib
pnpm test
pnpm test:cli
pnpm lint
pnpm typecheck
pnpm typecheck:packages
pnpm docs:build
```

- `build` runs declared build scripts under `packages/*` and `apps/*`. `qq-sdk`, `@el-bot/codex` and
  `@el-bot/create-app` use tsdown. `el-bot` builds its framework, Nest adapter and CLI with tsdown;
  TypeScript source remains only for the legacy launcher and plugin loader.
- `dev:lib` watches only `qq-sdk` and `@el-bot/create-app`; it does not launch a bot.
- `typecheck` scans the full repository, including legacy plugins and examples.
  Keep this check visible; do not suppress existing errors to make CI pass.
- `typecheck:packages` runs the checks declared by independently built packages.
- `demo` and examples require the user's bot configuration; do not start them as tests.

## Conventions

- Use pnpm and `catalog:` for shared external versions in `pnpm-workspace.yaml`.
- Use `workspace:*` for internal dependencies and declare runtime dependencies
  in the package that imports them.
- New code uses ESM and strict TypeScript. New libraries use `src/`, a package
  tsconfig extending `tsconfig.base.json`, tsdown, and generated declarations.
- Put deployable applications in `apps/*`; retain existing demo/example paths
  until their runtime migration is complete.
- Preserve the full-repository lint and typecheck coverage.
- Use English for code/comments and Simplified Chinese for documentation.
- Use English Conventional Commits for commit subjects and squash PR titles.
- For open-source GitHub Release notes, keep generated change lists in English
  with optional Simplified Chinese installation guidance or community summaries
  for Chinese announcement channels (do not rewrite historical `CHANGELOG.md` entries).

## Repository boundary with YunLeFun/bot

- `YunYouJun/el-bot` owns the open-source, self-hosted QQ/WeCom bot framework (`el-bot` npm package), `qq-sdk`, platform plugins, `el-bot agent` / `el-bot codex` CLI, `@el-bot/persona`, the native local macOS console (`apps/macos`, `ElBot.app`, promoted from `apps/daemon-macos` after retiring the legacy DSH `Yun.app` shell), and the legacy/self-hosted DSH companion (`packages/dsh`, `packages/mobile`, `packages/yun-apple`).
- `YunLeFun/bot` owns the official `fun.yunle.bot` iOS and future multi-platform native clients, cloud-native automation & proactive assistant (`bot-api.yunle.fun`), YunLeFun account/budget billing, and YunLeFun ecosystem integrations (e.g., `YunLeFun/todo`).
- `apps/ios` has been retired from this repository after migrating to `YunLeFun/bot` (`apps/ios` + `packages/bot-apple`). Do not recreate `apps/ios` or duplicate `YunLeFun/bot` iOS, automation, or billing features here.
- Existing `packages/yunlefun`, `apps/dsh-cloud`, `packages/dsh`, `packages/mobile`, and `packages/yun-apple` remain solely for self-hosted DSH compatibility until retired.

## Documentation map

All docs live in a five-pillar layout under `docs/`; `scripts/build-ai-docs.mjs` exports `llms.txt`, `llms-full.txt`, and `/ai/*.md` during `pnpm docs:build` (excluding human-only `docs/guide/history.md`).

- Onboarding, CLI reference, FAQ, history: `docs/guide/` (`index.md`, `cli.md`, `faq.md`, `history.md`).
- Remote AI (`codex`/`codebuddy`/`dsh`/`agy`), instances, Desktop, `el-bot daemon`, `ElBot.app`, card renderer: `docs/agent/` (`setup.md`, `providers.md`, `instances.md`, `ai-setup.md`, `daemon.md`, `desktop.md`, `cards.md`).
- Framework config, official QQ/WeCom plugins, Grok Q&A, commands, core API: `docs/framework/` (`index.md`, `platforms.md`, `wecom.md`, `grok.md`, `plugins.md`, `commands.md`, `api.md`).
- Self-hosted Xiaoyun/DSH, personas, dispatch to Todo, release notify, mobile/companion API: `docs/dsh/` (`index.md`, `personas.md`, `dispatch.md`, `release-notify.md`, `companion.md`).
- Monorepo layout, CI/OIDC publishing, and AI doc rules: `docs/dev/` (`monorepo.md`, `ai-docs.md`).

## Codex integration direction

See `docs/agent/setup.md` for setup and protocol references.
`packages/el-bot` owns the unified `el-bot` / `el` binaries. The private `apps/qq-codex` module registers `el-bot codex` (init/check/start/paths) and connects official QQ C2C events to `packages/codex` using local
app-server stdio. Keep owner checks, persistent dedup, single-task admission,
project allowlists, explicit approvals and bounded passive replies intact.
Never start real bot connections as tests without configured credentials.
`pnpm qq:codex --check` checks local Codex login without executing a model turn.
Keep credentials and runtime state out of Git.

## Publishing

- Release only `el-bot` through `.github/workflows/release.yml` using npm OIDC.
- Build and smoke-test the exact tarball before the publish job; npm must not publish raw catalog/workspace manifests.
- Verify installed framework/Nest imports and CLI JSON output on the current Node.js LTS pinned in `.node-version` across Linux, Windows and macOS.
- The Git tag must equal `v<packages/el-bot/package.json version>` and that version must not already exist on npm.
- Prereleases use the `next` npm tag, stable releases use `latest`.
- `pnpm release` bumps, commits, tags and pushes; do not run it as a validation command.
- Local dry runs do not prove the npm Trusted Publisher grant. See `docs/dev/monorepo.md`.
