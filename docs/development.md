# Developing Perch

Perch runs locally on an Apple silicon Mac. In the standalone app, Electron owns privileged operations and the sandboxed React renderer uses a typed preload bridge. The [ChatGPT plugin](chatgpt.md) runs the review UI in a sandboxed panel and connects it to a local Node process over MCP.

## Setup

Use Node 26.15.1 LTS (`.node-version`) and its bundled npm 11.21.3 (`package.json`). With nvm, run `nvm install "$(cat .node-version)"` and `nvm use "$(cat .node-version)"` in the checkout. Install Xcode Command Line Tools, Git, GitHub CLI, OpenSSL and Gitleaks (CI uses 8.30.1). The isolated suite uses the CLI with temporary accounts. It needs neither a GitHub login nor Codex.

```sh
npm run check:tools
npm ci
npm run ready
```

Use `npm start` for a normal development window with your real GitHub login.

The build tools and the ChatGPT server use Node 26.15.1, which includes the [critical JSON parsing fix](https://nodejs.org/en/blog/vulnerability/december-2026-json-parse-vulnerability). The plugin build verifies the toolchain before recording the Node executable. Reinstall the plugin after switching runtimes. The standalone bundle targets the [Node 24 runtime embedded in Electron 45](https://releases.electronjs.org/release/v45.8.2). Keep shared code compatible with that runtime.

The locked packages supply prebuilt binaries for esbuild and fsevents. Perch disables their install scripts in `package.json`. Keep npm’s optional dependencies enabled.

## Checks

| Command | What it does |
| --- | --- |
| `npm run fix` | Applies safe Oxlint fixes and formats first-party code with Prettier. |
| `npm run check` | Checks the toolchain, formatting, strict TypeScript, type-aware Oxlint with zero warnings, Dependency Cruiser boundaries and Knip. |
| `npm test` | Runs Node tests in `src` and `tests`, including the real SQLite store, simulated GitHub responses, synthetic Codex sessions and release safeguards. |
| `npm run test:desktop` | Builds both surfaces, runs the ChatGPT scenarios, exercises the 755-file PR, range selection, incremental reviews, actionable inbox, navigation worker and Electron navigation, switches accounts on two loopback HTTPS hosts, and tests authenticated Git fetch, push and cleanup against a disposable repository. |
| `npm run test:chatgpt` | Exercises the packaged MCP server over stdio with two loopback GitHub fixtures and renders the panel inside a sandboxed iframe with a simulated ChatGPT host. No ChatGPT installation or real login is used. |
| `npm run chatgpt:build` | Creates a local marketplace under `dist/chatgpt/` with the bundled UI, server, grammar files, license and notices. |
| `npm run chatgpt:install` | Rebuilds, registers this checkout’s local marketplace and installs Perch for the current user. Run manually on the intended Mac. |
| `npm run check:secrets` | Scans the source snapshot with Gitleaks and redacts findings. In a checkout this includes non-ignored new files. It does not scan Git history. |
| `npm run ready` | Runs all checks, Node tests, the desktop suite and secret scanning. `npm run verify` is an alias. |
| `npm run release:check` | Packages the working tree in `dist/check`, verifies the ZIP and tests navigation and Enterprise account switching against the extracted executable. |

The optional [Drone configuration](../.drone.yml) runs the four parts of `npm run ready` in parallel pipelines on Linux amd64 for pushes, pull requests and custom builds. Before connecting a runner, restrict pull requests to collaborators and configure Drone to ignore forks for that repository. Both pipelines verify the pinned Node and npm versions before `npm ci`. When upgrading Node, update both image tags and digests along with `.node-version`, `engines.node`, `packageManager` and the lockfile. Keep these commands in sync with `ready`.

- **checks** runs `npm run check` and `npm run check:secrets` on Alpine. The runner lacks BMI2, which the pinned GNU build of Oxlint requires ([upstream issue](https://github.com/oxc-project/oxc/issues/30164)).
- **tests** runs `npm test` while provisioning Electron, then `npm run test:desktop -- --xvfb`. The desktop runner builds once and schedules all scenarios, including the local Enterprise fixtures, across three independent Xvfb displays. Each scenario gets a separate process and any failure fails CI. Local and release runs stay sequential. The Cypress base image supplies desktop libraries. The tests use Playwright.

Run `npm run ready` on a Mac for native macOS behavior, including the always-visible scrollbar preference. Live tests, packaging, tagging and publishing stay outside CI.

For shorter iterations, `npm run build` writes the development bundle to `build/`. `npm run test:large` and `npm run test:enterprise` each build before running their subset. `npm run package` packages the current working tree into `dist/Perch-darwin-arm64/Perch.app` and replaces the corresponding local ZIP and SHA-256 file.

## Manual releases

Use the release command on an Apple silicon Mac with a trusted local commit. It executes that commit's install, test and build scripts. Supply the full commit SHA or a unique 7–40 character hexadecimal prefix. The selected commit supplies the version, sources and lockfile. Uncommitted changes are excluded. No checkout switch, new worktree, version bump, push or app installation is needed to generate local artifacts.

```sh
npm run release -- <commit-sha>
```

The command extracts the commit into a temporary directory, installs locked dependencies, runs `ready` and runs `release:check`. It checks the ZIP checksum, Apple silicon executable, app identity and version, strict code signature, runtime files, the Perch license and third-party notices. It then launches the extracted app against two local HTTPS hosts. The app is **ad hoc signed** and has no Developer ID signature or notarization.

Each successful run prints a fresh `dist/releases/v<version>-<short-sha>-<suffix>/` directory containing the ZIP, its `.sha256` file and `release.json` with the full commit and both file digests. To check a downloaded pair, run `shasum -a 256 -c Perch-<version>-darwin-arm64.zip.sha256` alongside the ZIP.

### Publish a GitHub release

1. Choose a new stable version. For example, use `npm version patch --no-git-tag-version`, review and commit both package files, then push the intended commit to the public `TylerAngelier/perch` repository. Confirm the active account with `gh auth status --hostname github.com`.
2. When authorized to publish, run the complete process in one command.

```sh
npm run release -- <commit-sha> --publish
```

The command checks the repository, remote commit and unused version before and after building. It uploads the ZIP and checksum to a draft, verifies the target and GitHub asset digests, creates the tag at that SHA, publishes, and rechecks the release and tag. The manifest stays local. It refuses to overwrite a tag, draft or release. If publishing is interrupted, inspect GitHub and the retained local artifacts before retrying. A draft or tag may already exist.

## Test data

The isolated suite uses synthetic reviews and disposable local repositories. No live GitHub or Codex session is needed. Keep tests that write to real services in a separate, authorized private sandbox. Never publish real review data, credentials or screenshots that identify private projects.

## Code map

| Location | Responsibility |
| --- | --- |
| `src/main/main.ts`, `bootstrap/` | Window, lifecycle, host switching and service construction |
| `src/shared/contracts/`, `src/main/preload.ts`, `src/main/ipc/` | Shared Zod schemas, renderer bridge and typed request handlers |
| `src/main/domain/`, `src/main/application/` | Pure review and cleanup rules, per-PR writes, workspaces, queues and handoffs through narrow interfaces |
| `src/main/github/`, `git/`, `storage/` | REST and GraphQL, managed Git operations, and per-account SQLite persistence |
| `src/main/intelligence/`, `src/ui/navigation/` | Structural worker, optional language server, Quick Open, code history and read-only file viewer |
| `src/main/codex/` | Lazy App Server connection, protocol validation, approvals, tools and history |
| `src/main/chatgpt/`, `src/shared/contracts/chatgpt.ts` | Plugin entrypoints, account and chat routing, operations available to the panel and tools available to the model |
| `src/ui/chatgpt/`, `src/ui/surface.ts` | MCP Apps bridge, native chat drafts and links, mounted tools, read-only patch viewer and compact layouts |
| `plugins/`, `scripts/chatgpt.ts`, `scripts/install-chatgpt.ts` | Local marketplace sources, packaging and installation |
| `src/ui/shell/`, `inbox/`, `drafts/` | Navigation and commands, saved searches and selection, editing and review submission |
| `src/ui/diff/`, `codex/` | Pierre CodeView, hydration, range mapping and position, plus the conversation and worktree UI |
| `vendor/t3/` | [Pinned upstream source and license](../vendor/t3/README.md) |

Keep renderer imports free of privileged modules, including type-only imports. Add both sides of an IPC contract in shared code and wire the handler in main. Put pure decisions in the domain and external calls in adapters. [Dependency Cruiser](../.dependency-cruiser.cjs) enforces the allowed directions and rejects cycles. Keep vendored sources untouched.

## Code navigation

`src/main/domain/navigation.ts` defines the repository, index and intelligence interfaces. The bootstrap layer composes these providers for one active host and login. A lookup starts at a Git commit, repository path, one-based line and zero-based UTF-16 column. Pierre supplies the side and token through its native callbacks. Enable token transformation on both the worker pool and viewer. Only compound tokens need a range hit test. The mounted review stays inert behind the reader.

1. `GitHubRepository` resolves a Git commit to its root tree and looks up files by blob ID. Recursive truncation triggers smaller subtree walks in bounded pages. Blobs are verified against Git's object hash before caching. Regular reads use the raw Blobs API. Indexing batches up to 16 objects per GraphQL request. A low rate limit pauses uncached reads. Tree and text cache entries expire after seven days, with periodic trimming to 64 MiB.
2. `WorkerIndex` starts a Node worker on demand. `IndexStore` maps each revision to a temporary manifest over an account-specific SQLite index of immutable documents keyed by repository, grammar and blob ID. Changing a file reparses its new blob. A rename changes the path used to resolve imports. The index expires documents after seven days and limits new indexing at 256 MiB. The worker idles out after 90 seconds. Source size, parse depth, identifier counts and response size are bounded. Coverage counts supported source files and reports omitted, incomplete and capped data. Structural references remain approximate regardless of coverage.
3. `ExistingCheckout` verifies the recorded worktree, HEAD, index, cleanliness, canonical path, file type and content hash. It cannot create or update a checkout. The opt-in `SemanticNavigation` provider locates a system TypeScript 7 native executable under `/opt/homebrew` or `/usr/local`. It starts a disposable stdio LSP session over up to 384 verified JS/TS files or 8 MiB. Only source files and a generated configuration enter the temporary directory. Type acquisition is off. No tool discovery uses the reviewed repository. Only in-project results are accepted. No server is needed for normal navigation.

Perch prioritizes the originating directory when GitHub truncates a tree. Browsing pages cover up to 12 directories and the catalog holds at most 250,000 paths. An explicit continuation indexes up to 16 pages of four 16-file batches. Pausing or changing the search stops further pages. Structural indexing skips large inputs (over 192 KiB), common dependency trees and generated directories. Exclusions, ambiguous references and candidate limits are visible in the results. The JavaScript binding of the bundled WASM parser uses UTF-16 columns, tested with emoji, CJK text and non-ASCII identifiers.

The macOS semantic provider accepts a native TypeScript executable from a global installation under `/opt/homebrew` or `/usr/local`, including a standalone `bin/tsgo`. A fixed source list, `noResolve` and disabled type acquisition keep automatic discovery off. Its results cover only the isolated files. The provider rejects wrappers, ignores server requests to edit files or run commands and terminates a session after ten seconds.

Add a grammar to the allowlist and extension mapping, implement its declaration/import rules and extend `tests/symbols.test.ts`. Bump the index filename when changing the persisted schema, and the extraction revision in `indexStore.ts` when changing parse rules. Grammar package updates invalidate older documents automatically. After `npm run build`, run `node --import tsx tests/workerNavigation.ts` for cache and scale checks and `node --import tsx tests/navigation.ts` for a full Electron lookup against synthetic Enterprise data. `tests/semantic.test.ts` uses the pinned compiler in the development toolchain to exercise a real language server.

## Invariants

**One host per session.** The main process resolves the login using [gh auth token](https://cli.github.com/manual/gh_auth_token) for the selected host. The renderer receives account metadata. [Enterprise Server](https://docs.github.com/en/enterprise-server%403.19/graphql/guides/managing-enterprise-accounts) uses the web origin with `/api/v3` for REST and `/api/graphql` for GraphQL. [Enterprise Cloud with data residency](https://docs.github.com/en/enterprise-cloud%40latest/graphql/guides/managing-enterprise-accounts) uses `api.<subdomain>.ghe.com`. Switching waits for pending calls to settle and refuses active Codex turns. A new renderer, API client, data directory and Git cache separate accounts. The existing GitHub.com profile path remains unchanged.

**Opening a PR is independent of Codex.** Only Settings and the Codex panel request CLI discovery. Browsing and publishing require no agent connection or checkout. GitHub supplies patches and full file pairs on demand. The main process verifies the expected commit and base before returning a file list. The renderer hydrates visible patches and requests up to four file pairs at once. Full-content previews are bounded to 3 MiB for text and 7 MiB for a raster image per side. GitHub can cap a PR list at 3,000 files. Perch flags incomplete lists and falls back to available patches or a GitHub link.

**The actionable inbox uses the active account's store.** `InboxSync` owns a single poll, the next time-based wakeup and the notification ledger. It persists transitions before delivery and abandons late responses on host or scope changes. A verified GitHub write refreshes the queue even with periodic polling disabled. The renderer reads the local snapshot through IPC, including while offline. Native notifications and the Dock badge are restricted to the main process. Loopback and fixture tests suppress native delivery.

**Discovery is batched.** `WorkloadReader` uses independently paged search aliases for review requests, authored PRs, reviews and involvement. It coalesces node IDs before loading details in groups of 30. Thread pages use up to ten aliases per request. GitHub search is limited to 1,000 matches per query. Bounded review, opinion and comment histories report incomplete evidence. Only changed review pairs need REST summaries, with a maximum of six cold comparisons per pass. Check runs, unresolved requests and branch protections are evaluated against the current head. A missing rollup can count as no checks only when the exact commit is present and protection rules confirm none are required.

**Polling respects foreground work.** Normal sync intervals are one minute for active checks, two minutes for active queues and five minutes for quiet queues. Network errors back off up to 15 minutes. Low remaining quota and retry headers pause background reads. Wake, network recovery and explicit refresh resume synchronization. See `tests/triage.test.ts`, `tests/workload.test.ts`, `tests/inboxSync.test.ts`, `tests/inbox.ts` and the two-host Enterprise fixture.

**Incremental comparisons use two fixed revisions.** The activity query orders the viewer's submitted reviews by submission time and associates inline feedback by review ID. A comparison uses GitHub patches only when the reviewed commit is the merge base and fewer than 300 files were returned. Otherwise Perch compares tree entries by path, mode and object ID, fetching raw blobs as needed. A truncated recursive tree triggers a walk of differing subtrees, bounded to 120 tree requests. Missing commits or incomplete walks leave the full PR accessible. The banner never starts a tree walk.

**The full PR owns publishable anchors.** Only current-side coordinates can carry over from a review comparison. The renderer checks them against the full PR patch before enabling comments, and the publisher independently revalidates them. Comparison notes retain both revisions. The Codex `perch_context` section `sinceReview` requires a submitted review ID belonging to the viewer on that PR. Adding a path returns the incremental patch or snapshot pair. The tool checks the workspace head against GitHub on every call.

**Immediate feedback for review edits.** The renderer applies pending changes over the latest query result for viewed files, comment edits and deletions, and discussion resolution. Acknowledgement updates the base data. A failure removes the affected edit and requests fresh data. Confirmed discussion edits refresh activity, PR details and inbox data. Publishing a new comment, submitting a review or merging still requires a remote receipt.

The main process serializes discussion edits per PR. Viewed state uses a separate per-account, PR and head queue. The last value for each path wins. A batch starts after two quiet seconds or eight seconds from the first change, checks the PR head once and sends up to 20 paths per GraphQL mutation. Full file list reads flush the matching revision. Switching accounts and normal quit flush pending marks. The queue is in memory and shutdown waits up to 4.5 seconds.

**Publishing uses the reviewed revision.** A draft stores the PR head, path, original or new side and line range. Publishing revalidates the head, GitHub patch and selected drafts. A previous-head draft requires explicit reattachment. Private notes cannot be submitted. Writes are serialized per PR and never automatically replayed. Only a validated GitHub acknowledgement clears matching submitted drafts. New edits and unconfirmed submissions stay local. If GitHub may have accepted an operation before a connection failed, verify the remote state before retrying.

**A PR owns the checkout and draft review.** Perch maintains a shallow bare repository per account and repository. It fetches the PR ref, verifies its object ID and creates a detached worktree for the PR. Git hooks and recursive submodule checkout are disabled in managed Git operations. It never switches the branch in a user's existing clone. A new conversation shares the same on-disk changes. Cleanup uses normal Git worktree removal only when identity, activity, index and working tree checks allow it. The shared repository cache remains available after cleanup.

**Codex owns thread history.** Perch uses `thread/start` and `thread/resume` against the installed Codex App Server. The thread's working directory is the managed checkout, with `workspace-write` and `on-request` approvals. A local snapshot supports redisplay without launching a new thread. Timeline events include streamed messages, tool status, progress, approval requests, command output and file edits. Perch supplies `perch_context`, `perch_draft` and `perch_post`. Review decisions remain in the user interface. On a writer conflict Perch reads the saved turns and offers to retry or, with confirmation, call `thread/fork` through a verified completed turn. It never edits Codex's state files or terminates another client. See the [App Server protocol](https://learn.chatgpt.com/docs/app-server).

**One project groups reviews.** On explicit review use, Perch searches `project/list` for `perch-reviews` and uses an idempotent `project/create` with no roots if missing. New threads receive the project ID at start. Resume and fork inherit membership, so Perch uses `thread/metadata/update` on the returned thread if needed. Project RPC failures never trigger a second start or fork. These methods are experimental. Check the desktop project's chat list separately when testing visibility because the client can report different membership from the App Server.

**Treat PR content as untrusted.** The renderer is sandboxed and isolated. Credentials are obtained from the GitHub CLI by the main process. Web content cannot navigate the main window or request a shell via arbitrary IPC. Review commands and permission prompts before granting access, especially if the PR changes scripts or test dependencies. Codex CLI and ChatGPT handoffs use the other client's tools and permissions. The handoff flag prevents Perch from cleaning up the checkout until control comes back.

Keep credentials, private diff content, raw transcripts, production data directories, screenshots from live reviews and packaged binaries out of Git.
