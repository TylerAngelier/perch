# Perch in ChatGPT for Mac

Open your GitHub inbox from the ChatGPT sidebar or put a Perch review beside a native conversation. Perch handles the diff, file navigation, activity, checks, drafts and GitHub actions. ChatGPT handles the conversation and its history. The standalone Perch app can stay closed.

## Install from source

You need a Mac with a signed-in ChatGPT desktop app that supports [plugin extensions](https://developers.openai.com/plugins/build/extensions), Git, [GitHub CLI](https://cli.github.com/) and the [Codex CLI](https://developers.openai.com/codex/cli/) with `codex plugin`. Some managed workspaces limit local plugins. Install only from a checkout you trust. The plugin runs code on your Mac with access to your GitHub account.

1. **Connect GitHub.** If you already have a stored login, check it with `gh auth status`. Otherwise run `gh auth login` for GitHub.com or `gh auth login --hostname github.example.com` with your Enterprise hostname. Perch uses the active login stored by `gh` for each host. It ignores `GH_TOKEN`, `GITHUB_TOKEN` and their Enterprise equivalents, so a login supplied only by your shell will not work.
2. **Clone Perch** into a directory you plan to keep. If you already have a clone, use its root directory.

   ```sh
   git clone https://github.com/TylerAngelier/perch.git
   cd perch
   ```

3. **Use Node 26.15.1 LTS and npm 11.21.3.** This Node release includes a [critical security fix for JSON parsing](https://nodejs.org/en/blog/vulnerability/december-2026-json-parse-vulnerability). With nvm, run `nvm install "$(cat .node-version)"` and `nvm use "$(cat .node-version)"`. Check both versions and plugin support in the same shell. If only npm differs, install `npm@11.21.3` for that Node version. If `codex` disappeared after switching Node versions, make the CLI available under the selected Node installation.

   ```sh
   npm run check:tools
   codex plugin marketplace list --json
   npm ci
   npm run chatgpt:install
   codex plugin list --marketplace perch-local
   ```

4. **Verify the installation.** Look for `perch@perch-local` marked `installed, enabled`. Open **Perch** in the ChatGPT sidebar. In Perch, check **Settings → GitHub** for the expected username and host. To open a review beside an existing conversation, use the side panel’s **+** menu and choose **Perch review**. If the entry or tools are missing, quit and reopen ChatGPT. Check that the CLI and desktop app use the same Codex home if you set `CODEX_HOME`.

The installer builds the panel and local server, registers `dist/chatgpt/` as the `perch-local` marketplace and installs the plugin for your user. Each person installs from their own checkout. Keep that checkout and the Node executable available. You can skip installing the standalone Perch app. No hosted endpoint, public listing or Perch account is required.

## Start a review

![Perch in ChatGPT showing a sample PR description and its discussion on Overview](overview.png)

1. Choose a PR in **Inbox**. You can also use **Open PR** with a URL or `owner/repo#123`. For Enterprise, choose the matching host under **Settings → GitHub** first. A PR opens on **Overview** with discussion below the description. Press **3** to jump to the discussion. Links ending in `/files` or `/checks` go straight to that view.
2. Open **Files** and optionally select a few changed lines. Choose **Ask ChatGPT**. Expand the attachment to check the revision and code. Edit the question or the context. Keep the profile ID and commit hashes if you want ChatGPT to reopen this exact review.
3. Choose **New chat** for a dedicated conversation or **Current chat** for the conversation beside Perch. From the fullscreen inbox, **Current chat** uses the [app’s own conversation](https://github.com/openai/mcp-extensions/blob/main/docs/spec.md#global-entrypoint). To use a different existing chat, open **+ → Perch review** in that chat. These buttons prepare a draft. Review it and press Send in ChatGPT. A host without draft support offers **Copy prompt**.
4. The default attachment asks ChatGPT to open the matching Perch review. If the panel is closed, ask ChatGPT to open Perch beside the conversation or use **+ → Perch review**. With the PR open, **Ask ChatGPT → Link current chat to this PR** saves a link without sending anything.

Try asking the following question on a PR you are allowed to share.

> Could this change retry a request twice? Show me the relevant hunk and leave one local draft if you find a problem.

Perch can show an agent-selected file or line range while the panel is open. **Finish review** lets you preview and submit your selected drafts. Other GitHub controls, including replies, merges and viewed state, also use your signed-in GitHub account. Review the [data flow and agent access](../PRIVACY.md#chatgpt-plugin) before opening private code.

## Resume a conversation

- In **Review chats**, search by PR or revision and choose **Resume chat** for the latest link. Expand the row with the chevron to resume any earlier conversation or remove a link, even if you no longer have access to that PR. In the PR header, **Resume chat** reopens the latest chat and **Ask ChatGPT** lists earlier reviews.
- Each conversation has one linked PR per GitHub profile. A PR can have several conversations. Looking at a different PR leaves the existing link in place. Move the link explicitly in **Ask ChatGPT** if you want to change it. Unlinking leaves the ChatGPT conversation intact.
- A new draft has no saved conversation ID yet. Perch can save the link once ChatGPT uses the review opener in that conversation. If your client does not supply a conversation ID, use ChatGPT’s history and open the PR manually. If a conversation was deleted, remove its obsolete link from Perch.
- When you reopen **Perch review** in a linked chat on the same account, it loads the PR from GitHub. The saved hash identifies the earlier review. Check for changes to the head before relying on previous feedback.

## Other entry points

Perch registers HTTPS pull request links for the GitHub host you select in the extension, including an Enterprise domain and port. Paste a PR URL into ChatGPT and ask it to open the link in Perch. A URL alone opens the review without linking the conversation. Use **Ask ChatGPT** to link it. Switch hosts in Perch before opening a link from another GitHub instance. If ChatGPT still offers the previous host, restart ChatGPT to reload the registration. ChatGPT’s [deep-link picker](https://github.com/openai/mcp-extensions/blob/main/docs/spec.md#deep-link-entrypoint) requires a fully qualified domain name and ignores localhost and IP addresses.

Supported clients can also open `.diff` and `.patch` files, offer recently opened PRs in the **@Perch** mention picker and show native preferences. The file viewer only reads the file handle shared by ChatGPT. It does not apply patches. The mention picker and context tools use revisions opened in the past seven days. Reopen a PR to refresh its revision.

## Scope and troubleshooting

**Working directory.** Opening a review or starting a chat does not clone a repository or change the chat’s working directory. The [message API](https://github.com/openai/mcp-extensions/blob/main/docs/spec.md#prompt-target-and-send-behavior) lets Perch target the active conversation or a new draft. It does not choose a checkout. Use the [standalone app](../README.md) for a managed worktree.

**Accounts.** The extension has its own [local profile](../PRIVACY.md#chatgpt-plugin). It does not import the standalone app’s drafts or Codex history. If you switch GitHub logins, reopen the panel, check the host and user, and prepare a fresh attachment. An attachment from a different profile cannot open the review, even on the same commit. If you change a native setting, reopen an existing panel to pick it up.

**Conflicting edits.** If another panel changes a draft or review summary, copy any unsaved edits before closing the editor. Reopen the review and compare the saved version before submitting.

## Update or remove

Run `git pull --ff-only` in the original checkout on `main`. Select the updated version in `.node-version`. With nvm, run `nvm install "$(cat .node-version)"` and `nvm use "$(cat .node-version)"`. Then rebuild and reinstall in the same shell.

```sh
npm run check:tools
npm ci
npm run chatgpt:install
```

Quit and reopen ChatGPT to load the updated tools. The plugin stores the absolute path of the Node executable used during installation. Switching your shell’s Node version alone leaves the existing plugin on its previous runtime. Rerun `npm run chatgpt:install` after a Node change, including a Homebrew upgrade that removes the previous executable.

To uninstall, or **before moving the checkout**, remove the plugin and unregister its source. These commands leave local review data and ChatGPT conversations in place.

```sh
codex plugin remove perch@perch-local
codex plugin marketplace remove perch-local
```

If the installer reports that another clone provides `perch-local`, use `codex plugin marketplace list --json` to check the registered path. Update from that clone or remove the old registration using the commands above, then follow the install steps from your intended checkout.

See [development and tests](development.md#checks) for the isolated test suite.
