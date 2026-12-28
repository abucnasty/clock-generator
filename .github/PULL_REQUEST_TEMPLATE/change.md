## Summary

{two to five whole sentences. First what the change does for the user, or what was wrong. Then how it was and how it is, "Previously ... Now ...", with the reason. A sketch (pseudocode, call tree, file tree or diff) only when it shows more than the sentences. What else a reviewer needs goes below in a `<details>` block, also in whole sentences}

## Evidence

{the best there is, each result a whole sentence with its comparison, such as "after 62 ticks the chest has 94 scrap, previously 61": game recording against the simulator, the test that failed and now passes, the jobs the blast moved, a UI screenshot right after the sentence it shows}

factorio: {what ran, or not run}

## Impact

**Door:** {two-way | one-way: what cannot be undone}
**Affects:** {whose builds, saved configs, CI time, or none}

**Blast:** {ci: Rec summary (it passed and no record file changed: proves that the recorded builds are unchanged, not other builds, the text in blueprints or the time of Generate) | zero-change | N jobs moved, listed | selective: jobs | not run: reason}
**Changelog:** {none: no user impact, or one line below for each entry}
- {Added|Changed|Fixed|Removed}: {simulation|generation|blueprint|ui}: {the change}
**Version:** none
