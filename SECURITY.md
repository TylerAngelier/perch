# Security

## Report a vulnerability privately

On the official Perch repository, choose **Security → Advisories → Report a vulnerability**. If that option is unavailable, use the public contact address on the [maintainer's GitHub profile](https://github.com/TylerAngelier) to request a private reporting channel. Keep the initial message brief and leave out exploit details.

Please keep vulnerabilities out of public issues. In the private report, include the Perch and macOS versions, affected feature, impact and steps to reproduce with synthetic data. Remove credentials, private source, identifying URLs and real review transcripts. If you exposed a credential, revoke or rotate it with its provider.

Security fixes target the latest release. Older versions have no guaranteed backports. This is an independently maintained project with no guaranteed response time.

## Using Perch safely

- Use a trusted source for the app. Current Mac builds are ad hoc signed and lack Apple notarization. The SHA-256 file helps detect damaged or mismatched downloads. Anyone able to replace both files could also supply a matching checksum.
- Check the active GitHub account and host before reviewing or publishing. Perch acts with that account's permissions.
- Treat PR descriptions, code, check output and comments as untrusted. Reading a diff does not require running the project's code. Starting a Codex review creates a writable checkout. Inspect prompts and commands before approving them, especially dependency installs, build scripts and network access.
- Protect your [local review data](PRIVACY.md). Drafts, source caches, repository history and agent output may contain confidential information.
