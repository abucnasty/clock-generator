import { describe, expect, it } from 'vitest';
import { inOrders, placedBuild, randomCopies, type PlacedMachine } from '../../tests/configs/placed-copies';
import { equalCopiesOf } from './equal-copies';
import { convertRepeatedUnits } from './repeated-unit-conversion';
import type { Config } from './schema';

type Copies = { count: number; gap: { x: number; y: number } | undefined };
const NONE: Copies = { count: 1, gap: undefined };

/** What the order of the rows alone shows: it stays the answer where it has a gap */
function listedCopies(build: Config): Copies {
    const plan = convertRepeatedUnits(build, {}, 'loose');
    return plan.kind === 'available' ? { count: plan.split, gap: plan.candidate.setpoint.copy_offset } : NONE;
}
function copiesOf(build: Config): Copies {
    const copies = equalCopiesOf(build);
    return copies === null ? NONE : { count: copies.count, gap: copies.one_copy.setpoint.copy_offset };
}

/**
 * The copies of one build in several orders of its rows and numbers. Those with a gap are found in each order, except where the order
 * of the rows gives more copies without one, and where the order of the rows gives a gap by itself that is the answer
 */
function expectSameInEveryOrder(machines: readonly PlacedMachine[], seed: number): Copies[] {
    const orders = inOrders(machines, seed).map(build => ({ listed: listedCopies(build), found: copiesOf(build) }));
    const most = Math.max(0, ...orders.filter(({ found }) => found.gap !== undefined).map(({ found }) => found.count));
    const by_place = orders.filter(({ listed }) => listed.gap === undefined && listed.count <= Math.max(most, 1)).map(({ found }) => found);
    by_place.forEach(found => {
        expect(found, `seed ${seed}`).toEqual(by_place[0]);
        if (most > 0) expect(found, `seed ${seed}`).toEqual({ count: most, gap: expect.anything() });
    });
    for (const { listed, found } of orders) if (listed.gap !== undefined || listed.count > Math.max(most, 1)) expect(found, `seed ${seed}`).toEqual(listed);
    return orders.map(({ found }) => found);
}

describe('the equal copies of a build in several orders of its rows and numbers', () => {
    const row = (y: number, belt: number, speeds: number[]) => speeds.map((speed, at): PlacedMachine => ({ x: 4 * at, y, belt, speed, hands: at % 2 === 0 ? [1, 2] : [2, 1] }));
    const by_row = [0, 10].flatMap(y => [0, 4, 8].map((x): PlacedMachine => ({ x, y, hands: [x === 8 ? 2 : 1] })));
    const hands_by_row = [0, 4].flatMap((x): PlacedMachine[] => [{ x: 2 * x, y: 0, speed: 3, hands: [2, 1] }, { x: 2 * x + 4, y: 10, belt: 2 + x / 4, hands: [1, 2] }]);
    const blocks = (xs: number[]): PlacedMachine[] => [...xs.map(x => ({ x, y: 0, hands: [1] })), ...[0, 4].map(x => ({ x, y: 10, hands: [2] }))];

    it.each<[string, PlacedMachine[], Copies]>([
        ['two rows where the wiring alone would show more', [...row(0, 1, [1, 2, 1, 2]), ...row(10, 2, [3, 4, 3, 4])], { count: 2, gap: { x: 8, y: 0 } }],
        ['one row where the wiring alone would show more', row(0, 1, [1, 2, 1, 2]), { count: 2, gap: { x: 8, y: 0 } }],
        ['two rows listed by row', by_row, { count: 2, gap: { x: 0, y: 10 } }],
        ['two rows listed by column', [...by_row].sort((a, b) => a.x - b.x), { count: 2, gap: { x: 0, y: 10 } }],
        ['groups with two machines in one row, listed by copy', blocks([0, 8, 4, 12]), { count: 2, gap: { x: 4, y: 0 } }],
        ['groups with two machines in one row, listed along it', blocks([0, 4, 8, 12]), { count: 2, gap: { x: 4, y: 0 } }],
        ['two rows that differ in which hand stands first', hands_by_row, { count: 2, gap: { x: 8, y: 0 } }],
    ])('finds the same copies in every order: %s', (_, machines, copies) => {
        expect(copiesOf(placedBuild(machines))).toEqual(copies);
        expectSameInEveryOrder(machines, 1).forEach(({ count }) => expect(count).toBe(copies.count));
    });

    it('keeps the copies that the order of the rows shows where the places show none', () => {
        const machines: PlacedMachine[] = [{ x: 4, y: 0, belt: 1, speed: 1, hands: [1, 2] }, { x: 0, y: 0, belt: 1, speed: 2, hands: [1, 2] },
            { x: 0, y: 10, belt: 3, speed: 2, hands: [2, 1] }, { x: 4, y: 10, belt: 3, speed: 2, hands: [2, 1] }];
        expect(copiesOf(placedBuild(machines))).toMatchObject({ count: 2 });
        expectSameInEveryOrder(machines, 1);
    });

    it('finds the same copies of random builds', () => {
        for (let seed = 1; seed <= 40; seed++) expectSameInEveryOrder(randomCopies(seed), seed);
    });
});
