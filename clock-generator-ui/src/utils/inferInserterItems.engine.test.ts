import { beforeAll, describe, expect, it } from 'vitest';
import { ConfigSchema, FactorioDataService, recipeWithItemQuality, type Config, type FactorioData } from 'clock-generator/browser';
import { ITEM_QUALITIES, itemRef, type ItemRef, type RecipeRef } from 'clock-generator/light';
import { carriedItemsOf, config_paths, loadConfigFromFile } from 'clock-generator/testing';
import factorioData from 'clock-generator/resources/data-filtered.json?raw';
import { withBurnerFuels } from '@/worker/burnerFuels';
import type { CraftingMachineData, RecipeInfo, RecipeLookup } from '@/worker/types';
import { configToFormData } from './configForm/configMapping';
import { inferInserterItems } from './inferInserterItems';

interface InserterDifference {
    name?: string;
    build: string;
    inserter_index: number;
    inserter_id: number | undefined;
    source: string;
    sink: string;
    page: string[];
    engine: string[];
}

interface EngineThrow {
    build: string;
    inserter_index: number;
    error: string;
}

interface KnownDifference {
    name: string;
    build: string;
    inserter_index: number;
    inserter_id: number | undefined;
    source: string;
    sink: string;
    page: string[];
    engine: string[];
}

interface PageLookups {
    getRecipeInfo: RecipeLookup;
    crafting_machines: CraftingMachineData;
}

const data = JSON.parse(factorioData) as FactorioData;

const KNOWN_SAMPLE_DIFFERENCES: readonly KnownDifference[] = [];

const KNOWN_FILTERED_CAR_DIFFERENCES: readonly KnownDifference[] = [
    {
        name: 'car whose slots are all filtered to another item',
        build: 'filtered-car',
        inserter_index: 0,
        inserter_id: 1,
        source: 'belt:1',
        sink: 'chest:1',
        page: ['iron-plate:normal'],
        engine: [],
    },
];

const KNOWN_UNFILLED_FUEL_BUFFER_DIFFERENCES: readonly KnownDifference[] = [
    {
        name: 'fuel from a buffer chest that nothing fills',
        build: 'unfilled-fuel-buffer',
        inserter_index: 1,
        inserter_id: 2,
        source: 'chest:1',
        sink: 'machine:1',
        page: ['coal:normal'],
        engine: [],
    },
];

function sortedKeys(items: Iterable<ItemRef>): string[] {
    return [...new Set([...items].map(item => `${item.name}:${item.quality}`))].sort();
}

function clearInserterFilters(config: Config, index: number): Config {
    const copy = structuredClone(config);
    delete copy.inserters[index].filters;
    delete copy.inserters[index].filter_mode;
    return copy;
}

function buildPageLookups(): PageLookups {
    const recipe_variants = new Map<string, Map<typeof ITEM_QUALITIES[number], RecipeInfo>>();
    const recipe_categories: Record<string, string[]> = {};
    for (const recipe of FactorioDataService.getAllRecipes()) {
        recipe_categories[recipe.name] = recipe.categories;
        const variants = new Map<typeof ITEM_QUALITIES[number], RecipeInfo>();
        const itemNames = (parts: ReturnType<typeof recipeWithItemQuality>['ingredients']) =>
            Array.isArray(parts) ? parts.filter(part => part.type !== 'fluid').map(part => part.name) : [];
        for (const quality of ITEM_QUALITIES) {
            try {
                const variant = recipeWithItemQuality(recipe, quality);
                variants.set(quality, {
                    ingredients: itemNames(variant.ingredients),
                    results: itemNames(variant.results),
                });
            } catch {
                // This quality or an override on a recipe part is unavailable.
            }
        }
        recipe_variants.set(recipe.name, variants);
    }
    return {
        getRecipeInfo: (recipe: RecipeRef) => recipe_variants.get(recipe.name)?.get(recipe.quality) ?? null,
        crafting_machines: {
            machines: withBurnerFuels(
                FactorioDataService.getAllCraftingMachines(),
                FactorioDataService.getAllItemPrototypeFields(),
            ),
            recipeCategories: recipe_categories,
        },
    };
}

function compareBuild(
    build_name: string,
    config: Config,
    lookups: PageLookups,
): { compared: number; equal: number; differences: InserterDifference[]; throws: EngineThrow[] } {
    const form = configToFormData(config);
    const drills = form.drills?.configs ?? [];
    let compared = 0;
    let equal = 0;
    const differences: InserterDifference[] = [];
    const throws: EngineThrow[] = [];

    for (let index = 0; index < config.inserters.length; index++) {
        const raw_inserter = config.inserters[index];
        const page_items = inferInserterItems(
            form.inserters[index],
            form.machines,
            form.belts,
            form.chests,
            lookups.getRecipeInfo,
            form.inserters,
            lookups.crafting_machines,
            drills,
        );

        let engine_items: ItemRef[];
        try {
            engine_items = [...carriedItemsOf(clearInserterFilters(config, index))(index)];
        } catch (err) {
            throws.push({ build: build_name, inserter_index: index, error: err instanceof Error ? err.message : String(err) });
            continue;
        }

        compared++;
        const page_set = sortedKeys(page_items);
        const engine_set = sortedKeys(engine_items);
        if (JSON.stringify(page_set) === JSON.stringify(engine_set)) {
            equal++;
        } else {
            differences.push({
                build: build_name,
                inserter_index: index,
                inserter_id: raw_inserter.id,
                source: `${raw_inserter.source.type}:${raw_inserter.source.id}`,
                sink: `${raw_inserter.sink.type}:${raw_inserter.sink.id}`,
                page: page_set,
                engine: engine_set,
            });
        }
    }
    return { compared, equal, differences, throws };
}

function keyOfDifference(diff: Omit<InserterDifference, 'name'>): string {
    return `${diff.build}#${diff.inserter_index}(${diff.source}->${diff.sink})`;
}

/** Fails on any engine throw, any unlisted difference, any vanished known difference, or any changed item set. */
function expectKnownDifferences(
    actual_differences: readonly InserterDifference[],
    actual_throws: readonly EngineThrow[],
    known: readonly KnownDifference[],
): void {
    expect(actual_throws, `${actual_throws.length} engine builder throw(s)`).toEqual([]);
    const stripName = ({ build, inserter_index, inserter_id, source, sink, page, engine }: KnownDifference): InserterDifference => ({
        build,
        inserter_index,
        inserter_id,
        source,
        sink,
        page,
        engine,
    });
    const byKey = (a: InserterDifference, b: InserterDifference) => keyOfDifference(a).localeCompare(keyOfDifference(b));
    expect([...actual_differences].sort(byKey)).toEqual(known.map(stripName).sort(byKey));
}

describe('page and engine inserter items comparison', () => {
    let lookups: PageLookups;

    beforeAll(() => {
        FactorioDataService.initialize(data);
        lookups = buildPageLookups();
    });

    it('matches the known differences across every sample build', async () => {
        const samples = Object.entries(config_paths).sort(([a], [b]) => a.localeCompare(b));
        let compared = 0;
        let equal = 0;
        const differences: InserterDifference[] = [];
        const throws: EngineThrow[] = [];

        for (const [name, file] of samples) {
            const config = await loadConfigFromFile(file);
            const result = compareBuild(name, config, lookups);
            compared += result.compared;
            equal += result.equal;
            differences.push(...result.differences);
            throws.push(...result.throws);
        }

        expect(samples.length).toBeGreaterThan(0);
        expect(compared).toBeGreaterThan(0);
        expect(equal + differences.length).toBe(compared);
        expectKnownDifferences(differences, throws, KNOWN_SAMPLE_DIFFERENCES);
    });

    it('records a difference when every slot of a car is filtered to another item', () => {
        const car_slots = FactorioDataService.containerSlots('car', 'normal');
        const config = ConfigSchema.parse({
            setpoint: { item: itemRef('iron-plate'), items_per_second: 1, copies: 1 },
            machines: [{ id: 1, recipe: itemRef('iron-plate'), crafting_speed: 1, productivity: 0 }],
            belts: [{ id: 1, type: 'transport-belt', lanes: [{ ingredient: itemRef('iron-plate'), stack_size: 1 }, { ingredient: null, stack_size: 1 }] }],
            chests: [{
                id: 1,
                type: 'car',
                slot_filters: Array.from({ length: car_slots }, (_, slot) => ({ slot: slot + 1, item: itemRef('copper-plate') })),
            }],
            inserters: [
                { id: 1, source: { type: 'belt', id: 1 }, sink: { type: 'chest', id: 1 } },
            ],
        });

        const result = compareBuild('filtered-car', config, lookups);
        expect(result.compared).toBe(1);
        expect(result.equal).toBe(0);
        expectKnownDifferences(result.differences, result.throws, KNOWN_FILTERED_CAR_DIFFERENCES);
    });

    it('records a difference when fuel comes from a buffer chest that nothing fills', () => {
        const config = ConfigSchema.parse({
            setpoint: { item: itemRef('iron-plate'), items_per_second: 1, copies: 1 },
            machines: [{ id: 1, prototype: 'stone-furnace', recipe: itemRef('iron-plate'), crafting_speed: 1, productivity: 0 }],
            belts: [{ id: 1, type: 'transport-belt', lanes: [{ ingredient: itemRef('iron-ore'), stack_size: 1 }, { ingredient: null, stack_size: 1 }] }],
            chests: [{ id: 1, type: 'buffer-chest', storage_size: 12, item_filter: itemRef('coal') }],
            inserters: [
                { id: 1, source: { type: 'belt', id: 1 }, sink: { type: 'machine', id: 1 } },
                { id: 2, source: { type: 'chest', id: 1 }, sink: { type: 'machine', id: 1 } },
            ],
        });

        const result = compareBuild('unfilled-fuel-buffer', config, lookups);
        expect(result.compared).toBe(2);
        expect(result.equal).toBe(1);
        expectKnownDifferences(result.differences, result.throws, KNOWN_UNFILLED_FUEL_BUFFER_DIFFERENCES);
    });
});
