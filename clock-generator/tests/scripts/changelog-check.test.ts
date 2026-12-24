// scripts/changelog/check.js: what a pull request may do to CHANGELOG.md and what its description says about it.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const script = path.resolve(__dirname, '../../scripts/changelog/check.js');
const check = (description: string, env: Record<string, string> = {}) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [script], {
        encoding: 'utf8',
        env: { PATH: process.env.PATH, BASE_BRANCH: 'master', HEAD_BRANCH: 'fix/some-slug', CHANGELOG_CHANGED: 'false', DESCRIPTION: description, ...env },
    });
    return { status, output: stdout + stderr };
};
const fifteen = 'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen';

describe('the check of a pull request’s changelog entries', () => {
    it.each([
        ['one entry below the label', '## Impact\n\n**Changelog:**\n- Fixed: ui: pasting keeps the lane\n**Version:** none'],
        ['one entry on the line of the label', '**Changelog:** - Fixed: ui: pasting keeps the lane'],
        ['several entries, with the line ends of GitHub', '**Changelog:**\r\n\r\n- Added: ui: a thing\r\n- Removed: blueprint: another thing\r\n\r\n**Version:** none'],
        ['fifteen words and a version', `**Changelog:**\n- Changed: generation: ${fifteen}\n- Changed: generation: faster than in 0.34.0 on large builds`],
        ['none', '**Blast:** not run\n**Changelog:** none: no user impact'],
        ['none, then a closing paragraph and a list of its own', '**Changelog:** none: no user impact\n\nCloses #12\n\n- a note'],
        ['an example in a code block beside the slot', '```\n**Changelog:** {entry}\n```\n**Changelog:** none: no user impact'],
    ])('accepts %s', (_, description) => {
        expect(check(description)).toMatchObject({ status: 0 });
    });

    it.each([
        ['no slot', 'Only a summary', 'no Changelog slot'],
        ['no description', '', 'no Changelog slot'],
        ['a slot in a code block only', '```\n**Changelog:** none: no user impact\n```', 'no Changelog slot'],
        ['an empty slot', '**Changelog:**\n**Version:** none', 'Changelog slot is empty'],
        ['the text of the template', '**Changelog:** {entry}, or none: no user impact', 'is not an entry'],
        ['an unknown heading', '**Changelog:**\n- Improved: ui: a thing', 'is not an entry'],
        ['no heading', '**Changelog:**\n- ui: a thing', 'is not an entry'],
        ['an unknown area', '**Changelog:**\n- Fixed: recorder: a thing', 'is not an entry'],
        ['an entry on two lines', '**Changelog:**\n- Fixed: ui: a thing\n  that goes on', '"  that goes on" is not an entry'],
        ['a bad entry after a blank line', '**Changelog:**\n- Fixed: ui: a thing\n\n- another thing', '"- another thing" is not an entry'],
        ['none beside an entry', '**Changelog:** none: no user impact\n- Fixed: ui: a thing', 'is not an entry'],
        ['sixteen words', `**Changelog:**\n- Fixed: ui: ${fifteen} sixteen`, 'has 16 words'],
        ['a full stop', '**Changelog:**\n- Fixed: ui: a thing.', 'full stop'],
        ['two sentences', '**Changelog:**\n- Fixed: ui: a thing. And more', 'full stop'],
        ['an Avoid word', '**Changelog:**\n- Fixed: ui: the player sees a thing', '"player"'],
    ])('refuses %s', (_, description, reason) => {
        const { status, output } = check(description);
        expect(status).toBe(1);
        expect(output).toContain(reason);
    });

    it('refuses a change of CHANGELOG.md in an ordinary pull request, beside the other reasons', () => {
        const { status, output } = check('**Changelog:**\n- Fixed: ui: a thing.', { CHANGELOG_CHANGED: 'true' });
        expect(status).toBe(1);
        expect(output).toContain('Take the change of CHANGELOG.md out');
        expect(output).toContain('full stop');
    });

    it.each([
        ['a release', 'prod', 'release/some-slug'],
        ['a return', 'master', 'chore/return-0.35.0'],
    ])('lets %s through, whatever its description says', (_, base, head) => {
        const env = { BASE_BRANCH: base, HEAD_BRANCH: head, CHANGELOG_CHANGED: 'true' };
        for (const description of ['', '**Changelog:** as in the section', '**Changelog:** none: no user impact']) {
            expect(check(description, env)).toMatchObject({ status: 0 });
        }
    });

    it.each(['chore/return-soon', 'chore/return-0.35.0-more', 'fix/chore/return-0.35.0'])('takes %s for an ordinary branch', head => {
        const { status, output } = check('', { HEAD_BRANCH: head, CHANGELOG_CHANGED: 'true' });
        expect(status).toBe(1);
        expect(output).toContain('Take the change of CHANGELOG.md out');
    });

    it('repeats a hostile text as text', () => {
        const { status, output } = check('**Changelog:**\n- $(id) `id`\n::stop-commands::x%0A::warning::y\n"; exit 0', { HEAD_BRANCH: '$(id)' });
        expect(status).toBe(1);
        expect(output).toContain('"- $(id) `id`" is not an entry');
        expect(output).not.toContain('uid=');
        // GitHub reads a line that starts with :: as a command, and %0A as a line break in one
        expect(output.trimEnd().split('\n').every(line => line.startsWith('::error::'))).toBe(true);
        expect(output).not.toContain('%0A');
    });

    it('stops when the workflow does not say whether CHANGELOG.md changed', () => {
        const { status, output } = check('**Changelog:** none: no user impact', { CHANGELOG_CHANGED: '' });
        expect(status).toBe(2);
        expect(output).toContain('CHANGELOG_CHANGED');
    });
});
