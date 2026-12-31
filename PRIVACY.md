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

## ChatGPT plugin

The [optional Mac plugin](docs/chatgpt.md) runs a local server under your account. It uses the active GitHub CLI login on the selected host. ChatGPT hosts the panel and transports requests and responses, including the review data displayed there. Perch keeps credentials in the local process. There is no hosted Perch service or public tunnel.

- Perch registers a pull request link pattern with ChatGPT for the selected GitHub hostname and port. Opening a URL in Perch loads the PR with the same read access as selecting it in the inbox. Opening a link by itself does not associate the conversation with the PR.
- **Ask ChatGPT** prepares an editable message with the PR URL, revisions, a random local profile ID and any attached content. The ID distinguishes GitHub logins and does not grant access by itself. Review that text before sending. ChatGPT controls the conversation, history, model, tools and data settings. The local plugin does not copy conversation transcripts into Perch.
- When you use the plugin, a conversation can request details for a recently opened PR using its host, profile ID, repository, number and matching head revision. These details can include code, discussion, checks and requested job logs. The mention picker searches recent reviews. The mounted panel can also expose file names, comparison details and the selected path to the agent.
- Perch’s ChatGPT context tools exclude private notes, local drafts, unpublished review summaries and pending GitHub review comments. The agent can add a local inline draft. Publishing, merging and marking files viewed are panel actions. Content visible on screen or shared through other tools may still enter a conversation.
- The separate `~/Library/Application Support/Perch ChatGPT/` folder contains per-host and per-login review data, including links between PRs and ChatGPT thread IDs. Those links store the revision and time. Unlinking a chat removes the local association. Removing the plugin leaves drafts and links in place. Quit ChatGPT and save any drafts you need before removing this folder. ChatGPT manages its own history separately.

## What stays on disk

The default data folder is `~/Library/Application Support/Perch/`. GitHub.com profiles live under `accounts/<login>/` and Enterprise profiles under `hosts/<host>/accounts/<login>/`. The app also stores preferences such as the selected host outside individual profiles.

A profile can include a SQLite database with inbox items, drafts, notes, review history and agent snapshots, plus cached source files, a symbol index, Git objects and writable worktrees. Perch does not add its own encryption layer. Protect this folder and its backups like a source checkout.

## Removing local data

**Settings → Worktrees** lets you inspect and remove eligible checkouts. Cleanup keeps the shared Git cache, drafts, thread links and review history. Switching accounts or replacing the app also leaves those files in place.

To remove a profile, save any drafts or worktree changes you need, end active sessions, quit Perch and remove only the intended profile folder. Deleting that folder can permanently discard unpublished work. GitHub posts, GitHub CLI credentials, backups and Codex's separate history are managed outside Perch.
