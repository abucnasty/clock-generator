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

const INLINE = /\]\(\s*(<[^>]*>|[^)\s]+)(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/g;
const DEFINITION = /^ {0,3}\[([^\]]+)\]:\s*(<[^>]*>|\S+)/;

/** The relative link targets of a Markdown text, with their lines; fenced code and code spans left out */
function relativeLinks(text: string): Link[] {
    const links: Link[] = [];
    let fence: string | undefined;
    text.split('\n').forEach((raw, index) => {
        const opening = /^\s*(`{3,}|~{3,})/.exec(raw);
        if (opening) {
            if (fence === undefined) fence = opening[1][0];
            else if (opening[1][0] === fence) fence = undefined;
            return;
        }
        if (fence !== undefined) return;
        const line = raw.replace(/(`+)[\s\S]*?\1/g, '');
        const targets = [...line.matchAll(INLINE)].map(match => match[1]);
        const definition = DEFINITION.exec(line);
        // a footnote ([^1]: text) is not a link
        if (definition && !definition[1].startsWith('^')) targets.push(definition[2]);
        for (const written of targets) {
            const target = written.replace(/^<(.*)>$/, '$1');
            if (target === '' || target.startsWith('#') || target.startsWith('/')) continue;
            if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
            links.push({ line: index + 1, target });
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
});
