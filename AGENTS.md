# Repository rules

## Documentation before every release

Finish and review all release documentation **before** creating the release-prep commit and its version tag. Include every applicable update in that same commit:

- `package.json` (repository root, the only package manifest): set `version` to the target release version and confirm the packed file list still includes the README, `PLUGIN_GUIDE.md`, locale files and the `dist/**` runtime files.
- `PLUGIN_GUIDE.md`: user-facing setup, workflows, behavior changes and known limitations. This file ships in npm (listed in `files`) and is the source of the plugin-market detail page; `locale/*.json` `meta.detail` points at it.
- `README.md`: repository overview, capability table and implementation notes so they do not contradict the released behavior.
- `docs/DEVELOPMENT.md`: configuration fields, migrations, runtime boundaries, compatibility notes and verification commands when implementation or behavior changes. Maintainer documentation, not shipped in npm.
- `locale/zh.json` and `locale/en.json`: update `meta.description` when the release changes capabilities, defaults or limitations. Both files ship in npm and supply the marketplace summary; keep `meta.detail` set to `PLUGIN_GUIDE.md`.
- `docs/marketplace-guide.md`: record the current release batch, what changed in the docs and locale files, verified npm/catalog status, publication steps and any pending discovery-card summary. This is maintainer documentation; it is not shipped in npm.
- Prepare `.release/release-notes-vX.Y.Z.md` for the GitHub Release summary when releasing a version. `.release/` is local and ignored by Git.
- Verify with `npm pack . --dry-run --json --registry=https://registry.npmjs.org/` from the repository root that the packed version and bundled `PLUGIN_GUIDE.md`/locale content match the intended release.

Do not defer package documentation or marketplace copy to a follow-up commit after tagging. If an omission is discovered after a tag or npm publication, keep the tag immutable and ship the correction in a new patch version.

## Versioning and release tags

- Every released version must have a Git tag on the exact commit for that version.
- The version lives in the root `package.json`. A version bump is its own release-prep commit; the annotated tag for `X.Y.Z` must be named `vX.Y.Z` and point to that same commit.
- Never move, delete, or reuse a version tag. If a tagged release needs a fix, bump to a new patch version and tag the new commit instead of adding commits under the old tag.
- Push the release-prep commit first, then push its tag. Verify that the tagged commit's root `package.json` contains the tag's version.

## npm publication and plugin marketplace

- Publish from the tagged release commit with `npm publish . --access public --registry=https://registry.npmjs.org/` from the repository root (`npm pack .` produces the same tarball that `.github/workflows/publish.yml` builds under `.release/npm/`). npm publishes the `HEAD` recorded by Git as `gitHead`, not a separately supplied tag, so first verify `git rev-parse HEAD` equals `git rev-parse vX.Y.Z^{}`. If `main` has moved on to later documentation commits, publish from a clean checkout/worktree detached at `vX.Y.Z`; do not publish from an ahead `main` and expect `gitHead` to equal the tag. npm publication requires the maintainer to complete the interactive one-time-password/authentication step; a non-interactive `EOTP` failure with exit code `1` means the version was not accepted. Never ask for or record the code.
- After publishing, verify `npm view @sirnple/dsh-provider-hub version dist-tags gitHead time --json --registry=https://registry.npmjs.org/`, the published tarball integrity, and `npm view @sirnple/dsh-provider-hub@X.Y.Z readme`. Confirm `gitHead` matches the version tag. Create/upload the GitHub Release artifact for the same tag and version when the repository release process requires it.
- **Publishing a new npm version does not require a marketplace PR to make the package installable or to update the plugin detail page.** The plugin market and catalog discover versions from npm; after the catalog's next build, the detail page reads the released npm package's `PLUGIN_GUIDE.md` (named by `locale/*.json` `meta.detail`) and `locale/*.json`. Do not duplicate those files into another marketplace repository.
- **Before every release, confirm whether the discovery-page card summary needs updating.** Compare the live summary in `awesome-dsh-plugin/awesome-dsh-plugin` at `data/plugins/sirnple__dsh-provider-hub--plugin.yml` with the capabilities, defaults and limitations in this release. Record the conclusion in `docs/marketplace-guide.md`; if no update is needed, state why.
- **If the card summary needs updating, submit a PR before releasing.** The summary is stored only in the upstream repository, not in this repository's `package.json` or npm README. Update `description.en` and `description.zh` in that YAML only (plus any other explicitly required metadata); do not hand-edit generated README files or add keys to the old `data/screenshots.json`. Record the PR URL, state and any remaining review dependency in `docs/marketplace-guide.md`. Upstream review controls when the PR merges; report it separately from npm publication and never claim the card is updated while the PR is open or closed unmerged.
- npm publication, catalog rebuild and discovery-card PR are separate steps. Report the verified state of each instead of treating one as proof that another succeeded.
