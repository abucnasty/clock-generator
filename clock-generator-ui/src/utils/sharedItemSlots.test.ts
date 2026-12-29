import { itemRef, recipeRef, type ItemRef } from 'clock-generator/light';
import { describe, expect, it } from 'vitest';
import steelWagon from 'clock-generator/resources/config-samples/smelting/steel-plate/steel-plate-26-wagon-chest.json?raw';
import { belt, bufferChest, containerChest, drill, infinityChest, inserter, machine } from '../test/fixtures';
import type { CraftingMachineData, RecipeLookup } from '../worker/types';
import { sharedItemSlotsRows } from './advisory';
import { buildValidationIssues } from './buildValidation';
import { configToFormData } from './configForm/configMapping';
import type { ChestFormData, ConfigFormData, SlotFilterFormData } from './configForm/formData';

const [iron, copper, cable, coal, ore, steel, circuit] =
    ['iron-plate', 'copper-plate', 'copper-cable', 'coal', 'iron-ore', 'steel-plate', 'electronic-circuit'].map(name => itemRef(name));
const RECIPES: Record<string, { ingredients: ItemRef[]; results: ItemRef[] }> = {
    'electronic-circuit': { ingredients: [iron, cable], results: [circuit] },
    'iron-plate': { ingredients: [ore], results: [iron] },
    'steel-plate': { ingredients: [iron], results: [steel] },
    'copper-cable': { ingredients: [copper], results: [cable] },
    'electronic-circuit-recycling': { ingredients: [circuit], results: [iron, cable] },
};
const getRecipeInfo: RecipeLookup = ({ name }) => RECIPES[name] ?? null;
/** A furnace that burns coal beside its recipe's ingredients */
const crafting_machines: CraftingMachineData = { recipeCategories: {}, machines: [{ name: 'stone-furnace', type: 'furnace', crafting_categories: ['smelting'],
    burner_fuel_categories: ['chemical'], burner_fuels: ['coal'], crafting_speed: 1 }] };

/** The first `count` slots from `from`, blocked or filtered to an item */
const slots = (count: number, item?: ItemRef, from = 1): SlotFilterFormData[] =>
    Array.from({ length: count }, (_, index) => item ? { slot: from + index, item } : { slot: from + index, blocked: true as const });
const car = (slot_filters?: SlotFilterFormData[]) => containerChest(1, 'car', { slot_filters });

type Build = Pick<ConfigFormData, 'machines' | 'belts' | 'chests' | 'inserters'> & { drills?: NonNullable<ConfigFormData['drills']>['configs'] };
const into_car = { type: 'chest', id: 1 } as const;
const out_of_car = (sink: { type: 'machine' | 'belt' | 'chest'; id: number } = { type: 'machine', id: 1 }) => inserter(99, { source: into_car, sink });
/** An inserter for each item, from a belt of its own into container 1, and one that takes them to the circuit machine */
const bring = (items: ItemRef[], fields: Partial<Build> = {}): Build => ({
    machines: [machine(1, { recipe: recipeRef('electronic-circuit') })],
    belts: items.map((item, index) => belt(index + 1, { lanes: [{ ingredient: item, stack_size: 4 }, { ingredient: null, stack_size: 4 }] })),
    inserters: [...items.map((_, index) => inserter(index + 1, { source: { type: 'belt', id: index + 1 }, sink: into_car })), out_of_car()],
    chests: [car()], ...fields,
});

const advisoriesOf = (build: Build) => buildValidationIssues({ field_problems: [], coverage: [], chest_issues: [], coverageText: () => '',
    getRecipeInfo, crafting_machines, ...build }).filter(issue => issue.id.startsWith('shared-'));
/** The kind of each advisory with its items */
const found = (build: Build) => advisoriesOf(build).map(({ advisory }) => advisory?.kind === 'shared-item-slots' ? advisory.shared.items.map(({ item }) => item.name)
    : advisory?.kind);

const names = (...items: ItemRef[]) => items.map(item => item.name);
/** The steel wagon sample, with its slot filters or without */
const wagon = (filtered: boolean): Build => {
    const { drills, ...form } = configToFormData(JSON.parse(steelWagon));
    return { ...form, drills: drills?.configs, chests: form.chests.map(chest => filtered || chest.type !== 'cargo-wagon' ? chest : { ...chest, slot_filters: undefined }) };
};
const one_inserter = bring([], { belts: [belt(1, { lanes: [{ ingredient: iron, stack_size: 4 }, { ingredient: cable, stack_size: 4 }] })],
    inserters: [inserter(1, { source: { type: 'belt', id: 1 }, sink: into_car }), out_of_car()] });
const drills_into_car = (...ores: ItemRef[]) => ores.map((item, index) => drill(index + 1, { mined_item_name: item, target: into_car }));
/** Iron plate and copper cable in the car, moved on into the first and the last of `chests`, which feed the machine */
const through = (chests: ChestFormData[], first = car()): Build => bring([iron, cable], { chests: [first, ...chests], inserters: [
    ...bring([iron, cable]).inserters.slice(0, 2),
    ...[iron, cable].map((item, index) => inserter(index + 3, { source: into_car, sink: { type: 'chest', id: chests[index % chests.length].id }, filters: [item] })),
    ...chests.map(({ id }, index) => inserter(index + 5, { source: { type: 'chest', id }, sink: { type: 'machine', id: 1 } }))] });
const furnace = machine(1, { recipe: recipeRef('iron-plate'), prototype: 'stone-furnace' });

describe('which containers get the warning', () => {
    it.each<{ why: string; build: Build; items: string[] }>([
        { why: 'no slot is filtered', build: bring([iron, cable]), items: names(iron, cable) },
        { why: 'one slot is filtered to iron plate', build: bring([iron, cable], { chests: [car(slots(1, iron))] }), items: names(iron, cable) },
        { why: 'one slot is filtered to copper cable', build: bring([iron, cable], { chests: [car(slots(1, cable))] }), items: names(iron, cable) },
        { why: 'one inserter brings both items', build: one_inserter, items: names(iron, cable) },
        { why: 'the container is a tank', build: bring([iron, cable], { chests: [containerChest(1, 'tank')] }), items: names(iron, cable) },
        { why: 'one item comes in two qualities', build: bring([iron, itemRef('iron-plate', 'rare')]), items: names(iron, iron) },
        { why: 'a machine places its results into it', items: names(iron, cable), build: bring([], { machines: [
            machine(1, { recipe: recipeRef('electronic-circuit') }), machine(2, { recipe: recipeRef('electronic-circuit-recycling'), result_target: into_car })] }) },
        { why: 'furnaces put iron plate and steel plate into a wagon that drills fill with ore', build: wagon(false), items: names(ore, steel, iron) },
        { why: 'a drill brings one item and an inserter the other', items: names(coal, ore), build: bring([ore], { machines: [furnace], drills: drills_into_car(coal) }) },
        { why: 'two drills and an inserter bring items', items: names(ore, coal, steel), build: bring([steel], { machines: [furnace], drills: drills_into_car(ore, coal) }) },
        { why: 'the machine takes only its fuel', items: names(coal, steel), build: bring([coal, steel], { machines: [furnace] }) },
        { why: 'they reach the machine through a tank with a filtered slot for each', items: names(iron, cable), build: through([containerChest(2, 'tank', { slot_filters: [...slots(1, iron), ...slots(1, cable, 2)] })]) },
        { why: 'they reach the machine through a buffer chest for each', items: names(iron, cable), build: through([bufferChest(2, { item_filter: iron }), bufferChest(3, { item_filter: cable })]) },
    ])('one advisory with all items when $why', ({ build, items }) => {
        expect(advisoriesOf(build)).toMatchObject([{ severity: 'warning', blocks_generation: false }]);
        expect(found(build)).toEqual([items]);
    });

    it('one for each of two containers that the items go through', () => {
        const items = names(iron, cable);
        expect(found(through([containerChest(2, 'tank')]))).toEqual([items, items]);
    });

    it.each<{ why: string; build: Build }>([
        { why: 'each item has a filtered slot, though others are free', build: bring([iron, cable], { chests: [car([...slots(1, iron), ...slots(1, cable, 2)])] }) },
        { why: 'each item has a filtered slot, and a tank stands before the machine', build: through([containerChest(2, 'tank', { slot_filters: [...slots(1, iron), ...slots(1, cable, 2)] })], car([...slots(1, iron), ...slots(1, cable, 2)])) },
        { why: 'the items leave to a tank that empties to a belt', build: bring([iron, cable], { chests: [car([...slots(1, iron)]), containerChest(2, 'tank', { slot_filters: [...slots(1, iron), ...slots(1, cable, 2)] })],
            inserters: [...bring([iron, cable]).inserters.slice(0, 2), out_of_car({ type: 'chest', id: 2 }), inserter(5, { source: { type: 'chest', id: 2 }, sink: { type: 'belt', id: 3 } })] }) },
        { why: 'the items leave to an infinity chest that supplies a machine', build: through([infinityChest(2, { remove_unfiltered_items: true, item_filter: [{ item_name: iron, request_count: 200 }, { item_name: cable, request_count: 200 }] })]) },
        { why: 'every slot is filtered', build: bring([iron, cable], { chests: [car([...slots(40, iron), ...slots(40, cable, 41)])] }) },
        { why: 'every slot is filtered to one item or blocked', build: bring([iron, cable], { chests: [car([...slots(40, iron), ...slots(40, undefined, 41)])] }) },
        { why: 'the items leave to a belt', build: bring([iron, cable], { inserters: [...bring([iron, cable]).inserters.slice(0, 2), out_of_car({ type: 'belt', id: 3 })] }) },
        { why: 'the items leave to a chest', build: bring([iron, cable], { chests: [car(), infinityChest(2)],
            inserters: [...bring([iron, cable]).inserters.slice(0, 2), out_of_car({ type: 'chest', id: 2 })] }) },
        { why: 'the inserter into the machine is filtered to an item that nothing brings', build: bring([iron, cable], {
            inserters: [...bring([iron, cable]).inserters.slice(0, 2), { ...out_of_car(), filters: [coal] }] }) },
        { why: 'two inserters bring the same item', build: bring([iron, iron]) },
        { why: 'only a filter names the second item', build: bring([iron], { chests: [car(slots(1, cable))] }) },
        { why: 'the container is a rocket silo', build: bring([iron, cable], { chests: [containerChest(1, 'rocket-silo')] }) },
        { why: 'the container is a buffer chest', build: bring([iron, cable], { chests: [bufferChest(1)] }) },
        { why: 'the container is an infinity chest', build: bring([iron, cable], { chests: [infinityChest(1)] }) },
        { why: 'the steel wagon has its slot filters', build: wagon(true) },
    ])('nothing when $why', ({ build }) => {
        expect(found(build)).toEqual([]);
    });

    it.each<{ why: string; build: Build }>([
        { why: 'only they bring the items', build: bring([], { machines: [furnace], drills: drills_into_car(ore, coal) }) },
        { why: 'an inserter brings an item too, and no machine takes any', build: bring([steel], { drills: drills_into_car(ore, coal),
            inserters: [...bring([steel]).inserters.slice(0, 1), out_of_car({ type: 'belt', id: 3 })] }) },
    ])('keeps the advisory of the drills when $why', ({ build }) => {
        expect(found(build)).toEqual(['shared-drill-slots']);
    });
});

/** The title and the rows of the only advisory, as the window shows them */
function wordsOf(items: ItemRef[], chests: ChestFormData[]) {
    const [issue, ...more] = advisoriesOf(bring(items, { chests }));
    expect(more).toEqual([]);
    if (issue?.advisory?.kind !== 'shared-item-slots') throw new Error('No advisory about shared items');
    const label = ({ name }: ItemRef) => (name.charAt(0).toUpperCase() + name.slice(1)).replace('-', ' ');
    const [[, what], [, why], [, fix]] = sharedItemSlotsRows(issue.advisory.shared, label);
    return { title: issue.text, what, why, fix };
}

describe('the words, each part by what is true of the case', () => {
    const TWO = 'Two items share the free slots of one container', SEVERAL = 'Several items share the free slots of one container';
    const both = 'Iron plate and copper cable both go into the car.', all = 'Iron plate, copper cable and coal all go into the car.';
    const free = (count: number) => ` ${count} of its slots have no filter, so each slot takes the first item that reaches it.`;
    const ONE_FREE = ' 1 of its slots has no filter, so it takes the first item that reaches it.';
    const OTHER_WAYS = ' You can also set the filters here, under Filtered slots. Or use one container for each item.';
    const each_a_slot = `In the game, give each item a filtered slot of its own in the car, then import the build again.${OTHER_WAYS}`;
    const each_item = `In the game, filter slots of the car for each of these items, then import the build again.${OTHER_WAYS}`;
    const no_filter = (room: string) => `A slot holds one kind of item. When one item stops for a while, the other can fill ${room}. The first item then has no room when it comes back, and the build does not go back to its rate by itself.`;
    const cable_stops = (room: string) => `A slot holds one kind of item. When copper cable stops for a while, iron plate can fill ${room}. Copper cable then has no room when it comes back, and the build does not go back to its rate by itself.`;
    const several = (room: string) => `A slot holds one kind of item. When an item without a filtered slot stops for a while, the others can fill ${room}. That item then has no room when it comes back, and the build does not go back to its rate by itself.`;
    const ALL = 'all free slots', THE = 'the free slot';
    /** All but `count` slots blocked, after one slot filtered to each of `items` */
    const leaving = (count: number, ...items: ItemRef[]) => [...items.flatMap((item, index) => slots(1, item, index + 1)), ...slots(80 - count - items.length, undefined, items.length + 1)];

    it.each([
        { why: 'two items', items: [iron, cable], filters: [], words: { title: TWO, what: both + free(80), why: no_filter(ALL),
            fix: `In the game, filter slots of the car for iron plate and other slots for copper cable, then import the build again.${OTHER_WAYS}` } },
        { why: 'two items and one free slot', items: [iron, cable], filters: leaving(1), words: { title: TWO, what: both + ONE_FREE, why: no_filter(THE), fix: each_a_slot } },
        { why: 'two items, the first filtered', items: [iron, cable], filters: slots(1, iron), words: { title: TWO,
            what: `${both}${free(79)} Only iron plate has filtered slots.`, why: cable_stops(ALL),
            fix: `In the game, filter slots of the car for copper cable too, then import the build again.${OTHER_WAYS}` } },
        { why: 'two items, the second filtered', items: [cable, iron], filters: slots(1, iron), words: { title: TWO,
            what: `Copper cable and iron plate both go into the car.${free(79)} Only iron plate has filtered slots.`, why: cable_stops(ALL),
            fix: `In the game, filter slots of the car for copper cable too, then import the build again.${OTHER_WAYS}` } },
        { why: 'two items, one filtered, and one free slot', items: [iron, cable], filters: leaving(1, iron), words: { title: TWO,
            what: `${both}${ONE_FREE} Only iron plate has filtered slots.`, why: cable_stops(THE),
            fix: `In the game, filter the free slot of the car for copper cable, then import the build again.${OTHER_WAYS}` } },
        { why: 'three items', items: [iron, cable, coal], filters: [], words: { title: SEVERAL, what: all + free(80), why: several(ALL), fix: each_item } },
        { why: 'three items, two of them filtered', items: [iron, cable, coal], filters: leaving(4, iron, cable), words: { title: SEVERAL,
            what: `${all}${free(4)} Only iron plate and copper cable have filtered slots.`, why: several(ALL), fix: each_item } },
        { why: 'three items and one free slot', items: [iron, cable, coal], filters: leaving(1), words: { title: SEVERAL, what: all + ONE_FREE, why: several(THE), fix: each_a_slot } },
    ])('$why', ({ items, filters, words }) => {
        expect(wordsOf(items, [car(filters)])).toEqual(words);
        // a second car changes the car's name and nothing else
        const named = Object.fromEntries(Object.entries(words).map(([part, text]) => [part, text.replaceAll('the car', 'car 1')]));
        expect(wordsOf(items, [car(filters), containerChest(2, 'car')])).toEqual(named);
    });
});
