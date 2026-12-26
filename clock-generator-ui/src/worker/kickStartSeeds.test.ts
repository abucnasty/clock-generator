import * as clock_generator from 'clock-generator/browser';
import type { Config } from 'clock-generator/browser';
import factorioData from 'clock-generator/resources/data-filtered.json?raw';
import { beforeAll, describe, expect, it } from 'vitest';
import { kickStartSeedsOf } from './workerViews';

type MachineFacts = Parameters<typeof kickStartSeedsOf>[0];
const egg = { name: 'pentapod-egg', quality: 'normal' } as const;

/** A machine that makes eggs from eggs: one ingredient per craft, made back at `made` per craft */
function loopingMachine(made: number, takes = 1): MachineFacts {
    const facts = {
        outputs: [{ item_name: egg, amount_per_craft: made }],
        inputs: [{ item_name: egg, amount_per_craft: takes, automated_insertion_limit: 7 }],
    };
    return [{ entity_id: 'machine:3', facts }] as unknown as MachineFacts;
}
const configWith = (kick_start_items?: number) => ({ overrides: kick_start_items === undefined ? undefined : { kick_start_items } }) as unknown as Config;

describe('the kick starts of a generated clock', () => {
    beforeAll(() => { clock_generator.FactorioDataService.initialize(JSON.parse(factorioData)); });

    it('gives the engine\'s cap of the asked items: stack 20 and insertion limit 7, + 64, so 84 for the asked 200', () => {
        expect(kickStartSeedsOf(loopingMachine(1), configWith(), clock_generator)).toEqual([{ machineId: 'machine:3', item: egg, items: 84 }]);
    });

    it('gives what is asked when it is below the cap', () => {
        expect(kickStartSeedsOf(loopingMachine(1), configWith(50), clock_generator)).toEqual([{ machineId: 'machine:3', item: egg, items: 50 }]);
    });

    it('gives no seed, so no line, when a machine takes nothing', () => {
        expect(kickStartSeedsOf(loopingMachine(1), configWith(0), clock_generator)).toEqual([]);
    });

    it('gives no seed where the recipe does not make back the ingredient it takes', () => {
        expect(kickStartSeedsOf(loopingMachine(1, 2), configWith(), clock_generator)).toEqual([]);
    });
});
