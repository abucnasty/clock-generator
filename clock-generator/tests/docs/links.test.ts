// Every relative link of the repository's Markdown names a file or folder that exists. The test reads each tracked
// Markdown file (`git ls-files '*.md'`), inline links and images (`[text](target)`) as well as reference definitions
// (`[label]: target`), and resolves each target against the file's folder. It leaves out fenced code, code spans,
// targets with a scheme (`https:`, `mailto:`), targets that start with `/`, and links to an anchor of the same file.
// Anchors themselves are not checked: `simulator.md#lanes` passes when `simulator.md` exists.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '../../..');

interface Link {
    line: number;
    target: string;
}

const DEFINITION = /^ {0,3}\[([^\]]+)\]:[ \t]*(<[^>]*>|\S+)?/;
const FENCE = /^\s*(`{3,}|~{3,})(.*)$/;
const TITLE = /^\s*(?:"[^"]*"|'[^']*'|\([^)]*\))/;

/**
 * The destination of an inline link that starts at `start`, just after its `](`, as written, or undefined when no `)`
 * closes it. A destination is `<...>`, or a run without spaces whose parentheses balance (`missing(v1).md`); a backslash
 * escapes the next character. A title may follow it.
 */
function inlineDestination(line: string, start: number): string | undefined {
    let at = start;
    while (line[at] === ' ' || line[at] === '\t') at++;
    let target = '';
    if (line[at] === '<') {
        const end = line.indexOf('>', at);
        if (end < 0) return undefined;
        target = line.slice(at, end + 1);
        at = end + 1;
    } else {
        let depth = 0;
        for (; at < line.length; at++) {
            const char = line[at];
            if (char === '\\' && at + 1 < line.length) {
                target += line[++at];
                continue;
            }
            if (/\s/.test(char)) break;
            if (char === '(') depth++;
            else if (char === ')' && depth-- === 0) break;
            target += char;
        }
    }
    const rest = line.slice(at).replace(TITLE, '');
    return /^\s*\)/.test(rest) ? target : undefined;
}

/** The inline link and image targets of a line, as written */
function inlineTargets(line: string): string[] {
    const targets: string[] = [];
    for (let at = line.indexOf(']('); at >= 0; at = line.indexOf('](', at + 2)) {
        const target = inlineDestination(line, at + 2);
        if (target !== undefined) targets.push(target);
    }
    return targets;
}

/**
 * The relative link targets of a Markdown text, with their lines; fenced code and code spans left out. A fence closes only
 * on a fence of its own character, at least as long, with nothing after it.
 */
function relativeLinks(text: string): Link[] {
    const links: Link[] = [];
    const lines = text.split('\n');
    let fence: string | undefined;
    lines.forEach((raw, index) => {
        const marker = FENCE.exec(raw);
        if (fence !== undefined) {
            if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && marker[2].trim() === '') fence = undefined;
            return;
        }
        if (marker && !(marker[1][0] === '`' && marker[2].includes('`'))) {
            fence = marker[1];
            return;
        }
        const line = raw.replace(/(`+)[\s\S]*?\1/g, '');
        const found = inlineTargets(line).map(target => ({ line: index + 1, target }));
        const definition = DEFINITION.exec(line);
        // a footnote ([^1]: text) is not a link
        if (definition && !definition[1].startsWith('^')) {
            if (definition[2] !== undefined) found.push({ line: index + 1, target: definition[2] });
            else {
                // the destination may stand on the next line
                const next = /^\s*(<[^>]*>|\S+)/.exec(lines[index + 1] ?? '');
                if (next) found.push({ line: index + 2, target: next[1] });
            }
        }
        for (const { line: at, target: written } of found) {
            const target = written.replace(/^<(.*)>$/, '$1');
            if (target === '' || target.startsWith('#') || target.startsWith('/')) continue;
            if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
            links.push({ line: at, target });
        }
    });
    return links;
}

/** The links of a Markdown text in `folder` whose target file or folder does not exist, as `file:line -> target` */
function deadLinks(text: string, folder: string, name: string): string[] {
    return relativeLinks(text)
        .filter(({ target }) => {
            const file = decodeURIComponent(target.replace(/[#?].*$/, ''));
            return !fs.existsSync(path.resolve(folder, file));
        })
        .map(({ line, target }) => `${name}:${line} -> ${target}`);
}

function trackedMarkdown(): string[] {
    return execFileSync('git', ['ls-files', '-z', '*.md'], { cwd: ROOT, encoding: 'utf8' })
        .split('\0')
        .filter(file => file !== '');
}

function repositoryLinks(): { file: string; links: Link[] }[] {
    return trackedMarkdown().map(file => ({ file, links: relativeLinks(fs.readFileSync(path.join(ROOT, file), 'utf8')) }));
}

describe('relative links in Markdown', () => {
    it('name a file or folder that exists, in every tracked Markdown file', () => {
        const files = trackedMarkdown();
        expect(files.length).toBeGreaterThan(0);
        const dead = files.flatMap(file =>
            deadLinks(fs.readFileSync(path.join(ROOT, file), 'utf8'), path.dirname(path.join(ROOT, file)), file));
        expect(dead).toEqual([]);
    });

    it('accept a link to a folder that exists', () => {
        const folders = repositoryLinks().flatMap(({ file, links }) => links
            .map(({ line, target }) => ({ at: `${file}:${line}`, to: path.resolve(ROOT, path.dirname(file), target.replace(/[#?].*$/, '')) }))
            .filter(({ to }) => fs.existsSync(to) && fs.statSync(to).isDirectory()));
        expect(folders.length).toBeGreaterThan(0);
    });

    // checks the checker: a hand-written text, resolved against this test's folder
    it('find the one dead inline link of a text, and nothing in its fence, URL, anchor, image, folder or code span', () => {
        const text = [
            '# A topic',
            '',
            '```md',
            '[in a fence](no-such-file-in-a-fence.md)',
            '```',
            '',
            'A [URL](https://example.com/no-such-page.md), a [mail](mailto:someone@example.com) and an',
            '[anchor of this file](#a-topic). An ![image](user-labels.test.ts "a title") and a [folder](../../docs/).',
            'An [anchor elsewhere](avoid-words.test.ts#top) and a code span: `[not a link](no-such-file-in-code.md)`.',
            'A [rooted link](/no-such-root-file.md) is left out.',
            'The [dead one](no-such-file.md) is found.',
        ].join('\n');
        expect(deadLinks(text, __dirname, 'topic.md')).toEqual(['topic.md:11 -> no-such-file.md']);
    });

    it('find the one dead reference definition of a text', () => {
        const text = [
            'See the [checks][live], the [gone file][dead] and the note[^1].',
            '',
            '[live]: user-labels.test.ts',
            '[dead]: no-such-reference.ts',
            '[site]: https://example.com/no-such-page.md',
            '[^1]: A footnote, not a link.',
        ].join('\n');
        expect(deadLinks(text, __dirname, 'topic.md')).toEqual(['topic.md:4 -> no-such-reference.ts']);
    });

    it('read a target with parentheses whole', () => {
        const text = [
            'The [first version](missing(v1).md) and the [second](missing(v2).md "a (title)") are gone.',
            'The [checks](user-labels.test.ts) (a note in parentheses) are here.',
        ].join('\n');
        expect(deadLinks(text, __dirname, 'topic.md')).toEqual(['topic.md:1 -> missing(v1).md', 'topic.md:1 -> missing(v2).md']);
    });

    it('read a reference destination on the line after its label', () => {
        const text = [
            'See the [checks][live] and the [gone file][dead].',
            '',
            '[live]:',
            '  user-labels.test.ts',
            '[dead]:',
            '  no-such-next-line.ts',
        ].join('\n');
        expect(deadLinks(text, __dirname, 'topic.md')).toEqual(['topic.md:6 -> no-such-next-line.ts']);
    });

    it('read nothing inside a fence, whatever the length of the fences inside it', () => {
        const text = [
            '````md',
            '```md',
            '[inside](no-such-file-inside.md)',
            '```',
            '[still inside](no-such-file-still-inside.md)',
            '````',
            '~~~~',
            '~~~',
            '[in a tilde fence](no-such-file-in-tildes.md)',
            '~~~~',
            'The [dead one](no-such-file-after.md) is found.',
        ].join('\n');
        expect(deadLinks(text, __dirname, 'topic.md')).toEqual(['topic.md:11 -> no-such-file-after.md']);
    });
});
