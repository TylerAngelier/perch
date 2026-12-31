<img src="assets/Perch.svg" alt="" width="68" />

# Perch

A macOS app for reviewing GitHub pull requests. Open a PR, read the diff, discuss changes and submit a review without cloning the repo. Start Codex when you want another pair of eyes, or ask it to try a fix in an isolated checkout.

[Download for Apple silicon](https://github.com/TylerAngelier/perch/releases/latest) · [Build on your Mac](docs/development.md#setup) · [Install in ChatGPT](docs/chatgpt.md) · [Privacy](PRIVACY.md) · [Security](SECURITY.md) · [Report a bug or suggest a feature](CONTRIBUTING.md)

![Peek at the retry policy from a call site in a sample pull request](docs/peek.png)

## Get started

To review inside ChatGPT, [install the plugin from source](docs/chatgpt.md#install-from-source). For the standalone Mac app, follow the steps below.

1. Sign in with the [GitHub CLI](https://cli.github.com/) using `gh auth login` for GitHub.com or `gh auth login --hostname github.example.com` for Enterprise. Use your own domain and confirm the active identity with `gh auth status`.
2. [Build Perch locally](docs/development.md#setup) and run `npm start`, or install the Apple silicon ZIP from [Releases](https://github.com/TylerAngelier/perch/releases/latest). See [installation and updates](#installation-and-updates) before opening a downloaded build.
3. Press **⌘O**, paste a GitHub PR URL or `owner/repo#123`, and press Return. **⌘K** searches commands and open or recent PRs. **?** shows shortcuts.
4. For optional Codex reviews, install Git and the [Codex CLI](https://developers.openai.com/codex/cli/), then sign in with `codex login`. Settings shows the detected CLI versions.

### Review beside a ChatGPT conversation

The optional [ChatGPT plugin for Mac](docs/chatgpt.md) puts the Perch inbox in the sidebar. Open a PR, choose **Ask ChatGPT** and prepare a draft for a new or current conversation. Keep the diff, checks and review controls in Perch while you talk in ChatGPT. **Review chats** brings you back to saved conversations by PR. The plugin is a local install from source and uses its own [profile](PRIVACY.md#chatgpt-plugin).

### Use GitHub Enterprise

Enter your domain under **Settings → GitHub → GitHub host**, or pick one of the hosts already configured in `gh`. Choose **Switch host**. Perch verifies the login before changing windows. If you have only one host configured, Perch can select it on first launch. You can also enter the domain on the initial connection screen.

- Use the web hostname, such as `code.example.com`, without an API path. The domain in the title bar opens GitHub settings. Use `owner/repo#123` on the active host. If you paste a link for a different host, switch hosts before opening it.
- Perch uses the active login stored by `gh` on each host. It calls the GitHub REST and GraphQL APIs directly and uses the CLI credential helper for Git over HTTPS. Install any required corporate CA in the system trust store. Your network, GitHub permissions, server version and organization policies determine which features are available.
- Each host and account has its own inbox, drafts, worktrees, settings and thread links. Finish or stop any active Codex turn before switching. Codex still uses the account configured in your local Codex CLI. Check your organization's AI policy before sharing private code.

### Try a two-minute review

Open a PR you have permission to review. Read the description and discussion on **Overview**, then choose **Files**. Select a few changed lines and choose **Comment**. Write a question about the change, then open **Finish review** to preview the draft. Leave it in **Local drafts** or discard it. Nothing is posted until you submit the review.

To try Codex on code you're allowed to share, select the lines, choose **Ask Codex**, then **Start Codex review**. Try this prompt.

> What edge case could surprise the caller here? Check the tests and leave one inline draft if you find a gap. Keep the code unchanged and the review local.

### Installation and updates

Perch uses **manual updates**. You can follow releases on GitHub with **Watch → Custom → Releases**. Perch does not poll for new versions, download updates or replace itself.

1. Download the Apple silicon ZIP and matching `.sha256` file from the project's GitHub release. In Terminal, open the download folder and run `shasum -a 256 -c Perch-VERSION-darwin-arm64.zip.sha256`, substituting the downloaded version. Stop if verification fails.
2. Finish any active agent work, quit Perch and unzip the download. Move `Perch.app` into Applications, replacing the previous copy. Your [profile and drafts](PRIVACY.md) are stored separately.
3. Open Perch. The app is ad hoc signed without Apple Developer ID or notarization. macOS may block it. If you can't verify its origin, [build from source](docs/development.md#setup).

## Find the next review

**Inbox** groups open PRs by what you can do next. Search locally by repository, title, author or reason. Paste a PR link to jump straight to it. The number beside Inbox and in the Dock counts actionable PRs in your visible sections, even when those sections are collapsed.

![The Perch inbox grouping sample pull requests by the next review action](docs/inbox.png)

| Section | What goes here |
| --- | --- |
| Needs my review | Direct and team requests that still need your review. |
| Back to me | A new head after your review, a repeated request or an unanswered reply to your feedback. **Review changes** opens the incremental diff. When available, the commit count, files and line totals beside it cover just that comparison. |
| Needs attention | Your PRs with failing checks, merge conflicts or changes requested. |
| Ready to merge | Your non-draft PRs when GitHub confirms mergeability and applicable review and check requirements. **View PR** opens the overview for a final check. |
| Waiting on others | Remaining reviews, feedback, checks and unconfirmed merge requirements. |
| Snoozed | PRs you deferred. Unsnooze at any time, including while offline. |

Pin a PR to keep it at the top of its section. Snooze for an hour, until a morning or custom local time, or until new commits, a reply, checks finishing, checks passing or approval. An event snooze waits for a change after you set it. When several rules match, Perch shows each PR once. Snoozes take priority, then problems on your own PRs or follow-ups on reviews you've given.

**Inbox settings** controls section order, visibility, the Dock count and which events can trigger macOS notifications while Perch is in the background. The first sync is quiet. **Settings → GitHub → Refresh automatically** keeps the queue current while Perch runs, including with its window closed. If GitHub is unreachable, the saved queue remains available and merge readiness is withheld. You can refresh with **⌘R**. Open a PR to check the complete discussion when the inbox reports limited coverage.

The other sidebar views keep their existing search controls.

- **My pull requests**, **Requested of me**, **Reviewed** and **Involved** use GitHub search. Filter direct and team requests separately. Search accepts qualifiers such as `org:acme is:open draft:false`. Save searches you repeat.
- **Requested by me** finds outstanding individual or team requests by checking who last requested the review. A repository or organization scope in **Settings → GitHub** makes this more complete. With no scope, Perch searches PRs involving you. This view can miss old requests on very busy PRs because it checks the latest 50 request events.
- **Local drafts** brings you back to unpublished feedback. **Codex reviews** searches saved review threads, including ones whose worktree has been cleaned up.

## Read and publish

A PR opens on **Overview**. Read the description and the discussion in one place, including review summaries, replies and resolved or outdated threads. Press **3** to jump to the discussion and **1** to return to the description. A link to **Files** or **Checks** opens that view directly.

- **Overview** also shows reviewers, review status and commits. Edit the PR, request reviews, change draft status, close, reopen or merge where your permissions and repository rules allow.
- **Files** uses [Pierre Diffs](https://diffs.com). Switch between split and unified views, compare words, expand context, hide whitespace changes, filter the file tree and search patches. Compare images side by side or drag the wipe control. Press **V** to mark the current file viewed and advance immediately. Perch syncs changes to GitHub after two seconds of inactivity or eight seconds of continuous marking.
- **Comment on a block** by dragging over the code or the line numbers, then choosing **Comment**. You can also drag the **+** to open the editor immediately, or click line 10 and Shift-click 17. From a file’s **… → Comment on lines…**, enter `10-17`, choose **Old** or **New**, and check the preview. GitHub comments need a single side and a continuous block within a diff hunk.
- **Suggest** starts with the selected lines. Private notes stay out of submissions and Perch's Codex context tools. A selected commit is useful for inspection. Switch back to the full PR to publish inline feedback.
- **Finish review** lets you select drafts, add a summary and preview the exact review. You decide whether to comment, approve or request changes. On your own PR you can comment. If a GitHub web review is already pending, finish or discard it there first.
- **Checks** shows statuses, jobs, annotations and available GitHub Actions logs. Reruns, replies and standalone posts are separate GitHub actions.
- When the head changes, Perch keeps the diff you were reading until you choose **Load latest**. Review old drafts against the new code and reattach them to the right lines. Perch checks the head and anchors again before publishing.

### Trace a change through the repository

Hover over an identifier for its signature, type information and documentation when available. **Peek** shows the surrounding implementation in the diff. **⌘Click** follows a definition. Perch offers a list when several declarations match. **Find references** opens call sites and other uses at the same revision.

**⌘P** searches repository files by name or path, including unchanged files. Use **Before** to browse the old code or **After** for the new code. **⌘T** searches for symbols. The read-only viewer has its own file filter and search. Use **⌘[** and **⌘]** to step through your history or **Back to review** to return to your selection, scroll position and drafts.

The left side follows the old filename at the merge base, parent commit or selected review. The right side follows the comparison's exact newer commit. A missing revision is reported. Text previews support UTF-8 files up to 2 MiB.

- **Structural** results use a local Tree-sitter index for TypeScript, JavaScript, Java, Python, Go and Rust. Imports and local declarations help disambiguate names. Same-named symbols, dynamic calls and project-specific aliases can produce extra matches or misses. Check coverage and choose **Continue indexing** to search more files. **Pause indexing** stops after the current page. Files above 192 KiB, binary files and common generated or dependency folders are excluded from indexing. You can still open supported text files there.
- **Semantic** results are optional. Turn on **Settings → General → Use the TypeScript language server** to try an installed native TypeScript server for JavaScript and TypeScript in a matching clean Perch worktree. It sees an isolated set of source files without project configuration, plugins or installed packages. Missing servers and unsupported lookups fall back to structural results.
- **Open in external editor** is available for verified files in an existing clean Perch worktree. It opens the file in Visual Studio Code when installed in Applications, otherwise TextEdit. Navigation never creates a checkout or starts a Codex thread.

If GitHub truncates a large tree, use **Load more folders** to keep browsing. Perch prioritizes the file under your cursor and labels incomplete lists. The file list stops at 250,000 paths. A search shows up to 200 matches.

### Review a follow-up

1. Open **Files** and choose **Review changes** in the banner. The comparison menu also offers **Since my last review**, earlier reviews, the full PR and individual commits. Perch uses the commit attached to your most recently submitted GitHub review, including comment reviews and reviews later dismissed. Opening the PR, saving drafts and marking files viewed leave that baseline alone.
2. Expand **Previous feedback** to see your summary and threads from the selected review. **Code changed** means the diff replaced or removed lines you commented on. Only GitHub marks a conversation **Resolved**. Select a row to revisit it. When prior file history is available, the tree filters separate **Changed again** from **New changes**.
3. Comment on new-side lines also present in the full GitHub patch. Use **Show in full PR** for more context. Save a private note on historical or reverted changes. GitHub's viewed checkboxes are available in the full PR. **Finish review** applies to the entire PR at the displayed head.

After a rebase, force push or large update, Perch may compare file snapshots. These include any changes inherited from the base branch and show renames as a deletion and an addition. Perch loads file contents on demand. If it can't verify the comparison, choose another review or **Full PR**.

**Re-review with Codex** prepares an editable, private request to check your feedback and look for regressions in the follow-up. Start or resume a session if needed, then send the request when ready. Older threads without the incremental review tool can use **New empty thread**. Private notes stay on your Mac.

## Review with Codex

Opening the panel or reading a saved thread doesn't create a checkout. **Start Codex review** and **Resume in Perch** use one writable Git worktree per PR. **New empty thread** starts a fresh conversation sharing that checkout and the same local review. Only one turn runs at a time on that PR.

Perch assigns reviews across repositories to one Codex App Server project named `perch-reviews`. If you want to use an existing local desktop project, give it that exact name before starting your first review. If none exists on the server, Perch creates one without attaching folders. Each thread keeps its own PR worktree. Resuming or continuing a review repairs missing server membership. If your Codex CLI lacks project support, the review still opens with a warning.

Some desktop versions keep separate sidebar assignments. A review can appear under **Recents** even when the server lists it in `perch-reviews`. You can open it directly from Perch with **Open in ChatGPT**.

- Attach selected lines, a file, a discussion or check output. Watch replies, tool calls, commands and changes as they happen. Queue a follow-up, steer the current turn or stop it.
- Codex can read PR context and add inline drafts. Its Perch posting tool shows the destination and text for your approval each time. It has no tool for a review verdict. Check permission requests carefully, especially on untrusted PRs. Shell commands and other clients have their own permissions.
- If you ask for code changes, review the local diff in the worktree panel. Commit and push are separate, explicit actions. Perch allows a fast-forward push to an unchanged, writable head branch in the same repository.
- When someone pushes, load the new revision and choose **Update worktree and continue**. Perch keeps the thread and checks for local work before changing the checkout.
- **Open in ChatGPT** hands off the local thread using `codex://threads/<id>`. The thread menu also offers a CLI resume command. Use the same Mac and Codex home, finish in the other client and select **Resume in Perch** to come back. This depends on a compatible local app and URL handler. Perch-specific tools are available in Perch.
- **If the original thread is in use**, ChatGPT or the CLI may still hold it in the background. For the same ID, finish your turn, release or quit the other client when safe, then choose **Retry original**. To keep reviewing without waiting for it to release, choose **Continue in new thread** after any external work has finished. This copies history through the last completed turn. Both threads share the checkout and drafts. Future messages stay in their respective conversations.

### Worktree lifecycle and privacy

**Settings → Worktrees** lists checkouts, disk use and cleanup eligibility. Pin any you want to keep. Defaults are 14 days of inactivity on open PRs and one day after a merge or close, or the last use if later. Cleanup runs at launch and every 24 hours while Perch runs. You can adjust the intervals, disable cleanup or run a check yourself.

Cleanup skips pinned, active, handed-off, unverified or changed checkouts, including ignored files, untracked files and local commits. It keeps drafts, thread history and the shared Git object cache. Resuming can recreate a clean checkout.

Perch stores GitHub.com data under `~/Library/Application Support/Perch/accounts/<login>/` and Enterprise data under `~/Library/Application Support/Perch/hosts/<host>/accounts/<login>/`. Protect that directory like source code. It contains a SQLite database, cached content and any managed repositories. Codex also maintains its own thread history. To switch accounts on the same host, quit Perch, use `gh auth switch --hostname <host>` and reopen. Perch uses one active GitHub identity at a time.

## Shortcuts

| Keys | Action |
| --- | --- |
| ⌘O · ⌘K · ⌘1 | Open a PR · Commands · Inbox |
| J / K · Return · R | In Inbox, select the next or previous PR, open it or follow its suggested action |
| P · S · / | In Inbox, pin or unpin, snooze or wake, and focus the filter |
| 1 · 2 · 3 · 4 | Overview · Files · Jump to discussion · Checks |
| J / K · N / P | Next / previous file · Next / previous hunk |
| F · ⌘F · B | Filter file tree · Search diff · Toggle tree |
| ⌘P · ⌘T | Quick open · Search symbols |
| ⌘Click · ⌘[ · ⌘] | Definition · Back · Forward |
| S · V · C | Switch layout · Toggle viewed · Toggle Codex |
| ⌘R · ⌘⇧Return | Refresh · Finish review |
| ⌘, · ? | Settings · All shortcuts |

## Project and license

Tyler Angelier maintains Perch independently. [Issues and feature requests](CONTRIBUTING.md) are welcome. The maintainer handles code changes and pull requests. Please [report security concerns privately](SECURITY.md).

Perch is available under the [MIT license](LICENSE). It includes [selected T3 Code components](vendor/t3/README.md) under the MIT license. The packaged app includes third-party notices.
