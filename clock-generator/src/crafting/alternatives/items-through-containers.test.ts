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

/** What Check and Generate say against a config, each undefined where it says nothing */
const errorsOf = (config: Config) => [() => validateConfig(config), () => generateClockForConfig(config, { logger: quiet })]
    .map(run => { try { run(); } catch (error) { return (error as Error).message; } return undefined; });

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
        const errors = (filter: object) => errorsOf(gears('rocket-silo', only('iron-plate'), [supply(5, 'rocket-fuel'), { id: 6, type: 'car' }], [stack(chest(5), chest(6)), stack(chest(6), chest(3), filter)]));
        const refused = expect.stringMatching(/Rocket fuel.*into a rocket silo's input slots/);
        expect(errors({})).toEqual([refused, refused]);
        expect(errors({})).toEqual(errors(only('rocket-fuel')));
    }, 60_000);

    it('gets the answers of the one with a filter in a ring of two cars', () => {
        const errors = (filter: object) => errorsOf(gears('car', filter, [], [stack(chest(3), chest(2), filter)]));
        // Check accepts the ring; Generate cannot clock two inserters that take from one container yet
        expect(errors({})).toEqual([undefined, expect.stringMatching(/a chest that 2 inserters take from/)]);
        expect(errors({})).toEqual(errors(only('iron-plate')));
    }, 60_000);
});
