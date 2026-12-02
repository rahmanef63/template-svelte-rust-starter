# Security policy

Security fixes target the latest released template. Generated repositories are independent:
their maintainers must apply updates and review their own dependencies and authentication.

Do not put vulnerabilities, tokens, deployment keys or personal data in public issues.
Use [GitHub private vulnerability reporting](https://github.com/rahmanef63/template-svelte-rust-starter/security/advisories/new)
when available. If it is unavailable, contact the maintainer through the contact information
on their GitHub profile before sharing sensitive details.

Rust health returns service and SQLite status. Private notes require a valid
application session and the server credential. Rust checks ownership on every
note operation. Keep `RUST_API_TOKEN` private on both runtimes, use TLS for hosted
requests, and restrict write access to the SQLite database and its backups.
See [auth](docs/auth.md) for the identity boundary.
