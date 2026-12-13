# Security policy

Security fixes target the latest released template. Generated repositories are independent:
their maintainers must apply updates and review their own dependencies and authentication.

Do not put vulnerabilities, tokens, deployment keys or personal data in public issues.
Use [GitHub private vulnerability reporting](https://github.com/rahmanef63/template-svelte-rust-starter/security/advisories/new)
when available. If it is unavailable, contact the maintainer through the contact information
on their GitHub profile before sharing sensitive details.

The Convex and Rust health endpoints return public template metadata. The notes demo uses
Convex and checks the authenticated owner on each query and mutation. Configure your chosen
auth provider and issuer before enabling private notes. Enforce authorization on any new
private Convex functions and protect additional Rust endpoints according to the data they handle.

`PUBLIC_*` values are browser-visible. Store deployment keys only in the hosting provider's
secret environment and function secrets on the Convex deployment. Scope production deploy keys
to Production; previews require their own deployments and keys. Do not run untrusted PR code
with production credentials.
