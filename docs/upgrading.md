# Upgrading a generated product

`scripts/upgrade.mjs` compares a generated product's `starter-origin.json` with an explicit
trusted local template checkout and target commit. Its default mode is read-only inspection:
it never fetches, pushes, calls a remote, edits the template checkout or overwrites the
product. A patch is written only to an explicit `--output` path outside the product, and
`--apply` / `--reverse` require explicit flags and a reviewed patch file.

This is a scoped porting helper, not a merge engine. Product changes stay owned by the
product; migrations, lockfiles, brand/configuration, docs and translations stay manual.

## Safety model

- `--project <dir>` must contain `starter-origin.json` and is treated as a plain directory.
  It does not need to be a git repository. Local modifications are detected by comparing
  the SHA-256 of local file bytes with the source commit's blob bytes, so line-ending
  differences count as local modifications; local file modes are not compared.
- `--template <dir>` must be the root of a trusted local git checkout (or bare repository),
  and `--target-sha <sha>` (alias `--to <sha>`) must resolve to a commit there. The source
  SHA from `starter-origin.json` must also resolve to a commit. Only hexadecimal commit SHAs
  are accepted; branch names, tags and options are rejected.
- Ancestry is reported, not assumed: inspection reports `sourceEqualsTarget`,
  `sourceIsAncestor` and `mergeBase`, and adds a warning when the source is not an ancestor
  of the target. The tree diff is still computed between the two commits.
- All git calls use local plumbing only (`rev-parse`, `ls-tree`, `cat-file`, `merge-base`,
  `diff`, `apply`). No fetch, pull, push or remote command is issued. Git is run with
  `GIT_CONFIG_GLOBAL` pointing at the null device, `GIT_CONFIG_NOSYSTEM=1`,
  `GIT_TERMINAL_PROMPT=0`, `GIT_ASKPASS=true` and `GIT_ALLOW_PROTOCOL` emptied so transport
  protocols are disabled. The template checkout is read, never modified.
- Local file inspection walks each path segment with `lstat`: symlinked files or directories
  are never followed (they are conflicts unless a higher-precedence category applies).
  Upstream symlinks, submodules and other non-regular files are never auto-applied.
- `--output` and `--patch` reject `..` traversal segments, paths lexically or really inside
  the target project, outputs inside the template checkout, symlinked or hard-linked outputs, directories, and paths whose
  existing ancestor resolves inside the target project through a symlink. Patch input must
  be a regular non-empty file outside the target, at most 64 MiB.
- Patch generation and apply validation use `git apply` compatible unified patches with
  `a/` and `b/` prefixes, `--full-index`, `--no-renames` and `--binary` (binary changes use
  git's binary patch payload). Patches touching renames, copies, symlink modes (`120000`),
  gitlinks (`160000`), duplicate paths, mismatched headers or unsafe paths are rejected.
- `git apply` runs with `GIT_CEILING_DIRECTORIES` set to the target's parent so an unrelated
  parent repository is not discovered around a non-git product. It updates working-tree
  files only; it does not stage, commit, push or write git metadata.

## Read origin and scope

The tool reads `source`, `starterVersion`, `generator`, `profile`, `slug`, `installed` and
`lastMigration` from `starter-origin.json`. `source` must be a hexadecimal commit SHA and
`profile` must be `site`, `data`, `rust` or `demo`. Known boolean fields in `installed`
(`convex`, `storage`, `analytics`, `rust`, `demo`) are validated when present.

The changed-path scope mirrors `scripts/scaffold.ts` and `scripts/profile-templates.ts`
without importing them or running generator side effects:

- **Demo** (`profile: "demo"` or `installed.demo: true`): the full non-excluded upstream
  tree.
- **Reduced profiles** (`site`, `data`, `rust`): the scaffold common files (`LICENSE`,
  `.gitignore`, `.node-version`, `src/app.html`, `src/app.d.ts`, `src/hooks.server.ts`,
  `src/lib/version.ts`, `src/lib/server/security-headers.ts`,
  `src/lib/server/observability/index.ts`, `src/routes/api/csp-report/+server.ts`,
  `adapters.js`, `tsconfig.json`, `cloudflare.config.ts`, `version.json`); Convex paths (`src/convex/**`, `convex.json`,
  data `src/routes/+page.server.ts`) when `profile: "data"` or `installed.convex: true`;
  Rust paths (`backend/**`, `rust-toolchain.toml`, `src/lib/server/backend/**`,
  `src/lib/backend.ts`, `src/routes/api/backend/**`) when `profile: "rust"` or
  `installed.rust: true`; and the files reduced profiles generate or overwrite
  (`package.json`, `AGENTS.md`, `docs/code-map.md`, `.env.example`, `src/env.ts`, `src/lib/config/app.ts`, `src/lib/config/public-pages.ts`,
  `src/lib/config/metadata.ts`, `src/routes/+layout.svelte`, `src/routes/+layout.server.ts`,
  `src/routes/+error.svelte`, `src/routes/+page.svelte`, `src/routes/robots.txt/+server.ts`,
  `src/routes/sitemap.xml/+server.ts`, `scripts/profile-smoke.mjs`, `vite.config.ts`,
  `cloudflare.config.ts`, `version.json`, `README.md`, `.github/workflows/ci.yml`).
  Generated files and paths that scaffold does not copy (`docs/`, `assets.config.ts`,
  `static/`, `slices/`) are outside reduced scope.
- **Private and excluded paths** follow the scaffold rules. Only reviewed root
  templates in [the example list](../scripts/example-envs.mjs) can be reported for
  `.env*` and `.dev.vars*`. Reduced profiles include only `.env.example`. Private
  directories, including `.mso` and `.agent`, stay excluded even when they contain
  lockfiles. The only included workflow is `.github/workflows/ci.yml`, for manual review.
- **Lockfiles** are always flagged and never included in a generated patch: `bun.lock` and
  `bun.lockb` for every profile, `Cargo.lock` when Rust paths are in scope, and
  `package-lock.json`, `pnpm-lock.yaml` or `yarn.lock` when present.

When generator inputs change, the inspection warns even if there are zero
patchable paths. Generate the same profile and slug into two new sibling directories
from trusted source and target checkouts. Compare the outputs, especially workflows,
environment examples and guides. Reduced server hooks and the data page loader
are generated overlays. For demo, compare `tests/fixtures/upstream-visual-approvals.json`
as inert unit-test data. Never copy these historical approvals into a product workflow.
Port reviewed edits manually. Keep the previous generated
snapshot and product commit for rollback.

## Classification

Each changed relevant upstream path receives exactly one classification. Precedence is
top to bottom:

| Classification | Meaning                                                                                                                                                                                                                                                                                                                                              | In patch? |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| `lockfile`     | `bun.lock`, `bun.lockb`, `Cargo.lock`, `package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`. Products own their resolved lockfile.                                                                                                                                                                                                                     | Never     |
| `custom`       | Brand/config/docs or generated path: `src/lib/config/app.ts`, `src/lib/config/product.ts`, `assets.config.ts`, root `*.md` documentation files, `docs/**`, `static/brand/**`, reviewed root environment templates, `starter-origin.json`, `.github/workflows/ci.yml`, or a reduced-profile generated path. Also used for non-regular upstream files. | Never     |
| `migration`    | `src/convex/schema.ts`, `src/convex/_generated/**`, any `migration(s)/` directory, `src/convex/*migration*`, and `backend/**/schema.*` or `backend/**/migration(s).*`.                                                                                                                                                                               | Never     |
| `generated`    | Locale/translation files: `.po`, `.pot`, `.mo`, `.xliff`, `.xlf`, `.arb`, `.ftl`, files under `locale`, `locales`, `i18n`, `translation(s)`, `lang`, `languages` or `messages` directories, and names containing locale/i18n/translation tokens with json/yaml/ts/js extensions.                                                                     | Never     |
| `conflict`     | Local path differs from the source commit (local edit, missing file, symlink, directory or other non-file) and the path changed upstream, for paths not handled above. Local deletions of upstream-modified files are conflicts too. `matchesTarget` notes when local content already equals the target blob.                                        | Never     |
| `new`          | Added upstream, missing locally, regular upstream file.                                                                                                                                                                                                                                                                                              | Candidate |
| `deleted`      | Deleted upstream. Local removal stays manual; an already-absent local file is reported as `deleted` with no conflict.                                                                                                                                                                                                                                | Never     |
| `safe`         | Modified upstream, local regular file byte-identical to the source blob, regular source and target files.                                                                                                                                                                                                                                            | Candidate |

`safe` and `new` describe file contents and presence. Use `patchable` for the eligible
subset and `excluded` for every other changed path.
`--fail-on-conflicts` exits `1` when at least one `conflict` entry exists.

### Node compatibility

For a `safe` or `new` root `.node-version`, inspection checks the proposed pin against
`engines.node` in the local product's `package.json`. The helper reads JSON only.
It accepts stable `X.Y.Z` pins with a positive major, exact versions, caret ranges
such as `^22.24.0` and unions separated by `||`. Every alternative must be supported.

The JSON field `nodeCompatibility.status` is `compatible`, `incompatible` or `manual`.
A missing, unreadable, symlinked, invalid or oversized manifest (over 1 MiB), a missing
range, an unsupported expression, a raw pin over 64 bytes, a range over 256 characters or 16 alternatives, or a version
component outside the safe integer range requires manual review. Both `manual` and `incompatible` produce a warning, preserve the structural
counts and exclude the pin from forward patches. For example, `26.15.1` falls outside
`^22.24.0 || ^24.24.0` even when the local pin matches the source exactly.

Review `excluded` before applying. Forward `--apply` refuses a blocked pin even if
the patch omits it. Inspection still exits `0` for a valid manifest. For both directions, saved patch validation compares the exact bytes with a fresh Git diff
for the selected paths at the two trusted commits. Edited hunks, line-ending conversions
and stale changes fail before application. Regenerate and review instead of editing hunks.
Rollback requires every touched file to match the target before reversing it. When the demo also changes a patchable package.json, both the original and proposed engines must allow the pin or the pair requires manual review. Review any changes to the manifest separately and test the product on its
actual runtime. The helper never runs consumer code or tests dependency compatibility.

## Commands

Run from the template checkout so `node scripts/upgrade.mjs` resolves its local helper
modules. No commands below need network access.

```sh
# Read-only inspection (human summary or JSON)
node scripts/upgrade.mjs \
  --project ../my-app \
  --template ../template-svelte-rust-starter \
  --target-sha <sha>

node scripts/upgrade.mjs inspect \
  --project ../my-app \
  --template ../template-svelte-rust-starter \
  --target-sha <sha> --json

# Alias --to works anywhere --target-sha is accepted
node scripts/upgrade.mjs \
  --project ../my-app \
  --template ../template-svelte-rust-starter \
  --to <sha> --fail-on-conflicts

# Write a reviewable patch outside the target project
node scripts/upgrade.mjs patch \
  --project ../my-app \
  --template ../template-svelte-rust-starter \
  --target-sha <sha> \
  --output ../upgrade-review/my-app.patch

# Validate the saved patch, or validate the generated safe/new patch in memory
node scripts/upgrade.mjs apply-check \
  --project ../my-app \
  --template ../template-svelte-rust-starter \
  --target-sha <sha> \
  --patch ../upgrade-review/my-app.patch

node scripts/upgrade.mjs apply-check \
  --project ../my-app \
  --template ../template-svelte-rust-starter \
  --target-sha <sha>

# Apply or roll back only after explicit flags and review
node scripts/upgrade.mjs apply \
  --project ../my-app \
  --template ../template-svelte-rust-starter \
  --target-sha <sha> \
  --patch ../upgrade-review/my-app.patch

node scripts/upgrade.mjs apply \
  --project ../my-app \
  --template ../template-svelte-rust-starter \
  --target-sha <sha> \
  --patch ../upgrade-review/my-app.patch \
  --reverse

node scripts/upgrade.mjs apply-check \
  --project ../my-app \
  --template ../template-svelte-rust-starter \
  --target-sha <sha> \
  --patch ../upgrade-review/my-app.patch \
  --reverse
```

Subcommands `inspect`, `patch`, `apply-check`, `apply` and `reverse` are optional sugar for
the corresponding flags (`reverse` is `apply --reverse`).

### Exit codes

| Code | Meaning                                                                                                                                                                                                                                  |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0`  | Inspection or patch write succeeded; `git apply --check` or `--apply` succeeded; no conflicts under `--fail-on-conflicts`.                                                                                                               |
| `1`  | `--fail-on-conflicts` saw a conflict; no safe/new changes to write or check; `--apply` refused a manifest with non-patchable entries or protected/unlisted patch paths; patch path refusal; or `git apply --check` / `git apply` failed. |
| `2`  | Invalid arguments, missing files, invalid `starter-origin.json`, invalid/missing SHAs, invalid template checkout, unsafe output/patch path or malformed patch.                                                                           |

Inspection exits `0` for any valid manifest, including conflicts. Patch generation
(`--output`) writes the filtered `safe`/`new` patch and exits `0` even when excluded entries
exist; use `--fail-on-conflicts` if a caller needs a nonzero exit on conflicts. `--apply`
refuses any manifest with excluded entries, including a blocked Node pin. If a
reviewed patch only touches `safe`/`new` paths but the manifest has other entries, port
those manually (or apply the reviewed patch with plain `git apply --check` / `git apply` on
a disposable branch).

## Patch semantics

- The patch contains only `safe` and `new` entries from the scoped manifest. Existing
  modified files become the target content; new files are added. No custom, brand,
  migration, translation, deleted, conflict or lockfile path is ever included.
- Upstream deletions, binary brand assets, symlinks, type changes and renames are never
  auto-patched; upstream renames appear as separate add/delete entries because diffing uses
  `--no-renames`.
- `--apply` accepts only a patch outside the target project whose touched paths are all in
  the manifest's `patchable` set, none protected. It runs `git apply --check` first, then
  `git apply`; non-git projects are supported. Nothing is staged, committed or pushed.
- `--reverse` with `--apply-check` runs `git apply --check --reverse`. `--reverse --apply`
  validates that patch paths are reversible upstream paths (never protected paths), runs
  the reverse check first and applies `git apply --reverse` only when the check passes.
  A rollback fails safely without changes if local files changed after apply.
- The patch is written to `--output` outside the product; the tool never writes inside the
  product during inspection, patch generation or `--apply-check`.

## Upgrade workflow

1. Update your own copy of the template repository and verify the target commit and release
   notes. Pass that checkout explicitly as `--template`; the helper will not fetch it.
2. Run read-only inspection and review the JSON or Markdown report, including ancestry
   warnings.
3. Generate a patch to a review directory outside the product, then inspect the diff and
   run `--apply-check`.
4. Handle non-patchable entries manually:
   - **Brand/custom (`custom`)**: merge `src/lib/config/app.ts`, `assets.config.ts`,
     root `*.md` docs (`README.md`, `GUIDE.md`, etc.), `docs/**`, `static/brand/**` and generated reduced-profile files by hand,
     preserving product identity, assets and configuration.
   - **Migrations (`migration`)**: review `src/convex/schema.ts` and migrations with existing
     product data in mind; merge name collisions deliberately and regenerate Convex types
     and functions with the product's configured toolchain.
   - **Translations (`generated`)**: regenerate or re-apply translation output through the
     product's localization pipeline instead of copying files blindly.
   - **Lockfiles (`lockfile`)**: keep the product lockfile. After reviewing dependency
     changes in `package.json`, regenerate `bun.lock` with the declared Bun version; for
     Rust dependency changes regenerate `backend/Cargo.lock` with the declared toolchain.
   - **Deleted upstream (`deleted`)**: remove files manually only after checking product
     imports and behavior.
   - **Conflicts (`conflict`)**: port upstream changes by hand around product edits; never
     overwrite product behavior with source content.
5. Only when the manifest has no excluded entries, apply the reviewed patch with `--apply`
   (or port everything manually on an application branch). Never regenerate a fresh
   scaffold over an existing product.
6. Run the product's checks (`bun run verify`, relevant auth/data/integration checks and
   lockfile install checks). Record the adopted upstream template version in the product
   changelog. The helper does not rewrite `starter-origin.json` or `lastMigration`.
7. Roll back a safe/new port with `--apply --reverse` on a disposable branch or before
   committing further work. If the reverse check fails, revert the port commit instead;
   never force a rollback over newer local edits.

## Limits

- No three-way merge, conflict resolution markers, patch rebasing or upstream history
  merging; local edits always require manual porting when upstream also changed the file.
- No automatic handling of upstream deletions, symlinks, submodules, type changes,
  renames, migrations, translations, lockfiles or brand/configuration files.
- `starter-origin.json` is read-only; the tool never updates `source`, `lastMigration` or
  product versions.
- The template checkout is trusted input: the tool disables transport protocols and
  user/system git config, but it does not sandbox the template repository's own object
  database or hooks (hooks are not invoked by the commands used).
- `--apply` checks then applies; a concurrent external edit between those steps is not
  guarded. Review the patch and work on a clean, committed product branch.
- Paths are compared case-sensitively and bytes strictly; line-ending conversion shows up
  as a local modification.
- Inspection reads hashes of every changed relevant path; no size limit is enforced on
  repository files, while patch input is capped at 64 MiB.

## Focused tests

The isolated regression suite builds synthetic template repositories, commits and product
directories under a temporary directory; it runs no package installs, servers or network
operations.

```sh
node scripts/test-upgrade.mjs
```
