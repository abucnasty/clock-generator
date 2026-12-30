import { describe, expect, it } from 'vitest';
import { ConfigSchema, type Config } from '../../config/schema';
import { itemRef } from '../../data/item-ref';
import { belt, chest, furnace, lanes, machine, plates, PLATES_IN, silo, siloWithoutDrill, supply } from '../../test-data/silo-builds';
import { containerDeadlockRiskText } from '../explain/container-deadlock-risk';
import { quiet } from '../generate-blueprint-test-helpers';
import { generateClockAlternatives } from './alternatives';

const clocksOf = (config: Config) => {
    const made = generateClockAlternatives(config, { logger: quiet });
    return { ...made, selected: made.alternatives[made.selected_index] };
};
const UNTAKEN = 'Deadlock risk: nothing takes copper plate out of rocket silo 1, so it may fill the silo and stop the build.';
const NOTE = { id: 'unstable', scope: 'clock', title: 'Deadlock risk', what: 'Nothing takes copper plate out of rocket silo 1, so it may fill the silo and stop the build.', why: '', explanation: '' };
const unstableNoteOf = (clock: ReturnType<typeof clocksOf>['selected']) => clock.insights.find(note => note.id === 'unstable');
/** The build with an enable window of the user's own on some inserters, by their place in the list: from the first tick of a clock to `ends` */
const withOwnWindows = (config: Config, ends: Record<number, number>) => ConfigSchema.parse({ ...config, inserters: config.inserters.map((inserter, index) => ends[index] === undefined ? inserter
    : { ...inserter, overrides: { enable_control: { mode: 'CLOCKED', ranges: [{ start: 0, end: ends[index] }] } } }) });

describe('a rocket silo that no drill fills and in which copper plates stay', () => {
    // in the simulator the clock stops after 39 minutes at 20 a second, and after 155 at 5
    it.each([20, 5])('makes every clock unstable, with the reason and the note: %d a second', items_per_second => {
        const { alternatives, selected, why_not_stable } = clocksOf(siloWithoutDrill(items_per_second));
        expect(alternatives.map(clock => clock.verdict)).toEqual(alternatives.map(() => 'unstable'));
        expect(selected.assessment).toMatchObject({ holds: false, items_per_second, disturbance_trial: null });
        expect(why_not_stable).toEqual({ cause: 'deadlock risk', message: UNTAKEN });
        expect(unstableNoteOf(selected)).toEqual(NOTE);
    });

    it('says so too where a stack inserter brings the plates and no clock holds the setpoint, before the clocks that were not made', () => {
        const { alternatives, why_not_stable } = clocksOf(siloWithoutDrill(20, PLATES_IN));
        expect(why_not_stable?.cause).toBe('nothing holds');
        expect(why_not_stable?.message).toMatch(/^No clock holds the setpoint of 20 a second\. The closest, [^.]*, 20 under the target\. Deadlock risk: /);
        expect(why_not_stable?.message).toContain(` ${UNTAKEN} Not made: `);
        // the page shows the note of each clock, not the reason of the generation
        expect(alternatives.map(clock => unstableNoteOf(clock)?.what)).toEqual(alternatives.map(() => expect.stringMatching(/^Driven only by its enable windows, .*\. Deadlock risk: /)));
        expect(alternatives.every(clock => unstableNoteOf(clock)!.what.endsWith(UNTAKEN))).toBe(true);
    });

    it('keeps the risk as the cause and the note of a clock that keeps up, where the own enable windows are too short in others', () => {
        // on the two inserters that take the ore out, and on the one that brings the plates
        const { alternatives, selected, why_not_stable } = clocksOf(withOwnWindows(siloWithoutDrill(20), { 0: 20, 1: 20, 5: 0 }));
        expect(why_not_stable).toEqual({ cause: 'deadlock risk', message: UNTAKEN });
        expect(unstableNoteOf(selected)).toEqual(NOTE);
        expect(alternatives.some(clock => unstableNoteOf(clock)?.own_windows_short !== undefined)).toBe(true);
    });

    it('says both, the own enable windows first, where these are too short in every clock', () => {
        const { selected, why_not_stable } = clocksOf(withOwnWindows(siloWithoutDrill(20), { 2: 10, 3: 10 }));
        expect(why_not_stable?.cause).toBe('nothing holds');
        expect(why_not_stable?.message).toMatch(/ under the target\. Your own enable windows give [^.]* too little time in this clock\. In one period of [^.]*, and the target needs [\d.]+\. Deadlock risk: /);
        expect(why_not_stable?.message).toContain(` ${UNTAKEN} Not made: `);
        const note = unstableNoteOf(selected)!;
        expect(note.own_windows_short).toMatch(/^Your own enable windows give /);
        expect(note.why).toBe(`${note.own_windows_short} ${UNTAKEN}`);
        expect(note.what).not.toContain('Deadlock risk');
    });
});

describe('a small build with a silo, a car or a chest between the ore and the furnace', () => {
    const arm = (source: object, sink: object, more = {}) => ({ source, sink, prototype: 'fast-inserter', quality: 'legendary', stack_size: 4, ...more });
    const slow = (source: object, sink: object, more = {}) => arm(source, sink, { prototype: 'inserter', quality: 'normal', stack_size: 1, ...more });
    const small = (items_per_second: number, inserters: object[], container: object = silo) => ConfigSchema.parse({
        setpoint: { item: itemRef('iron-plate'), items_per_second, copies: 1 }, machines: [{ ...furnace(1), crafting_speed: 20, productivity: 0 }], belts: [lanes(1, 'iron-plate')],
        chests: [container, plates, supply(3, 'iron-ore'), { id: 5, type: 'infinity-chest', remove_unfiltered_items: true, item_filter: [] }], inserters });
    const collected = arm(machine(1), chest(1)), ore_in = arm(chest(3), chest(1)), plates_in = slow(chest(2), chest(1));
    /** A plate each time the clock opens the window: the silo does not fill while a clock is judged */
    const few_plates_in = { ...plates_in, overrides: { enable_control: { mode: 'CLOCKED', ranges: [{ start: 0, end: 0 }] } } };
    const always = { overrides: { enable_control: { mode: 'ALWAYS' } } };
    const through = (taker?: object, container?: object) => small(4, [arm(chest(1), machine(1)), arm(machine(1), belt(1)), ore_in, plates_in, ...(taker ? [taker] : [])], container);

    // the car holds the rate from empty, and does not get back from a supply stop once the plates have its free slots
    it('makes every clock unstable where a car gets the two cargoes and nothing takes the plates', () => {
        const { alternatives, why_not_stable } = clocksOf(through(undefined, { id: 1, type: 'car' }));
        expect(alternatives.map(clock => clock.verdict)).toEqual(alternatives.map(() => 'unstable'));
        expect(why_not_stable).toEqual({ cause: 'deadlock risk', message: 'Deadlock risk: nothing takes copper plate out of car 1, so it may fill the car and stop the build.' });
    });

    it.each<{ name: string; config: Config }>([
        { name: 'the product alone is collected in the silo', config: small(2, [arm(chest(3), machine(1)), collected]) },
        { name: 'the product and copper plates are collected in the silo', config: small(2, [arm(chest(3), machine(1)), collected, few_plates_in]) },
        { name: 'the silo passes the ore on and collects the product', config: small(0.5, [arm(chest(1), machine(1)), collected, ore_in]) },
        { name: 'an inserter without filters takes the plates to an infinity chest', config: through(slow(chest(1), chest(5), always)) },
        { name: 'an inserter whose filter names the plates takes them there', config: through(slow(chest(1), chest(5), { ...always, filters: [itemRef('copper-plate')] })) },
        { name: 'a car gets the two cargoes and has a slot for the ore', config: through(undefined, { id: 1, type: 'car', slot_filters: [{ slot: 1, item: itemRef('iron-ore') }] }) },
        { name: 'an infinity chest gets the two cargoes', config: through(undefined, { ...supply(1, 'iron-ore'), item_filter: [...supply(1, 'iron-ore').item_filter, ...plates.item_filter] }) },
    ])('$name', ({ config }) => {
        const { alternatives, why_not_stable } = clocksOf(config);
        expect(alternatives.some(clock => clock.assessment.holds)).toBe(true);
        expect(JSON.stringify([alternatives.map(clock => clock.insights), why_not_stable])).not.toContain('Deadlock risk');
        expect(containerDeadlockRiskText(config)).toBe('');
    });
});
