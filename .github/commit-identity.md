# Git identity for the upstream starter

Run this setup in the authorized checkout of `rahmanef63/template-svelte-rust-starter`
when acting as its maintainer. Other contributors should use their own GitHub identity.
These commands only change repository-local Git metadata, not GitHub credentials.

```sh
git config --local user.name 'Abdurrahman Fakhrul'
git config --local user.email '71124675+rahmanef63@users.noreply.github.com'
git config --local user.useConfigOnly true
node .github/scripts/commit-identity.mjs preflight
```

Run the preflight before creating commits in a fresh coding session. It checks effective
author **and** committer identity, including environment overrides. If it fails, remove
the incorrect override in that session or correct the repository-local settings. Do not
copy author information from a previous commit or put these settings in global
configuration. Linked worktrees can share local configuration; check with the checkout
owner before changing a shared repository configuration.

The read-only **Commit identity** workflow checks both raw Git email fields on new commits
in the exact pull request base-to-head range. It rejects the known wrong GitHub noreply
identity without logging email addresses. It does not require all contributors or server
committers to use the maintainer address. Forks and external contributors remain welcome;
this check skips fork and bot pull requests, including Dependabot. It is an attribution
guard, not a proof of who pushed, signature verification, or a branch protection setting.

[GitHub noreply reference](https://docs.github.com/en/account-and-profile/reference/email-addresses-reference#your-noreply-email-address)

These files are upstream maintenance tooling, not scaffolded application files. Set up
each downstream repository with its own Git identity. The change applies to future
commits; it does not rewrite existing history.
