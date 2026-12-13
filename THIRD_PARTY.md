# Third-party software

The [MIT license](LICENSE) covers the original template. Dependencies and externally hosted services retain their own terms. The starter source archive excludes installed packages, Cargo build outputs and private credentials.

## Distribution checklist

1. Resolve the exact target with `bun install --frozen-lockfile` and `cargo metadata --locked --format-version 1 --manifest-path backend/Cargo.toml`. Review enabled features, platform binaries, fonts and other assets.
2. Inspect package license files as well as metadata. Some subpackages and fixtures lack a license field, including entries within PostHog and svelte-toolbelt. Check the parent distribution and upstream license before bundling.
3. Preserve applicable notices. The Linux development install includes MPL-2.0 tools such as Lightning CSS and resvg and LGPL-3.0-or-later libvips binaries from sharp. Verify which artifacts actually ship, particularly when distributing containers or modified binaries. Review source availability and relinking requirements as appropriate.
4. Regenerate an inventory for each shipped target. The CI summary covers the runner's installation and Cargo metadata. It cannot establish redistribution rights for every artifact you build.

[Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)
