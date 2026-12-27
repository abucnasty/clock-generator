import { describe, expect, it } from 'vitest';
import { ConfigSchema, type Config } from '../../config/schema';
import { itemRef } from '../../data/item-ref';
import { generateClockForConfig, generateClockWithSwingBackoff } from '../generate/generate-clock';
import { siloDeadlockRiskText } from '../explain/silo-deadlock-risk';
import { withSettledOutput } from '../trial/trial';
import { corePrepare } from '../plan/core-check';
import { validateConfig } from '../plan/validate-config';
import { generateClockAlternatives } from './alternatives';

const quiet = { log() { }, info() { }, warn() { }, error() { }, debug() { } };
const chest = (id: number) => ({ type: 'chest', id }), machine = (id: number) => ({ type: 'machine', id }), belt = (id: number) => ({ type: 'belt', id });
const stack = (source: object, sink: object, more = {}) => ({ source, sink, prototype: 'stack-inserter', quality: 'legendary', stack_size: 16, ...more });
const lanes = (id: number, item: string, taken?: number) => ({ id, type: 'turbo-transport-belt', ...(taken && { strategy: 'export' }),
    lanes: [1, 2].map(() => ({ ingredient: itemRef(item), stack_size: 4, ...(taken && { consumption_per_second: taken }) })) });
const furnace = (id: number, item = 'iron-plate') => ({ id, recipe: itemRef(item), crafting_speed: 86.18, productivity: 50, prototype: 'electric-furnace' });
const drill = (id: number, ore: string, productivity = 80000, silo = 1) =>
    ({ id, type: 'big-mining-drill', mined_item_name: itemRef(ore), speed_bonus: 17.5, productivity, target: chest(silo) });
const supply = (id: number, item: string) => ({ id, type: 'infinity-chest', item_filter: [{ item_name: itemRef(item), request_count: 200 }] });
const silo = { id: 1, type: 'rocket-silo' };
const plates = supply(2, 'copper-plate'), PLATES_IN = stack(chest(2), chest(1));

/** Drills into silo 1, which two furnaces on iron plates empty, with the inserters `more` as the fifth and on */
const build = (items_per_second: number, { drills = [drill(1, 'iron-ore')], chests = [], more = [], belts = [], machines = [furnace(1), furnace(2)] }:
    { drills?: object[]; chests?: object[]; more?: object[]; belts?: object[]; machines?: object[] } = {}): Config => ConfigSchema.parse({
    setpoint: { item: itemRef('iron-plate'), items_per_second, copies: 1 }, machines, drills: { configs: drills }, chests: [silo, ...chests],
    belts: [lanes(1, 'iron-plate'), ...belts],
    inserters: [stack(chest(1), machine(1)), stack(chest(1), machine(2)), stack(machine(1), belt(1)), stack(machine(2), belt(1)), ...more],
});
const clocksOf = (config: Config) => {
    const made = generateClockAlternatives(config, { logger: quiet });
    return { ...made, selected: made.alternatives[made.selected_index] };
};
const mayFill = (cargo: string, unproven: string, it = 'it') => `Deadlock risk: rocket silo 1 gets ${cargo} from different sources. If the build does not use up all the ${unproven}, ${it} may fill the silo and stop the build.`;
const PLATES_MAY_FILL = mayFill('iron ore and copper plate', 'copper plate');

describe('a clock for a drill into a rocket silo that inserters empty', () => {
    it.each([
        { name: 'iron ore, of which 500 fit', fits: 500, taken: 128, window: 1, config: build(80) },
        { name: 'tungsten ore, of which 100 fit', fits: 100, taken: 64, window: 2, config: ConfigSchema.parse({
            setpoint: { item: itemRef('tungsten-carbide'), items_per_second: 10, copies: 1 }, chests: [silo, supply(2, 'carbon')], belts: [lanes(1, 'tungsten-carbide')],
            machines: [{ id: 1, recipe: itemRef('tungsten-carbide'), crafting_speed: 20, productivity: 50, prototype: 'assembling-machine-3' }],
            inserters: [stack(chest(1), machine(1)), stack(chest(2), machine(1)), stack(machine(1), belt(1))], drills: { configs: [drill(1, 'tungsten-ore')] } }) },
    ])('opens the drill just before the takers: $name', ({ fits, taken, window, config }) => {
        const { selected } = clocksOf(config);
        expect(selected.verdict).toBe('stable');
        expect(selected.assessment.items_per_second).toBeCloseTo(config.setpoint.items_per_second as number, 6);
        // one opening refills what a window cycle takes, as that is less than the silo holds
        expect(taken).toBeLessThan(fits);
        const { 'drill:1': open, 'inserter:1': takes } = selected.result.clock_windows;
        const first_take = Math.min(...takes.map(range => range.start));
        expect(open).toEqual([{ start: first_take - window, end: first_take - 1 }]);
        expect(selected.result.chest_drills).toMatchObject([{ enabled_ticks: window }]);
    }, 60_000);

    it('leaves the drill always enabled, with the reason, where a window cycle takes more tungsten ore than the silo holds', () => {
        const { selected } = clocksOf(ConfigSchema.parse({
            setpoint: { item: itemRef('tungsten-carbide'), items_per_second: 40, copies: 1 }, chests: [silo, supply(2, 'carbon')], belts: [lanes(1, 'tungsten-carbide')],
            machines: [{ id: 1, recipe: itemRef('tungsten-carbide'), crafting_speed: 60, productivity: 50, prototype: 'assembling-machine-3' }],
            inserters: [stack(chest(1), machine(1)), stack(chest(1), machine(1)), stack(chest(2), machine(1)), stack(machine(1), belt(1))], drills: { configs: [drill(1, 'tungsten-ore')] } }));
        expect(selected.verdict).toBe('stable');
        expect(selected.result.chest_drills).toMatchObject([{ enabled_ticks: null, always_enabled_because: { kind: 'needs-whole-period' } }]);
    }, 60_000);

    it.each([
        { filler: 'a second drill', because: { kind: 'other-drill', drill_number: 2, item: itemRef('iron-ore') }, more: { drills: [drill(1, 'iron-ore'), drill(2, 'iron-ore')] } },
        { filler: 'an inserter', because: { kind: 'filler', inserter_number: 5, item: itemRef('iron-ore') }, more: { chests: [supply(2, 'iron-ore')], more: [PLATES_IN] } },
    ])('keeps the stable clock, with the drill always enabled, where $filler brings the same ore', ({ because, more }) => {
        const { selected } = clocksOf(build(40, more));
        expect(selected.verdict).toBe('stable');
        expect(selected.result.chest_drills?.[0].always_enabled_because).toEqual(because);
    }, 60_000);
});

describe('two cargoes that share the weight of one silo', () => {
    const always = { filters: [itemRef('copper-plate')], overrides: { enable_control: { mode: 'ALWAYS' } } };
    const PLATES_THROUGH = [stack(chest(2), chest(1), always), stack(chest(1), chest(4), always)];
    const PLATES_ROUND = [stack(chest(2), chest(3), always), stack(chest(3), chest(1), always), stack(chest(1), chest(3), always)];
    const endless = { id: 5, type: 'infinity-chest', remove_unfiltered_items: true, item_filter: [] };
    const holds = (count: number) => ({ id: 2, type: 'car', contents: Array.from({ length: Math.ceil(count / 100) }, (_, k) => ({ slot: k + 1, item: itemRef('copper-plate'), count: Math.min(100, count) })) });
    const steel = (storage_size: number, item = 'copper-plate') => ({ id: 4, type: 'buffer-chest', storage_size, item_filter: itemRef(item) });
    const any = { overrides: always.overrides }, cable = { id: 3, recipe: itemRef('copper-cable'), crafting_speed: 2, productivity: 0, prototype: 'assembling-machine-3' };
    const COPPER_ORE = { drills: [drill(1, 'iron-ore'), drill(2, 'copper-ore', 6000)] }, only_copper_ore = { filters: [itemRef('copper-ore')] };
    // in the simulator the plates fill the silo, and the furnaces stop: at 40 a second after 57 minutes, at 20 after 113
    it.each([
        { name: 'copper plates by an inserter, 40 a second', config: build(40, { chests: [plates], more: [PLATES_IN] }) },
        { name: 'copper plates by an inserter, 20 a second', config: build(20, { chests: [plates], more: [PLATES_IN] }) },
        { name: 'copper plates by an inserter, 13 a second, whose window cycle is no whole number of ticks', config: build(13, { chests: [plates], more: [PLATES_IN] }) },
        { name: 'copper plates that go through a car', config: build(40, { chests: [{ id: 2, type: 'car' }, supply(3, 'copper-plate')], more: [PLATES_IN, stack(chest(3), chest(2))] }) },
        // these two stop after 113 and 127 minutes, and one with the usual 48 slots later
        { name: 'copper plates that an inserter carries back into the silo', config: build(40, { chests: [plates, { id: 3, type: 'car' }], more: PLATES_ROUND }) },
        { name: 'copper plates that go into a chest of 12 slots', config: build(40, { chests: [plates, steel(12)], more: PLATES_THROUGH }) },
        { name: 'copper plates that go into a chest of 48 slots', config: build(40, { chests: [plates, steel(48)], more: PLATES_THROUGH }) },
        // stops after 113 minutes: with no filter behind the car, ore fills the wagon and keeps the plates from the infinity chest
        { name: 'copper plates that ore blocks in a wagon', config: build(40, { chests: [plates, { id: 3, type: 'car' }, endless, { id: 6, type: 'cargo-wagon' }],
            more: [...PLATES_ROUND, stack(chest(3), chest(6), any), stack(chest(6), chest(5), any)] }) },
        // stops after 129 minutes, when the chest is full of cable
        { name: 'copper plates for a machine whose cable fills a chest', config: build(40, { chests: [plates, steel(12, 'copper-cable')], machines: [furnace(1), furnace(2), cable],
            more: [PLATES_THROUGH[0], stack(chest(1), machine(3), always), stack(machine(3), chest(4), any)] }) },
        // these two stop after 111 minutes: with no filter behind the empty car, the simulator gives the plates to no inserter at the silo
        ...[{ who: 'that has no filter', filters: any }, { who: 'whose filter names them', filters: always }].map(({ who, filters }) => ({
            name: `copper plates that an inserter ${who} cannot take to the infinity chest`, config: build(40, { chests: [plates, { id: 3, type: 'car' },
                { id: 4, type: 'infinity-chest', item_filter: [{ item_name: itemRef('copper-plate'), request_count: 0 }] }],
                more: [stack(chest(2), chest(3), always), stack(chest(3), chest(1), { ...any, stack_size: 8 }), stack(chest(1), chest(4), filters)] }) })),
        // stops after 56 minutes, when the wagon is full of cable: the inserter behind it takes only ore
        { name: 'copper plates for a machine whose cable no way takes on to the target', config: build(40, { chests: [plates, { id: 4, type: 'cargo-wagon' }], machines: [furnace(1), furnace(2), cable],
            more: [stack(chest(2), chest(1), always), stack(chest(1), machine(3), always), stack(machine(3), chest(4), any),
                stack(chest(4), machine(1), { ...any, filters: [itemRef('iron-ore')] }), stack(chest(2), machine(3), always)] }) },
        // stops after 56 minutes: the 1,200 plates of the car fill the rocket, which lifts 1,000
        { name: 'copper plates that a car holds at the start', config: build(40, { chests: [holds(1200)], more: [PLATES_IN] }) },
        { name: 'copper ore by a second drill', says: mayFill('iron ore and copper ore', 'copper ore'), config: build(40, { drills: [drill(1, 'iron-ore'), drill(2, 'copper-ore', 200)] }) },
    ])('calls no clock stable where nobody takes one of them out: $name', ({ config, says = PLATES_MAY_FILL }) => {
        const { alternatives, selected, why_not_stable } = clocksOf(config);
        expect(alternatives.map(clock => clock.verdict)).toEqual(alternatives.map(() => 'unstable'));
        expect(alternatives.some(clock => clock.ranking.meets_target_rate || clock.result.stability_check.holds || clock.result.stability_check.as_built?.holds)).toBe(false);
        expect(selected.assessment).toMatchObject({ holds: false, disturbance_trial: null });
        expect(selected.assessment.items_per_second).toBeCloseTo(config.setpoint.items_per_second as number, 6);
        // the reason and the note of the clock say the same, and no longer that the clock falls short
        expect(why_not_stable).toEqual({ cause: 'deadlock risk', message: says });
        expect(selected.insights.filter(note => note.id === 'unstable')).toEqual([{ id: 'unstable', scope: 'clock', title: 'Deadlock risk', what: says.replace('Deadlock risk: r', 'R'), why: '', explanation: '' }]);
    }, 60_000);

    it.each([{ verify_as_built: false }, { verify_as_built: true }])('nor a clock made on its own: %o', options => {
        const config = build(40, { chests: [plates], more: [PLATES_IN] });
        for (const generate of [generateClockForConfig, generateClockWithSwingBackoff]) {
            // the second time from the runs that the first one kept
            for (const time of [1, 2]) expect(generate(config, { ...options, logger: quiet }).stability_check.holds, `${generate.name} ${time}`).toBe(false);
        }
    }, 60_000);

    // in the simulator the plates fill the silo and the foundry stops within 50 minutes; without them it goes on
    it.each([{ name: 'calls no clock of molten iron stable where nobody takes the plates out', fills: true }, { name: 'keeps the stable clock of molten iron without the plates', fills: false }])('$name', ({ fills }) => {
        const only = (item: string) => ({ filters: [itemRef(item)] });
        const { alternatives, selected } = clocksOf(ConfigSchema.parse({
            setpoint: { item: itemRef('molten-iron'), items_per_second: 600, copies: 1 }, belts: [], drills: { configs: [drill(1, 'iron-ore')] },
            machines: [{ id: 1, recipe: itemRef('iron-ore-melting'), crafting_speed: 40, productivity: 50, prototype: 'foundry' }],
            chests: [silo, supply(2, 'calcite'), supply(3, 'copper-plate')],
            inserters: [stack(chest(1), machine(1), only('iron-ore')), stack(chest(2), machine(1), only('calcite')), ...(fills ? [stack(chest(3), chest(1), only('copper-plate'))] : [])] }));
        expect(selected.verdict).toBe(fills ? 'unstable' : 'stable');
        expect(alternatives.some(clock => clock.assessment.holds)).toBe(!fills);
    }, 60_000);

    it.each([
        { name: 'they go into another silo, which the target does not need', more: { chests: [plates, { id: 7, type: 'rocket-silo' }],
            drills: [drill(1, 'iron-ore'), drill(2, 'iron-ore', 80000, 7)], more: [stack(chest(2), chest(7))] } },
        { name: 'an infinity chest removes the plates', more: { chests: [plates, endless], more: [PLATES_THROUGH[0], stack(chest(1), chest(5), always)] } },
        { name: 'the plates go into a machine whose cable an infinity chest removes', more: { chests: [plates, endless], machines: [furnace(1), furnace(2), cable],
            more: [PLATES_THROUGH[0], stack(chest(1), machine(3), always), stack(machine(3), chest(5), any)] } },
        { name: 'the silo cannot lift the second cargo', more: { chests: [supply(2, 'rocket-silo')], more: [PLATES_IN] } },
        { name: 'an inserter takes the second ore out', more: { ...COPPER_ORE, belts: [lanes(2, 'copper-ore', 1)], more: [stack(chest(1), belt(2), only_copper_ore)] } },
    ])('keeps the stable clock where $name', ({ more }) => {
        expect(clocksOf(build(40, more)).selected).toMatchObject({ verdict: 'stable', assessment: { holds: true } });
    }, 60_000);

    // the simulator keeps these going for 139 minutes: the rule does not weigh a stock, and does not follow the second cargo over a car or a belt
    it.each([
        { name: 'a car holds one plate at the start', more: { chests: [holds(1)], more: [PLATES_IN] } },
        { name: 'the plates go through a car into an infinity chest', more: { chests: [plates, { id: 3, type: 'car' }, endless], more: [...PLATES_ROUND, stack(chest(3), chest(5), always)] } },
        { name: 'the second ore goes over a belt to a furnace', more: { ...COPPER_ORE, machines: [furnace(1), furnace(2), { ...furnace(3, 'copper-plate'), crafting_speed: 4, productivity: 0 }],
            belts: [lanes(2, 'copper-ore'), lanes(3, 'copper-plate', 0.5)], more: [stack(chest(1), belt(2), only_copper_ore), stack(belt(2), machine(3)), stack(machine(3), belt(3))] } },
    ])('calls no clock stable where $name, though the build holds', ({ more }) => {
        const { alternatives, why_not_stable } = clocksOf(build(40, more));
        expect(alternatives.map(clock => clock.verdict)).toEqual(alternatives.map(() => 'unstable'));
        expect(why_not_stable).toMatchObject({ cause: 'deadlock risk' });
    }, 60_000);

    // where the ore goes to the furnaces over a belt, the rule refuses the build too
    it.each([{ over_a_belt: false }, { over_a_belt: true }])('tells what the run showed, and not that the silo may fill, where an inserter takes the plates out and does not get enough: %o', ({ over_a_belt }) => {
        const direct = build(40, { chests: [plates], belts: [lanes(2, 'copper-plate', 20), ...(over_a_belt ? [lanes(3, 'iron-ore')] : [])],
            more: [PLATES_IN, stack(chest(1), belt(2), { filters: [itemRef('copper-plate')] }), ...(over_a_belt ? [stack(chest(1), belt(3), { filters: [itemRef('iron-ore')] })] : [])] });
        const config = over_a_belt ? { ...direct, inserters: direct.inserters.map((inserter, index) => index > 1 ? inserter : { ...inserter, source: belt(3) }) as Config['inserters'] } : direct;
        expect(siloDeadlockRiskText(config)).toBe(over_a_belt ? mayFill('iron ore and copper plate', 'iron ore') : '');
        const { selected, why_not_stable } = clocksOf(config);
        expect(why_not_stable?.cause).toBe('export belt short');
        expect(selected.insights.find(note => note.id === 'unstable')?.title).toBe('This clock does not hold the setpoint');
        expect(selected.result.stability_check.as_built).not.toHaveProperty('silo_deadlock_risk');
    }, 60_000);

    it('does not say that the silo may fill of a clock that keeps up in its first check only', () => {
        const config = build(40, { drills: [{ ...drill(1, 'iron-ore'), overrides: always.overrides }], chests: [plates], more: [PLATES_IN] }), { selected: { result } } = clocksOf(config);
        const settled = (clock_windows: typeof result.clock_windows) =>
            withSettledOutput(config, { ...result, clock_windows }, result.simulation_duration.ticks, quiet).stability_check.as_built;
        expect(settled(result.clock_windows)).toMatchObject({ output_basis: 'long-run mean', silo_deadlock_risk: PLATES_MAY_FILL });
        // one of the two output inserters opens in its first enable window alone
        const short = settled({ ...result.clock_windows, 'inserter:3': result.clock_windows['inserter:3'].slice(0, 1) });
        expect(short?.actual_output_items).toBeLessThan(result.stability_check.expected_output_items);
        expect(short).not.toHaveProperty('silo_deadlock_risk');
    }, 60_000);

    it('names every cargo that it cannot tell to be used up', () => {
        const { inserters, ...config } = build(40, { chests: [plates, { id: 3, type: 'car' }], more: [PLATES_IN] });
        // the ore goes to the furnaces through a car
        expect(siloDeadlockRiskText({ ...config, inserters: inserters.flatMap((inserter, index) => index > 1 ? [inserter] : [{ ...inserter, source: chest(3) }, { ...inserter, sink: chest(3) }]) as Config['inserters'] }))
            .toBe(mayFill('iron ore and copper plate', 'iron ore and copper plate', 'they'));
    });

    /** The build with a belt for what machine 2, and 3 where there is one, makes */
    const ownBelts = (config: NonNullable<Parameters<typeof build>[1]> & { machines: ReturnType<typeof furnace>[] }, first: object = silo): Config => {
        const [, ...others] = config.machines, base = build(40, { ...config, belts: [...others.map(({ id, recipe }) => lanes(id, recipe.name)), ...(config.belts ?? [])] });
        const [ore, , out, , ...more] = base.inserters;
        return ConfigSchema.parse({ ...base, chests: [first, ...(config.chests ?? [])], inserters: [ore, ...others.map(({ id }) => stack(chest(1), machine(id))), out,
            ...others.map(({ id }) => stack(machine(id), belt(id))), ...more] });
    };
    const cables = (id: number) => ({ ...furnace(id, 'copper-cable'), prototype: 'assembling-machine-3' }), ore = supply(3, 'iron-ore'), ORE_IN = stack(chest(3), chest(1));
    const slowly = (source: object) => ({ source, sink: chest(1), prototype: 'inserter', quality: 'normal', stack_size: 1 });
    const deadEnd = (item: string) => ({ id: 9, type: 'turbo-transport-belt', lanes: [{ ingredient: itemRef(item), stack_size: 4, lane_end: { kind: 'dead_end' } }, { ingredient: null, stack_size: 4 }] });
    const inCopies = (copies: number, config: Config): Config => ({ ...config, setpoint: { ...config.setpoint, copies } });
    const TICK_LIMIT = 'Simulation exceeded 1,000,000 ticks without reaching ready state';
    const errorOf = (run: () => unknown) => { try { run(); } catch (error) { return (error as Error).message; } return undefined; };

    // where a fast machine takes the second cargo, the warm-up waits for a machine whose cargo finds no room in the silo (prepare_ticks)
    it.each([
        { name: 'two ores', fills: 'Copper ore fills', starves: 'machine 1 gets no iron ore', config: ownBelts({ drills: [drill(1, 'iron-ore'), drill(2, 'copper-ore')], machines: [furnace(1), furnace(2, 'copper-plate')] }) },
        { name: 'ore and plates', fills: 'Iron ore fills', starves: 'machine 2 gets no copper plate', config: ownBelts({ chests: [plates], more: [PLATES_IN], machines: [furnace(1), cables(2)] }) },
        { name: 'ore and plates in 3 copies', fills: 'Iron ore fills', starves: 'machine 2 gets no copper plate', config: inCopies(3, ownBelts({ chests: [plates], more: [PLATES_IN], machines: [furnace(1), cables(2)] })) },
        { name: 'two machines without their plates, the first named', fills: 'Iron ore fills', starves: 'machine 2 gets no copper plate', config: ownBelts({ chests: [plates], more: [PLATES_IN], machines: [furnace(1), cables(2), cables(3)] }) },
        { name: 'no drill', fills: 'Iron ore fills', starves: 'machine 3 gets no copper plate', config: ownBelts({ drills: [], chests: [plates, ore], more: [ORE_IN, slowly(chest(2))], machines: [furnace(1), furnace(2), cables(3)] }) },
        { name: 'ore from a belt', fills: 'Iron ore fills', starves: 'machine 2 gets no copper plate', config: ownBelts({ drills: [], chests: [plates], belts: [deadEnd('iron-ore')],
            more: [stack(belt(9), chest(1), { filters: [itemRef('iron-ore')] }), slowly(chest(2))], machines: [furnace(1), cables(2)] }) },
        { name: 'plates from a belt', fills: 'Iron ore fills', starves: 'machine 2 gets no copper plate', config: ownBelts({ belts: [deadEnd('copper-plate')],
            more: [stack(belt(9), chest(1), { filters: [itemRef('copper-plate')] })], machines: [furnace(1), cables(2)] }) },
        { name: 'two items in the silo', fills: 'Iron ore and stone fill', starves: 'machine 3 gets no copper plate', config: ownBelts({ drills: [], chests: [plates, ore, supply(4, 'stone')],
            more: [ORE_IN, stack(chest(4), chest(1)), slowly(chest(2))], machines: [furnace(1), furnace(2, 'stone-brick'), cables(3)] }) },
        { name: 'a part of a hand of cable that waits for more', fills: 'Iron ore and iron plate fill', starves: 'machine 2 gets no copper cable', config: ownBelts({ drills: [], chests: [supply(2, 'copper-cable'), ore, supply(4, 'iron-plate')],
            more: [ORE_IN, stack(chest(4), chest(1)), slowly(chest(2))], machines: [furnace(1), { ...cables(2), recipe: itemRef('electronic-circuit') }] }) },
    ])('says which item fills the silo, in a generation and in Build check, where furnaces take both out: $name', ({ fills, starves, config }) => {
        const says = `${fills} rocket silo 1, so ${starves}. Use one rocket silo for each item.`;
        expect(errorOf(() => generateClockAlternatives(config, { logger: quiet }))).toBe(says);
        expect(errorOf(() => validateConfig(config))).toBe(says);
        // the preparation with every lane a dead end
        expect(errorOf(() => corePrepare(config, true))).toBe(says);
    }, 60_000);

    it.each([
        { name: 'a machine lacks two items', config: ownBelts({ chests: [{ ...plates, item_filter: ['copper-cable', 'iron-plate'].map(item => ({ item_name: itemRef(item), request_count: 200 })) }], more: [slowly(chest(2))],
            machines: [furnace(1), { ...cables(2), recipe: itemRef('electronic-circuit') }] }) },
        { name: 'the item is too heavy for an empty silo', config: { ...ownBelts({ chests: [supply(2, 'atomic-bomb')], more: [slowly(chest(2))],
            machines: [furnace(1), { ...cables(2), recipe: itemRef('atomic-bomb-recycling'), prototype: 'recycler' }] }), belts: ownBelts({ machines: [furnace(1), furnace(2, 'processing-unit')] }).belts } },
        ...[{ type: 'car', slots: 80 }, { type: 'cargo-wagon', slots: 40 }].map(({ type, slots }) => ({ name: `a ${type} with two free slots takes both`,
            config: ownBelts({ drills: [], chests: [plates, ore], more: [ORE_IN, slowly(chest(2))], machines: [furnace(1), cables(2)] },
                { id: 1, type, slot_filters: Array.from({ length: slots - 2 }, (_, k) => ({ slot: k + 3, blocked: true })) }) })),
    ])('keeps the error of the tick limit where $name', ({ config }) => {
        expect(errorOf(() => corePrepare(config, false))).toBe(TICK_LIMIT);
    }, 60_000);
});
