import { describe, it, expect, vi } from 'vitest';
import { loadConfigFromFile } from './loader';
import { config_paths } from './config-paths';
import { test_config_paths } from '../../tests/configs/paths';
import { Config } from './schema';
import { itemRef, sameItem, type ItemRef } from '../data/item-ref';
import { validateInserterCoverage } from './inserter-coverage-validator';

describe('validateInserterCoverage', () => {
    describe('bad-accumulator-config', () => {
        it('reports exactly 2 issues', async () => {
            const config = await loadConfigFromFile(test_config_paths.BAD_ACCUMULATOR_CONFIG);
            const issues = validateInserterCoverage(config);
            expect(issues).toHaveLength(2);
        });

        it('reports a missing input inserter for iron-plate on machine 1', async () => {
            const config = await loadConfigFromFile(test_config_paths.BAD_ACCUMULATOR_CONFIG);
            const issues = validateInserterCoverage(config);
            const issue = issues.find(
                (i) =>
                    i.kind === 'missing_input_inserter' &&
                    i.machine_id === 1 &&
                    sameItem(i.item_name, itemRef('iron-plate')),
            );
            expect(issue).toBeDefined();
            expect(issue?.recipe).toEqual({ name: "accumulator", quality: "normal" });
        });

        it('reports a missing output inserter for accumulator on machine 1', async () => {
            const config = await loadConfigFromFile(test_config_paths.BAD_ACCUMULATOR_CONFIG);
            const issues = validateInserterCoverage(config);
            const issue = issues.find(
                (i) =>
                    i.kind === 'missing_output_inserter' &&
                    i.machine_id === 1 &&
                    sameItem(i.item_name, itemRef('accumulator')),
            );
            expect(issue).toBeDefined();
            expect(issue?.recipe).toEqual({ name: "accumulator", quality: "normal" });
        });
    });

    describe('metallurgic-science-pack (machine-to-machine inserters)', () => {
        it('reports no issues when all inserters are valid machine-to-machine connections', async () => {
            const config = await loadConfigFromFile(config_paths.METALLURGIC_SCIENCE_45);
            const issues = validateInserterCoverage(config);
            expect(issues).toHaveLength(0);
        });
    });

    describe('burner fuel', () => {
        const biochamberConfig = (extra_inserters: object[]) => ({
            setpoint: { item: { name: "nutrients-from-yumako-mash", quality: "normal" }, items_per_second: 1, copies: 1 },
            machines: [
                { id: 1, recipe: { name: 'nutrients-from-yumako-mash', quality: 'normal' as const }, productivity: 0, crafting_speed: 2, prototype: 'biochamber' },
            ],
            inserters: [
                { source: { type: 'belt', id: 1 }, sink: { type: 'machine', id: 1 }, stack_size: 2 },
                { source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 1 }, stack_size: 2 },
                ...extra_inserters,
            ],
            belts: [{ id: 1, type: 'transport-belt', lanes: [{ ingredient: { name: "yumako-mash", quality: "normal" }, stack_size: 2 }] }],
            chests: [{ id: 1, type: 'infinity-chest', item_filter: [{ item_name: { name: "nutrients", quality: "normal" }, request_count: 100 }] }],
        }) as unknown as Config;

        it('reports a missing fuel inserter for a biochamber that is only fed its ingredients', () => {
            const issues = validateInserterCoverage(biochamberConfig([]));
            expect(issues).toHaveLength(1);
            expect(issues[0]).toMatchObject({ kind: 'missing_input_inserter', machine_id: 1, item_name: { name: "nutrients", quality: "normal" } });
        });

        it('accepts an inserter that carries the fuel', () => {
            const fuel_inserter = { source: { type: 'chest', id: 1 }, sink: { type: 'machine', id: 1 }, stack_size: 2 };
            expect(validateInserterCoverage(biochamberConfig([fuel_inserter]))).toHaveLength(0);
        });
    });
});

describe('a belt that feeds the machine and has an empty lane', () => {
    // electronic circuits from iron plates on lane 1 of belt 1; the copper cable has no inserter
    const circuits = (second_lane: ItemRef | null): Config => ({
        setpoint: { item: { name: "electronic-circuit", quality: "normal" }, items_per_second: 1, copies: 1 },
        machines: [{ id: 1, recipe: { name: 'electronic-circuit', quality: 'normal' as const }, productivity: 0, crafting_speed: 1 }],
        belts: [{ id: 1, type: 'turbo-transport-belt', lanes: [{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 4 }, { ingredient: second_lane, stack_size: 4 }] }],
        chests: [{ id: 1, type: 'infinity-chest', item_filter: [], remove_unfiltered_items: true }],
        inserters: [
            { id: 1, source: { type: 'belt', id: 1 }, sink: { type: 'machine', id: 1 } },
            { id: 2, source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 1 } },
        ],
    });
    const fixesOf = (config: Config) => validateInserterCoverage(config).flatMap(issue => issue.fix_options);

    it('offers to put the missing item on the empty lane', () => {
        expect(fixesOf(circuits(null))).toContainEqual({ type: 'fill_empty_lane', belt_id: 1, item_name: { name: "copper-cable", quality: "normal" } });
    });

    it('offers nothing of the kind where both lanes carry an item', () => {
        expect(fixesOf(circuits(itemRef('iron-plate'))).some(fix => fix.type === 'fill_empty_lane')).toBe(false);
    });
});

/**
 * The engine as a script loads it, with nothing of the game data read yet: in Node the data is read on first use, and
 * the coverage check reads it too, where before it skipped itself and the generation ran to its tick cap
 */
describe('a coverage check that comes before anything read the game data', () => {
    const quiet = { log() { }, warn() { }, error() { }, debug() { } };

    it('refuses a config missing an inserter in Node, before any simulation', async () => {
        vi.resetModules();
        await import('../data/factorio-data-file');
        const { parseConfig: parse } = await import('./loader');
        const fs = await import('fs');
        // without the machines' former type, which is read with the data
        const raw = JSON.parse(fs.readFileSync(test_config_paths.BAD_ACCUMULATOR_CONFIG, 'utf-8'));
        const config = await parse(JSON.stringify({ ...raw, machines: raw.machines.map(({ type: _type, ...machine }: { type?: string }) => machine) }));
        // the load reads the data (a setpoint named by a recipe is read as its item); the generation then starts in a script with none read
        vi.resetModules();
        await import('../data/factorio-data-file');
        const { FactorioDataService: data } = await import('../data/factorio-data-service');
        const { generateClockAlternatives } = await import('../crafting/alternatives/alternatives');
        expect(data.isInitialized()).toBe(false);
        expect(() => generateClockAlternatives(config, { logger: quiet })).toThrow(
            "Missing inserter coverage (2 issues):\n  - Machine 1 (accumulator): missing input inserter for 'iron-plate'\n"
            + "  - Machine 1 (accumulator): missing output inserter for 'accumulator'");
    });

    it('is still skipped where the data has no source yet, as in the browser before it is fetched', async () => {
        vi.resetModules();
        const { FactorioDataService: data } = await import('../data/factorio-data-service');
        const { validateInserterCoverage: validate, createInserterCoverageValidator: live } = await import('./inserter-coverage-validator');
        const config = JSON.parse(JSON.stringify(await loadConfigFromFile(test_config_paths.BAD_ACCUMULATOR_CONFIG))) as Config;
        expect(data.isAvailable()).toBe(false);
        expect(validate(config)).toEqual([]);
        expect(live()(config)).toEqual([]);
        expect(data.isInitialized()).toBe(false);
    });
});
