// .github/scripts/create-release.sh: the version and the notes come from the commit that is released, not from the checkout.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const script = path.resolve(__dirname, '../../../.github/scripts/create-release.sh');
let folder: string;
let released: string;

const git = (...args: string[]) => {
    const { status, stdout, stderr } = spawnSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: folder, encoding: 'utf8' });
    if (status !== 0) throw new Error(stderr);
    return stdout.trim();
};
const commit = (version: string, changelog: string) => {
    fs.mkdirSync(path.join(folder, 'clock-generator'), { recursive: true });
    fs.writeFileSync(path.join(folder, 'clock-generator/package.json'), `${JSON.stringify({ name: 'clock-generator', version, main: 'x' }, null, 2)}\n`);
    fs.writeFileSync(path.join(folder, 'CHANGELOG.md'), changelog);
    git('add', '.');
    git('commit', '-qm', version);
    return git('rev-parse', 'HEAD');
};
// a gh that writes its arguments down, one a line, and ends with GH_STATUS
const run = (version: string, sha: string, gh_status = 0) => {
    const args = path.join(folder, 'bin/args');
    fs.rmSync(args, { force: true });
    const { status, stderr } = spawnSync('bash', [script, version, sha], {
        cwd: folder,
        encoding: 'utf8',
        env: { PATH: `${path.join(folder, 'bin')}:${process.env.PATH}`, GH_STATUS: String(gh_status), GH_ARGS: args },
    });
    return { status, stderr, args: fs.existsSync(args) ? fs.readFileSync(args, 'utf8') : '' };
};

beforeAll(() => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'create-release-'));
    git('init', '-q');
    fs.mkdirSync(path.join(folder, 'bin'));
    fs.writeFileSync(path.join(folder, 'bin/gh'), '#!/bin/sh\nprintf \'%s\\n\' "$@" > "$GH_ARGS"\nexit "$GH_STATUS"\n', { mode: 0o755 });
    released = commit('1.1.0', '# Changelog\n\n## [Unreleased]\n\n## [1.1.0] - 2026-01-02\n\n### Fixed\n- ui: a fix\n\n## [1.0.0] - 2026-01-01\n- first\n');
    commit('1.2.0', '# Changelog\n\n## [Unreleased]\n- later\n');
});
afterAll(() => fs.rmSync(folder, { recursive: true, force: true }));

describe('create-release.sh', () => {
    it('releases a commit that is not checked out, with the notes of its own changelog', () => {
        const { status, args } = run('1.1.0', released);
        expect(status).toBe(0);
        expect(args).toBe(`release\ncreate\nv1.1.0\n--title\nv1.1.0\n--notes\n\n### Fixed\n- ui: a fix\n--target\n${released}\n`);
    });

    it('releases nothing when the version is not that of the commit or has no section', () => {
        expect(run('1.2.0', released)).toMatchObject({ status: 1, args: '' });
        const empty = run('1.2.0', git('rev-parse', 'HEAD'));
        expect(empty).toMatchObject({ status: 1, args: '' });
        expect(empty.stderr).toContain('no section for 1.2.0');
    });

    it('fails with the commands to run by hand when GitHub refuses', () => {
        const { status, stderr } = run('1.1.0', released, 1);
        expect(status).toBe(1);
        expect(stderr).toContain(`.github/scripts/create-release.sh 1.1.0 ${released} && gh workflow run release.yml --ref prod`);
    });
});
