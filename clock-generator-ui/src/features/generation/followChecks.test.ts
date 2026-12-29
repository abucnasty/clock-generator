import { expect, it } from 'vitest';
import { followChecks, type Generation } from './simulationWorkerState';

const run = (signature: string, id: string, more = {}) => ({ signature, alternatives: [{ id }], ...more });
/** A generation with a clock on twice the period in slot 1, another clock after it, and no clock of Coordinated Sources in slot 2 */
const generationWith = (change: object) => ({
    runs: [run('p', 'other'), run('d', 'doubled', { also: [run('d2', 'beside')] }), null],
    neighbours: [run('s', 'sources'), run('e', 'doubled')], not_made: [[], ['a clock beside it'], ['the search kept the clock']],
    followed_changes: 0, search: { changes: [change] },
}) as unknown as Generation;

it('puts a shortened clock on twice the period in its own place, and keeps what was not made', () => {
    const generation = generationWith({ kind: 'neighbour', slot: 1, index: 1, offset: 0 });
    followChecks(generation);
    expect(generation.runs).toEqual([run('p', 'other'), run('e', 'doubled', { also: [run('d2', 'beside')] }), null]);
    expect(generation.not_made).toEqual([[], ['a clock beside it'], ['the search kept the clock']]);
});

it('gives Coordinated Sources a clock in place of the reason why it had none', () => {
    const generation = generationWith({ kind: 'neighbour', slot: 2, index: 0 });
    followChecks(generation);
    expect(generation.runs.map(it => it?.signature)).toEqual(['p', 'd', 's']);
    expect(generation.not_made).toEqual([[], ['a clock beside it'], []]);
});
