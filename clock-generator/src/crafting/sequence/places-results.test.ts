import { describe, expect, it } from 'vitest';
import { loadConfigFromFile, parseConfig } from '../../config/loader';
import { ConfigSchema, type Config } from '../../config/schema';
import { createEntityRegistryFromConfig } from './config-registry';
import { Entity } from '../../entities';
import { PartScenario } from '../../../tests/core/part-scenario';
import { CraftingStatus } from '../../../tests/state/phase-codes';
import { validateConfig } from '../plan/validate-config';
import { OutputCyclePlan } from './cycle/output-cycle';
import { TargetProductionRate } from '../generate/target-production-rate';
import { fraction } from '../../data-types/fraction';
import { config_paths } from '../../config/config-paths';
import { itemRef } from '../../data/item-ref';

// The exact-speed recycler cell of the ore voider benchmark (save F): a recycler at crafting speed 16.875 voids iron ore,
// fed by four stack inserters from the ore supply, and places what it gives back into a car, which two stack inserters
// empty back into it
const FIXTURE = config_paths.IRON_ORE_VOIDER_400_EXACT_SPEED;

const ORE = itemRef('iron-ore');

describe('a machine that places its results itself', () => {
    it('crafts at its speed and places a quarter of the ore back into its car, at the expected amount', async () => {
        const sample = await loadConfigFromFile(FIXTURE);
        // the feed alone: the car keeps what comes back
        const config = {...sample, inserters: sample.inserters.filter(it => it.source.id === 2)} as Config;
        const machine = createEntityRegistryFromConfig(config).getAll().filter(Entity.isMachine)[0];
        expect(machine.crafting_rate.crafts_per_tick).toBeCloseTo(9, 12);
        expect(machine.output.amount_per_craft.toDecimal()).toBe(0.25);
        const probe = new PartScenario(config);
        probe.advance(600);
        const read = probe.machine('machine:1', [ORE]);
        const ore = probe.quantity('chest:1', ORE);
        probe.run();
        expect(read().crafts).toBeGreaterThan(4700);
        const waiting = read().inventory.get(ORE)!;
        expect(ore() + waiting).toBe(Math.floor(read().crafts / 4));
        expect(waiting).toBe(0);
        expect(read().self_ingredients.get(ORE)).toBeLessThan(100);
    });

    it('stops with a stack of its result waiting when its car is full, and goes on once there is room', async () => {
        // as recorded: stone in all but 2 slots of the car, 100 ore fill them, then 50 wait in its output and it stops
        const sample = await loadConfigFromFile(FIXTURE);
        const stone = Array.from({ length: 78 }, (_, index) => ({ slot: index + 3, item: { name: "stone", quality: "normal" }, count: 50 }));
        const config = ConfigSchema.parse({
            ...sample,
            inserters: sample.inserters.filter(it => it.source.id === 2),
            chests: sample.chests!.map(chest => chest.type === 'car' ? { ...chest, contents: stone } : chest),
        }) as Config;
        const probe = new PartScenario(config);
        probe.advance(600);
        const first = probe.machine('machine:1', [ORE]), ore = probe.quantity('chest:1', ORE);
        probe.advance(100);
        const stopped = probe.machine('machine:1');
        probe.write({container_take: {container:'chest:1', item:ORE, quantity:16}});
        probe.advance(10);
        const resumed = probe.machine('machine:1');
        probe.run();
        expect(ore()).toBe(100);
        expect(first().inventory.get(ORE)).toBe(50);
        expect(first().status).toBe(CraftingStatus.FULL_OUTPUT);
        expect(stopped().crafts).toBe(first().crafts);
        expect(resumed().crafts).toBeGreaterThan(first().crafts);
    });
});

describe('a result target in the config', () => {
    const config = (machine: Record<string, unknown>, chests: unknown[] = [{ id: 1, type: 'car' }]) => JSON.stringify({
        setpoint: { item: ORE, items_per_second: 400, copies: 1, counts: 'destroyed' },
        machines: [{ id: 1, recipe: { name: 'iron-ore-recycling', quality: 'normal' as const }, productivity: 0, crafting_speed: 16.875, ...machine }],
        inserters: [], belts: [], chests,
    });

    it('is taken on a machine that places its results itself', async () => {
        const parsed = await parseConfig(config({ prototype: 'recycler', result_target: { type: 'chest', id: 1 } }));
        expect(parsed.machines[0].result_target).toEqual({ type: 'chest', id: 1 });
        expect(parsed.setpoint.counts).toBe('destroyed');
    });

    it('is refused on any other machine, and where its chest is not in the config', async () => {
        await expect(parseConfig(config({ prototype: 'electric-furnace', result_target: { type: 'chest', id: 1 } }))).rejects.toThrow(
            'Machine 1 (electric-furnace) does not place its results itself: only a machine that does (a recycler) has a `result_target`');
        await expect(parseConfig(config({ prototype: 'recycler', result_target: { type: 'chest', id: 2 } }))).rejects.toThrow(
            'Machine 1 places its results into chest 2, which is not in the config');
    });

    it('reads a target without `counts` as the item made, as every config before it', async () => {
        const parsed = await parseConfig(JSON.stringify({ setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 1, copies: 1 },
            machines: [], inserters: [], belts: [] }));
        expect(parsed.setpoint.counts).toBeUndefined();
    });
});

/** A recycler at the speed of a normal one with no modules, fed from an infinity chest, its results kept in its output */
function recyclerWithTakers(recipe: string, ingredient: string, takers: { prototype: string; item: string }[]): Config {
    return ConfigSchema.parse({
        setpoint: { item: itemRef(takers[0].item), items_per_second: 1, copies: 1 },
        machines: [{ id: 1, recipe: { name: recipe, quality: 'normal' as const }, productivity: 0, crafting_speed: 0.5, prototype: 'recycler' }],
        inserters: [
            { id: 1, source: { type: 'chest', id: 1 }, sink: { type: 'machine', id: 1 }, filters: [itemRef(ingredient)] },
            ...takers.map((taker, index) => ({ id: index + 2, source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: index + 2 },
                prototype: taker.prototype, filters: [itemRef(taker.item)] })),
        ],
        belts: [],
        chests: [{ type: 'infinity-chest', id: 1, item_filter: [{ item_name: itemRef(ingredient), request_count: 100 }] },
            ...takers.map((_, index) => ({ type: 'car', id: index + 2 }))],
    }) as Config;
}

/** The hands an inserter drops in a run, by their size */
function handsDropped(config: Config, inserter: string, ticks: number): Map<number, number> {
    const probe = new PartScenario(config);
    const reads = Array.from({length:ticks}, () => { probe.advance(1); return probe.hand(inserter); });
    probe.run();
    const hands = new Map<number, number>();
    let previous = 0;
    for (const read of reads) {
        const dropped = read().dropped!;
        const amount = dropped - previous;
        if (amount > 0) hands.set(amount, (hands.get(amount) ?? 0) + 1);
        previous = dropped;
    }
    return hands;
}

describe('a machine that places its results itself, with no result target', () => {
    it('stops, and takes no ingredients, while a stack of any one of its results waits in its output', async () => {
        // recycling electronic circuits gives a copper cable at 3/4 and an iron plate at 1/4: nothing takes the plates
        const config = recyclerWithTakers('electronic-circuit-recycling', 'electronic-circuit', [{prototype:'stack-inserter', item:'copper-cable'}]);
        const probe = new PartScenario(config);
        const machine = 'machine:1';
        probe.advance(30 * 60);
        const first = probe.machine(machine, [itemRef('iron-plate')]);
        probe.write({set: {machine, item:{ name: "electronic-circuit", quality: "normal" }, quantity:0}});
        probe.advance(600);
        const stopped = probe.machine(machine, [itemRef('electronic-circuit')]);
        probe.write({remove: {machine, item:{ name: "iron-plate", quality: "normal" }, quantity: 1}});
        probe.advance(60);
        const resumed = probe.machine(machine);
        probe.run();
        expect(first().inventory.get(itemRef('iron-plate'))).toBe(100);
        expect(first().status).toBe(CraftingStatus.FULL_OUTPUT);
        expect(first().blocked).toBe(true);
        expect(stopped().crafts).toBe(first().crafts);
        expect(stopped().inventory.get(itemRef('electronic-circuit'))).toBe(0);
        expect(resumed().crafts).toBeGreaterThan(first().crafts);
    });

    it('is emptied a part hand at a time by an inserter that does not wait for a full hand, and a full hand at a time by one that does', async () => {
        // iron ore back at 1/4 of 16 crafts a second: one every 15 ticks, so a hand of 4 or 16 never waits full
        const long_handed = handsDropped(recyclerWithTakers('iron-ore-recycling', ORE.name,
            [{ prototype: 'long-handed-inserter', item: ORE.name }]), 'inserter:2', 60 * 60);
        expect(Math.max(...long_handed.keys())).toBeLessThan(4);
        // 240 ore back in the minute, every one of them carried
        expect([...long_handed].reduce((sum, [size, count]) => sum + size * count, 0)).toBeGreaterThan(230);
        const stack = handsDropped(recyclerWithTakers('iron-ore-recycling', ORE.name,
            [{ prototype: 'stack-inserter', item: ORE.name }]), 'inserter:2', 60 * 60);
        expect([...stack.keys()]).toEqual([16]);
        // the bulk inserter (hand 12, no wait_for_full_hand in the game data) swings what it holds, as the long-handed one does
        for (const prototype of ['bulk-inserter', 'fast-inserter', 'inserter']) {
            const swung = handsDropped(recyclerWithTakers('iron-ore-recycling', ORE.name,
                [{ prototype, item: ORE.name }]), 'inserter:2', 60 * 60);
            expect(Math.max(...swung.keys()), prototype).toBeLessThan(4);
            expect([...swung].reduce((sum, [size, count]) => sum + size * count, 0), prototype).toBeGreaterThan(230);
        }
    });
});

/** A recycler on scrap placing its results into a rocket silo, one inserter per result out of the silo */
async function scrapIntoSilo(recipe_quality?: string, productivity = 0): Promise<string> {
    const { RecipeMetadata } = await import('../../entities/machine/recipe/recipe-metadata');
    const results = RecipeMetadata.fromRecipeName('scrap-recycling').outputs.map(it => it.name);
    return JSON.stringify({
        setpoint: { item: { name: "scrap", quality: "normal" }, items_per_second: 2, copies: 1, counts: 'destroyed' },
        machines: [{ id: 1, recipe: { name: 'scrap-recycling', quality: 'normal' as const }, productivity, crafting_speed: 0.5, prototype: 'recycler', result_target: { type: 'chest', id: 2 } }],
        inserters: [
            { id: 1, source: { type: 'chest', id: 1 }, sink: { type: 'machine', id: 1 }, filters: [{ name: "scrap", quality: "normal" }] },
            ...results.map((item, index) => ({ id: index + 2, source: { type: 'chest', id: 2 }, sink: { type: 'chest', id: index + 3 }, filters: [item] })),
        ],
        belts: [],
        chests: [
            { type: 'infinity-chest', id: 1, item_filter: [{ item_name: { name: "scrap", quality: "normal" }, request_count: 100 }] },
            { type: 'rocket-silo', id: 2, ...(recipe_quality !== undefined && { recipe_quality }) },
            ...results.map((_, index) => ({ type: 'infinity-chest', id: index + 3, item_filter: [], remove_unfiltered_items: true })),
        ],
    });
}

describe('an inserter that a clock switches, taking two results out of the car a recycler places them into', () => {
    /** What inserter 7 has dropped of each result after each of ten stretches of 1,200 ticks, on windows of `on` ticks every 60 */
    function dropped(prototype: string, on: number) {
        const chest = (id: number) => ({ type: 'chest', id });
        const probe = new PartScenario(ConfigSchema.parse({
            setpoint: { item: itemRef('electronic-circuit'), items_per_second: 1, copies: 1, counts: 'destroyed' },
            machines: [{ id: 1, recipe: { name: 'electronic-circuit-recycling', quality: 'normal' }, productivity: 0, crafting_speed: 0.5, prototype: 'recycler', result_target: chest(14) }],
            belts: [],
            chests: [{ type: 'infinity-chest', id: 11, item_filter: [{ item_name: itemRef('electronic-circuit'), request_count: 100 }] },
                // room for one stack: what the inserter does not take keeps the other result out
                { type: 'car', id: 14, contents: Array.from({ length: 79 }, (_, index) => ({ slot: index + 2, item: itemRef('stone'), count: 50 })) },
                { type: 'infinity-chest', id: 15, item_filter: [], remove_unfiltered_items: true }],
            inserters: [{ id: 2, source: chest(11), sink: { type: 'machine', id: 1 } },
                { id: 7, prototype, source: chest(14), sink: chest(15), filters: [itemRef('copper-cable'), itemRef('iron-plate')],
                    overrides: { enable_control: { mode: 'CLOCKED', window_cycle_ticks: 60, ranges: [{ start: 0, end: on - 1 }] } } }],
        }) as Config);
        const reads = Array.from({ length: 10 }, () => {
            probe.advance(1200);
            return { hand: probe.hand('inserter:7'), crafts: probe.machine('machine:1') };
        });
        probe.run();
        return reads.map(it => ({ dropped: it.hand().dropped, crafts: it.crafts().crafts }));
    }

    it.each([1, 2, 5, 30])('goes on where it does not wait for a full hand, whatever its window cuts off (windows of %i ticks)', on => {
        for (const prototype of ['bulk-inserter', 'fast-inserter']) {
            const reads = dropped(prototype, on);
            reads.slice(1).forEach((read, index) => {
                expect(read.dropped, `${prototype} after ${index + 2} stretches`).toBeGreaterThan(reads[index].dropped);
                expect(read.crafts, `${prototype} after ${index + 2} stretches`).toBeGreaterThan(reads[index].crafts);
            });
        }
    });

    it('stops for good where it waits for a full hand', () => {
        const reads = dropped('stack-inserter', 30);
        expect(reads[9]).toEqual(reads[4]);
    });
});

describe('a rocket silo as the result target', () => {
    it.each([undefined, 'normal', 'uncommon'])('is refused before a clock, whatever the quality of its rocket part recipe (%s)', async recipe_quality => {
        const config = await parseConfig(await scrapIntoSilo(recipe_quality));
        expect(() => validateConfig(config)).toThrow(new Error('Machine 1 drops straight into rocket silo 2. The clock generator cannot clock that yet.'));
    });

    it('takes results too rare for their hands to come out whole in a clock period: each set of takers gets a window a period', async () => {
        // at +300% (scrap recycling productivity researched to level 30) the takers' hands come out whole in no window cycle
        // the silo holds; see exhaust.test.ts
        const config = await parseConfig(await scrapIntoSilo('uncommon', 300));
        const registry = createEntityRegistryFromConfig(config);
        const plan = OutputCyclePlan.create(TargetProductionRate.fromConfig(config.setpoint), registry, config, fraction(1), {});
        expect(plan.exhaust?.[0].windows).toHaveLength(12);
        expect(plan.exhaust?.[0].window_cycle_ticks).toBe(5760);
    });
});
