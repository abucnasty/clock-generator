---
$schema: urn:oasis:names:tc:dita:xsd:concept.xsd
id: site-and-sidecar-publishing
---

# How the site is published

`release.yml` releases the clock generator and deploys the site to Cloudflare, at <https://clock.abucnasty.dev>.
It starts the tests of `test.yml` first, unless a different run already passed them on the same files (see
[Tests that already passed](#tests-that-already-passed)). If a test is not correct, the
workflow does not release or deploy.

## A push to master

Each push to `master` starts Test and Release. Test checks the pushed commit. Release waits for this Test run, and uploads the
preview when the run passed. If the run did not pass, Release runs the tests itself first.

The `preview-build` job of `release.yml` builds `master` without secrets. It restores the shipping WebAssembly module and
`node_modules` read-only from the exact cache entries of `master`, and rebuilds cleanly when an entry is missing or invalid.
The `preview` job has the secrets of the `cloudflare` environment and uploads the built files as a version of the Worker that is not
deployed, with `wrangler versions upload --preview-alias master`. Its address is
`master-clock-generator.<account subdomain>.workers.dev`, and each push moves it to the new commit. The summary of the
workflow run shows it, and also an address for that commit only, which does not move. A preview does not change the
site of the users. The UAT of a release uses the address for the commit. Cloudflare keeps the 100 newest versions, and
older ones for 30 days.

The page of the preview has a thin bar at the top: `preview <hash>`. The hash is the first seven characters of the
commit that the preview was built from. The build of the `preview-build` job sets the variable `PREVIEW_COMMIT` for this. The
build of the `production` job does not set it, so the site of the users has no bar.

The same variable adds `Compare with Backward Scheduling` to the ⋮ menu of a preview. It is off on every visit. The browser check
(`npm run test:browser`) fails when a build without the variable has this item or its words.

## A preview of a release or feature branch

A release branch that has more than a commit of `master`, for example a fix, gets a preview from `preview-release.yml`.
A feature branch gets its preview from the same workflow.
Start it by hand on `master`, with the branch as its input. Its address is
`release-<slug>-clock-generator.<account subdomain>.workers.dev`, or
`feature-<slug>-clock-generator.<account subdomain>.workers.dev` for a feature branch. It changes only when you start the workflow again for
that branch.

The `build` job builds the branch and has no secrets. It restores the shipping WebAssembly module and `node_modules`
read-only from the exact cache entries of `master` when the branch matches `master`, never writes to the cache, and
rebuilds cleanly on a miss or an invalid file. The `upload` job has the secrets. It uploads the files that the
`build` job made, with `wrangler.jsonc` from `master`, and runs no code of the branch.

## Tests that already passed

The `tests` job of `release.yml` takes about 6.5 minutes. To save the time, the `lookup` job starts first and looks for a run of
`test.yml` that passed on the same files, with the Rust core compiled the way that ships. It runs `.github/scripts/tested-tree.sh`,
which gets the Git tree of the pushed commit.

**A push to `prod`.** The run is that of the release pull request. Each run of `test.yml` on a pull request to `prod` uploads a small
artifact with the name `tested-shipping-tree-<tree>`, where `<tree>` is the Git tree of the merge commit that the run tested. The
artifact stays for 14 days. The script accepts the artifact only if all these are true:

- The artifact has not expired.
- Its workflow run is `.github/workflows/test.yml`, on the event `pull_request`, and it passed.
- The head repository of the run is this repository. A pull request from a fork can change the workflow and upload a
  false artifact, so the script does not trust it.

A run without the generation or record tests because the pull request changed documentation only is accepted. The
pull request passed under that rule.

**A push to `master`.** The run is the Test run of the same push. The script looks for the tree in the newest 100 runs of `test.yml` for
a push to `master`. The two workflows start at the same time, so the `lookup` job waits until the Test run is complete, for 40 minutes
at most.

A pull request to `master` does not count. It can test a quick build of the Rust core, which is not the file that ships. It uploads no
artifact. If its base changes to `prod` later, its earlier runs do not count, and `release.yml` runs the tests. A run by hand does not
count, because it can leave out the generation tests.

The script shows `tested` or `not tested` with the reason in the summary of the `lookup` job.

If the tree is tested, the `tests` job does not start. The `release` and `preview` jobs start when the tests passed, or
when they did not start because the tree is tested. They do not start when the tests failed or were cancelled. If the
script finds no such run, or cannot read GitHub, the tests run.

The `production` job needs the `release` job, and the two run on `prod` only. `production` starts when the `release` job succeeded, also when the
`tests` job did not start because the tree is tested. It does not start when the `release` job failed, was skipped or
was cancelled. Its `if` line has a status function (`!cancelled()`) for this reason. Without one, GitHub adds
`success()`, and a `tests` job that did not start would stop this job. The test
`clock-generator/tests/scripts/release-workflow.test.ts` checks that each job of `release.yml` that needs another job has
a status function. It also checks that `PREVIEW_COMMIT` is set on the build line of the `preview-build` job and nowhere else in `release.yml`.

A manual Release run always runs its tests. The `production` job compiles the Rust core itself with `npm run build`, from the
commit that it deploys, and uses no cache.

## Which merges release

Only a push to `prod` releases the clock generator and deploys the site to production. `prod` is a protected branch: only
the merge of a pull request changes it. This **release pull request** comes from a branch `release/<slug>`, which starts at
a commit of `master`, or at `prod` for a fix that cannot wait. The names and titles do not matter to the workflow.
A merge into `master` has a preview deployment and no release.

The release branch contains `prod` when its pull request opens. Thus the merge has no conflict, and its files are those
that the pull request tested. GitHub does not make sure of this: it is a step of the procedure. If `prod` changed after the
checks, the files of the merge are new, and `release.yml` runs its tests before it releases. After the release, a pull request brings `prod` back into `master` with a merge commit.

## A new version

The clock generator and its UI have one version, in `clock-generator/package.json` and
`clock-generator-ui/package.json`. The two files must show the same version. If they do not, the `release` job stops
with an error.

After a push to `prod`, when the version has no GitHub release, `release.yml` does these steps:

1. The `release` job makes the GitHub release `v<version>` and its tag, at the commit of the push. The release notes
   are the section of the version in `CHANGELOG.md`. If that section is not there, the `release` job stops with an error.
   `.github/scripts/create-release.sh` does this step.
2. The `production` job deploys the commit of the tag to production: the site of the users.

If the version of the clock generator is not new, the `release` job stops with an error that gives the version. Such a
merge releases nothing.

GitHub does not let the token of a workflow make a tag at a commit whose workflow files are different from those on
`master`. Then the `release` job stops, nothing is deployed, and the job shows the commands to run by hand.

`release.yml` does one run at a time for each branch. Thus two pushes cannot release or deploy in an incorrect sequence.

## Cloudflare

The site is the Cloudflare Worker `clock-generator`. It has no code: it serves the files of `npm run build` in
`clock-generator-ui/dist` as static assets. Its configuration is `clock-generator-ui/wrangler.jsonc`. The custom domain
`clock.abucnasty.dev` is on the zone `abucnasty.dev` of the same Cloudflare account. The Worker has no `workers.dev`
address. Only `release.yml` deploys the site to the users: Cloudflare does not deploy from git.

The site has one page, `/`. A shared build is in the hash of the address, thus an unknown path gets the status 404.
`clock-generator-ui/public/_headers` gives the files in `/assets/` a cache time of one year, because Vite puts a hash of
the content in their names. All other files, `index.html` too, keep the default of Cloudflare: the browser asks for
each change.

## The old address

Up to 0.28.1, the site was on Vercel, at `https://clock-generator-self.vercel.app`. Blueprints from those versions and
the sidecar 0.15.1 and older show that address. The workflows do not deploy to Vercel. `vercel.json` has only a redirect
of each path at the old address to the same path at the new address, and a manual deployment puts it on Vercel (see
[Move the site to Cloudflare](move-the-site-to-cloudflare.md)). A browser keeps the hash of the address through a
redirect, thus an old shared link opens its build at the new address.

The browser keeps **Your configurations** and the settings for each address. The builds that a user saved at the old address do
not move to the new address.

## No rollback

Rollback is not available. A start of `release.yml` by hand deploys the latest released tag again. It cannot deploy a
previous version. Users get a change only in a new version.

## Related information

- [Release a version](release-a-version.md)
- [Redeploy the site by hand](redeploy-the-site-by-hand.md)
- [Move the site to Cloudflare](move-the-site-to-cloudflare.md)
- [Workflow variables and secrets](workflow-variables-and-secrets.md)
