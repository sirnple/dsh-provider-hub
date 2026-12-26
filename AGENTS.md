# Repository rules

## Versioning and release tags

- Every released version must have a Git tag on the exact commit for that version.
- The version lives in `plugin/package.json`. A version bump is its own release-prep commit; the annotated tag for `X.Y.Z` must be named `vX.Y.Z` and point to that same commit.
- Never move, delete, or reuse a version tag. If a tagged release needs a fix, bump to a new patch version and tag the new commit instead of adding commits under the old tag.
- Push the release-prep commit first, then push its tag. Verify that the tagged commit's `plugin/package.json` contains the tag's version.
