import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { findRepeatedUnits, validateCopies } from './copies-validator';
import { planRepeatedUnitConversion } from './repeated-unit-conversion';
import { parseConfig } from './loader';
import { Config } from './schema';
import { itemRef, recipeRef } from '../data/item-ref';

type Machine = Config['machines'][number];
type Inserter = Config['inserters'][number];

const machine = (id: number, recipe: string): Machine => ({ id, recipe: { name: recipe, quality: 'normal' as const }, productivity: 0, crafting_speed: 1 });

// an input belt carries its item on lane 1 only; an output belt with no drop spots takes drops on both lanes
const INPUTS = new Set(['iron-plate', 'copper-plate', 'coal']);
const belt = (id: number, ingredient: string): Config['belts'][number] => ({
    id,
    type: 'transport-belt',
    lanes: [{ ingredient: itemRef(ingredient), stack_size: 1 }, { ingredient: INPUTS.has(ingredient) ? null : itemRef(ingredient), stack_size: 1 }],
});

const inserter = (source: Inserter['source'], sink: Inserter['sink']): Inserter => ({ source, sink, stack_size: 1 });

const config = (parts: Partial<Config> & { copies?: number }): Config => ({
    setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 1, copies: parts.copies ?? 1 },
    machines: [],
    inserters: [],
    belts: [],
    ...parts,
});

const intoMachine = (belt_id: number, machine_id: number) => inserter({ type: 'belt', id: belt_id }, { type: 'machine', id: machine_id });
const outOfMachine = (machine_id: number, belt_id: number) => inserter({ type: 'machine', id: machine_id }, { type: 'belt', id: belt_id });
const between = (from: number, to: number) => inserter({ type: 'machine', id: from }, { type: 'machine', id: to });

/** A pair of machines, the first fed from belt 1 and handing over to the second, which drops onto belt 2 */
const pair = (first: number, second: number) => [
    intoMachine(1, first),
    between(first, second),
    outOfMachine(second, 2),
];

describe('validateCopies', () => {
    it('keeps otherwise identical units at different recipe qualities apart', () => {
        const normal = machine(1, 'iron-gear-wheel');
        const uncommon = { ...machine(2, 'iron-gear-wheel'), recipe: recipeRef('iron-gear-wheel', 'uncommon') };
        const build = config({ machines: [normal, uncommon] });

        expect(findRepeatedUnits(build)).toMatchObject({ gcd: 1, copies: [] });
        build.machines[1] = { ...uncommon, recipe: normal.recipe };
        expect(findRepeatedUnits(build)).toMatchObject({ gcd: 2, copies: [{ machine_ids: [1] }, { machine_ids: [2] }] });
    });

    it('distinguishes filters of opposite modes and keeps equivalent lists together', () => {
        const first = { ...intoMachine(1, 1), filters: [{ name: "iron-plate", quality: "normal" as const }] };
        const second = { ...intoMachine(1, 2), filters: [{ name: "iron-plate", quality: "normal" as const }], filter_mode: 'blacklist' as const };
        const build = config({
            machines: [machine(1, 'iron-gear-wheel'), machine(2, 'iron-gear-wheel')],
            inserters: [first, second, outOfMachine(1, 2), outOfMachine(2, 2)],
            belts: [belt(1, 'iron-plate'), belt(2, 'iron-gear-wheel')],
        });
        const signatures = () => new Set(findRepeatedUnits(build).units.map(unit => unit.signature)).size;
        expect(signatures()).toBe(2);
        expect(planRepeatedUnitConversion(build).kind).toBe('unavailable');
        build.inserters[1] = { ...second, filter_mode: 'whitelist' };
        expect(signatures()).toBe(1);
        build.inserters[0] = { ...first, filters: undefined };
        build.inserters[1] = { ...second, filters: [] };
        expect(signatures()).toBe(1);
    });
    // a config of several identical units is clocked as given: the copies are found, for the site's note, and not refused
    it('finds two identical machine-to-machine pairs and names the machines of each copy, and does not refuse them', () => {
        const c = config({
            machines: [machine(1, 'copper-cable'), machine(2, 'electronic-circuit'), machine(3, 'copper-cable'), machine(4, 'electronic-circuit')],
            inserters: [...pair(1, 2), ...pair(3, 4)],
            belts: [belt(1, 'copper-plate'), belt(2, 'electronic-circuit')],
            copies: 3,
        });
        const found = findRepeatedUnits(c);
        expect(found.gcd).toBe(2);
        expect(found.copies).toEqual([{ machine_ids: [1, 2] }, { machine_ids: [3, 4] }]);

        expect(() => validateCopies(c)).not.toThrow();
    });

    it('finds copies that stand in different places: positions are not a setting', () => {
        const at = (x: number) => ({ position: { x, y: 0.5 } });
        const c = config({
            machines: [{ ...machine(1, 'copper-cable'), ...at(1.5) }, { ...machine(2, 'electronic-circuit'), ...at(4.5) },
                { ...machine(3, 'copper-cable'), ...at(10.5) }, { ...machine(4, 'electronic-circuit'), ...at(13.5) }],
            inserters: [...pair(1, 2), inserter({ type: 'chest', id: 1 }, { type: 'machine', id: 1 }),
                ...pair(3, 4), inserter({ type: 'chest', id: 2 }, { type: 'machine', id: 3 })].map((it, index) => ({ ...it, ...at(index), direction: 4 })),
            belts: [belt(1, 'copper-plate'), belt(2, 'electronic-circuit')],
            chests: [{ type: 'car', id: 1, position: { x: 0, y: 9 } }, { type: 'car', id: 2, position: { x: 9, y: 9 } }],
        } as Partial<Config>);
        expect(findRepeatedUnits(c).copies).toEqual([{ machine_ids: [1, 2] }, { machine_ids: [3, 4] }]);
    });

    it('does not refuse a config of copies 1 that holds two identical units', () => {
        const c = config({
            machines: [machine(1, 'copper-cable'), machine(2, 'electronic-circuit'), machine(3, 'copper-cable'), machine(4, 'electronic-circuit')],
            inserters: [...pair(1, 2), ...pair(3, 4)],
            belts: [belt(1, 'copper-plate'), belt(2, 'electronic-circuit')],
        });
        expect(findRepeatedUnits(c).gcd).toBe(2);
        expect(() => validateCopies(c)).not.toThrow();
    });

    it('ignores ids and listing order when comparing units', () => {
        const c = config({
            machines: [machine(9, 'electronic-circuit'), machine(5, 'copper-cable'), machine(7, 'electronic-circuit'), machine(2, 'copper-cable')],
            inserters: [...pair(5, 9).reverse(), ...pair(2, 7)],
            belts: [belt(2, 'electronic-circuit'), belt(1, 'copper-plate')],
        });
        expect(findRepeatedUnits(c).copies).toEqual([{ machine_ids: [2, 7] }, { machine_ids: [5, 9] }]);
    });

    it('finds three identical single machines fed from a belt and dropping onto a belt of the same spec', () => {
        const c = config({
            machines: [machine(1, 'iron-gear-wheel'), machine(2, 'iron-gear-wheel'), machine(3, 'iron-gear-wheel')],
            inserters: [
                intoMachine(1, 1), outOfMachine(1, 3),
                intoMachine(2, 2), outOfMachine(2, 4),
                intoMachine(1, 3), outOfMachine(3, 5),
            ],
            belts: [belt(1, 'iron-plate'), belt(2, 'iron-plate'), belt(3, 'iron-gear-wheel'), belt(4, 'iron-gear-wheel'), belt(5, 'iron-gear-wheel')],
        });
        expect(findRepeatedUnits(c).gcd).toBe(3);
        expect(findRepeatedUnits(c).copies).toEqual([{ machine_ids: [1] }, { machine_ids: [2] }, { machine_ids: [3] }]);
        expect(() => validateCopies(c)).not.toThrow();
    });

    it('does not refuse units that repeat while another unit appears another number of times', () => {
        // Two cable casters, each feeding its own circuit plant, and one plastic plant: {A, A, B}.
        const c = config({
            machines: [machine(1, 'casting-copper-cable'), machine(2, 'advanced-circuit'), machine(3, 'casting-copper-cable'), machine(4, 'advanced-circuit'), machine(5, 'plastic-bar')],
            inserters: [intoMachine(1, 1), between(1, 2), intoMachine(1, 3), between(3, 4), intoMachine(3, 5), outOfMachine(2, 2), outOfMachine(4, 2)],
            belts: [belt(1, 'copper-plate'), belt(2, 'advanced-circuit'), belt(3, 'coal')],
        });
        // The plastic plant joins nothing, so the components are {1, 2}, {3, 4} and {5}.
        const found = findRepeatedUnits(c);
        expect(found.units).toHaveLength(3);
        expect(found.gcd).toBe(1);
        expect(() => validateCopies(c)).not.toThrow();
    });

    it('does not refuse a single chain', () => {
        const c = config({
            machines: [machine(1, 'copper-cable'), machine(2, 'electronic-circuit'), machine(3, 'advanced-circuit')],
            inserters: [intoMachine(1, 1), between(1, 2), between(2, 3), outOfMachine(3, 2)],
            belts: [belt(1, 'copper-plate'), belt(2, 'advanced-circuit')],
        });
        expect(findRepeatedUnits(c).units).toHaveLength(1);
        expect(() => validateCopies(c)).not.toThrow();
    });

    it('does not refuse two pairs joined by one inserter, which are one unit', () => {
        const c = config({
            machines: [machine(1, 'copper-cable'), machine(2, 'electronic-circuit'), machine(3, 'copper-cable'), machine(4, 'electronic-circuit')],
            inserters: [...pair(1, 2), ...pair(3, 4), between(2, 3)],
            belts: [belt(1, 'copper-plate'), belt(2, 'electronic-circuit')],
        });
        expect(findRepeatedUnits(c).units).toHaveLength(1);
        expect(() => validateCopies(c)).not.toThrow();
    });

    it('tells units apart that differ in a spec', () => {
        const c = config({
            machines: [machine(1, 'iron-gear-wheel'), { ...machine(2, 'iron-gear-wheel'), productivity: 0.1 }],
            inserters: [intoMachine(1, 1), outOfMachine(1, 2), intoMachine(1, 2), outOfMachine(2, 2)],
            belts: [belt(1, 'iron-plate'), belt(2, 'iron-gear-wheel')],
        });
        expect(findRepeatedUnits(c).gcd).toBe(1);
    });

    it('ignores where the feeders and the underground entrances of a lane stand, as it ignores positions', () => {
        const fed = (id: number, supply_tiles: number, underground_entrances: number[]) => {
            const it = belt(id, 'iron-plate');
            Object.assign(it.lanes[0], { supply_tiles, underground_entrances });
            return it;
        };
        const c = config({
            machines: [machine(1, 'iron-gear-wheel'), machine(2, 'iron-gear-wheel')],
            inserters: [intoMachine(1, 1), intoMachine(3, 2), outOfMachine(1, 2), outOfMachine(2, 2)],
            belts: [fed(1, 9, [1]), belt(2, 'iron-gear-wheel'), fed(3, 10, [2, 5])],
        });
        expect(findRepeatedUnits(c).copies).toEqual([{ machine_ids: [1] }, { machine_ids: [2] }]);
    });

    it('does not let infinity chests or belts join units', () => {
        const c = config({
            machines: [machine(1, 'iron-gear-wheel'), machine(2, 'iron-gear-wheel')],
            chests: [{ type: 'infinity-chest', id: 1, item_filter: [{ item_name: { name: "iron-plate", quality: "normal" }, request_count: 10 }] }],
            inserters: [
                inserter({ type: 'chest', id: 1 }, { type: 'machine', id: 1 }),
                inserter({ type: 'chest', id: 1 }, { type: 'machine', id: 2 }),
                outOfMachine(1, 1), outOfMachine(2, 1),
            ],
            belts: [belt(1, 'iron-gear-wheel')],
        });
        expect(findRepeatedUnits(c).units).toHaveLength(2);
        expect(findRepeatedUnits(c).gcd).toBe(2);
    });
});

describe('validateCopies on the config samples', () => {
    const root = path.resolve(__dirname, '../../resources/config-samples');

    const filesUnder = (dir: string) => fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter(file => file.endsWith('.json')).map(file => path.join(dir, file));

    it('does not refuse any sample', async () => {
        let checked = 0;
        for (const file of filesUnder(root)) {
            let sample: Config;
            try {
                sample = await parseConfig(fs.readFileSync(file, 'utf-8'));
            } catch {
                continue; // not a config
            }
            checked++;
            expect(() => validateCopies(sample), path.relative(root, file)).not.toThrow();
        }
        expect(checked).toBeGreaterThan(10);
    });

    it('does not refuse the advanced circuit sample: two cable casters, two circuit plants and one plastic plant', async () => {
        const file = path.join(root, 'intermediates/advanced-circuit/advanced-circuit-240.json');
        const sample = await parseConfig(fs.readFileSync(file, 'utf-8'));
        const found = findRepeatedUnits(sample);
        expect(found.units).toHaveLength(1); // the plastic plant feeds both circuit plants
        expect(found.gcd).toBe(1);
    });
});

it('distinguishes repeated units whose infinity chests have different removal settings', () => {
    const c = config({
        machines: [machine(1, 'iron-gear-wheel'), machine(2, 'iron-gear-wheel')],
        belts: [belt(1, 'iron-plate')],
        chests: [1, 2].map(id => ({ id, type: 'infinity-chest', item_filter: [{ item_name: { name: "iron-gear-wheel", quality: "normal" }, request_count: 1 }], remove_unfiltered_items: id === 1 })),
        inserters: [intoMachine(1, 1), intoMachine(1, 2), ...[1, 2].map(id => inserter({ type: 'machine', id }, { type: 'chest', id }))],
    });
    expect(findRepeatedUnits(c).gcd).toBe(1);
    c.chests![1] = { ...c.chests![0], id: 2 };
    expect(findRepeatedUnits(c).gcd).toBe(2);
});
