// scripts/changelog/entries.js: the entries of the pull requests merged since the last release, from a made-up repository
// and a gh that reads made-up descriptions.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const script = path.resolve(__dirname, '../../scripts/changelog/entries.js');
let folder: string;

const git = (...args: string[]) => {
    const { status, stderr } = spawnSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], { cwd: folder, encoding: 'utf8' });
    if (status !== 0) throw new Error(stderr);
};
/** A commit, and the description of the pull request that made it */
const merged = (subject: string, number?: number, description?: string) => {
    git('commit', '-q', '--allow-empty', '-m', subject);
    if (description !== undefined) fs.writeFileSync(path.join(folder, 'bodies', String(number)), description);
};
const run = () => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [script], {
        cwd: folder,
        encoding: 'utf8',
        env: { PATH: `${path.join(folder, 'bin')}:${process.env.PATH}`, BODIES: path.join(folder, 'bodies') },
    });
    return { status, stderr, output: stdout };
};
/** The lines below a title of the output */
const below = (output: string, title: string) => output.split(/\n\n(?=\S)/).find(part => part.startsWith(`${title}\n`))?.split('\n').slice(1).join('\n').trimEnd();

beforeAll(() => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'changelog-entries-'));
    git('init', '-q', '-b', 'master');
    for (const name of ['bin', 'bodies']) fs.mkdirSync(path.join(folder, name));
    fs.writeFileSync(path.join(folder, 'bin/gh'), '#!/bin/sh\n[ "$1 $2" = "pr view" ] && cat "$BODIES/$3"\n', { mode: 0o755 });
    fs.writeFileSync(path.join(folder, 'CHANGELOG.md'), '# Changelog\n\n## [Unreleased]\n\n### Added\n- ui: an old line\n\n## [1.0.1] - 2026-01-02\n\n### Fixed\n- ui: an urgent fix\n');
    merged('feature: before the release (#1)', 1, '**Changelog:**\n- Added: ui: released long ago');
    git('tag', 'v0.9.0');
    git('switch', '-q', '-c', 'prod');
    merged('release: 1.0.1, a fix (#2)', 2, '');
    git('tag', 'v1.0.1');
    git('switch', '-q', 'master');
    merged('feature: a normal one (#10)', 10, '**Changelog:**\r\n- Added: ui: a thing\r\n- Changed: generation: a faster search\r\n**Version:** none\r\n');
    merged('fix: one with an issue (#617) (#11)', 11, '**Changelog:** - Fixed: simulation: a right count');
    git('merge', '-q', '--no-ff', '-m', 'chore: return 1.0.1 to master (#12)', 'prod');
    git('switch', '-q', 'prod');
    merged('release: 1.0.2 (#3)', 3, '');
    git('switch', '-q', 'master');
    git('merge', '-q', '--no-ff', '-m', 'Merge pull request #13 from someone/chore/return-1.0.2', 'prod');
    merged('chore: pushed by hand');
    merged('fix: an old form (#14)', 14, '**Changelog:** `CHANGELOG.md`: `ui: an old line`\n\n<details>\n\n- ui: a hidden line\n\n</details>\n\n## Next\n\nother text');
    merged('docs: no slot (#15)', 15, 'Only a summary');
    merged('fix: an urgent fix (#16)', 16, '**Changelog:**\n- Fixed: ui: an urgent fix');
    merged('test: nothing to see (#17)', 17, '**Changelog:** none: no user impact');
    merged('fix: an empty slot (#18)', 18, '**Changelog:**\n**Version:** none');
});
afterAll(() => fs.rmSync(folder, { recursive: true, force: true }));

describe('the list of the changelog entries since the last release', () => {
    it('groups the entries by heading, each with its pull request', () => {
        const { status, output } = run();
        expect(status).toBe(0);
        expect(output).toContain('since v1.0.1');
        expect(below(output, 'Added')).toBe('- ui: a thing (#10)');
        expect(below(output, 'Changed')).toBe('- generation: a faster search (#10)');
        expect(output).not.toContain('released long ago');
    });

    it('takes the last number of a title, and marks an entry that stands in the changelog', () => {
        expect(below(run().output, 'Fixed')).toBe('- simulation: a right count (#11)\n- ui: an urgent fix (#16) [already in CHANGELOG.md, 1.0.1]');
    });

    it('shows a slot of another form as it is, with its lines that stand in the changelog', () => {
        expect(below(run().output, 'To sort by hand')).toBe([
            '#14 fix: an old form (#14)',
            '    **Changelog:** `CHANGELOG.md`: `ui: an old line`',
            '',
            '    <details>',
            '',
            '    - ui: a hidden line',
            '',
            '    </details>',
            '    [already in CHANGELOG.md, Unreleased: ui: an old line]',
        ].join('\n'));
    });

    it('names a pull request without an entry and a commit without a number, and leaves out returns and none', () => {
        const { output } = run();
        expect(below(output, 'Neither an entry nor a none')).toBe('#15 docs: no slot (#15)\n#18 fix: an empty slot (#18)');
        expect(below(output, 'Commits without a pull request number')).toMatch(/^[0-9a-f]+ chore: pushed by hand$/);
        expect(output).not.toMatch(/return 1\.0|return-1\.0|nothing to see/);
    });

    it('names a pull request whose description it cannot read, and fails', () => {
        const file = path.join(folder, 'bodies/15');
        const description = fs.readFileSync(file);
        fs.rmSync(file);
        const { status, output } = run();
        fs.writeFileSync(file, description);
        expect(status).toBe(1);
        expect(below(output, 'Descriptions that gh did not give')).toContain('#15 docs: no slot (#15)');
        expect(below(output, 'Added')).toBe('- ui: a thing (#10)');
    });
});
