import { describe, expect, it } from 'vitest';
import { itemRef, sameItem } from '../data/item-ref';
import { ChestType } from '../common/entity-types';
import { ChestConfig, Config, ConfigSchema } from './schema';
import { findRepeatedUnits } from './copies-validator';
import { equalCopiesOf } from './equal-copies';
import { planRepeatedUnitConversion, repeatedUnitStructure, type RepeatedUnitSource } from './repeated-unit-conversion';
import { validateConfig } from '../crafting/plan/validate-config';
import { FeasibilityError } from './feasibility-errors';
import type { OutputLines, OutputLinesGraph } from './output-lines';

/**
 * Actual free-lane gear build: 3.5 total items/s requires the multiplied Copies after extraction. The copies take 7 plates
 * a second from the plate lane they share, of the 7.5 it gets.
 */
function eightUnits(): Config {
    return {
        setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 3.5, copies: 0.5 },
        machines: Array.from({ length: 8 }, (_, i) => ({ id: i + 1, recipe: { name: 'iron-gear-wheel', quality: 'normal' as const }, crafting_speed: 1, productivity: 0 })),
        inserters: Array.from({ length: 8 }, (_, i) => [
            { id: 2 * i + 1, source: { type: 'belt' as const, id: 1, near_lane: 1 as const }, sink: { type: 'machine' as const, id: i + 1 }, stack_size: 1, filters: [{ name: "iron-plate", quality: "normal" }] },
            { id: 2 * i + 2, source: { type: 'machine' as const, id: i + 1 }, sink: { type: 'belt' as const, id: 2 }, stack_size: 1, filters: [{ name: "iron-gear-wheel", quality: "normal" }] },
        ]).flat(),
        belts: [
            { id: 1, type: 'transport-belt', lanes: [{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 1, lane_end: { kind: 'infinite' } }, { ingredient: null, stack_size: 1 }] },
            { id: 2, type: 'transport-belt', lanes: [{ ingredient: { name: "iron-gear-wheel", quality: "normal" }, stack_size: 1 }, { ingredient: { name: "iron-gear-wheel", quality: "normal" }, stack_size: 1 }] },
        ], chests: [], overrides: { check_start_dependence: false, kick_start_items: 0 },
    } as Config;
}

describe('repeated-unit conversion with whole-build output belts', () => {
    function gearCopies(count = 2): Config {
        const source = eightUnits();
        source.setpoint = { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 1, copies: 1 };
        source.machines = source.machines.slice(0, count);
        source.inserters = source.inserters.slice(0, 2 * count);
        return source;
    }

    function graph(source: Config): OutputLinesGraph {
        return {
            lines: [{ id: '10/1', length: 256, end: 'loader' }],
            side_loads: [],
            splitters: [],
            drops: source.inserters.flatMap((inserter, index) => inserter.source.type === 'machine'
                ? [{ inserter: inserter.id ?? index + 1, copy: 1, entity: null, line: '10/1', spot: 128 }]
                : []),
            terminal_lanes: [{ line: '10/1', belt: source.belts[1].id, lane: 1, physical: 1 }],
            copies: 1,
            fallbacks: [],
        };
    }

    /** `graph` with a side belt onto the line, on which the first drop is */
    function sideLoaded(source: Config): OutputLinesGraph {
        const output = graph(source);
        output.lines.push({ id: '12/1', length: 256 });
        output.side_loads.push({ sender: '12/1', receiver: '10/1', side: 'upstream', onto: 'belt' });
        output.drops[0].line = '12/1';
        return output;
    }

    function fallbacks(source: Config): OutputLines {
        return {
            fallbacks: graph(source).drops.map(({ inserter, copy, entity }) => ({
                inserter, copy, entity, rule: 'belt-not-modelled', reason: 'Not modelled.',
            })),
        };
    }

    const refusal = {
        kind: 'unavailable',
        reason: { code: 'output-lines-not-splittable', message: 'The output belts are read for the whole build.' },
    };

    it('refuses the default split of a build with a side load on the belt the copies share', () => {
        const source = gearCopies();
        expect(planRepeatedUnitConversion({ ...source, output_lines: sideLoaded(source) })).toEqual(refusal);
    });

    it('refuses an explicit split that keeps some copies of such a build', () => {
        const source = gearCopies(4);
        expect(planRepeatedUnitConversion({ ...source, output_lines: sideLoaded(source) }, { split: 2 })).toEqual(refusal);
    });

    it('splits copies that share a belt with no side load as a build that states no output lines', () => {
        const source = gearCopies(4);
        for (const split of [2, 4]) {
            const plan = planRepeatedUnitConversion({ ...source, output_lines: graph(source) }, { split });
            const without = planRepeatedUnitConversion(source, { split });
            if (plan.kind !== 'available' || without.kind !== 'available') throw new Error('no split');
            expect(plan.candidate).toEqual(without.candidate);
        }
    });

    it('keeps the other output belts of copies where some share a belt with no side load', () => {
        const source = gearCopies(4);
        const output = graph(source);
        // the first two copies share the straight belt, the third and the fourth have a side load each
        for (const [drop, line, sender, lane] of [[2, '20/1', '21/1', 1], [3, '30/1', '31/1', 2]] as const) {
            output.lines.push({ id: line, length: 256, end: 'loader' }, { id: sender, length: 256 });
            output.side_loads.push({ sender, receiver: line, side: 'upstream', onto: 'belt' });
            output.drops[drop].line = sender;
            output.terminal_lanes.push({ line, belt: source.belts[1].id, lane, physical: lane });
        }
        const plan = planRepeatedUnitConversion({ ...source, output_lines: output });
        expect(plan).toMatchObject({ kind: 'available', copies: 4, candidate: { output_lines: {
            lines: [{ id: '20/1' }, { id: '21/1' }, { id: '30/1' }, { id: '31/1' }],
            drops: [{ inserter: 2, copy: 3, line: '21/1' }, { inserter: 2, copy: 4, line: '31/1' }],
        } } });
    });

    it('keeps the fallbacks of copies where others share a belt with no side load', () => {
        const source = gearCopies(4);
        const output = graph(source);
        output.fallbacks = output.drops.splice(2).map(({ inserter, copy, entity }) => ({
            inserter, copy, entity, rule: 'belt-not-modelled', reason: 'Not modelled.',
        }));
        expect(planRepeatedUnitConversion({ ...source, output_lines: output })).toMatchObject({ kind: 'available', copies: 4, candidate: {
            output_lines: { fallbacks: [{ inserter: 2, copy: 3 }, { inserter: 2, copy: 4 }] },
        } });
    });

    it('refuses separate routes that end on the same belt lane', () => {
        const source = gearCopies();
        const output = sideLoaded(source);
        const second_line = '11/1';
        const second_terminal = { ...output.terminal_lanes[0], line: second_line };
        output.lines.push({ ...output.lines[0], id: second_line });
        output.lines.push({ ...output.lines[1], id: '13/1' });
        output.side_loads.push({ ...output.side_loads[0], sender: '13/1', receiver: second_line });
        output.drops[1].line = second_line;
        output.terminal_lanes.push(second_terminal);
        expect(planRepeatedUnitConversion({ ...source, output_lines: output })).toEqual(refusal);
        expect(planRepeatedUnitConversion({
            ...source, output_lines: { ...output, terminal_lanes: [output.terminal_lanes[0], { ...second_terminal, lane: 2, physical: 2 }] },
        })).toMatchObject({ kind: 'available', copies: 2 });
    });

    it('keeps fallbacks for each physical inserter when splitting', () => {
        const source = gearCopies();
        expect(planRepeatedUnitConversion({ ...source, output_lines: fallbacks(source) })).toMatchObject({
            kind: 'available',
            candidate: { output_lines: { fallbacks: [{ inserter: 2, copy: 1 }, { inserter: 2, copy: 2 }] } },
        });
    });

    it('keeps the research base of the kept rows, by their new numbers', () => {
        const source = gearCopies();
        source.inserters.forEach((inserter, index) => { inserter.id = index + 2; });
        const bonuses = { mining_drill_productivity_bonus: 0, inserter_stack_size_bonus: 0, bulk_inserter_capacity_bonus: 0, belt_stack_size_bonus: 0, recipes: {} };
        source.research = { profile: 'No research', template: 'no-research', bonuses, base: {
            machines: [1, 2].map(id => ({ id, recipe: 'iron-gear-wheel', productivity: id })), drills: [], silos: [],
            inserters: [2, 3, 4, 5].map(id => ({ id, stack_size: id })), belts: [{ id: 1 }, { id: 2 }],
        } };
        expect(planRepeatedUnitConversion(source)).toMatchObject({ kind: 'available', candidate: { research: { bonuses, base: {
            machines: [{ id: 1, productivity: 1 }], inserters: [{ id: 1, stack_size: 2 }, { id: 2, stack_size: 3 }], belts: [{ id: 1 }, { id: 2 }],
        } } } });
    });

    it('keeps the whole build when its output graph keeps the same inserter and belt IDs', () => {
        const source = gearCopies();
        source.output_lines = graph(source);
        const plan = planRepeatedUnitConversion(source, { split: 1 });
        expect(plan).toMatchObject({ kind: 'available', split: 1 });
        if (plan.kind === 'available') expect(plan.candidate).toEqual(source);
    });

    it.each([['an output graph', graph], ['only output fallbacks', fallbacks]])(
        'remaps %s when stripping a feeder shifts the retained inserter IDs', (_label, outputLines) => {
            const source = gearCopies();
            source.chests = [{ id: 1, type: 'infinity-chest', item_filter: [{ item_name: { name: "iron-plate", quality: "normal" }, request_count: 100 }] }];
            source.inserters.forEach((inserter, index) => { inserter.id = index + 2; });
            source.inserters.unshift({ id: 1, source: { type: 'chest', id: 1 }, sink: { type: 'belt', id: 1 }, filters: [{ name: "iron-plate", quality: "normal" }] });
            expect(planRepeatedUnitConversion(source, { split: 1 })).toMatchObject({
                kind: 'available', retained: { inserters: [
                    { sourceId: 2, resultId: 1 }, { sourceId: 3, resultId: 2 },
                    { sourceId: 4, resultId: 3 }, { sourceId: 5, resultId: 4 },
                ] },
            });
            expect(planRepeatedUnitConversion({ ...source, output_lines: outputLines(source) }, { split: 1 })).toMatchObject({
                kind: 'available',
                candidate: { output_lines: outputLines === graph ? { drops: [{ inserter: 2 }, { inserter: 4 }] }
                    : { fallbacks: [{ inserter: 2 }, { inserter: 4 }] } },
            });
        },
    );

    it('remaps the terminal belt of the whole build when sparse belt IDs are renumbered', () => {
        const source = gearCopies();
        source.belts[0].id = 2;
        source.belts[1].id = 4;
        source.inserters.forEach(inserter => {
            if (inserter.source.type === 'belt') inserter.source.id = 2;
            if (inserter.sink.type === 'belt') inserter.sink.id = 4;
        });
        expect(planRepeatedUnitConversion(source, { split: 1 })).toMatchObject({
            kind: 'available', retained: { belts: [{ sourceId: 2, resultId: 1 }, { sourceId: 4, resultId: 2 }] },
        });
        expect(planRepeatedUnitConversion({ ...source, output_lines: graph(source) }, { split: 1 })).toMatchObject({
            kind: 'available', candidate: { output_lines: { terminal_lanes: [{ belt: 2, lane: 1 }] } },
        });
    });

    it('still splits a repeated build without output lines', () => {
        expect(planRepeatedUnitConversion(gearCopies())).toMatchObject({ kind: 'available', multiplicity: 2, copies: 2 });
    });

    it('still detects the copies and divisors of a build with an output graph', () => {
        const source = gearCopies();
        expect(repeatedUnitStructure({ ...source, output_lines: graph(source) })).toEqual({ splits: [2], units: [
            { machines: [1], inserters: [1, 2], chests: [], drills: [] },
            { machines: [2], inserters: [3, 4], chests: [], drills: [] },
        ] });
    });

    it('keeps the existing refusal for a build with no repetition', () => {
        const source = gearCopies(1);
        expect(planRepeatedUnitConversion({ ...source, output_lines: graph(source) })).toMatchObject({
            kind: 'unavailable', reason: { code: 'not-repeated' },
        });
    });

    it('keeps the existing refusal for a split that is not a divisor', () => {
        const source = gearCopies();
        expect(planRepeatedUnitConversion({ ...source, output_lines: graph(source) }, { split: 3 })).toMatchObject({
            kind: 'unavailable', reason: { code: 'split-not-divisor' },
        });
    });
});

describe('complete repeated-unit conversion', () => {
    it('proves translated pairs without a target and refuses a different ordered connection', () => {
        const source: RepeatedUnitSource = {
            machines: [1.5, 9.5].flatMap((x, index) => [
                { id: 2 * index + 1, position: { x, y: 1.5 }, recipe: { name: 'copper-cable', quality: 'normal' as const }, crafting_speed: 0.75, productivity: 0 },
                { id: 2 * index + 2, position: { x, y: 5.5 }, recipe: { name: 'electronic-circuit', quality: 'normal' as const }, crafting_speed: 0.75, productivity: 0 },
            ]),
            inserters: [1.5, 9.5].map((x, index) => ({
                id: index + 1, position: { x, y: 3.5 }, source: { type: 'machine', id: 2 * index + 1 }, sink: { type: 'machine', id: 2 * index + 2 },
            })),
            belts: [],
        };
        expect(repeatedUnitStructure(source)).toEqual({ splits: [2], units: [
            { machines: [1, 2], inserters: [1], chests: [], drills: [] },
            { machines: [3, 4], inserters: [2], chests: [], drills: [] },
        ] });
        const [first, second] = source.inserters;
        expect(repeatedUnitStructure({ ...source, inserters: [first, { ...second, source: second.sink, sink: { type: 'machine', id: second.source.id } }] })).toBeNull();
        expect(repeatedUnitStructure({ machines: [], inserters: [], belts: [] })).toBeNull();
    });

    it('numbers a named unit by proof order, even with sparse machine ids', () => {
        const source = eightUnits();
        source.belts[0].lanes[1] = { ...source.belts[0].lanes[0] };
        source.machines.forEach((machine, index) => { machine.id = 10 * index + 5; });
        source.inserters.forEach(inserter => {
            if (inserter.source.type === 'machine') inserter.source.id = 10 * (inserter.source.id - 1) + 5;
            if (inserter.sink.type === 'machine') inserter.sink.id = 10 * (inserter.sink.id - 1) + 5;
        });
        source.inserters[4].source = { type: 'belt', id: 1, near_lane: 2 };
        expect(planRepeatedUnitConversion(source)).toMatchObject({ kind: 'unavailable', reason: {
            code: 'near-lane-differs', units: [{ number: 3, machines: [25] }],
        } });
    });

    it('proves shared free-lane membership, preserves total, multiplies fractional Copies and passes real planning', () => {
        const source = eightUnits(), before = structuredClone(source);
        const plan = planRepeatedUnitConversion(source);
        expect(plan.kind).toBe('available');
        if (plan.kind !== 'available') return;
        expect(plan.multiplicity).toBe(8);
        expect(plan.copies).toBe(4);
        expect(plan.candidate.setpoint).toEqual({ ...source.setpoint, copies: 4 });
        expect(plan.retained.machines).toEqual([{ sourceIndex: 0, sourceId: 1, resultId: 1 }]);
        expect(plan.retained.inserters.map(it => it.sourceIndex)).toEqual([0, 1]);
        expect(plan.candidate.belts).toEqual(source.belts);
        expect(plan.candidate.inserters).toEqual(source.inserters.slice(0, 2));
        expect(() => validateConfig(plan.candidate)).not.toThrow();
        expect(() => validateConfig({ ...plan.candidate, setpoint: { ...plan.candidate.setpoint, copies: 0.5 } })).toThrow(FeasibilityError);
        expect(source).toEqual(before);
        plan.candidate.belts[0].lanes[0].stack_size = 2;
        expect(source).toEqual(before);
    });

    it('reads where the next copy stands from the places of the copies, which are no part of what makes them copies', () => {
        const placed = (gap: (unit: number) => number): Config => {
            const source = eightUnits();
            source.setpoint.copies = 1;
            source.machines.forEach((machine, i) => { machine.position = { x: gap(i), y: 3 }; });
            source.inserters.forEach((inserter, index) => { inserter.position = { x: gap(Math.floor(index / 2)) + 1.5 * (index % 2), y: 5 }; });
            return source;
        };
        const plan = planRepeatedUnitConversion(placed(i => 12 * i - 80.5));
        expect(plan.kind).toBe('available');
        if (plan.kind !== 'available') return;
        expect(plan.candidate.setpoint.copy_offset).toEqual({ x: 12, y: 0 });
        // copies that do not stand a fixed step apart, or a member without a place, leave the gap unsaid
        const uneven = planRepeatedUnitConversion(placed(i => i * i));
        expect(uneven.kind === 'available' && uneven.candidate.setpoint.copy_offset).toBeUndefined();
        const missing = placed(i => 12 * i);
        delete missing.inserters[3].position;
        const unplaced = planRepeatedUnitConversion(missing);
        expect(unplaced.kind === 'available' && unplaced.candidate.setpoint.copy_offset).toBeUndefined();
    });

    /**
     * Two copies of two gear machines and a faster one, each machine with an inserter from the plate belt and one onto the
     * gear belt; `xs` gives where the machines stand, in the order they are listed: three of the first copy, three of the
     * second. Each inserter stands beside its machine, `side` tiles along the belt (the drop beside it on the other side).
     */
    function twoCopies(xs: number[], side: number[] = xs.map(() => 1)): Config {
        const speeds = [1, 1, 2, 1, 1, 2];
        return {
            setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 1, copies: 1 },
            machines: xs.map((x, i) => ({ id: i + 1, recipe: { name: 'iron-gear-wheel', quality: 'normal' as const }, crafting_speed: speeds[i], productivity: 0, position: { x, y: 3 } })),
            inserters: xs.flatMap((x, i) => [
                { id: 2 * i + 1, source: { type: 'belt' as const, id: 1 }, sink: { type: 'machine' as const, id: i + 1 }, position: { x, y: 1 } },
                { id: 2 * i + 2, source: { type: 'machine' as const, id: i + 1 }, sink: { type: 'belt' as const, id: 2 }, position: { x: x + side[i], y: 5 } },
            ]),
            belts: [
                { id: 1, type: 'transport-belt', lanes: [{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 1 }, { ingredient: null, stack_size: 1 }] },
                { id: 2, type: 'transport-belt', lanes: [{ ingredient: { name: "iron-gear-wheel", quality: "normal" }, stack_size: 1 }, { ingredient: { name: "iron-gear-wheel", quality: "normal" }, stack_size: 1 }] },
            ], chests: [],
        } as Config;
    }
    const offsetOf = (config: Config) => {
        const plan = planRepeatedUnitConversion(config);
        expect(plan).toMatchObject({ kind: 'available', multiplicity: 2 });
        return plan.kind === 'available' ? plan.candidate.setpoint.copy_offset : 'unavailable';
    };

    it('pairs the members of the copies by their places, not by the order they are listed in', () => {
        // blueprint order: the second copy listed as the first is
        expect(offsetOf(twoCopies([0, 6, 3, 18, 24, 21]))).toEqual({ x: 18, y: 0 });
        // mirror order: the second copy's two gear machines listed the other way round
        expect(offsetOf(twoCopies([0, 6, 3, 24, 18, 21]))).toEqual({ x: 18, y: 0 });
    });

    it('keeps a stated gap the copies agree with and reads the gap again where they do not', () => {
        const stated = (offset: { x: number; y: number }) => {
            const source = twoCopies([0, 6, 3, 24, 18, 21]);
            source.setpoint.copy_offset = offset;
            return source;
        };
        expect(offsetOf(stated({ x: 18, y: 0 }))).toEqual({ x: 18, y: 0 });
        // a gap stated for other copies (one machine each, 6 tiles apart) is not the gap of the copies found
        expect(offsetOf(stated({ x: 6, y: 0 }))).toEqual({ x: 18, y: 0 });
    });

    it('gives no gap between copies that are mirrored against each other', () => {
        // the second copy is the first turned east to west: the faster machine and the drops stand on the other side
        const mirrored = twoCopies([0, 6, 12, 30, 24, 18], [1, 1, 1, -1, -1, -1]);
        expect(offsetOf(mirrored)).toBeUndefined();
        mirrored.setpoint.copy_offset = { x: 18, y: 0 };
        expect(offsetOf(mirrored)).toBeUndefined();
    });

    it('retains the complete composite GCD unit, internal buffers/drills, fuel, rules and nontrivial ID maps', () => {
        const source: Config = {
            setpoint: { item: { name: "iron-plate", quality: "normal" }, items_per_second: 1, copies: 1 },
            machines: Array.from({ length: 6 }, (_, i) => ({ id: i + 1, recipe: { name: 'iron-plate', quality: 'normal' as const }, crafting_speed: i < 4 ? 1 : 2, productivity: 0, prototype: 'stone-furnace', fuel: { name: "coal", quality: "normal" } })),
            chests: [
                ...Array.from({ length: 6 }, (_, i) => ({ id: i + 1, type: 'buffer-chest' as const, storage_size: 2, item_filter: { name: "iron-plate", quality: "normal" } })),
                { id: 7, type: 'infinity-chest', item_filter: [{ item_name: { name: "coal", quality: "normal" as const }, request_count: 50 }] },
            ],
            drills: { configs: Array.from({ length: 6 }, (_, i) => ({ id: i + 1, type: 'electric-mining-drill' as const,
                mined_item_name: { name: "iron-ore", quality: "normal" }, speed_bonus: 0, productivity: 40, target: { type: 'machine' as const, id: i + 1 }, overrides: { enable_control: { mode: 'AUTO' as const } } })) },
            belts: [{ id: 1, type: 'transport-belt', lanes: [{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 1 }, { ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 1 }] }],
            inserters: Array.from({ length: 6 }, (_, i) => [
                { id: i * 3 + 1, source: { type: 'chest' as const, id: 7 }, sink: { type: 'machine' as const, id: i + 1 }, filters: [{ name: "coal", quality: "normal" as const }], overrides: { enable_control: { mode: 'ALWAYS' as const } } },
                { id: i * 3 + 2, source: { type: 'machine' as const, id: i + 1 }, sink: { type: 'chest' as const, id: i + 1 }, filters: [{ name: "iron-plate", quality: "normal" }] },
                { id: i * 3 + 3, source: { type: 'chest' as const, id: i + 1 }, sink: { type: 'belt' as const, id: 1 }, filters: [{ name: "iron-plate", quality: "normal" }], overrides: { animation: { pickup_duration_ticks: 10 },
                    enable_control: { mode: 'CLOCKED' as const, ranges: [{ start: 0, end: 10 }, { start: 20, end: 30 }], window_cycle_ticks: 40 } } },
            ]).flat(), overrides: { kick_start_items: 0 },
        } as Config;
        const plan = planRepeatedUnitConversion(source);
        expect(plan.kind).toBe('available');
        if (plan.kind !== 'available') return;
        expect(plan.multiplicity).toBe(2);
        expect(plan.retained.machines.map(it => [it.sourceId, it.resultId])).toEqual([[1, 1], [2, 2], [5, 3]]);
        expect(plan.retained.inserters.map(it => it.sourceIndex)).toEqual([0, 1, 2, 3, 4, 5, 12, 13, 14]);
        expect(plan.candidate.drills?.configs.map(it => it.target.id)).toEqual([1, 2, 3]);
        expect(plan.candidate.chests?.map(it => it.id)).toEqual([1, 2, 3, 4]);
        expect(plan.candidate.inserters[6].source.id).toBe(4);
        expect(plan.candidate.inserters[7].sink.id).toBe(3);
        expect(plan.candidate.inserters[8].overrides).toEqual(source.inserters[14].overrides);
        expect(plan.candidate.overrides).toEqual(source.overrides);
        expect(plan.candidate.machines.every(it => sameItem(it.fuel, itemRef('coal')))).toBe(true);
    });

    it('keeps private drop geometry with every local dropper, but refuses coupled shared geometry', () => {
        const source = eightUnits();
        source.machines = source.machines.slice(0, 2);
        source.inserters = source.inserters.slice(0, 4);
        source.belts.push({ ...structuredClone(source.belts[1]), id: 3 });
        source.inserters[1].sink = { type: 'belt', id: 2, drop: { lane: 1, position: -0.5 } };
        source.inserters[3].sink = { type: 'belt', id: 3, drop: { lane: 1, position: -0.5 } };
        const private_plan = planRepeatedUnitConversion(source);
        expect(private_plan.kind).toBe('available');
        if (private_plan.kind === 'available') expect(private_plan.candidate.inserters[1].sink).toEqual(source.inserters[1].sink);
        source.belts.pop();
        source.inserters[3].sink.id = 2;
        expect(ConfigSchema.safeParse(source).success).toBe(true);
        expect(findRepeatedUnits(source).gcd).toBe(2);
        expect(planRepeatedUnitConversion(source)).toMatchObject({ kind: 'unavailable', reason: { code: 'unsupported-boundary' } });
    });

    it('does not discard machine-free transfers or normalize ordered metadata the detector ignores', () => {
        const ordered = eightUnits();
        ordered.inserters.filter((_, i) => i % 2 === 0).forEach(ins => { ins.filters = [{ name: "iron-plate", quality: "normal" }, { name: "copper-plate", quality: "normal" }]; });
        ordered.inserters[0].filters?.reverse();
        expect(findRepeatedUnits(ordered).gcd).toBe(8);
        expect(planRepeatedUnitConversion(ordered)).toMatchObject({ kind: 'unavailable', reason: { code: 'nonuniform-units' } });
        const subsystem = eightUnits();
        subsystem.inserters.push({ id: 17, source: { type: 'belt', id: 1 }, sink: { type: 'belt', id: 2 } });
        expect(planRepeatedUnitConversion(subsystem)).toMatchObject({ kind: 'unavailable', reason: { code: 'unassigned-entities' } });
    });

    /** The eight gear copies with their plate belt filled by inserters from chests: two infinity chests and a buffer chest */
    function fedUnits(): Config {
        const source = eightUnits();
        source.belts[0].lanes[0].lane_end = { kind: 'dead_end' };
        source.chests = [
            { id: 1, type: 'infinity-chest', item_filter: [{ item_name: { name: "iron-plate", quality: "normal" }, request_count: 100 }] },
            { id: 2, type: 'buffer-chest', storage_size: 48, item_filter: { name: "iron-plate", quality: "normal" } },
            { id: 3, type: 'infinity-chest', item_filter: [{ item_name: { name: "iron-plate", quality: "normal" }, request_count: 100 }] },
        ];
        source.inserters.push(
            { id: 17, source: { type: 'chest', id: 1 }, sink: { type: 'belt', id: 1 }, stack_size: 1, filters: [{ name: "iron-plate", quality: "normal" }] },
            { id: 18, source: { type: 'chest', id: 2 }, sink: { type: 'belt', id: 1 }, stack_size: 1, filters: [{ name: "iron-plate", quality: "normal" }] },
            { id: 19, source: { type: 'chest', id: 3 }, sink: { type: 'belt', id: 1 }, stack_size: 1, filters: [{ name: "iron-plate", quality: "normal" }] },
        );
        return source;
    }
    /** The same with the two infinity chests alone */
    function infinityFedUnits(): Config {
        const source = fedUnits();
        source.chests = source.chests!.filter(chest => chest.id !== 2);
        source.inserters = source.inserters.filter(inserter => inserter.id !== 18);
        return source;
    }

    it('leaves out the inserters that fill a belt from a chest nothing drops into, with their chests', () => {
        const source = fedUnits();
        // every copy also takes coal from a chest of its own: an inserter from a chest into a machine is part of its copy
        source.chests!.push(...Array.from({ length: 8 }, (_, i) => ({ id: 4 + i, type: 'infinity-chest' as const, item_filter: [{ item_name: { name: "coal", quality: "normal" as const }, request_count: 50 }] })));
        source.inserters.push(...Array.from({ length: 8 }, (_, i) => ({ id: 20 + i, source: { type: 'chest' as const, id: 4 + i }, sink: { type: 'machine' as const, id: i + 1 }, stack_size: 1, filters: [{ name: "coal", quality: "normal" as const }] })));
        // where the copies share the belt, the place an inserter from outside drops at couples no copies
        [16, 17, 18].forEach(index => { source.inserters[index].sink = { type: 'belt', id: 1, drop: { lane: 1, position: -0.5 } }; });
        const plan = planRepeatedUnitConversion(source);
        expect(plan.kind).toBe('available');
        if (plan.kind !== 'available') return;
        expect(plan.multiplicity).toBe(8);
        // one copy written by hand: its machine, its three inserters and its coal chest; the belt counts as supplied
        const by_hand: Config = {
            ...source,
            setpoint: { ...source.setpoint, copies: 4 },
            machines: [source.machines[0]],
            inserters: [{ ...source.inserters[0], id: 1 }, { ...source.inserters[1], id: 2 }, { ...source.inserters[19], id: 3, source: { type: 'chest', id: 1 } }],
            chests: [{ ...source.chests![3], id: 1 }],
        };
        expect(plan.candidate).toEqual(by_hand);
        expect(plan.retained.inserters.map(it => it.sourceIndex)).toEqual([0, 1, 19]);
        expect(plan.retained.chests.map(it => it.sourceIndex)).toEqual([3]);
    });

    it('passes Check on the one copy without the inserters from infinity chests', () => {
        const source = infinityFedUnits();
        const plan = planRepeatedUnitConversion(source);
        expect(plan.kind).toBe('available');
        if (plan.kind !== 'available') return;
        expect(plan.candidate.inserters).toEqual(source.inserters.slice(0, 2));
        expect(plan.candidate.chests).toEqual([]);
        expect(plan.candidate.belts).toEqual(source.belts);
        expect(() => validateConfig(plan.candidate)).not.toThrow();
    });

    it('leaves out a chest nothing refers to, and still refuses a belt nothing refers to', () => {
        const unreferenced = eightUnits();
        unreferenced.chests = [
            { id: 1, type: 'infinity-chest', item_filter: [], remove_unfiltered_items: true },
            { id: 2, type: 'buffer-chest', storage_size: 48, item_filter: { name: "iron-plate", quality: "normal" } },
        ];
        const plan = planRepeatedUnitConversion(unreferenced);
        expect(plan).toMatchObject({ kind: 'available', multiplicity: 8 });
        expect(plan.kind === 'available' && plan.candidate.chests).toEqual([]);
        const belt = eightUnits();
        belt.belts.push({ id: 3, type: 'transport-belt', lanes: [{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 1 }, { ingredient: null, stack_size: 1 }] });
        expect(planRepeatedUnitConversion(belt)).toEqual({ kind: 'unavailable', reason: { code: 'unassigned-entities',
            message: 'An unreferenced belt or infinity chest cannot be assigned to a complete copy.' } });
    });

    it('keeps the refusal when something drops into the chest an inserter fills the belt from', () => {
        const unassigned = { kind: 'unavailable', reason: { code: 'unassigned-entities', message: 'An inserter belongs to a subsystem without a machine.' } };
        // an inserter from the gear belt into the infinity chest
        const into_infinity = infinityFedUnits();
        into_infinity.inserters.push({ id: 20, source: { type: 'belt', id: 2 }, sink: { type: 'chest', id: 1 } });
        expect(planRepeatedUnitConversion(into_infinity)).toEqual(unassigned);
        // an inserter of a copy into the infinity chest that also fills the belt from outside: the chest is part of the build's flow
        const from_copy = infinityFedUnits();
        from_copy.inserters.splice(1, 1, { ...from_copy.inserters[1], sink: { type: 'chest', id: 1 } });
        expect(planRepeatedUnitConversion(from_copy)).toEqual({ kind: 'unavailable', reason: { code: 'unsupported-boundary',
            message: 'Infinity chests are supported only as external sources.' } });
        // an inserter into the buffer chest
        const into_buffer = fedUnits();
        into_buffer.inserters.push({ id: 20, source: { type: 'belt', id: 2 }, sink: { type: 'chest', id: 2 } });
        expect(planRepeatedUnitConversion(into_buffer)).toEqual({ kind: 'unavailable', reason: { code: 'unassigned-entities',
            message: 'A buffer chest or drill belongs to a subsystem without a machine.' } });
    });

    it('does not set aside an inserter from a chest that drops into anything but a belt', () => {
        const unassigned = { kind: 'unavailable', reason: { code: 'unassigned-entities', message: 'An inserter belongs to a subsystem without a machine.' } };
        // from the infinity chest into a car
        const into_car = infinityFedUnits();
        into_car.chests!.push({ id: 4, type: 'car' });
        into_car.inserters.push({ id: 20, source: { type: 'chest', id: 3 }, sink: { type: 'chest', id: 4 } });
        expect(planRepeatedUnitConversion(into_car)).toEqual(unassigned);
        // from the infinity chest into the buffer chest
        const into_chest = fedUnits();
        into_chest.inserters.push({ id: 20, source: { type: 'chest', id: 3 }, sink: { type: 'chest', id: 2 } });
        expect(planRepeatedUnitConversion(into_chest)).toEqual({ kind: 'unavailable', reason: { code: 'unassigned-entities',
            message: 'A buffer chest or drill belongs to a subsystem without a machine.' } });
    });

    // a candidate with such a belt and one without it do not give the same Check: nothing takes the belt's items off, which
    // Check refuses, so the belt is not left out of the candidate; the refusal names it
    it('refuses a belt that only an inserter from outside fills, and names it', () => {
        const source = infinityFedUnits();
        source.belts.push({ id: 3, type: 'transport-belt', lanes: [{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 1 }, { ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 1 }] });
        source.inserters.push({ id: 20, source: { type: 'chest', id: 3 }, sink: { type: 'belt', id: 3 } });
        expect(planRepeatedUnitConversion(source)).toEqual({ kind: 'unavailable', reason: { code: 'unassigned-entities',
            message: 'Belt 3 is filled from chests, and no group takes from it.', belts: [3] } });
        source.belts.push({ id: 4, type: 'transport-belt', lanes: [{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 1 }, { ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 1 }] });
        source.inserters.push({ id: 21, source: { type: 'chest', id: 3 }, sink: { type: 'belt', id: 4 } });
        expect(planRepeatedUnitConversion(source)).toMatchObject({ kind: 'unavailable', reason: { code: 'unassigned-entities',
            message: 'Belts 3 and 4 are filled from chests, and no group takes from them.', belts: [3, 4] } });
    });

    /** Every chest of the schema that keeps what it is given: all but the infinity chest */
    const KEEPING_CHESTS = Object.values(ChestType).filter(type => type !== ChestType.INFINITY_CHEST);
    const keepingChest = (type: typeof KEEPING_CHESTS[number], id: number): ChestConfig => type === ChestType.BUFFER_CHEST
        ? { id, type, storage_size: 48, item_filter: { name: "iron-gear-wheel", quality: "normal" } } : { id, type };

    it.each(KEEPING_CHESTS)('converts copies that each drop into a %s of their own', type => {
        const source = eightUnits();
        source.belts.pop();
        source.chests = source.machines.map(machine => keepingChest(type, machine.id));
        source.inserters.forEach((inserter, index) => { if (index % 2 === 1) inserter.sink = { type: 'chest', id: (index + 1) / 2 }; });
        const plan = planRepeatedUnitConversion(source);
        expect(plan).toMatchObject({ kind: 'available', multiplicity: 8, copies: 4 });
        if (plan.kind !== 'available') return;
        expect(plan.candidate.inserters).toEqual(source.inserters.slice(0, 2));
        expect(plan.candidate.chests).toEqual([source.chests[0]]);
        expect(plan.units[1]).toEqual({ machines: [2], inserters: [3, 4], chests: [2], drills: [], kept: false, copy_of: 0 });
        expect(repeatedUnitStructure(source)?.splits).toEqual([2, 4, 8]);
        expect(() => validateConfig(plan.candidate)).not.toThrow();
        // a chest that two units drop into joins them: seven units and one of another kind are no copies
        source.inserters[3].sink = { type: 'chest', id: 1 };
        expect(planRepeatedUnitConversion(source)).toMatchObject({ kind: 'unavailable' });
    });

    it.each(KEEPING_CHESTS)('converts copies that each pass their gears through a %s onto the shared belt', type => {
        const source = eightUnits();
        source.chests = source.machines.map(machine => keepingChest(type, machine.id));
        source.inserters.forEach((inserter, index) => { if (index % 2 === 1) inserter.sink = { type: 'chest', id: (index + 1) / 2 }; });
        source.inserters.push(...source.machines.map(({ id }) => ({ id: 16 + id, source: { type: 'chest' as const, id }, sink: { type: 'belt' as const, id: 2 },
            stack_size: 1, filters: [{ name: "iron-gear-wheel", quality: "normal" as const }] })));
        const plan = planRepeatedUnitConversion(source);
        expect(plan).toMatchObject({ kind: 'available', multiplicity: 8, copies: 4 });
        if (plan.kind !== 'available') return;
        expect(plan.retained.inserters.map(it => it.sourceId)).toEqual([1, 2, 17]);
        expect(plan.candidate.chests).toEqual([source.chests[0]]);
    });

    it('tells copies apart by what their cars hold and by their slot filters', () => {
        for (const difference of [{ contents: [{ slot: 1, item: { name: "iron-gear-wheel", quality: "normal" as const }, count: 5 }] }, { slot_filters: [{ slot: 1, blocked: true as const }] }]) {
            const source = eightUnits();
            source.chests = source.machines.map(({ id }) => ({ id, type: 'car' as const, ...(id === 3 && difference) }));
            source.inserters.forEach((inserter, index) => { if (index % 2 === 1) inserter.sink = { type: 'chest', id: (index + 1) / 2 }; });
            source.belts.pop();
            expect(planRepeatedUnitConversion(source)).toMatchObject({ kind: 'unavailable' });
        }
    });

    it('refuses units of a machine that places its results into a container', () => {
        // two ore voider cells side by side: each recycler places its returns into a car of its own
        const unit = (n: number) => ({
            machine: { id: n, recipe: { name: 'iron-ore-recycling', quality: 'normal' as const }, crafting_speed: 16.875, productivity: 0, prototype: 'recycler', result_target: { type: 'chest' as const, id: 2 * n } },
            inserters: [
                { id: 2 * n - 1, source: { type: 'chest' as const, id: 2 * n }, sink: { type: 'machine' as const, id: n }, stack_size: 16, filters: [{ name: "iron-ore", quality: "normal" }] },
                { id: 2 * n, source: { type: 'chest' as const, id: 2 * n - 1 }, sink: { type: 'machine' as const, id: n }, stack_size: 16, filters: [{ name: "iron-ore", quality: "normal" }] },
            ],
            chests: [{ type: 'infinity-chest', id: 2 * n - 1, item_filter: [{ item_name: { name: "iron-ore", quality: "normal" }, request_count: 100 }] }, { type: 'car', id: 2 * n }],
        });
        const units = [unit(1), unit(2)];
        const source = ConfigSchema.parse({
            setpoint: { item: { name: "iron-ore", quality: "normal" }, items_per_second: 400, copies: 1, counts: 'destroyed' },
            machines: units.map(it => it.machine), inserters: units.flatMap(it => it.inserters), belts: [], chests: units.flatMap(it => it.chests),
        }) as Config;
        expect(planRepeatedUnitConversion(source)).toMatchObject({ kind: 'unavailable', reason: { code: 'unsupported-boundary' } });
    });

    it('fails closed on unrepresentable exact Copies, unsupported fields and execution order', () => {
        const source = eightUnits();
        source.setpoint.copies = Number.MAX_SAFE_INTEGER;
        expect(planRepeatedUnitConversion(source)).toMatchObject({ kind: 'unavailable', reason: { code: 'copies-not-representable' } });
        const unknown = eightUnits();
        Object.assign(unknown.machines[0], { absolute_entity_reference: 8 });
        expect(planRepeatedUnitConversion(unknown)).toMatchObject({ kind: 'unavailable', reason: { code: 'invalid-config' } });
        const reordered = eightUnits();
        reordered.machines.reverse();
        expect(planRepeatedUnitConversion(reordered)).toMatchObject({ kind: 'unavailable', reason: { code: 'unsupported-order' } });
    });
});

describe('a split of the copies: the build as fewer units times more copies', () => {
    /** The first `units` gear units of eightUnits written out by hand, as `split` copies of the build would give them */
    function byHand(units: number, copies: number): Config {
        const source = eightUnits();
        return { ...source, setpoint: { ...source.setpoint, copies }, machines: source.machines.slice(0, units), inserters: source.inserters.slice(0, 2 * units) };
    }

    it('offers each divisor of the copies found, each candidate the units written out by hand at its copies', () => {
        const source = eightUnits();
        for (const [split, units, copies] of [[2, 4, 1], [4, 2, 2], [8, 1, 4]] as const) {
            const plan = planRepeatedUnitConversion(source, { split });
            expect(plan).toMatchObject({ kind: 'available', multiplicity: 8, split, copies });
            if (plan.kind !== 'available') return;
            expect(plan.candidate).toEqual(byHand(units, copies));
            expect(plan.units.filter(unit => unit.kept).map(unit => unit.machines)).toEqual(Array.from({ length: units }, (_, i) => [i + 1]));
        }
        // the default is the whole multiplicity, as before
        expect(planRepeatedUnitConversion(source)).toMatchObject({ kind: 'available', split: 8, copies: 4 });
        // a split of 1 is the whole build
        const whole = planRepeatedUnitConversion(source, { split: 1 });
        expect(whole).toMatchObject({ kind: 'available', multiplicity: 8, split: 1, copies: 0.5 });
        expect(whole.kind === 'available' && whole.candidate).toEqual(source);
        for (const split of [3, 16, 0]) {
            expect(planRepeatedUnitConversion(source, { split })).toMatchObject({ kind: 'unavailable', reason: { code: 'split-not-divisor' } });
        }
    });

    it('lists every unit with its entities and marks the ones the split keeps', () => {
        const plan = planRepeatedUnitConversion(eightUnits(), { split: 4 });
        expect(plan.kind).toBe('available');
        if (plan.kind !== 'available') return;
        expect(plan.units).toHaveLength(8);
        expect(plan.units[2]).toEqual({ machines: [3], inserters: [5, 6], chests: [], drills: [], kept: false, copy_of: 0 });
        expect(plan.units.map(unit => unit.kept)).toEqual([true, true, false, false, false, false, false, false]);
    });

    it('says of every unit which kept unit it is a copy of, within the units that are copies of each other', () => {
        const copies = (source: Config, split: number) => {
            const plan = planRepeatedUnitConversion(source, { split });
            return plan.kind === 'available' ? plan.units.map(unit => unit.copy_of) : plan.reason.code;
        };
        expect(copies(eightUnits(), 2)).toEqual([0, 1, 2, 3, 0, 1, 2, 3]);
        expect(copies(eightUnits(), 4)).toEqual([0, 1, 0, 1, 0, 1, 0, 1]);
        expect(copies(eightUnits(), 1)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
        // two kinds of unit with the same recipe, in the order 1, 2, 2, 1
        const mixed = byHand(4, 1);
        [1, 2].forEach(index => { mixed.machines[index].productivity = 10; });
        expect(copies(mixed, 2)).toEqual([0, 1, 1, 0]);
    });

    it('reads the gap between the copies of a split from the units each copy holds', () => {
        const source = eightUnits();
        source.setpoint.copies = 1;
        source.machines.forEach((machine, i) => { machine.position = { x: 12 * i, y: 3 }; });
        source.inserters.forEach((inserter, index) => { inserter.position = { x: 12 * Math.floor(index / 2) + 1.5 * (index % 2), y: 5 }; });
        const offset = (split: number) => { const plan = planRepeatedUnitConversion(source, { split }); return plan.kind === 'available' ? plan.candidate.setpoint.copy_offset : plan.reason.code; };
        expect(offset(2)).toEqual({ x: 48, y: 0 });
        expect(offset(4)).toEqual({ x: 24, y: 0 });
        expect(offset(8)).toEqual({ x: 12, y: 0 });
    });

    it('splits four units on one shared belt in two or in four', () => {
        const source = byHand(4, 1);
        expect(planRepeatedUnitConversion(source, { split: 4 })).toMatchObject({ kind: 'available', multiplicity: 4, copies: 4 });
        expect(planRepeatedUnitConversion(source, { split: 2 })).toMatchObject({ kind: 'available', multiplicity: 4, copies: 2 });
    });

    /** Four gear units; units 1 to `onA` take plates from belt 1, the others from belt 3, a belt like it; all drop onto belt 2 */
    function twoBelts(on_a: number): Config {
        const source = byHand(4, 1);
        source.belts.push({ ...structuredClone(source.belts[0]), id: 3 });
        source.inserters.forEach((inserter, index) => { if (index % 2 === 0 && index / 2 >= on_a) inserter.source = { type: 'belt', id: 3, near_lane: 1 }; });
        return source;
    }

    it('refuses a split whose kept units still repeat by the proof\'s count', () => {
        const source = twoBelts(2);
        expect(findRepeatedUnits(source).gcd).toBe(4);
        // two groups of two: the proof finds 2 copies; the kept units, one on each belt, are copies of each other again
        expect(planRepeatedUnitConversion(source)).toMatchObject({ kind: 'unavailable', reason: { code: 'candidate-still-repeated' } });
        expect(planRepeatedUnitConversion(source, { split: 2 })).toMatchObject({ kind: 'unavailable', reason: { code: 'candidate-still-repeated' } });
        expect(planRepeatedUnitConversion(source, { split: 4 })).toMatchObject({ kind: 'unavailable', reason: { code: 'split-not-divisor' } });
    });

    it('names the first unit that differs where the groups of units give no copies', () => {
        const source = twoBelts(3);
        expect(findRepeatedUnits(source).gcd).toBe(4);
        expect(planRepeatedUnitConversion(source)).toEqual({ kind: 'unavailable', reason: { code: 'nonuniform-units',
            message: 'Group 4 (machine 4) differs from group 1 (machine 1) in its wiring, resources or configuration.', units: [{ number: 4, machines: [4] }] } });
    });

    it('refuses units that take from the other near lane, and names them', () => {
        const source = eightUnits();
        source.belts[0].lanes = [source.belts[0].lanes[0], structuredClone(source.belts[0].lanes[0])];
        source.inserters[4].source = { type: 'belt', id: 1, near_lane: 2 };
        expect(planRepeatedUnitConversion(source)).toEqual({ kind: 'unavailable', reason: { code: 'near-lane-differs',
            message: 'Group 3 (machine 3) picks up from a different near lane from groups 1, 2 and 4 to 8 (machines 1, 2 and 4 to 8). A clock made for one group can fall short on a group that picks up from the other lane.',
            units: [{ number: 3, machines: [3] }] } });
        expect(planRepeatedUnitConversion(source, { split: 2 })).toMatchObject({ kind: 'unavailable', reason: { code: 'near-lane-differs' } });
    });

    // a mark the export gives a drop that side-loads changes the drop check, its note and the side-loaded drop notice of a
    // candidate, but not its clock: units with and without it are copies, and the candidate keeps the marks of the units it keeps
    it('takes units whose drops carry side-load marks unlike the others as copies, the kept units with their own marks', () => {
        const source = eightUnits();
        [1, 3].forEach((index, k) => { source.inserters[index].sink = { type: 'belt', id: 2, drop_capture: { status: 'side-loaded', tiles: 20 - 4 * k } }; });
        const plan = planRepeatedUnitConversion(source);
        expect(plan).toMatchObject({ kind: 'available', multiplicity: 8, copies: 4 });
        if (plan.kind !== 'available') return;
        expect(plan.candidate.inserters).toEqual(source.inserters.slice(0, 2));
        const half = planRepeatedUnitConversion(source, { split: 2 });
        expect(half.kind === 'available' && half.candidate.inserters).toEqual(source.inserters.slice(0, 8));
        // the units without marks are kept where they come first
        const later = eightUnits();
        [13, 15].forEach(index => { later.inserters[index].sink = { type: 'belt', id: 2, drop_capture: { status: 'side-loaded', tiles: 3 } }; });
        const unmarked = planRepeatedUnitConversion(later);
        expect(unmarked.kind === 'available' && unmarked.candidate.inserters).toEqual(later.inserters.slice(0, 2));
    });

    it('refuses units whose own lanes end otherwise than the others\' lanes, and names them', () => {
        const source = byHand(4, 1);
        source.belts.push(...[3, 4, 5, 6].map(id => ({ id, type: 'transport-belt' as const, lanes: [{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 1,
            sharing: 'per_copy' as const, lane_end: { kind: id < 6 ? 'unknown' as const : 'dead_end' as const } }, { ingredient: null, stack_size: 1 }] as Config['belts'][number]['lanes'] })));
        source.inserters.forEach((inserter, index) => { if (index % 2 === 0) inserter.source = { type: 'belt', id: 3 + index / 2, near_lane: 1 }; });
        source.belts.shift();
        expect(planRepeatedUnitConversion(source)).toEqual({ kind: 'unavailable', reason: { code: 'lane-ends-differ',
            message: 'Group 4 (machine 4) takes from lanes that end differently from the lanes of groups 1 to 3 (machines 1 to 3): a dead end, a moving belt or an end not known. Give these lanes the same end to plan the build as copies.',
            units: [{ number: 4, machines: [4] }] } });
        // two units of each end are two copies of a unit of each: no difference to name
        source.belts[3].lanes[0].lane_end = { kind: 'dead_end' };
        expect(planRepeatedUnitConversion(source)).toMatchObject({ kind: 'available', multiplicity: 2 });
    });

    /** The eight gear units, each dropping its gears into an infinity chest of its own that removes them: a sink for each unit */
    function sinkUnits(): Config {
        const source = eightUnits();
        source.belts.pop();
        source.chests = source.machines.map(machine => ({ id: machine.id, type: 'infinity-chest' as const, item_filter: [], remove_unfiltered_items: true }));
        source.inserters.forEach((inserter, index) => { if (index % 2 === 1) inserter.sink = { type: 'chest', id: 1 + (index - 1) / 2 }; });
        return source;
    }

    it('keeps the infinity chest that only an inserter of one unit drops into, as that unit\'s sink', () => {
        const source = sinkUnits();
        const plan = planRepeatedUnitConversion(source);
        expect(plan).toMatchObject({ kind: 'available', multiplicity: 8, copies: 4 });
        if (plan.kind !== 'available') return;
        expect(plan.candidate.chests).toEqual([source.chests![0]]);
        expect(plan.candidate.inserters).toEqual(source.inserters.slice(0, 2));
        expect(plan.units[0]).toEqual({ machines: [1], inserters: [1, 2], chests: [], drills: [], kept: true, copy_of: 0 });
        expect(() => validateConfig(plan.candidate)).not.toThrow();
        const half = planRepeatedUnitConversion(source, { split: 2 });
        expect(half.kind === 'available' && half.candidate.chests).toEqual(source.chests!.slice(0, 4));
    });

    it('still refuses an infinity chest that two units drop into, or that an inserter takes from', () => {
        const refusal = { kind: 'unavailable', reason: { code: 'unsupported-boundary', message: 'Infinity chests are supported only as external sources.' } };
        const shared = sinkUnits();
        shared.inserters[3].sink = { type: 'chest', id: 1 };
        expect(planRepeatedUnitConversion(shared)).toEqual(refusal);
        const taken_from = sinkUnits();
        taken_from.belts.push({ id: 2, type: 'transport-belt', lanes: [{ ingredient: { name: "iron-gear-wheel", quality: "normal" }, stack_size: 1 }, { ingredient: { name: "iron-gear-wheel", quality: "normal" }, stack_size: 1 }] });
        taken_from.inserters.push({ id: 17, source: { type: 'chest', id: 1 }, sink: { type: 'belt', id: 2 } });
        expect(planRepeatedUnitConversion(taken_from)).toEqual(refusal);
    });

    it('keeps the refusals of a machine that places its results, an export belt and coupled drops, for a split too', () => {
        // two ore voider cells side by side, as above: each recycler places its returns into a car of its own
        const cell = (n: number) => ({
            machine: { id: n, recipe: { name: 'iron-ore-recycling', quality: 'normal' as const }, crafting_speed: 16.875, productivity: 0, prototype: 'recycler', result_target: { type: 'chest' as const, id: 2 * n } },
            inserters: [
                { id: 2 * n - 1, source: { type: 'chest' as const, id: 2 * n }, sink: { type: 'machine' as const, id: n }, stack_size: 16, filters: [{ name: "iron-ore", quality: "normal" }] },
                { id: 2 * n, source: { type: 'chest' as const, id: 2 * n - 1 }, sink: { type: 'machine' as const, id: n }, stack_size: 16, filters: [{ name: "iron-ore", quality: "normal" }] },
            ],
            chests: [{ type: 'infinity-chest', id: 2 * n - 1, item_filter: [{ item_name: { name: "iron-ore", quality: "normal" }, request_count: 100 }] }, { type: 'car', id: 2 * n }],
        });
        const cells = [cell(1), cell(2)];
        const target = ConfigSchema.parse({ setpoint: { item: { name: "iron-ore", quality: "normal" }, items_per_second: 400, copies: 1, counts: 'destroyed' },
            machines: cells.map(it => it.machine), inserters: cells.flatMap(it => it.inserters), belts: [], chests: cells.flatMap(it => it.chests) }) as Config;
        const exported = eightUnits();
        exported.belts[1] = { id: 2, type: 'transport-belt', strategy: 'export', lanes: [{ ingredient: { name: "iron-gear-wheel", quality: "normal" }, stack_size: 1, consumption_per_second: 3.5 }, { ingredient: { name: "iron-gear-wheel", quality: "normal" }, stack_size: 1 }] } as Config['belts'][number];
        const coupled = eightUnits();
        coupled.inserters.forEach((inserter, index) => { if (index % 2 === 1) inserter.sink = { type: 'belt', id: 2, drop: { lane: 1, position: -0.5 } }; });
        const messages = [
            [target, 'A machine that places its results into a container is not supported in repeated copies.'],
            [exported, 'Export belts have fixed external demand and cannot be converted automatically.'],
            [coupled, 'A shared belt has coupled drop coordinates. Select one complete copy in Factorio.'],
        ] as const;
        for (const [config, message] of messages) for (const split of [undefined, 2]) {
            expect(planRepeatedUnitConversion(config, split === undefined ? {} : { split })).toEqual({ kind: 'unavailable', reason: { code: 'unsupported-boundary', message } });
        }
    });
});

describe('the equal copies of a build, for a clock of one of them', () => {
    type Inserter = Config['inserters'][number];
    /** Four gear machines written out, each with its pickup and its output inserter, on shared belts */
    function written(change: (build: Config) => void = () => { }): Config {
        const build = eightUnits();
        build.setpoint = { ...build.setpoint, items_per_second: 2, copies: 1 };
        build.machines = build.machines.slice(0, 4);
        build.inserters = build.inserters.slice(0, 8);
        change(build);
        return build;
    }
    const drop = (build: Config, machine: number) => build.inserters[2 * machine - 1].sink as Extract<Inserter['sink'], { type: 'belt' }>;
    const pickup = (build: Config, machine: number) => build.inserters[2 * machine - 2].source as Extract<Inserter['source'], { type: 'belt' }>;

    it.each<[string, (build: Config) => void]>([
        ['a mirrored machine', build => { build.machines[1].mirror = true; }],
        ['the direction of the belt at the drop', build => { drop(build, 2).belt_direction = 4; }],
        ['the output belt', build => {
            build.belts.push({ ...structuredClone(build.belts[1]), id: 3, flow_direction: 4 });
            drop(build, 2).id = 3;
        }],
        ['the near lane', build => { pickup(build, 2).near_lane = 2; }],
        ['the speed of a machine that makes less than its share', build => { build.machines[1].crafting_speed = 0.2; }],
    ])('pairs copies that differ in %s, which "Plan as" still refuses', (_, change) => {
        const build = written(change);
        const copies = equalCopiesOf(build)!;
        expect(copies.count).toBe(4);
        expect(copies.one_copy.setpoint).toMatchObject({ items_per_second: 2, copies: 4 });
        expect(copies.partners).toMatchObject({
            'machine:1': ['machine:1', 'machine:2', 'machine:3', 'machine:4'],
            'inserter:1': ['inserter:1', 'inserter:3', 'inserter:5', 'inserter:7'],
            'inserter:2': ['inserter:2', 'inserter:4', 'inserter:6', 'inserter:8'],
        });
        expect(planRepeatedUnitConversion(build).kind).toBe('unavailable');
    });

    it('gives the one copy the slowest machine of its partners', () => {
        const build = written(it => { it.machines.forEach((machine, at) => { machine.crafting_speed = [1, 0.75, 1.25, 1][at]; }); });
        expect(equalCopiesOf(build)!.one_copy.machines).toEqual([{ ...build.machines[0], crafting_speed: 0.75 }]);
    });

    it('finds none where one copy is odd, where the build has one copy and where it states copies', () => {
        expect(equalCopiesOf(written(build => { build.inserters[2].stack_size = 2; }))).toBeNull();
        expect(equalCopiesOf(written(build => { build.machines.length = 1; build.inserters.length = 2; }))).toBeNull();
        expect(equalCopiesOf(written(build => { build.setpoint.copies = 2; }))).toBeNull();
    });

    it('leaves the output lines, a stated spacing without places and the flow of the belts to the check of the whole build', () => {
        const copies = equalCopiesOf(written(build => {
            build.belts.forEach(belt => { belt.flow_direction = 4; });
            build.setpoint.copy_offset = { x: 3, y: 0 };
            build.output_lines = { lines: [{ id: '10/1', length: 256 }, { id: '12/1', length: 256 }], splitters: [], terminal_lanes: [], copies: 1, fallbacks: [],
                side_loads: [{ sender: '12/1', receiver: '10/1', side: 'upstream', onto: 'belt' }],
                drops: [1, 2, 3, 4].map(machine => ({ inserter: 2 * machine, copy: 1, entity: null, line: machine === 1 ? '12/1' : '10/1', spot: 128 })) };
        }))!;
        expect(copies.count).toBe(4);
        expect(copies.one_copy).not.toHaveProperty('output_lines');
        expect(copies.one_copy.setpoint).not.toHaveProperty('copy_offset');
        copies.one_copy.belts.forEach(belt => expect(belt).not.toHaveProperty('flow_direction'));
    });

    it('keeps the spacing that the places of the copies give, on purpose: it shapes only the proposal', () => {
        const build = written(it => {
            it.machines.forEach((machine, at) => { machine.position = { x: 12 * at - 80.5, y: 3 }; });
            it.inserters.forEach((inserter, at) => { inserter.position = { x: 12 * Math.floor(at / 2) - 80.5, y: at % 2 === 0 ? 1 : 5 }; });
        });
        expect(equalCopiesOf(build)!.one_copy.setpoint.copy_offset).toEqual({ x: 12, y: 0 });
        build.setpoint.copy_offset = { x: 3, y: 0 };
        expect(equalCopiesOf(build)!.one_copy.setpoint.copy_offset).toEqual({ x: 12, y: 0 });
    });

    /**
     * Three copies, 12 tiles apart: two gear machines that each take plates from the shared belt and hand their gears to a third,
     * which drops onto the output belt. `order` lists the copies, and the machines and inserters of each, by their place in a copy
     */
    function threeCopies(order: { copy: number; machines: number[]; inserters: number[] }[], change: (build: Config) => void = () => { }): Config {
        const build = eightUnits();
        const [plates, gears] = [build.inserters[0].filters, build.inserters[1].filters];
        const machine_ids = order.flatMap(({ copy, machines }) => machines.map(at => `${copy}/${at}`));
        const idOf = (copy: number, at: number) => machine_ids.indexOf(`${copy}/${at}`) + 1;
        build.setpoint = { ...build.setpoint, items_per_second: 1, copies: 1 };
        build.machines = order.flatMap(({ copy, machines }) => machines.map(at => ({ ...build.machines[0], id: idOf(copy, at), position: { x: 12 * copy + 4 * at, y: 3 } })));
        build.inserters = order.flatMap(({ copy, inserters }) => inserters.map((at): Omit<Inserter, 'id'> => {
            const machine = (it: number) => ({ type: 'machine' as const, id: idOf(copy, it) }), position = { x: 12 * copy + at, y: 1 };
            if (at < 2) return { source: { type: 'belt', id: 1, near_lane: 1 }, sink: machine(at), stack_size: 1, filters: plates, position };
            if (at < 4) return { source: machine(at - 2), sink: machine(2), stack_size: 1, filters: gears, position };
            return { source: machine(2), sink: { type: 'belt', id: 2 }, stack_size: 1, filters: gears, position };
        })).map((inserter, at) => ({ ...inserter, id: at + 1 })) as Inserter[];
        change(build);
        return build;
    }
    const listed = { machines: [0, 1, 2], inserters: [0, 1, 2, 3, 4] };
    const mixed = [{ copy: 1, machines: [2, 0, 1], inserters: [4, 3, 0, 2, 1] }, { copy: 2, ...listed }, { copy: 0, machines: [1, 2, 0], inserters: [2, 0, 4, 1, 3] }];
    const placesOf = (build: Config, copies: NonNullable<ReturnType<typeof equalCopiesOf>>) => Object.entries(copies.partners).filter(([key]) => !key.startsWith('belt:'))
        .map(([, partners]) => partners.map(partner => {
            const [kind, id] = partner.split(':');
            return (kind === 'machine' ? build.machines : build.inserters).find(row => row.id === Number(id))!.position!.x;
        }));

    it('finds copies whose rows are listed in different orders, pairs them by place and keeps their spacing', () => {
        const build = threeCopies(mixed), copies = equalCopiesOf(build)!;
        expect(copies.count).toBe(3);
        expect(copies.one_copy.setpoint).toMatchObject({ copies: 3, copy_offset: { x: 12, y: 0 } });
        const places = placesOf(build, copies);
        expect(places).toHaveLength(8);
        places.forEach(([first, ...rest]) => expect(rest).toEqual([first + 12, first + 24]));
        // rows are the order in which inserters run, and nothing checks the whole build after "Plan as"
        expect(planRepeatedUnitConversion(build)).toMatchObject({ kind: 'unavailable', reason: { code: 'nonuniform-units' } });
    });

    it('finds the spacing of copies that stand in line but are listed out of line', () => {
        const build = threeCopies([1, 2, 0].map(copy => ({ copy, ...listed })));
        expect(equalCopiesOf(build)!.one_copy.setpoint.copy_offset).toEqual({ x: 12, y: 0 });
    });

    it('finds copies whose row numbers do not increase, which "Plan as" still refuses', () => {
        const build = threeCopies([0, 1, 2].map(copy => ({ copy, ...listed })), it => {
            it.inserters.forEach(inserter => { inserter.id = 16 - inserter.id!; });
        });
        const copies = equalCopiesOf(build)!;
        expect(copies.count).toBe(3);
        placesOf(build, copies).forEach(([first, ...rest]) => expect(rest).toEqual([first + 12, first + 24]));
        expect(planRepeatedUnitConversion(build)).toMatchObject({ kind: 'unavailable', reason: { code: 'unsupported-order' } });
    });

    /** Gear machines at the places given, each with its output inserter and one or more pickups of the stack sizes given, as they are listed */
    function gearMachines(machines: { x: number; y: number; belt?: number; speed?: number; hands: number[] }[]): Config {
        const build = eightUnits(), [plates, gears] = [build.inserters[0].filters, build.inserters[1].filters];
        build.setpoint = { ...build.setpoint, items_per_second: 1, copies: 1 };
        build.belts.push({ ...structuredClone(build.belts[0]), id: 3 });
        build.machines = machines.map(({ x, y, speed = 1 }, at) => ({ ...build.machines[0], id: at + 1, crafting_speed: speed, position: { x, y } }));
        build.inserters = machines.flatMap(({ x, y, belt = 1, hands }, at) => {
            const machine = { type: 'machine' as const, id: at + 1 };
            return [...hands.map(hand => ({ source: { type: 'belt' as const, id: belt, near_lane: 1 as const }, sink: machine, stack_size: hand, filters: plates,
                position: { x: x + hand - 1, y: y - 2 } })), { source: machine, sink: { type: 'belt' as const, id: 2 }, stack_size: 1, filters: gears, position: { x, y: y + 2 } }];
        }).map((inserter, at) => ({ ...inserter, id: at + 1 })) as Inserter[];
        if (machines.every(({ belt = 1 }) => belt === 1)) build.belts.length = 2;
        return build;
    }

    it('keeps the copies that the order of the rows shows, where the wiring alone would show more', () => {
        const row = (y: number, belt: number, speeds: number[]) => speeds.map((speed, at) => ({ x: 4 * at, y, belt, speed, hands: at % 2 === 0 ? [1, 2] : [2, 1] }));
        for (const build of [gearMachines([...row(0, 1, [1, 2, 1, 2]), ...row(10, 3, [3, 4, 3, 4])]), gearMachines(row(0, 1, [1, 2, 1, 2]))]) {
            const copies = equalCopiesOf(build)!;
            expect(copies.count).toBe(2);
            expect(copies.one_copy.setpoint.copy_offset).toEqual({ x: 8, y: 0 });
        }
    });

    it('finds the spacing between two rows of machines that are listed by column', () => {
        const by_column = [0, 4, 8].flatMap(x => [0, 10].map(y => ({ x, y, hands: [x === 8 ? 2 : 1] })));
        for (const machines of [by_column, [...by_column].sort((a, b) => a.y - b.y)]) {
            const { count, one_copy } = equalCopiesOf(gearMachines(machines))!;
            expect(count).toBe(2);
            expect(one_copy.setpoint.copy_offset).toEqual({ x: 0, y: 10 });
            expect(one_copy.machines.map(machine => machine.position)).toEqual([0, 4, 8].map(x => ({ x, y: 0 })));
        }
    });

    it.each<[string, (build: Config) => void]>([
        ['a hand', build => { build.inserters[0].stack_size = 2; }],
        ['what an inserter is joined to', build => {
            // both hands of the copy take from one gear machine, so the other one's gears stay in it
            const [one, other] = build.inserters.filter(it => it.source.type === 'machine' && it.sink.type === 'machine').slice(0, 2);
            other.source = structuredClone(one.source);
        }],
    ])('finds none where one copy differs in %s, whatever the order', (_, change) => {
        expect(equalCopiesOf(threeCopies(mixed, change))).toBeNull();
    });
});
