import { relative, resolve } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { BaseSequencer, type TestSpecification } from 'vitest/node';
import { durationSequencer } from './duration-sequencer';
import durations from './test-durations.json';

const root = resolve(import.meta.dirname, '..');
const spec = (file: string) => ({ moduleId: resolve(root, file), project: { name: '' } }) as TestSpecification;
class Sequencer extends durationSequencer(BaseSequencer) {}

const shardsOf = (files: string[]) => Promise.all([1, 2].map(async index => {
    const sequencer = new Sequencer({ config: { root, shard: { index, count: 2 } } } as never);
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
