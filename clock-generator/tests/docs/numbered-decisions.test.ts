// A text of this repository says in words what was decided. The number of a ruling, a decision or a question points into
// notes that a reader of the repository cannot open, so no tracked text file may name one.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '../../..');

/** What may stand between the word and its number: a space or hyphen, or a line break with a comment marker after it */
const GAP = String.raw`(?:-|[ \t]+|[ \t]*\r?\n[ \t]*(?:\/\/|\*|--|#)?[ \t]*)`;
/** "ruling N", "decisions N", "question (N)", "decision DN" and "ruling-N", where N is a number, or a Q with three digits or more */
const NUMBERED = new RegExp(String.raw`\b(?:ruling|decision|question)s?${GAP}\(?#?[A-Z]?\d+\b|\bQ\d{3,}\b`, 'gi');
/** Long lines of data, such as a blueprint string */
const DATA_LINE = /[A-Za-z0-9+/=]{200,}/g;

/** The numbered decisions a text names, with their lines */
function numberedIn(text: string, file: string): string[] {
    const prose = text.replace(DATA_LINE, '');
    return Array.from(prose.matchAll(NUMBERED), match =>
        `${file}:${prose.slice(0, match.index).split('\n').length}: "${match[0].replace(/\s+/g, ' ')}": say in words what was decided`);
}

/** The tracked text files that are in the working tree; git tells text from binary, and lock files are left out */
function trackedText(): string[] {
    return execFileSync('git', ['-C', ROOT, 'grep', '-Ilz', '-e', '', '--', ':!*.lock', ':!*package-lock.json'], { encoding: 'utf8', maxBuffer: 1 << 26 })
        .split('\0').filter(file => file !== '');
}

it('names no ruling, decision or question by its number', () => {
    const files = trackedText();
    expect(files.length).toBeGreaterThan(0);
    expect(files.flatMap(file => numberedIn(fs.readFileSync(path.join(ROOT, file), 'utf8'), file))).toEqual([]);
});

// checks the checker: the numbers are filled in, so that this file passes its own check
it.each(['ruling', 'Decision', 'questions'])('finds a numbered %s in each form', word => {
    for (const text of [`${word} ${12}`, `${word}-${12}`, `(${word} #${12})`, `${word} (${12})`, `${word} D${3}`, `// by ${word}\n// ${12}`]) {
        expect(numberedIn(text, 'a.ts'), text).toHaveLength(1);
    }
});

it('finds a question number of its own and leaves other numbers alone', () => {
    expect(numberedIn(`one\ntwo Q${123}`, 'a.ts')).toEqual([`a.ts:2: "Q${123}": say in words what was decided`]);
    expect(numberedIn('issue #152, cell Q15, the decision of 2026-10-14, 3 questions, a ruling on 2 belts', 'a.ts')).toEqual([]);
});
