## Overview

{two to four whole sentences: what this release changes for the user, in the order simulation, generation, blueprint, ui}

## Shipped

{one line per merged pull request, from `git log --first-parent --format='- %s' <last tag>..`. An urgent fix: only the fixes}

**Version and date:** {generator version, the dated changelog section}

## Checklist

- [ ] Into `prod`, from {the commit of `master` | `prod`}, and with these fixes copied after it: {commits, or none}
- [ ] The branch contains `prod`: `git merge-base --is-ancestor origin/prod HEAD`
- [ ] UAT on the preview of that commit or of this branch: {address, who tested which builds, and when}
- [ ] Generator bumped in `clock-generator` and `clock-generator-ui`, with their two entries in `package-lock.json`
- [ ] Dated changelog section written from the entries of the pull requests
- [ ] Record: no file in `clock-generator/record/` differs from the commit this branch was made from
- [ ] `clock-generator/ci/record-ticks.json` made again from the job files of this pull request's record run
- [ ] Merge with a merge commit, then return `prod` to `master` the same way, with `Closes #n` there for: {issues, or none}

## Impact

**Door:** {two-way | one-way: what cannot be undone}
**Affects:** {whose builds, saved configs, or none}
