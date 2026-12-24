#!/usr/bin/env node
// Lists the changelog entries of the pull requests merged since the last release tag, for the section of the next release:
// by heading, with the number of each pull request. It reads the first-parent commits from the tag to the checked-out
// commit, and the descriptions from GitHub, so it needs a signed-in gh. Usage:
//   node clock-generator/scripts/changelog/entries.js
// What it cannot sort it names: a slot of another form, a pull request with neither an entry nor a none, and a commit without
// a number. An entry that stands in CHANGELOG.md already is marked with its section.
// Exit code: 1 when there is no release tag, or when gh did not give a description.
const childProcess = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { HEADINGS, changelogSlot, entryOf, isNone } = require("./slot.js");

// the title of the pull request, or the subject GitHub gives a merge commit
const RETURN = /^(?:chore: return \d+\.\d+\.\d+ to master(?: \(#\d+\))?|Merge pull request #\d+ from [^/\s]+\/chore\/return-\d+\.\d+\.\d+)$/;

const output = (command, args) => childProcess.execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trimEnd();
const descriptionOf = number => output("gh", ["pr", "view", number, "--json", "body", "--jq", ".body"]);

/** The entries of CHANGELOG.md, as { section, entry } */
function writtenEntries(changelog) {
    let section = "";
    return changelog.split(/\r?\n/).flatMap(line => {
        section = line.match(/^## \[(.+?)\]/)?.[1] ?? section;
        return section && line.startsWith("- ") ? [{ section, entry: line.slice(2).trim() }] : [];
    });
}

/** Whether a line of a slot holds the whole entry, and not the start of a longer one */
const holds = (line, entry) => line.includes(entry) && /^\.?\s*(?:$|[`*"”<])/.test(line.slice(line.indexOf(entry) + entry.length));

function main() {
    const root = output("git", ["rev-parse", "--show-toplevel"]);
    const [tag] = output("git", ["tag", "--merged", "HEAD", "--list", "v[0-9]*", "--sort=-version:refname"]).split("\n");
    if (!tag) {
        console.error("No release tag (v<version>) in the history of this commit. Get the tags: git fetch --tags origin");
        return 1;
    }
    const written = writtenEntries(fs.readFileSync(path.join(root, "CHANGELOG.md"), "utf8"));
    const by_heading = new Map(HEADINGS.map(heading => [heading, []]));
    const by_hand = [];
    const without = [];
    const unnumbered = [];
    const unread = [];

    const log = output("git", ["log", "--first-parent", "--reverse", "--format=%h %s", `${tag}..HEAD`]);
    for (const commit of log.split("\n").filter(Boolean)) {
        const subject = commit.slice(commit.indexOf(" ") + 1);
        if (RETURN.test(subject)) continue;
        // a title can hold the number of an issue before that of the pull request
        const number = [...subject.matchAll(/\(#(\d+)\)/g)].at(-1)?.[1];
        if (!number) {
            unnumbered.push(commit);
            continue;
        }
        const name = `#${number} ${subject}`;
        let slot;
        try {
            slot = changelogSlot(descriptionOf(number));
        } catch (error) {
            unread.push(`${name}\n    ${(error.stderr || error.message).trim()}`);
            continue;
        }
        if (!slot || slot.lines.length === 0) {
            without.push(name);
            continue;
        }
        if (isNone(slot)) continue;
        const entries = slot.lines.map(entryOf);
        if (entries.every(Boolean)) {
            for (const { heading, area, change } of entries) {
                const entry = `${area}: ${change}`;
                const found = written.find(line => line.entry === entry);
                by_heading.get(heading).push(`- ${entry} (#${number})${found ? ` [already in CHANGELOG.md, ${found.section}]` : ""}`);
            }
            continue;
        }
        const lines = slot.text.split("\n");
        const marks = written.filter(({ entry }) => lines.some(line => holds(line, entry)))
            .map(({ section, entry }) => `[already in CHANGELOG.md, ${section}: ${entry}]`);
        by_hand.push([name, ...[...lines, ...marks].map(line => line && `    ${line}`)].join("\n"));
    }

    console.log(`Changelog entries of the pull requests merged since ${tag}`);
    for (const [title, lines] of [
        ...by_heading,
        ["To sort by hand", by_hand],
        ["Neither an entry nor a none", without],
        ["Commits without a pull request number", unnumbered],
        ["Descriptions that gh did not give", unread],
    ]) if (lines.length) console.log(`\n${title}\n${lines.join("\n")}`);
    return unread.length ? 1 : 0;
}

process.exitCode = main();
