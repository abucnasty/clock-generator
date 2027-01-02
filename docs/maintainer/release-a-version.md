---
$schema: urn:oasis:names:tc:dita:xsd:task.xsd
id: release-a-version
---

# Release a version

Release a commit of `master`: the clock generator and the site. The release goes through the branch `prod`. Thus `master`
can change during the test. A fix that cannot wait ships the same way, from `prod`.

## Before you start

- The work to release is on `master`. `master` must be ready to ship.
- The changelog entries of the work are in the descriptions of its pull requests. `gh` is signed in and can read them.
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

3. Set the next version in the two packages.

   ```bash
   npx -y npm@11.21.3 version <version> --workspaces --no-git-tag-version --package-lock-only
   ```

   The command changes `version` in `clock-generator/package.json` and in `clock-generator-ui/package.json`, and the two
   entries of these packages in the `package-lock.json` of the root folder. Make sure that `git diff` shows these four
   lines and no other line. The `package.json` of the root folder has no version.

4. List the changelog entries of the pull requests that were merged since the last release.

   ```bash
   node clock-generator/scripts/changelog/entries.js
   ```

   In `CHANGELOG.md`, add a section for the new version, with the date, below `[Unreleased]`. Move the lines that are
   below `[Unreleased]` into it, and keep `[Unreleased]` empty. Then add the entries of the list, and merge them all into
   the few themes that a user notices. Sort by hand what the list cannot sort. Do not add an entry that the list marks
   as `already in CHANGELOG.md`. For an urgent fix, write only the entry of the fix.

5. Do not make the record again. The record holds no hash of the text of a clock, and the version of the engine is in
   that text only, so the bump moves no file in `clock-generator/record/`.
   If the "Rec summary" of the pull request shows a difference in the record, stop. Do not merge the pull request.
   A warning about simulated ticks in the same summary does not stop the release.

6. If the UAT shows a fault, merge the fix into `master` first. Then copy only that commit to the release branch. Write the
   entry from its description in the section of the version. Push the branch and start its preview.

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

8. Make `clock-generator/ci/record-ticks.json` again when the checks `Rec 1/2` and `Rec 2/2` of this pull request are
   complete. The pull request goes into `prod`, so its Test run generates every recorded build. The job files are the
   artifacts `record-jobs-1` and `record-jobs-2` of that run. Use two new folders.

   ```bash
   gh run download <run> -p 'record-jobs-*' -D <shards>
   python3 clock-generator/scripts/blast/shard.py merge <jobs> <shards>/record-jobs-*
   python3 clock-generator/scripts/blast/record.py ticks --release <version> <jobs>
   ```

   Commit the file and push the branch. The checks start again. If a fix comes after this step, do this step again.

9. When the required checks are correct, abucnasty merges the pull request with a merge commit.

   The merge starts `release.yml`. The `release` job makes the tag `v<version>` and the GitHub release, and the
   `production` job deploys the tag to production.

10. If the `release` job stops because GitHub refuses the tag, run the commands that it shows, in a clone.

    ```bash
    git fetch origin prod
    .github/scripts/create-release.sh <version> <commit of the merge>
    gh workflow run release.yml --ref prod
    ```

    This occurs when the workflow files of the release are different from those on `master`.

11. Bring the version and the changelog back to `master`.

    ```bash
    git fetch origin && git switch -c chore/return-<version> origin/master
    git merge origin/prod
    git checkout origin/prod -- CHANGELOG.md
    ```

    The last command brings `CHANGELOG.md` back as `prod` has it. If a different file has a conflict, keep the text of
    `master`. Then make sure that `git diff --stat origin/master` shows only `CHANGELOG.md`, the three version files
    and `clock-generator/ci/record-ticks.json`.

    Make sure that no unreleased line gets lost. The first command shows what `master` changed in the changelog and `prod`
    does not have. If it adds a line below `[Unreleased]`, put that line back there. The second command must then show
    only such lines. Commit the result.

    ```bash
    git diff origin/prod...origin/master -- CHANGELOG.md
    git diff origin/prod -- CHANGELOG.md
    ```

12. Open a pull request into `master` with the title `chore: return <version> to master`. Put `Closes #n` in its text
    for each issue that the release closes: GitHub closes an issue only from a pull request into `master`. Merge it with
    a merge commit.

    CAUTION: Do not squash this pull request. If you do, the next release has a conflict with `prod`.

## Result

The site of the users has the version, and `master` contains `prod`. If the version is not new, the `release` job stops
with an error.
The `production` job starts also when the `tests` job did not start because the release pull request passed the tests
on the same files. Check that the job ran in the run: a skipped job there is a fault.

## Related information

- [How the site is published](site-and-sidecar-publishing.md)
- [Redeploy the site by hand](redeploy-the-site-by-hand.md)
- [Workflow variables and secrets](workflow-variables-and-secrets.md)
- [Pull requests](../../CONTRIBUTING.md#pull-requests) in CONTRIBUTING.md
