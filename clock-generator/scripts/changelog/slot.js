// Reads the Changelog slot of a pull request's description: the entries that CONTRIBUTING.md (Changelogs) describes, or a none.
// The check of a pull request (check.js) and the list for a release (entries.js) share it.
const { proseLines } = require("../docs/avoid-words.js");

const HEADINGS = ["Added", "Changed", "Fixed", "Removed"];
const AREAS = ["simulation", "generation", "blueprint", "ui"];
const NONE = "none: no user impact";
const FORM = `- <${HEADINGS.join("|")}>: <${AREAS.join("|")}>: <change>`;

const ENTRY = new RegExp(`^- (${HEADINGS.join("|")}): (${AREAS.join("|")}): (\\S.*)$`);
const LABEL = /^\*\*Changelog:\*\*/;
// the next slot or section; a changelog heading (### Added, **Added:**) belongs to the slot
const NEXT = new RegExp(`^(?:#{1,6}\\s+(?!(?:${HEADINGS.join("|")})\\s*$)|\\*\\*(?!(?:${HEADINGS.join("|")}):)[^*]+:\\*\\*)`);
const NAMES_AREA = new RegExp(`(?<![\\w-])(?:${AREAS.join("|")})\`?: `);

/** The lines that have to be entries: a closing paragraph after a blank line is not one, but no entry after it is missed */
function entryLines(content) {
    const paragraphs = content.split(/\n\s*\n/).map(text => text.trim()).filter(Boolean);
    let kept = 1;
    for (let index = 1; index < paragraphs.length; index += 1) {
        const list_goes_on = index === kept && /^[-*+] /.test(paragraphs[index]);
        if (list_goes_on || NAMES_AREA.test(paragraphs[index])) kept = index + 1;
    }
    return paragraphs.slice(0, kept).flatMap(text => text.split("\n")).map(line => line.trimEnd());
}

/** The slot of a description, or undefined: its text as it is and its lines */
function changelogSlot(description) {
    const lines = description.split(/\r\n|\r|\n/);
    const prose = proseLines(lines.join("\n"));
    const texts = prose.filter(([, line]) => LABEL.test(line)).map(([start]) => {
        const next = prose.find(([number, line]) => number > start && NEXT.test(line));
        return lines.slice(start - 1, next ? next[0] - 1 : undefined).join("\n").trimEnd();
    });
    if (texts.length === 0) return undefined;
    return { text: texts.join("\n"), lines: texts.flatMap(text => entryLines(text.replace(LABEL, ""))) };
}

/** An entry line as { heading, area, change }, or undefined when it has another form */
function entryOf(line) {
    const match = line.match(ENTRY);
    return match ? { heading: match[1], area: match[2], change: match[3] } : undefined;
}

const isNone = slot => slot.lines.length === 1 && slot.lines[0] === NONE;

module.exports = { HEADINGS, NONE, FORM, changelogSlot, entryOf, isNone };
