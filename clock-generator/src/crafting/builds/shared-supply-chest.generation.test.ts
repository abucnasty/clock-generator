import { describe, expect, it } from 'vitest';
import { ConfigSchema } from '../../config/schema';
import { quiet } from '../generate-blueprint-test-helpers';
import { generateClockAlternatives } from '../alternatives/alternatives';
import { leaveOutBackwardScheduling } from '../../../tests/crafting/backward-scheduling-test-helpers';

// these tests are of the strategies that run before it
leaveOutBackwardScheduling();

type End = { type: 'chest' | 'machine'; id: number };
const chest = (id: number): End => ({ type: 'chest', id });
const machine: End = { type: 'machine', id: 1 };
const supply = (id: number) => ({ id, type: 'infinity-chest', item_filter: [{ item_name: { name: 'iron-plate', quality: 'normal' }, request_count: 100 }] });
const products = { id: 4, type: 'infinity-chest', item_filter: [], remove_unfiltered_items: true };
const car = { id: 2, type: 'car' };
const silo = { id: 3, type: 'rocket-silo', recipe_quality: 'normal' };

/** A gear machine whose gears go into chest 4, with the chests and the other inserters given */
function gears(chests: object[], ends: [End, End][]) {
    return ConfigSchema.parse({
        format: 2,
        setpoint: { item: { name: 'iron-gear-wheel', quality: 'normal' }, items_per_second: 1, copies: 1 },
        machines: [{ id: 1, recipe: { name: 'iron-gear-wheel', quality: 'normal' }, prototype: 'assembling-machine-3', crafting_speed: 1.25, productivity: 0 }],
        belts: [], chests: [...chests, products],
        inserters: [...ends, [machine, chest(4)]].map(([source, sink], i) => ({ id: i + 1, source, sink, prototype: 'stack-inserter', quality: 'legendary', stack_size: 16 })),
    });
}

const clocksOf = (config: ReturnType<typeof gears>) => generateClockAlternatives(config, { logger: quiet }).alternatives
    .map(({ id, verdict, result }) => ({ id, verdict, windows: result.clock_windows }));

describe('inserters that take from one chest, one of them into a chest or a car', () => {
    it('gets the clocks of the build with a supply chest for each, where the car goes on into a rocket silo', () => {
        const from = (second: number) => clocksOf(gears(second === 1 ? [supply(1), car, silo] : [supply(1), supply(second), car, silo],
            [[chest(1), chest(2)], [chest(2), chest(3)], [chest(second), machine]]));
        const separate = from(5);
        expect(separate.some(clock => clock.verdict === 'stable')).toBe(true);
        expect(from(1)).toEqual(separate);
    });

    it('gets a stable clock where both fill the car that feeds the machine', () => {
        const clocks = clocksOf(gears([supply(1), car], [[chest(1), chest(2)], [chest(1), chest(2)], [chest(2), machine]]));
        expect(clocks).toEqual(clocksOf(gears([supply(1), supply(5), car], [[chest(1), chest(2)], [chest(5), chest(2)], [chest(2), machine]])));
        expect(clocks.some(clock => clock.verdict === 'stable')).toBe(true);
    });

    it.each([
        ['a car', car],
        ['an infinity chest', { ...products, id: 2 }],
        ['a buffer chest', { id: 2, type: 'buffer-chest', storage_size: 1, item_filter: { name: 'iron-plate', quality: 'normal' } }],
    ])('gets a stable clock where one only fills %s that nothing takes from', (_, sink) => {
        const clocks = clocksOf(gears([supply(1), sink], [[chest(1), chest(2)], [chest(1), machine]]));
        expect(clocks.some(clock => clock.verdict === 'stable')).toBe(true);
    });

    it.each([['the machine', machine], ['a chest', chest(5)]])('gets a stable clock where a car, which can run out, supplies a chest and %s', (_, sink) => {
        const others: [End, End][] = sink === machine ? [] : [[chest(1), machine]];
        const clocks = clocksOf(gears([supply(1), car, { ...products, id: 5 }, { ...products, id: 6 }],
            [[chest(1), chest(2)], [chest(1), chest(2)], [chest(2), chest(6)], [chest(2), sink], ...others]));
        expect(clocks.some(clock => clock.verdict === 'stable')).toBe(true);
    });

    const box = (id: number, storage_size: number) => ({ id, type: 'buffer-chest', storage_size, item_filter: { name: 'iron-plate', quality: 'normal' } });

    it('gets a stable clock where a steel chest supplies the machine and a chest that supplies it too', () => {
        const clocks = clocksOf(gears([supply(1), box(2, 48), box(3, 48)],
            [[chest(1), chest(2)], [chest(2), chest(3)], [chest(3), machine], [chest(2), machine]]));
        expect(clocks.some(clock => clock.verdict === 'stable')).toBe(true);
    });

    it('gets a stable clock where the chest has no room for a full hand of each inserter that takes from it', () => {
        // one slot holds 100 plates, and the hands of seven inserters are 112
        const ids = [11, 12, 13, 14, 15, 16, 17];
        const clocks = clocksOf(gears([supply(1), box(2, 1), ...ids.map(id => box(id, 1))],
            [[chest(1), chest(2)], ...ids.map((id): [End, End] => [chest(2), chest(id)]), ...ids.map((id): [End, End] => [chest(id), machine])]));
        expect(clocks.some(clock => clock.verdict === 'stable')).toBe(true);
    });

    it('gets a stable clock where a full slot holds fewer barrels than the inserter into the next chest can carry', () => {
        const barrel = { name: 'barrel', quality: 'normal' };
        const slot = (id: number) => ({ id, type: 'buffer-chest', storage_size: 1, item_filter: barrel });
        const filler = (id: number): End => ({ type: 'machine', id });
        const ends: [End, End, number][] = [[chest(1), chest(2), 10], [chest(2), chest(3), 16], [chest(2), filler(1), 10],
            [chest(3), filler(2), 10], [filler(1), chest(4), 10], [filler(2), chest(4), 10]];
        const clocks = clocksOf(ConfigSchema.parse({
            format: 2,
            setpoint: { item: { name: 'water-barrel', quality: 'normal' }, items_per_second: 9, copies: 1 },
            machines: [1, 2].map(id => ({ id, recipe: { name: 'water-barrel', quality: 'normal' }, prototype: 'assembling-machine-3', crafting_speed: 1.25, productivity: 0 })),
            belts: [], chests: [{ id: 1, type: 'infinity-chest', item_filter: [{ item_name: barrel, request_count: 100 }] }, slot(2), slot(3), products],
            inserters: ends.map(([source, sink, stack_size], i) => ({ id: i + 1, source, sink, prototype: 'stack-inserter', quality: 'legendary', stack_size })),
        }));
        expect(clocks.some(clock => clock.verdict === 'stable')).toBe(true);
    });
});
