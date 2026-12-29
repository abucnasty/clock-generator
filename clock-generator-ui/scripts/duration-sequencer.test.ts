import { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { BaseSequencer, type TestSpecification } from 'vitest/node';
import package_json from '../package.json';
import { durationSequencer } from './duration-sequencer';
import durations from './test-durations.json';

const root = resolve(import.meta.dirname, '..');
const spec = (file: string) => ({ moduleId: resolve(root, file), project: { name: '' } }) as TestSpecification;
class Sequencer extends durationSequencer(BaseSequencer) {}

const shardsOf = (files: string[]) => Promise.all([1, 2].map(async index => {
    const sequencer = new Sequencer({ config: { root, shard: { index, count: 2 } }, projects: [] } as never);
    return (await sequencer.shard(files.map(spec))).map(({ moduleId }) => relative(root, moduleId));
}));

afterEach(() => { vi.restoreAllMocks(); });

const samples = Object.keys(durations).filter(file => file.includes('.samples.'));
const units = Object.keys(durations).filter(file => !file.includes('.samples.'));

it.each([['unit', units], ['sample', samples]])('deals the %s tests out once each, the two longest apart, whatever their order', async (_, files) => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const seconds: Record<string, number> = durations;
    const [longest, second] = files.toSorted((a, b) => seconds[b] - seconds[a]);
    const shards = await shardsOf(files);
    expect(shards.flat().toSorted()).toEqual(files.toSorted());
    expect(shards.map(shard => [longest, second].filter(file => shard.includes(file)).length)).toEqual([1, 1]);
    expect((await shardsOf(files.toReversed())).map(shard => shard.toSorted())).toEqual(shards.map(shard => shard.toSorted()));
});

it('runs a file without measured seconds once, counted as the median of its run and named in the log', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const added = 'src/worker/added.samples.test.ts';
    const shards = await shardsOf([...samples, added]);
    expect(shards.flat().toSorted()).toEqual([...samples, added].toSorted());
    expect(log.mock.calls.flat().join('\n')).toContain(`not in scripts/test-durations.json, counted as the median: :${added}`);
});

// The page's Vitest and its sequencer on a small folder, with the arguments that CI runs the page's tests with
describe('a run of the page\'s tests', () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'page-run-')));
    afterAll(() => rmSync(dir, { recursive: true, force: true }));
    const vitest = dirname(createRequire(import.meta.url).resolve('vitest/package.json'));
    writeFileSync(join(dir, 'vitest.config.mts'), `import { BaseSequencer } from ${JSON.stringify(join(vitest, 'dist/node.js'))};
import { durationSequencer } from ${JSON.stringify(join(import.meta.dirname, 'duration-sequencer.ts'))};
export default { test: { globals: true, sequence: { sequencer: durationSequencer(BaseSequencer) } } };
`);
    // two files of equal weight for each script: the first shard has the one that only skips
    for (const kind of ['.samples', '']) {
        writeFileSync(join(dir, `a${kind}.test.ts`), `it.skip('is skipped', () => {});`);
        writeFileSync(join(dir, `b${kind}.test.ts`), `it('passes', () => {});`);
    }

    it.each([['test:samples', '.samples'], ['test:fast', '']] as const)('fails a shard of %s that has only skipped tests where tests are required, and nowhere else', (script, kind) => {
        const [program, ...args] = package_json.scripts[script].split(' ').map(word => word.replace(/^"(.*)"$/, '$1'));
        expect(program).toBe('vitest');
        const run = (index: number, env: Record<string, string>) => {
            const { status, stdout, stderr } = spawnSync(process.execPath, [join(vitest, 'vitest.mjs'), ...args, `--shard=${index}/2`, '--reporter=verbose'], {
                // none of the variables of the Vitest that runs this test
                cwd: dir, encoding: 'utf8', timeout: 50_000, env: { PATH: process.env.PATH, HOME: homedir(), NO_COLOR: '1', ...env },
            });
            return { status, output: stdout + stderr };
        };
        const no_test_ran = 'executed no test';
        for (const [index, file] of [[1, `a${kind}.test.ts`], [2, `b${kind}.test.ts`]] as const) for (const env of [{ TESTS_REQUIRED: '1' }, {}]) {
            const { status, output } = run(index, env);
            const fails = index === 1 && 'TESTS_REQUIRED' in env;
            expect(output).toContain(`Shard ${index} of 2: 1 of 2 test files (${file})`);
            expect(output.includes(`Shard ${index} of 2 ${no_test_ran}`), output).toBe(fails);
            expect(status, output).toBe(fails ? 1 : 0);
        }
    }, 120_000);
});
