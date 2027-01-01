# Releasing the React Native SDK

One workflow dispatch by a maintainer (`admin` or `maintain`) releases both packages of this
repository, at the same version and under one `vX.Y.Z` tag:

1. `@pleistocent/tracive-sdk-react-native`, from the root;
2. `@pleistocent/tracive-sdk-extended-react-native`, from `extended/`.

The first run needs [a one-off setup on npm](#setup-trusted-publishing).

## Cut a release

All four SDKs share a version, and this one comes after two of them. Kotlin must be on Maven Central
and Swift must have its GitHub release, because the extended package downloads from both.

1. On `main`, in one commit:
   - set `version` in `package.json`, `extended/package.json` and their two `package-lock.json` files,
     and raise the base package's range in the `peerDependencies` of `extended/package.json`;
   - move the entries of `CHANGELOG.md` and `extended/CHANGELOG.md` out of `## [Unreleased]` into a
     `## [X.Y.Z] — YYYY-MM-DD` section. Both need one, even if it only says that the version moves
     with the other package. The two sections become the GitHub release's body;
   - put the SHA-256 of the Swift release's `TraciveReportCore.xcframework.zip` in
     `extended/ios/TraciveReportCore.sha256`.
2. **Actions → Release → Run workflow** on `main`, with `version` = `X.Y.Z`, no `v`. Tick `dry_run` first to run
   every check and pack both packages without publishing or tagging anything.
3. After the release, lock the base package that `extended/` now resolves to, and commit it:

   ```sh
   cd extended
   npm install --package-lock-only --ignore-scripts
   git commit -m "chore(extended): lock the released base SDK" package-lock.json
   ```

   Do not add `--legacy-peer-deps` here: it rewrites the whole lockfile.

| Stage       | What it does                                                                                                                                                   |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `authorize` | Refuses anyone who is not `admin` or `maintain`                                                                                                                |
| `preflight` | Refuses a version that a `package.json` or changelog disagrees with, that is already tagged or on npm, or whose Kotlin artifact or Swift checksum is not there |
| `verify`    | Everything in `ci.yml`, with the pod's Swift sources compared with the Swift tag `X.Y.Z`                                                                       |
| `publish`   | Builds both, publishes the base, waits until npm serves it to anyone, does the same for the extended package, then tags and creates the GitHub release         |

## Setup: trusted publishing

The workflow holds no npm token. npm accepts the publish because it comes from `release.yml` in this
repository, which is [trusted publishing](https://docs.npmjs.com/trusted-publishers). A stored token is
not an alternative: npm [removes direct publishing with one](https://docs.npmjs.com/about-access-tokens)
in January 2027.

An owner sets it up on npmjs.com, **once for each of the two packages**, under Settings → Trusted
publisher → GitHub Actions:

| Field                | Value                                       |
| -------------------- | ------------------------------------------- |
| Organization or user | the owner in this repository's GitHub URL   |
| Repository           | `tracive-sdk-react-native`                  |
| Workflow filename    | `release.yml`                               |
| Environment name     | empty                                       |
| Allowed actions      | tick `npm publish`; it is not on by default |

- **Do it within two days of a real release.** npm drops a new configuration that has not published by
  then, and a dry run does not count.
- npm does not check these values when they are saved. A wrong one shows up as `ENEEDAUTH` or `E404` at
  the publish step.

npm checks the workflow's filename, not its branch, so anyone with write access could dispatch an
edited copy without the `authorize` job. To close that, create a GitHub environment with required
reviewers, name it in the `publish` job, and enter it as the environment name on npm.

## When something goes half-wrong

**Use "Re-run failed jobs" on the same run**, within 30 days. It uses the same commit, skips a package
that npm already serves, and leaves an existing tag or GitHub release alone. That covers:

- the base package was published and the extended one failed;
- npm took longer than ten minutes to serve a version;
- both packages are out, but the tag or the GitHub release is missing.

"Re-run all jobs" and a new dispatch do not work here: `preflight` refuses a version that is already on
npm.

**By hand**, if the run can no longer be re-run. Start from a clean checkout of the commit the run used,
logged in to npm as an owner, and do only the steps that are missing:

```sh
# The extended package, once npm serves the base at X.Y.Z
npm ci --ignore-scripts && npm run build
cd extended
npm ci --ignore-scripts --legacy-peer-deps && npm run setup:local && npm publish --auth-type=web
cd ..

# The tag and the GitHub release, once npm serves both
git tag -a vX.Y.Z -m "@pleistocent/tracive-sdk-react-native and @pleistocent/tracive-sdk-extended-react-native X.Y.Z"
git push origin refs/tags/vX.Y.Z
gh release create vX.Y.Z --title X.Y.Z --notes-file <the two changelog sections> --verify-tag
```

**The extended package cannot be published from that commit**, because its code is at fault. Leave the
base as it is, fix it, and release the next version of both.

**A gate failed before the publish.** Nothing is out. Fix it and dispatch the same version again.

**A broken version reached npm.** Deprecate it with `npm deprecate <package>@X.Y.Z "<why>"` and release
the next one. A version number can never be reused, even after an unpublish.
