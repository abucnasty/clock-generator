// Every relative link of the repository's Markdown names a file or folder that exists. The test reads each tracked
// Markdown file (`git ls-files '*.md'`), inline links and images (`[text](target)`) as well as reference definitions
// (`[label]: target`), and resolves each target against the file's folder. It leaves out fenced code, code spans,
// targets with a scheme (`https:`, `mailto:`), targets that start with `/`, and links to an anchor of the same file.
// Anchors themselves are not checked: `simulator.md#lanes` passes when `simulator.md` exists.
// The reader is hand-written and fails closed: a link form it cannot read for sure (a destination over several lines, a
// fence or a reference definition inside a block quote, a reference definition with no destination, a fence that does not
// close, a relative HTML `href` or `src`) fails the test as `file:line: unsupported link form (...)`, never a silent skip.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '../../..');

interface Link {
    line: number;
    target: string;
}

/** A form the reader cannot read for sure, at its line */
interface Unsupported {
    line: number;
    form: string;
}

/** A reference definition, also on the line of a list marker */
const DEFINITION = /^\s*(?:(?:[-*+]|\d+[.)])\s+)?\[([^\]]+)\]:[ \t]*(<[^>]*>|\S+)?/;
const FENCE = /^\s*(`{3,}|~{3,})(.*)$/;
const TITLE = /^\s*(?:"[^"]*"|'[^']*'|\([^)]*\))/;
const QUOTE = /^(?:[ \t]*> ?)+/;
/** A relative `href` or `src` attribute of any HTML tag, wherever the tag's other parts stand */
const HTML_LINK = /(?:^|\s)(?:href|src)\s*=\s*["']?(?![a-z][a-z0-9+.-]*:|#|\/)(?=[^"'\s>])/gi;
/** A line that starts a block of its own: a heading, a list item or a table row */
const BLOCK_START = /^\s*(?:#{1,6}(?:\s|$)|[-*+]\s|\d+[.)]\s|\|)/;
/** A line that is a block by itself: a heading or a table row */
const ONE_LINE_BLOCK = /^\s*(?:#{1,6}(?:\s|$)|\|)/;
/** A code span: a run of backticks, closed by a run of the same length */
const CODE_SPAN = /(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g;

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

/** The inline link and image targets of a line, as written; undefined for a destination that does not close on the line */
function inlineTargets(line: string): (string | undefined)[] {
    const targets: (string | undefined)[] = [];
    for (let at = line.indexOf(']('); at >= 0; at = line.indexOf('](', at + 2)) targets.push(inlineDestination(line, at + 2));
    return targets;
}

const isFenceClose = (marker: RegExpExecArray | null, fence: string) =>
    marker !== null && marker[1][0] === fence[0] && marker[1].length >= fence.length && marker[2].trim() === '';

const opensFence = (marker: RegExpExecArray | null): marker is RegExpExecArray =>
    marker !== null && !(marker[1][0] === '`' && marker[2].includes('`'));

/**
 * The lines with their code spans left out. A code span may run over the lines of one block: lines with no blank line,
 * heading, list item or table row between them, all in a block quote or none
 */
function withoutCodeSpans(contents: (string | null)[], quoted: boolean[]): (string | null)[] {
    const result = [...contents];
    let start = 0;
    while (start < contents.length) {
        if (contents[start] === null || contents[start]?.trim() === '') {
            start++;
            continue;
        }
        let end = start + 1;
        while (end < contents.length && !ONE_LINE_BLOCK.test(contents[end - 1] ?? '')) {
            const line = contents[end];
            if (line === null || line.trim() === '' || quoted[end] !== quoted[start] || BLOCK_START.test(line)) break;
            end++;
        }
        const block = contents.slice(start, end).join('\n').replace(CODE_SPAN, span => span.replace(/[^\n]/g, ''));
        block.split('\n').forEach((line, offset) => { result[start + offset] = line; });
        start = end;
    }
    return result;
}

/**
 * The relative link targets of a Markdown text, with their lines, and the forms the reader cannot read for sure; fenced
 * code and code spans left out. A fence closes only on a fence of its own character, at least as long, with nothing after
 * it. In a block quote the reader reads inline links only.
 */
function readLinks(text: string): { links: Link[]; unsupported: Unsupported[] } {
    const links: Link[] = [];
    const unsupported: Unsupported[] = [];
    // each line outside fences, its block quote marks taken off; null inside a fence
    const contents: (string | null)[] = [];
    const quoted: boolean[] = [];
    let fence: string | undefined;
    let fence_line = 0;
    // a fence inside a block quote: reported once, its lines skipped to its close or the end of the quote
    let quoted_fence: string | undefined;
    text.split('\n').forEach((raw, index) => {
        contents.push(null);
        quoted.push(false);
        const quote = QUOTE.exec(raw);
        if (quoted_fence !== undefined) {
            if (quote) {
                if (isFenceClose(FENCE.exec(raw.slice(quote[0].length)), quoted_fence)) quoted_fence = undefined;
                return;
            }
            quoted_fence = undefined;
        }
        const marker = FENCE.exec(raw);
        if (fence !== undefined) {
            if (isFenceClose(marker, fence)) fence = undefined;
            return;
        }
        if (opensFence(marker)) {
            fence = marker[1];
            fence_line = index + 1;
            return;
        }
        const content = quote ? raw.slice(quote[0].length) : raw;
        const quoted_marker = quote ? FENCE.exec(content) : null;
        if (opensFence(quoted_marker)) {
            unsupported.push({ line: index + 1, form: 'a fence inside a block quote' });
            quoted_fence = quoted_marker[1];
            return;
        }
        contents[index] = content;
        quoted[index] = quote !== null;
    });
    // in a list item a fence ends with the item: the reader cannot tell where
    if (fence !== undefined) unsupported.push({ line: fence_line, form: 'a fence that does not close' });
    const lines = withoutCodeSpans(contents, quoted);
    lines.forEach((line, index) => {
        if (line === null) return;
        // an escaped backtick can shift the code spans the reader pairs, so a link on its line is not read for sure
        // (a backslash that ends a code span, as in a Windows path, is fine where the line has no link)
        if (contents[index]?.includes('\\`') && contents[index]?.includes('[')) {
            unsupported.push({ line: index + 1, form: 'an escaped backtick' });
            return;
        }
        unsupported.push(...Array.from(line.matchAll(HTML_LINK), () => ({ line: index + 1, form: 'an HTML link' })));
        if (/\b(?:srcset|xlink:href)\s*=/i.test(line)) unsupported.push({ line: index + 1, form: 'an HTML srcset or xlink:href' });
        const found: Link[] = [];
        for (const target of inlineTargets(line)) {
            if (target === undefined) unsupported.push({ line: index + 1, form: 'a link destination that does not close on its line' });
            else found.push({ line: index + 1, target });
        }
        const definition = DEFINITION.exec(line);
        // a footnote ([^1]: text) is not a link
        if (definition && !definition[1].startsWith('^')) {
            if (quoted[index]) unsupported.push({ line: index + 1, form: 'a reference definition inside a block quote' });
            else if (definition[2] !== undefined) found.push({ line: index + 1, target: definition[2] });
            else {
                // the destination may stand on the next line
                const next = /^\s*(<[^>]*>|\S+)/.exec(lines[index + 1] ?? '');
                if (next && !quoted[index + 1]) found.push({ line: index + 2, target: next[1] });
                else unsupported.push({ line: index + 1, form: 'a reference definition with no destination' });
            }
        }
        for (const { line: at, target: written } of found) {
            const target = written.replace(/^<(.*)>$/, '$1');
            if (target === '' || target.startsWith('#') || target.startsWith('/')) continue;
            if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
            links.push({ line: at, target });
        }
    });
    return { links, unsupported };
}

/**
 * The links of a Markdown text in `folder` whose target file or folder does not exist, as `file:line -> target`, and the
 * forms the reader cannot read for sure, as `file:line: unsupported link form (...)`, in line order
 */
function deadLinks(text: string, folder: string, name: string): string[] {
    const { links, unsupported } = readLinks(text);
    const dead = links
        .filter(({ target }) => {
            const file = decodeURIComponent(target.replace(/[#?].*$/, ''));
            return !fs.existsSync(path.resolve(folder, file));
        })
        .map(({ line, target }) => ({ line, entry: `${name}:${line} -> ${target}` }));
    const forms = unsupported.map(({ line, form }) => ({ line, entry: `${name}:${line}: unsupported link form (${form})` }));
    return [...dead, ...forms].sort((a, b) => a.line - b.line).map(({ entry }) => entry);
}

function trackedMarkdown(): string[] {
    return execFileSync('git', ['ls-files', '-z', '*.md'], { cwd: ROOT, encoding: 'utf8' })
        .split('\0')
        .filter(file => file !== '');
}

function repositoryLinks(): { file: string; links: Link[] }[] {
    return trackedMarkdown().map(file => ({ file, links: readLinks(fs.readFileSync(path.join(ROOT, file), 'utf8')).links }));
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

    // the reader fails closed: a form it cannot read for sure fails the test, naming the file and the line
    it('fail on a fence inside a block quote, as an unsupported link form', () => {
        const text = ['> ```md', '> [example](no-such-example.md)', '> ```'].join('\n');
        expect(deadLinks(text, __dirname, 'topic.md')).toEqual(['topic.md:1: unsupported link form (a fence inside a block quote)']);
    });

    it('fail on an inline link destination over several lines, as an unsupported link form', () => {
        const text = ['[guide](', '  no-such-guide.md', ')'].join('\n');
        expect(deadLinks(text, __dirname, 'topic.md')).toEqual([
            'topic.md:1: unsupported link form (a link destination that does not close on its line)',
        ]);
    });

    it('fail on a reference definition inside a block quote, as an unsupported link form', () => {
        const text = ['> [guide][ref]', '>', '> [ref]: no-such-reference.md'].join('\n');
        expect(deadLinks(text, __dirname, 'topic.md')).toEqual(['topic.md:3: unsupported link form (a reference definition inside a block quote)']);
    });

    it('fail on an escaped backtick, as an unsupported link form', () => {
        const text = 'A \\` mark, then [a page](no-such-page.md) and `code`.';
        expect(deadLinks(text, __dirname, 'topic.md')).toEqual(['topic.md:1: unsupported link form (an escaped backtick)']);
        expect(deadLinks('Copy it into `%APPDATA%\\Factorio\\mods\\`.', __dirname, 'topic.md')).toEqual([]);
    });

    it('fail on an HTML srcset or xlink:href, as an unsupported link form', () => {
        const text = ['<img srcset="no-such-image.png 2x" alt="image">', '<svg><use xlink:href="no-such.svg#a"/></svg>'].join('\n');
        expect(deadLinks(text, __dirname, 'topic.md')).toEqual([
            'topic.md:1: unsupported link form (an HTML srcset or xlink:href)',
            'topic.md:2: unsupported link form (an HTML srcset or xlink:href)',
        ]);
    });

    it('fail on a relative HTML link, as an unsupported link form', () => {
        const text = [
            'An <a href="no-such-page.md">HTML link</a> and an <img src="no-such-image.png" alt="image">.',
            'A <a href="https://example.com/">site</a> is left out.',
        ].join('\n');
        expect(deadLinks(text, __dirname, 'topic.md')).toEqual([
            'topic.md:1: unsupported link form (an HTML link)',
            'topic.md:1: unsupported link form (an HTML link)',
        ]);
    });

    it('read a reference definition indented in a list item, and fail on one in an indented block quote', () => {
        const text = [
            '- An item with a [link][ref].',
            '',
            '    [ref]: no-such-indented.md',
            '',
            '- A quote in an item:',
            '',
            '    > [quoted]: no-such-quoted.md',
        ].join('\n');
        expect(deadLinks(text, __dirname, 'topic.md')).toEqual([
            'topic.md:3 -> no-such-indented.md',
            'topic.md:7: unsupported link form (a reference definition inside a block quote)',
        ]);
    });

    it('fail on a reference definition with no destination, as an unsupported link form', () => {
        const text = ['See the [label][ref].', '', '[ref]:', '', 'More text.'].join('\n');
        expect(deadLinks(text, __dirname, 'topic.md')).toEqual(['topic.md:3: unsupported link form (a reference definition with no destination)']);
    });

    it('read a code span over two lines of a paragraph as one span', () => {
        const text = [
            'Text with `a code',
            'span` and the [dead one](no-such-after-span.md) and `more',
            'code` here.',
            '',
            'A `code span with',
            '[a link](no-such-in-span.md)` inside, and a lone ` backtick before the [last](no-such-after-lone.md).',
        ].join('\n');
        expect(deadLinks(text, __dirname, 'topic.md')).toEqual(['topic.md:2 -> no-such-after-span.md', 'topic.md:6 -> no-such-after-lone.md']);
    });

    it('fail on a relative HTML target over several lines or in any tag, as an unsupported link form', () => {
        const text = ['<img', '  src="no-such-image.png"', '  alt="image">', '<video src="no-such-clip.mp4"></video>'].join('\n');
        expect(deadLinks(text, __dirname, 'topic.md')).toEqual([
            'topic.md:2: unsupported link form (an HTML link)',
            'topic.md:4: unsupported link form (an HTML link)',
        ]);
    });

    it('fail on a fence that does not close before the end of the file, as an unsupported link form', () => {
        const text = ['- A step:', '', '  ```sh', '  npm test', '', '[dead](no-such-after-open-fence.md)'].join('\n');
        expect(deadLinks(text, __dirname, 'topic.md')).toEqual(['topic.md:3: unsupported link form (a fence that does not close)']);
    });

    it('read a reference definition on the line of a list marker', () => {
        const text = ['See the [label][ref] and the [other][more].', '', '- [ref]: no-such-in-item.md', '1. [more]: no-such-in-number.md'].join('\n');
        expect(deadLinks(text, __dirname, 'topic.md')).toEqual(['topic.md:3 -> no-such-in-item.md', 'topic.md:4 -> no-such-in-number.md']);
    });

    it('read an inline link on one line of a block quote', () => {
        const text = ['> See the [checks](user-labels.test.ts)', '> and the [dead one](no-such-quoted.md).'].join('\n');
        expect(deadLinks(text, __dirname, 'topic.md')).toEqual(['topic.md:2 -> no-such-quoted.md']);
    });
});
