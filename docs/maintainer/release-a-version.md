---
$schema: urn:oasis:names:tc:dita:xsd:task.xsd
id: release-a-version
---

# Release a version

Release a commit of `master`: the clock generator and the site. The release goes through the branch `prod`. Thus `master`
can change during the test. A fix that cannot wait ships the same way, from `prod`.

## Before you start

- The work to release is on `master`. `master` must be ready to ship.
- The changelog lines of the work are in the section `[Unreleased]` of `CHANGELOG.md`.
- You can make a branch and a pull request. abucnasty merges the release pull request.

## Procedure

1. Choose a commit of `master` and do the UAT on its preview deployment. The summary of the `release.yml` run of that
   commit shows two addresses. Use the address for this commit only: a subsequent push to `master` does not change it.
   The bar at the top of the page shows `preview <hash>`: check that the hash is the start of the commit that you test.

2. Make the branch `release/<slug>` from that commit. For an urgent fix, make it from `prod`, then add the fix as in step 6.

   ```bash
   git fetch origin && git switch -c release/<slug> <commit>
   git merge-base --is-ancestor origin/prod HEAD || git merge origin/prod
   ```

   The second command does nothing when the branch contains `prod`. If not, it merges `prod` into the branch.

3. Set the next version in `clock-generator/package.json` and `clock-generator-ui/package.json`, and in their
   `package-lock.json` files. The two packages must show the same version.

4. In `CHANGELOG.md`, change the section `[Unreleased]` to the new version, with the date. Add an empty section
   `[Unreleased]` above it.

5. Do not make the record again. The record holds no hash of the text of a clock, and the version of the engine is in
   that text only, so the bump moves no file in `clock-generator/record/`.
   If the "Record check" of the pull request shows a difference, stop. Do not merge the pull request.

6. If the UAT shows a fault, merge the fix into `master` first. Then copy only that commit to the release branch. Put its
   changelog line in the section of the version. Push the branch and start its preview.

   ```bash
   git cherry-pick -x <commit of the fix on master>
   git push origin release/<slug>
   gh workflow run preview-release.yml -f branch=release/<slug>
   ```

   The summary of the run shows the address. The address changes only when you start the preview of this branch again.

7. Make sure that the branch contains `prod`, because `prod` can change after step 2. Then open a pull request into
   `prod`. Give it the title `release: x.y.z, <summary>` and use the template `.github/PULL_REQUEST_TEMPLATE/release.md`.

   ```bash
   git fetch origin
   git merge-base --is-ancestor origin/prod HEAD || git merge origin/prod
   git push origin release/<slug>
   gh pr create --base prod --head release/<slug> --title "release: x.y.z, <summary>" --body-file <file>
   ```

8. When the required checks are correct, abucnasty merges the pull request with a merge commit.

   The merge starts `release.yml`. The `release` job makes the tag `v<version>` and the GitHub release, and the
   `production` job deploys the tag to production.

9. If the `release` job stops because GitHub refuses the tag, run the commands that it shows, in a clone.

   ```bash
   git fetch origin prod
   .github/scripts/create-release.sh <version> <commit of the merge>
   gh workflow run release.yml --ref prod
   ```

   This occurs when the workflow files of the release are different from those on `master`.

10. Bring the version and the changelog back to `master`.

    ```bash
    git fetch origin && git switch -c chore/return-<version> origin/master
    git merge origin/prod
    ```

    In `CHANGELOG.md`, keep the section of the version, and below `[Unreleased]` only the lines that are not released. If a
    different file has a conflict, keep the text of `master`. Then make sure that `git diff --stat origin/master` shows
    only `CHANGELOG.md` and the four version files.

    Read the changelog against `prod` also, because Git can put a new line of `master` into the section of the version
    without a conflict. The command must show differences below `[Unreleased]` only.

    ```bash
    git diff origin/prod -- CHANGELOG.md
    ```

11. Open a pull request into `master` with the title `chore: return <version> to master`. Put `Closes #n` in its text
    for each issue that the release closes: GitHub closes an issue only from a pull request into `master`. Merge it with
    a merge commit.

    CAUTION: Do not squash this pull request. If you do, the next release has a conflict with `prod`.

## Result

The site of the users has the version, and `master` contains `prod`. If the version is not new, the `release` job stops
with an error.
The `production` job starts also when the `tests` job did not start because a pull request passed the tests
on the same files. Check that the job ran in the run: a skipped job there is a fault.

## Related information

- [How the site is published](site-and-sidecar-publishing.md)
- [Releasing](../../CONTRIBUTING.md#releasing) in CONTRIBUTING.md
