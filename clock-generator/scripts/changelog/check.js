#!/usr/bin/env node
// Checks one pull request: only a release into prod and the return of a release change CHANGELOG.md, and every other
// pull request gives its entries, or a none, in the Changelog slot of its description (CONTRIBUTING.md, Changelogs).
// It needs no npm ci. Usage, with everything in environment variables:
//   BASE_BRANCH, HEAD_BRANCH   the branches of the pull request
//   DESCRIPTION                its description
//   CHANGELOG_CHANGED          true or false: whether it changes CHANGELOG.md
//   node clock-generator/scripts/changelog/check.js
// Exit code: 0 correct, 1 something to correct in the pull request, 2 a variable is missing.
const { avoidedIn, publishedWords } = require("../docs/avoid-words.js");
const { NONE, FORM, changelogSlot, entryOf, isNone } = require("./slot.js");

const MAX_WORDS = 15;
const HOW = `Write \`**Changelog:** ${NONE}\`, or below \`**Changelog:**\` one line for each entry: \`${FORM}\`.`;

const changesChangelog = (base, head) => base === "prod" || (base === "master" && /^chore\/return-\d+\.\d+\.\d+$/.test(head));

/** What is wrong with the words of an entry */
function wordProblems(line, { area, change }, { words, allowed }) {
    const problems = [];
    const count = change.split(/\s+/).length;
    if (count > MAX_WORDS) problems.push(`"${line}" has ${count} words after the area. Use at most ${MAX_WORDS}.`);
    // the dot of a version or a number is not a full stop
    if (/\.[^\w\s]*(?:\s|$)/.test(change)) problems.push(`"${line}" has a full stop. Remove it.`);
    for (const { word, term } of avoidedIn(`${area}: ${change}`, words, allowed)) {
        problems.push(`"${line}" uses "${word}". The glossary's entry ${term} replaces this word.`);
    }
    return problems;
}

function descriptionProblems(description) {
    const slot = changelogSlot(description);
    if (!slot) return [`The description has no Changelog slot. ${HOW}`];
    if (slot.lines.length === 0) return [`The Changelog slot is empty. ${HOW}`];
    if (isNone(slot)) return [];
    const published = publishedWords();
    return slot.lines.flatMap(line => {
        const entry = entryOf(line);
        return entry ? wordProblems(line, entry, published) : [`"${line}" is not an entry. ${HOW}`];
    });
}

function main({ BASE_BRANCH, HEAD_BRANCH, DESCRIPTION = "", CHANGELOG_CHANGED }) {
    if (!BASE_BRANCH || !HEAD_BRANCH) {
        console.error("Set BASE_BRANCH and HEAD_BRANCH to the branches of the pull request.");
        return 2;
    }
    if (changesChangelog(BASE_BRANCH, HEAD_BRANCH)) {
        console.log("A release or the return of one: it may change CHANGELOG.md and needs no Changelog slot.");
        return 0;
    }
    if (!["true", "false"].includes(CHANGELOG_CHANGED)) {
        console.error("Set CHANGELOG_CHANGED to true or false.");
        return 2;
    }
    const problems = descriptionProblems(DESCRIPTION);
    if (CHANGELOG_CHANGED === "true") {
        problems.unshift("Take the change of CHANGELOG.md out of this pull request, and write its entries in the description. "
            + "Only a release into prod, or its return into master from chore/return-<version>, changes that file.");
    }
    // GitHub decodes %0A in an annotation, so a % of the description is escaped
    for (const problem of problems) console.log(`::error::${problem.replaceAll("%", "%25")}`);
    if (problems.length === 0) console.log("The Changelog slot is correct.");
    return problems.length ? 1 : 0;
}

process.exitCode = main(process.env);
