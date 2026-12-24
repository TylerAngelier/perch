# Perch

Use Rex for builds, tests, servers, logs and deployments on Tyler's Mac. Keep named panes in the same session and preserve focus. Normal tools are fine for quick checks.

Keep browsing and ordinary GitHub reviews independent of Codex and local checkouts. Only create a worktree on explicit agent use. Restrict live write tests to dedicated test PRs in a private repository you are authorized to use. Do not commit credentials, live transcripts, private review data, or local application state.

Use the pinned Node and npm versions. Run `npm run check` and `npm test` during development and `npm run ready` for the full isolated CI suite. Keep live tests and releases out of CI. For a [manual Mac release](docs/development.md#manual-releases), use `npm run release -- <commit-sha>`. Add `--publish` only when authorized to publish to GitHub.
