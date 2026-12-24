# Privacy in Perch

You can read a pull request, draft comments and publish a review using GitHub alone. Perch has no hosted account service or built-in usage analytics. The app stores review data on your Mac and communicates with the services you use.

## What leaves your Mac

| Action | Data and destination |
| --- | --- |
| Connect to GitHub | Perch asks the GitHub CLI for the active token for the selected host. The main process keeps it in memory and uses it to authenticate directly to GitHub.com or your Enterprise instance. Git operations use the CLI credential helper. |
| Browse and search | GitHub receives searches and requests for PRs, discussions, checks, files and commits. Code navigation can fetch unchanged files for local indexing. GitHub.com avatars load from GitHub's avatar service. Perch blocks that service on Enterprise hosts. |
| Refresh the inbox | Automatic refresh can contact GitHub while the window is closed. Change **Settings → GitHub → Refresh automatically** or quit Perch. Notifications may show review details on your screen. |
| Review a change | Marking a file viewed sends that state to GitHub. Draft comments and the review summary stay local until you submit them or share them with an agent. Replies, discussion edits, merges and other GitHub actions use your signed-in account. |
| Start or resume Codex | Perch fetches the PR into a managed checkout and connects to the locally installed Codex App Server. Prompts, code, attachments, discussion, check output and tool results can reach the model provider and tools configured in Codex. Your Codex account and its data settings apply separately from GitHub. |

## Drafts and agent access

In an active Codex review, the agent can request context including the review summary and ordinary draft comments, even if you haven't published them. **Private notes** are excluded from Perch's review submission and Codex context tools. A note you paste into a prompt or screenshot yourself becomes part of that conversation.

Perch asks for approval before posting through its Codex posting tool. Commands, other integrations and clients you hand a thread to have their own permissions. Follow your organization's rules before sharing private code or enabling agent access.

## What stays on disk

The default data folder is `~/Library/Application Support/Perch/`. GitHub.com profiles live under `accounts/<login>/` and Enterprise profiles under `hosts/<host>/accounts/<login>/`. The app also stores preferences such as the selected host outside individual profiles.

A profile can include a SQLite database with inbox items, drafts, notes, review history and agent snapshots, plus cached source files, a symbol index, Git objects and writable worktrees. Perch does not add its own encryption layer. Protect this folder and its backups like a source checkout.

## Removing local data

**Settings → Worktrees** lets you inspect and remove eligible checkouts. Cleanup keeps the shared Git cache, drafts, thread links and review history. Switching accounts or replacing the app also leaves those files in place.

To remove a profile, save any drafts or worktree changes you need, end active sessions, quit Perch and remove only the intended profile folder. Deleting that folder can permanently discard unpublished work. GitHub posts, GitHub CLI credentials, backups and Codex's separate history are managed outside Perch.
