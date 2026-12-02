# Linting contract

Run `bun run lint` for formatting, ESLint and the Svelte 5 syntax gate. After a fresh
install, `bun run prepare` creates the SvelteKit types used by typed linting.
`bun run test:unit` also exercises valid and invalid examples through the installed
ESLint configuration. Type checks, browser tests and security review remain separate gates.

## What is checked

| Area                           | Enforced behavior                                                                                                                                                                    |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Authored TypeScript and Svelte | Await or handle promises; reject async callbacks where a void callback is expected; await only thenables; reject known non-Error throw/reject values; cover union/enum switch cases. |
| Svelte templates               | Recommended Svelte checks, accessibility checks and no `{@html}`. Render ordinary strings with `{value}`.                                                                            |
| Feature slices                 | Import other slices through their barrels, including lazy imports. Same-slice implementation imports remain allowed.                                                                 |
| Browser-capable modules        | No runtime imports of private environment modules, `$lib/server`, `.server` modules, Node built-ins. Type-only imports remain allowed.                                               |

The typed scope is `src/`, `slices/`, TypeScript scripts, `assets.config.ts` and
`vite.config.ts`, using the nearest TypeScript project. Unit tests in those paths
receive the async/type rules too. CLI/config files outside that project retain basic
linting. Copied shadcn primitives retain basic Svelte
linting and boundary checks, but are excluded from the added typed rules. Keep product
behavior in authored wrappers instead of weakening checks across the generated UI tree.

`no-floating-promises` uses `ignoreVoid: false`: `void save()` does not handle a
rejection. Await/return the promise, or handle rejection explicitly at a boundary
that can show a failure state. A `.catch()` handler must itself handle its work; a
syntactically accepted promise is not proof that its user experience is correct.

## Rust checks

CI runs `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, and
`cargo test --locked` against `backend/Cargo.toml`.

## Limits and maintenance

Run runtime tests in addition to lint. Browser/server import rules are owned by
[`eslint-boundaries.mjs`](../scripts/eslint-boundaries.mjs). Check
[the deployment guide](deployment.md) for backend and connector verification.
