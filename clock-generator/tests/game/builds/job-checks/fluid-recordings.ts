import { inflateSync } from 'node:zlib';
import { expect } from 'vitest';
import { encodeBlueprintFile } from '../../../../src/blueprints/serde';
import { CircuitReplay } from '../../../../src/crafting/clock/circuit-replay';
import { PART_OF_THE_CLOCK } from '../../../../src/crafting/installation/descriptions';
import { buildAsBuiltConfig } from '../../../../src/crafting/trial/trial-core';
import { OpenRange } from '../../../../src/data-types';
import { clockOfBlueprintString, withInserterTags } from '../../../../src/harness/factorio-harness-blueprint';
import type { JobCheck, JobCheckContext } from '../record-job-checks';

function clockOf({ generated }: JobCheckContext) {
    return generated.alternatives[generated.selected_index].result;
}

export const FLUID_RECORDING_CHECKS: JobCheck[] = [
    {
        name: 'the plate arm has windows but no window decider in either export',
        run: context => {
            const clock = clockOf(context);
            expect(clock.clock_windows['inserter:3'].length).toBeGreaterThan(0);
            for (const blueprint of [clock.blueprint, clock.modulo_blueprint!]) {
                const unnamed = blueprint.entities.filter(entity => entity.name === 'decider-combinator'
                    && entity.tags?.clock_generator === undefined
                    && !entity.player_description?.startsWith(PART_OF_THE_CLOCK));
                expect(unnamed.map(entity => entity.entity_number), blueprint.label).toEqual([]);
            }
        },
    },
    {
        name: 'the modulo export has no arithmetic combinator for the plate arm',
        run: context => {
            const blueprint = clockOf(context).modulo_blueprint!;
            const moduli = blueprint.entities.flatMap(entity => {
                const arithmetic = entity.control_behavior?.arithmetic_conditions;
                return arithmetic?.operation === '%' ? [arithmetic.second_constant] : [];
            });
            expect(moduli).toEqual([1800]);
        },
    },
    {
        name: 'both exports replay the scheduled arms and preserve their harness wiring',
        run: context => {
            const clock = clockOf(context);
            const period = clock.simulation_duration.ticks;
            const windows = new Map(Object.entries(clock.clock_windows).map(([id, ranges]) =>
                [id, ranges.map(range => OpenRange.from(range.start, range.end))]));
            const built = buildAsBuiltConfig(context.config, windows, period);
            const exports = [
                { blueprint: clock.blueprint, schedule: clock.schedule },
                { blueprint: clock.modulo_blueprint!, schedule: clock.modulo_schedule! },
            ];
            for (const { blueprint, schedule } of exports) {
                expect(schedule.inserter_combinators.map(group => group.inserter_ids)).toEqual([[1], [2]]);
                const decoded = clockOfBlueprintString(encodeBlueprintFile({ blueprint }));
                expect(decoded.schedule).toEqual(schedule);
                const recording = withInserterTags(decoded);
                const { blueprint: { entities: tagged } }: {
                    blueprint: { entities: { entity_number: number; tags?: { clock_generator_inserters?: number[] } }[] };
                } = JSON.parse(inflateSync(Buffer.from(recording.slice(1), 'base64')).toString('utf8'));
                expect(tagged.flatMap(entity => entity.tags?.clock_generator_inserters === undefined ? [] :
                    [{ entity_number: entity.entity_number, inserter_ids: entity.tags.clock_generator_inserters }]))
                    .toEqual(schedule.inserter_combinators);

                const replay = new CircuitReplay(blueprint);
                const enabled = schedule.inserter_combinators.map(() => [] as boolean[]);
                for (let step = 0; step < 3 * period; step++) {
                    replay.step();
                    // Let the counter and its modulo settle, then read one complete window cycle.
                    if (step < 2 * period) continue;
                    schedule.inserter_combinators.forEach(({ entity_number }, index) =>
                        enabled[index].push([...replay.output(entity_number).values()].some(count => count > 0)));
                }
                schedule.inserter_combinators.forEach(({ inserter_ids: [id] }, index) => {
                    const control = built.inserters.find(arm => arm.id === id)?.overrides?.enable_control;
                    if (control?.mode !== 'CLOCKED') throw new Error(`Inserter ${id} has no replay windows`);
                    const expected = Array.from({ length: period }, (_, tick) =>
                        control.ranges.some(range => range.start <= tick && tick <= range.end));
                    expect(enabled[index], `${blueprint.label}, inserter ${id}`).toEqual(expected);
                });
            }
        },
    },
];
