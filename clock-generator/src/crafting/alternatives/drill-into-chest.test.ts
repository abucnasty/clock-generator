import { describe, expect, it } from 'vitest';
import { itemRef, sameItem, type ItemRef } from "../../data/item-ref";
import { Config, ConfigSchema } from '../../config/schema';
import { askCorePart, type PartDrill, type PartHand, type PartStep } from '../../../tests/core/core-part';
import { Chest, MiningDrill, RocketSiloChest } from '../../entities';
import { ChestDrillPrediction, stockForDrill } from '../generate/chest-drill-prediction';
import { generateClockAlternatives } from './alternatives';
import { withoutBackwardScheduling } from '../../../tests/crafting/backward-scheduling-test-helpers';

const quiet = { log() { }, info() { }, warn() { }, error() { }, debug() { } };

// a big mining drill on iron ore, as the car build has it: 4 speed modules and 4 beacons (speed bonus 17.5);
// at 8000 levels of research it mines 617 ore a tick (its bar moves 0.77 a tick, its bonus bar 616.7)
const drill = (target: { type: 'chest' | 'machine'; id: number }, overrides?: object) => ({
    id: 1, type: 'big-mining-drill', mined_item_name: { name: "iron-ore", quality: "normal" }, speed_bonus: 17.5, productivity: 80000, target, ...(overrides ? { overrides } : {}),
});
const stack = (source: object, sink: object) => ({ source, sink, prototype: 'stack-inserter', quality: 'legendary', stack_size: 16 });

/** The drill into chest 1, which `chests` gives, and a furnace on iron plates the inserters may feed from it */
function build(chests: object[], inserters: object[] = []): Config {
    return ConfigSchema.parse({
        setpoint: { item: { name: "iron-plate", quality: "normal" }, items_per_second: 1, copies: 1 },
        machines: [{ id: 1, recipe: { name: 'iron-plate', quality: 'normal' as const }, crafting_speed: 5, productivity: 0, prototype: 'electric-furnace' }],
        drills: { configs: [drill({ type: 'chest', id: 1 })] },
        inserters, belts: [], chests,
    });
}

function run(config: Config, ticks: number) {
    const steps: PartStep[] = Array.from({length: ticks}, (_, i) => ({probe_tick: {tick: i + 1, drills: true}}));
    const stock = steps.push({container: {container: 'chest:1', item: { name: "iron-ore", quality: "normal" }}}) - 1;
    const drill = steps.push({drill: {drill: 'drill:1'}}) - 1;
    const slots = config.chests?.[0]?.type === 'car' ? steps.push({slots: {container: 'chest:1'}}) - 1 : undefined;
    const taker = config.inserters.length ? steps.push({hand: {inserter: 'inserter:1'}}) - 1 : undefined;
    const {answers} = askCorePart(config, steps);
    return {stock: answers[stock] as number, drill: answers[drill] as PartDrill,
        slots: slots === undefined ? [] : answers[slots] as [ItemRef | null, number][],
        taker: taker === undefined ? undefined : answers[taker] as PartHand};
}

describe('a drill that drops into a chest', () => {
    it('fills a car slot by slot to its 80 stacks of ore, then holds what it mined and stops', () => {
        const car = run(build([{ id: 1, type: 'car' }]), 20);
        expect(car.stock).toBe(4000);
        expect(car.slots.every(([item, count]) => sameItem(item, itemRef('iron-ore')) && count === 50)).toBe(true);
        expect(car.drill.held).toBeGreaterThan(0);
        expect(car.drill.held).toBeLessThan(618);
    });

    it('fills the car in slot order, the first slots first, a tick after it mines', () => {
        const config = build([{ id: 1, type: 'car' }]);
        const first = run(config, 1);
        expect(first.stock).toBe(0);
        expect(first.drill.held).toBe(616);
        const second = run(config, 2);
        const filled = second.slots.map(slot => slot[1]);
        expect(second.stock).toBe(616);
        expect(filled.slice(0, 12)).toEqual(new Array(12).fill(50));
        expect(filled[12]).toBe(16);
        expect(filled.slice(13).every(count => count === 0)).toBe(true);
    });

    it('drops again when an inserter takes from the full car', () => {
        const car = run(build([{ id: 1, type: 'car' }], [stack({ type: 'chest', id: 1 }, { type: 'machine', id: 1 })]), 2000);
        const taker = car.taker!;
        expect(taker.dropped).toBeGreaterThan(0);
        expect(car.stock + taker.dropped! - taker.quantity).toBeGreaterThan(4000);
        expect(car.stock).toBeGreaterThanOrEqual(4000 - 16);
    });

    it('fills a rocket silo to the 500 ore its rocket lifts, and holds the rest', () => {
        const silo = { id: 1, type: 'rocket-silo' } as const;
        expect(RocketSiloChest.fromConfig(silo, [{ name: "iron-ore", quality: "normal" }]).getCapacity({ name: "iron-ore", quality: "normal" })).toBe(500);
        const filled = run(build([silo]), 10);
        expect(filled.stock).toBe(500);
        expect(filled.drill.held).toBeGreaterThan(0);
    });

    it('fills a buffer chest of its item to its slots', () => {
        expect(run(build([{ id: 1, type: 'buffer-chest', storage_size: 4, item_filter: { name: "iron-ore", quality: "normal" } }]), 5).stock).toBe(200);
    });

    it('is refused into a buffer chest of another item', () => {
        expect(() => run(build([{ id: 1, type: 'buffer-chest', storage_size: 4, item_filter: { name: "copper-ore", quality: "normal" } }]), 1))
            .toThrow('mines Item "Iron ore" (normal quality) into buffer chest chest:1, which holds Item "Copper ore" (normal quality)');
    });
});

describe('the config of a drill into a chest', () => {
    const base = {
        setpoint: { item: { name: "iron-plate", quality: "normal" }, items_per_second: 1, copies: 1 },
        machines: [{ id: 1, recipe: { name: 'iron-plate', quality: 'normal' as const }, crafting_speed: 5, productivity: 0, prototype: 'electric-furnace' }],
        inserters: [], belts: [], chests: [{ id: 1, type: 'car' }],
    };
    const parse = (target: { type: 'chest' | 'machine'; id: number }, overrides?: object) =>
        ConfigSchema.safeParse({ ...base, drills: { configs: [drill(target, overrides)] } });

    it('takes a chest as the target', () => {
        expect(parse({ type: 'chest', id: 1 }).success).toBe(true);
        expect(parse({ type: 'machine', id: 1 }).success).toBe(true);
    });

    it('refuses a chest that is not in the config', () => {
        const parsed = parse({ type: 'chest', id: 2 });
        expect(parsed.success).toBe(false);
        expect(parsed.error!.issues[0].message).toBe('Drill 1 drops into chest 2, which is not in the configuration');
    });

    it('takes AUTO, CLOCKED and ALWAYS as its enable control', () => {
        for (const enable_control of [{ mode: 'AUTO' }, { mode: 'ALWAYS' }, { mode: 'CLOCKED', ranges: [{ start: 1, end: 2 }], window_cycle_ticks: 72 }]) {
            expect(parse({ type: 'chest', id: 1 }, { enable_control }).success, enable_control.mode).toBe(true);
        }
        expect(parse({ type: 'chest', id: 1 }, { extra_window_ticks: 1 }).success).toBe(true);
    });

    it('refuses CONDITIONAL on it', () => {
        const enable_control = { mode: 'CONDITIONAL', rule_set: { operator: 'AND', rules: [{ left: { type: 'CONSTANT', value: 1 }, operator: '>', right: { type: 'CONSTANT', value: 0 } }] } };
        const parsed = parse({ type: 'chest', id: 1 }, { enable_control });
        expect(parsed.success).toBe(false);
        expect(parsed.error!.issues.map(issue => issue.message)).toContain(
            'Drill 1 drops into a chest; its override can be AUTO, CLOCKED or ALWAYS, not CONDITIONAL');
    });
});

describe('a clock for a drill into a car between two furnaces', () => {
    it('enables the drill a tick a period on the clocks that meet goal 1, and leaves it always enabled on the others', () => {
        const config = ConfigSchema.parse({
            setpoint: { item: { name: "iron-plate", quality: "normal" }, items_per_second: 80, copies: 1 },
            machines: [1, 2].map(id => ({ id, recipe: { name: 'iron-plate', quality: 'normal' as const }, crafting_speed: 86.18, productivity: 50, prototype: 'electric-furnace' })),
            drills: { configs: [drill({ type: 'chest', id: 1 })] },
            inserters: [stack({ type: 'chest', id: 1 }, { type: 'machine', id: 1 }), stack({ type: 'chest', id: 1 }, { type: 'machine', id: 2 }),
                stack({ type: 'machine', id: 1 }, { type: 'belt', id: 1 }), stack({ type: 'machine', id: 2 }, { type: 'belt', id: 1 })],
            belts: [{ id: 1, type: 'turbo-transport-belt', lanes: [{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 4 }, { ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 4 }] }],
            chests: [{ id: 1, type: 'car' }],
        });
        // Backward Scheduling plans no windows for a drill
        const last_step = withoutBackwardScheduling();
        const { alternatives, selected_index } = generateClockAlternatives(config, { logger: quiet });
        last_step.mockRestore();
        const selected = alternatives[selected_index];
        expect(selected.assessment.holds).toBe(true);
        expect(selected.assessment.items_per_second).toBeCloseTo(80, 6);
        for (const alternative of alternatives) {
            const drill = alternative.result.clock_windows['drill:1'];
            if (alternative.verdict === 'stable') {
                // the tick before the takers' first window: 617 ore a tick, more than a window cycle takes
                const first_take = Math.min(...alternative.result.clock_windows['inserter:1'].map(range => range.start));
                expect(drill, alternative.id).toEqual([{ start: first_take - 1, end: first_take - 1 }]);
                expect(alternative.insights.find(it => it.id === 'chest-drill-windows')?.what).toContain('is enabled 1 tick of the');
            } else {
                // made again with the drill a tick longer, then always enabled: today's clock
                expect(drill, alternative.id).toBeUndefined();
                expect(alternative.result.chest_drills?.[0].always_enabled_because, alternative.id).toEqual({ kind: 'fallback' });
                expect(alternative.result.always_on_reasons?.['drill:1'], alternative.id).toEqual({ kind: 'chest-drill', why: { kind: 'fallback' } });
            }
        }
        // the decider of the drill, named by its ends, its windows a window cycle, its one condition, and tagged with the drill it switches on
        const decider = selected.result.blueprint.entities.find(entity => entity.tags?.clock_generator?.drills !== undefined);
        const window = selected.result.clock_windows['drill:1'][0];
        expect(decider?.tags?.clock_generator?.drills).toEqual([1]);
        // the blueprint's name is the item's icon and its name in the game
        expect(selected.result.blueprint.label).toBe('[item=iron-plate] Iron plate clock');
        expect(decider?.player_description?.split('\n')).toEqual([
            '1 drill [item=iron-ore] (1) (C)',
            'Drill 1: [entity=big-mining-drill] → [item=iron-ore] → [entity=car]',
            `Tops the [entity=car] up just in time, 1 enable window per 144-tick period: open ${window.start + 1}`,
            'Not counted as swings: opens just before the inserters take from the [entity=car]',
        ]);
        // a window of one tick is one condition, the clock equal to it
        const conditions = (decider?.control_behavior as { decider_conditions: { conditions: unknown[] } }).decider_conditions.conditions;
        expect(conditions).toEqual([expect.objectContaining({ first_signal: expect.objectContaining({ name: 'signal-clock' }), comparator: '=', constant: window.start + 1 })]);
        expect(selected.result.schedule.inserter_combinators.flatMap(it => it.inserter_ids).sort()).toEqual([1, 2, 3, 4]);
    }, 60_000);
});

describe('a drill that mines about one item a tick or more', () => {
    const scrap = itemRef('scrap');
    const buffer = { id: 1, type: 'buffer-chest', storage_size: 120, item_filter: scrap };
    /** A big mining drill on scrap (mining time 0.5): 2.5 x (1 + speed bonus) / 0.5 items a second */
    const fast = (speed_bonus: number) => ({ ...build([buffer]), drills: { configs: [
        { id: 1, type: 'big-mining-drill', mined_item_name: scrap, speed_bonus, productivity: 0, target: { type: 'chest', id: 1 } }] } }) as Config;
    /** Items a second; in the chest after 62 ticks: what 61 ticks mine; held: what the 62nd mines */
    const RATES = [
        { speed_bonus: 10.9, rate: 59.5, stock: 60, held: 1 },
        { speed_bonus: 11, rate: 60, stock: 61, held: 1 },
        { speed_bonus: 17.5, rate: 92.5, stock: 94, held: 1 },
        { speed_bonus: 100, rate: 505, stock: 513, held: 8 },
    ];

    it.each(RATES)('mines $rate items a second', ({ speed_bonus, stock, held }) => {
        const { answers } = askCorePart(fast(speed_bonus), [
            ...Array.from({ length: 62 }, (_, i): PartStep => ({ drill_tick: { drill: 'drill:1', tick: i + 1, enabled: true } })),
            { container: { container: 'chest:1', item: scrap } }, { drill: { drill: 'drill:1' } }]);
        expect(answers.at(-2)).toBe(stock);
        expect((answers.at(-1) as PartDrill).held).toBe(held);
        expect((answers.at(-1) as PartDrill).progress).toBeLessThan(0.5);
    });

    it.each(RATES)('is planned as it is simulated at $rate items a second', ({ speed_bonus }) => {
        const config = fast(speed_bonus);
        const chest = Chest.fromConfig(config.chests![0], []);
        const predicted = new ChestDrillPrediction(MiningDrill.fromConfig(config.drills!.configs[0]), chest);
        const stock = stockForDrill(chest, scrap);
        // long enough to fill the chest at 92.5 a second, and to wait on it
        const steps = Array.from({ length: 4000 }, (_, i): PartStep => ({ drill_tick: { drill: 'drill:1', tick: i + 1, enabled: true } }));
        const simulated = askCorePart(config, steps).answers as PartDrill[];
        for (const [i, drill] of simulated.entries()) {
            predicted.work(stock);
            expect(predicted.key().split(';').slice(0, 2).map(Number), `tick ${i + 1}`).toEqual([drill.held, drill.progress]);
        }
    });
});
