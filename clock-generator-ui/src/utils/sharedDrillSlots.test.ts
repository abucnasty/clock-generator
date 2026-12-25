import { itemRef } from 'clock-generator/light';
import { describe, expect, it } from 'vitest';
import { bufferChest, containerChest, drill, infinityChest } from '../test/fixtures';
import { advisoryLine, sharedDrillSlotsRows } from './advisory';
import type { ChestFormData, SlotFilterFormData } from './configForm/formData';
import { sharedDrillSlots } from './sharedDrillSlots';

const [iron, copper, coal] = ['iron-ore', 'copper-ore', 'coal'].map(name => itemRef(name));
const into = (chest: number, ...ores: (typeof iron | null)[]) =>
    ores.map((ore, index) => drill(index + 1, { mined_item_name: ore, target: { type: 'chest', id: chest } }));
/** The first `count` slots, blocked or filtered to an item */
const slots = (count: number, item?: typeof iron, from = 1): SlotFilterFormData[] =>
    Array.from({ length: count }, (_, index) => item ? { slot: from + index, item } : { slot: from + index, blocked: true as const });
const car = (slot_filters?: SlotFilterFormData[]) => containerChest(1, 'car', { slot_filters });

describe('two drills with different ores into one container', () => {
    it.each([
        { type: 'car', free: 80 }, { type: 'tank', free: 80 }, { type: 'cargo-wagon', free: 40 },
    ] as const)('share the slots of a $type without filters', ({ type, free }) => {
        const found = sharedDrillSlots(into(1, iron, coal), [containerChest(1, type)]);
        expect(found).toEqual([{ chest_id: 1, type, free, one_of_several: false, ores: [
            { item: iron, drills: 1, has_filtered_slot: false }, { item: coal, drills: 1, has_filtered_slot: false },
        ] }]);
    });

    it('counts a slot as free when it is neither blocked nor filtered to another item', () => {
        const filters = [...slots(70), ...slots(6, copper, 71)];
        expect(sharedDrillSlots(into(1, iron, coal), [car(filters)])[0].free).toBe(4);
    });

    it('reads a filter past the last slot as no filter', () => {
        const [shared] = sharedDrillSlots(into(1, iron, coal), [car([{ slot: 81, item: iron }])]);
        expect(shared).toMatchObject({ free: 80, ores: [{ has_filtered_slot: false }, { has_filtered_slot: false }] });
    });

    it('counts one item in two qualities as two ores, since a slot holds one of them', () => {
        expect(sharedDrillSlots(into(1, iron, itemRef('iron-ore', 'rare')), [car()])).toHaveLength(1);
    });
});

it.each<{ why: string; drills: ReturnType<typeof into>; chests: ChestFormData[] }>([
    { why: 'both drills bring the same ore', drills: into(1, iron, iron), chests: [car()] },
    { why: 'every slot is blocked', drills: into(1, iron, coal), chests: [car(slots(80))] },
    { why: 'every slot is filtered', drills: into(1, iron, coal), chests: [car([...slots(40, iron), ...slots(40, coal, 41)])] },
    { why: 'each ore has a filtered slot, though others are free', drills: into(1, iron, coal), chests: [car([...slots(1, iron), ...slots(1, coal, 2)])] },
    { why: 'each drill has a container of its own', drills: [...into(1, iron), ...into(2, coal)], chests: [car(), containerChest(2, 'tank')] },
    { why: 'a drill has no ore yet', drills: into(1, iron, null), chests: [car()] },
    { why: 'the drills drop into a machine', drills: [drill(1), drill(2, { mined_item_name: coal })], chests: [car()] },
    { why: 'the container is a chest without slot filters', drills: into(1, iron, coal), chests: [bufferChest(1)] },
    { why: 'the container is an infinity chest', drills: into(1, iron, coal), chests: [infinityChest(1)] },
    { why: 'the container is a rocket silo', drills: into(1, iron, coal), chests: [containerChest(1, 'rocket-silo')] },
])('finds nothing when $why', ({ drills, chests }) => {
    expect(sharedDrillSlots(drills, chests)).toEqual([]);
});

/** The title and the rows of the only advisory, as the window shows them, with the ids as names */
function wordsOf(drills: ReturnType<typeof into>, chests: ChestFormData[]) {
    const [shared, ...more] = sharedDrillSlots(drills, chests);
    expect(more).toEqual([]);
    const [[, what], [, why], [, fix]] = sharedDrillSlotsRows(shared, item => ({ 'iron-ore': 'Iron ore', 'copper-ore': 'Copper ore', coal: 'Coal' })[item.name]!);
    return { title: advisoryLine({ kind: 'shared-drill-slots', shared }), what, why, fix };
}

describe('the words, each part by what is true of the case', () => {
    const TWO = 'Two ores share the free slots of one container', SEVERAL = 'Several ores share the free slots of one container';
    const ONE_KIND = 'A slot holds one kind of item. ';
    const OTHER_WAYS = ' You can also set the filters here, under Filtered slots. Or use one container for each ore.';
    const FOUR_FREE = ' 4 of its slots have no filter, so each slot takes the first ore that reaches it.';
    const ONE_FREE = ' 1 of its slots has no filter, so it takes the first ore that reaches it.';
    const three_drop = 'The mining drills for iron ore, copper ore and coal all drop into the car.';
    const both_drop = 'The mining drill for iron ore and the mining drill for coal both drop into the car.';
    const iron_fills = `${ONE_KIND}When iron ore fills all free slots, coal has no room, and the machine that needs it stops.`;
    const each_a_slot = `In the game, give each ore a filtered slot of its own in the car, then import the build again.${OTHER_WAYS}`;
    const each_ore = `In the game, filter slots of the car for each of these ores, then import the build again.${OTHER_WAYS}`;
    const coal_too = `In the game, filter slots of the car for coal too, then import the build again.${OTHER_WAYS}`;
    /** All but `free` slots blocked, after one slot filtered to each of `items` */
    const leaving = (free: number, ...items: (typeof iron)[]) => [...items.flatMap((item, index) => slots(1, item, index + 1)), ...slots(80 - free - items.length, undefined, items.length + 1)];

    it.each([
        { why: 'three ores', drills: into(1, iron, copper, coal), filters: leaving(4),
            words: { title: SEVERAL, what: three_drop + FOUR_FREE, why: `${ONE_KIND}When some of the ores fill all free slots, the rest have no room, and the machines that need them stop.`, fix: each_ore } },
        { why: 'one free slot', drills: into(1, iron, coal), filters: leaving(1),
            words: { title: TWO, what: both_drop + ONE_FREE, why: `${ONE_KIND}When one ore fills the free slot, the other ore has no room, and the machine that needs it stops.`, fix: each_a_slot } },
        { why: 'several drills for one ore', drills: into(1, iron, coal, iron), filters: leaving(4),
            words: { title: TWO, what: `The mining drills for iron ore and the mining drill for coal all drop into the car.${FOUR_FREE}`,
                why: `${ONE_KIND}When one ore fills all free slots, the other ore has no room, and the machine that needs it stops.`,
                fix: `In the game, filter slots of the car for iron ore and other slots for coal, then import the build again.${OTHER_WAYS}` } },
        { why: 'several drills for each ore', drills: into(1, iron, iron, coal, coal), filters: leaving(4),
            words: { title: TWO, what: `The mining drills for iron ore and the mining drills for coal all drop into the car.${FOUR_FREE}`,
                why: `${ONE_KIND}When one ore fills all free slots, the other ore has no room, and the machine that needs it stops.`,
                fix: `In the game, filter slots of the car for iron ore and other slots for coal, then import the build again.${OTHER_WAYS}` } },
        { why: 'a filtered slot for one ore', drills: into(1, iron, coal), filters: leaving(4, iron),
            words: { title: TWO, what: `${both_drop}${FOUR_FREE} Only iron ore has filtered slots.`, why: iron_fills, fix: coal_too } },
        { why: 'a filtered slot for the ore of the second drill', drills: into(1, coal, iron), filters: leaving(4, iron),
            words: { title: TWO, what: `The mining drill for coal and the mining drill for iron ore both drop into the car.${FOUR_FREE} Only iron ore has filtered slots.`, why: iron_fills, fix: coal_too } },
        { why: 'three ores and one free slot', drills: into(1, iron, copper, coal), filters: leaving(1),
            words: { title: SEVERAL, what: three_drop + ONE_FREE, why: `${ONE_KIND}When one ore fills the free slot, the rest have no room, and the machines that need them stop.`, fix: each_a_slot } },
        { why: 'three ores, two of them filtered', drills: into(1, iron, copper, coal), filters: leaving(4, iron, copper),
            words: { title: SEVERAL, what: `${three_drop}${FOUR_FREE} Only iron ore and copper ore have filtered slots.`,
                why: `${ONE_KIND}When other ores fill all free slots, an ore without filtered slots has no room, and the machine that needs it stops.`, fix: each_ore } },
        { why: 'three ores, one filtered, and one free slot', drills: into(1, iron, copper, coal), filters: leaving(1, iron),
            words: { title: SEVERAL, what: `${three_drop}${ONE_FREE} Only iron ore has filtered slots.`,
                why: `${ONE_KIND}When another ore fills the free slot, an ore without filtered slots has no room, and the machine that needs it stops.`, fix: each_a_slot } },
        { why: 'one free slot and a filtered slot for one ore', drills: into(1, iron, coal), filters: leaving(1, iron),
            words: { title: TWO, what: `${both_drop}${ONE_FREE} Only iron ore has filtered slots.`,
                why: `${ONE_KIND}When iron ore fills the free slot, coal has no room, and the machine that needs it stops.`,
                fix: `In the game, filter the free slot of the car for coal, then import the build again.${OTHER_WAYS}` } },
        { why: 'several drills for a filtered ore', drills: into(1, iron, iron, coal), filters: leaving(4, iron),
            words: { title: TWO, what: `The mining drills for iron ore and the mining drill for coal all drop into the car.${FOUR_FREE} Only iron ore has filtered slots.`, why: iron_fills, fix: coal_too } },
    ])('$why', ({ drills, filters, words }) => {
        expect(wordsOf(drills, [car(filters)])).toEqual(words);
        // a second car changes the car's name and nothing else
        const named = Object.fromEntries(Object.entries(words).map(([part, text]) => [part, text.replaceAll('the car', 'car 1')]));
        expect(wordsOf(drills, [car(filters), containerChest(2, 'car')])).toEqual(named);
    });

    it('keeps "the car" beside a container of another type', () => {
        expect(wordsOf(into(1, iron, coal), [car(), containerChest(2, 'tank')]).what).toContain('drop into the car.');
    });
});
