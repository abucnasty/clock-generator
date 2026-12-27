import { describe, expect, it } from 'vitest';
import { ConfigSchema, type Config } from '../../config/schema';
import { itemRef } from '../../data/item-ref';
import { chest, machine, stack, supply } from '../../test-data/silo-builds';
import { generateClockForConfig } from '../generate/generate-clock';
import { validateConfig } from '../plan/validate-config';

const quiet = { log() { }, info() { }, warn() { }, error() { }, debug() { } };
const only = (item: string) => ({ filters: [itemRef(item)] });

/** Iron plates go through car 2 into container 3, and from there into a machine for gears; `into_3` is the inserter from the car */
const gears = (type: string, into_3: object, chests: object[] = [], more: object[] = []): Config => ConfigSchema.parse({
    setpoint: { item: itemRef('iron-gear-wheel'), items_per_second: 1, copies: 1 }, belts: [],
    machines: [{ id: 1, recipe: itemRef('iron-gear-wheel'), prototype: 'assembling-machine-3', crafting_speed: 1.25, productivity: 0 }],
    chests: [supply(1, 'iron-plate'), { id: 2, type: 'car' }, { id: 3, type }, { id: 4, type: 'infinity-chest', item_filter: [], remove_unfiltered_items: true }, ...chests],
    inserters: [stack(chest(1), chest(2)), stack(chest(2), chest(3), into_3), stack(chest(3), machine(1)), stack(machine(1), chest(4)), ...more],
});

describe('an inserter without filters from a car into another container', () => {
    it.each(['rocket-silo', 'car', 'cargo-wagon'])('gets the clock of the one whose filter names the item, into a %s', type => {
        const clockOf = (into_3: object) => {
            const config = gears(type, into_3);
            expect(() => validateConfig(config)).not.toThrow();
            const { clock_windows, stability_check } = generateClockForConfig(config, { logger: quiet });
            return { clock_windows, stability_check };
        };
        const clock = clockOf({});
        expect(clock.stability_check.holds).toBe(true);
        expect(clock).toEqual(clockOf(only('iron-plate')));
    }, 60_000);

    it('is refused as the one with a filter where it brings rocket fuel into the input slots of a silo', () => {
        const errorsOf = (filter: object) => {
            const config = gears('rocket-silo', only('iron-plate'), [supply(5, 'rocket-fuel'), { id: 6, type: 'car' }], [stack(chest(5), chest(6)), stack(chest(6), chest(3), filter)]);
            return [() => validateConfig(config), () => generateClockForConfig(config, { logger: quiet })].map(run => { try { run(); } catch (error) { return (error as Error).message; } return undefined; });
        };
        const errors = errorsOf({});
        expect(errors[0]).toMatch(/Rocket fuel.*into a rocket silo's input slots/);
        expect(errors).toEqual(errorsOf(only('rocket-fuel')));
    }, 60_000);
});
