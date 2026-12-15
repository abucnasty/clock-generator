// @vitest-environment happy-dom
import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { isItemRef, itemRef, type ItemRef } from 'clock-generator/light';
import { type Config, ConfigSchema, importBlueprint, type FactorioData, type ImportBuild, type ImportInputs } from 'clock-generator/browser';
import type { RecipeInfo } from '../hooks/useSimulationWorker';
import { FilterSlotSelector } from '../components/FilterSlotSelector';
import { containerChest, show } from '../test/fixtures';
import { configToFormData } from './configForm/configMapping';
import type { ContainerChestFormData, InserterFormData } from './configForm/formData';
import { drillItemsInto, inferInserterItems, itemsAround, sourceItemsOf } from './inferInserterItems';
import { buildFlowGraph, flowNodeEntity } from './buildFlowGraph';
import { entityOptionsOf, findOption } from './inserterOptions';
import { InserterEditor } from '../components/InserterEditor';
import factorioData from '../../../clock-generator/resources/data-filtered.json?raw';
import scaffold from '../../../clock-generator/resources/config-samples/gleba/rocket-fuel/rocket-fuel-60.scaffold?raw';
import allResearchJson from '../../../clock-generator/src/import/fixtures/parts/all-research.json?raw';
import type { CraftingMachineData } from '../worker/types';

const items = (...names: string[]) => names.map(name => itemRef(name));
const upper = (id: string | ItemRef) => (isItemRef(id) ? id.name : id).toUpperCase();

const recipes: Record<string, RecipeInfo> = {
    'lithium': { ingredients: items('holmium-plate'), results: items('lithium') },
    'lithium-plate': { ingredients: items('lithium'), results: items('lithium-plate') },
    'rocket-part': { ingredients: items('processing-unit', 'low-density-structure', 'rocket-fuel'), results: items('rocket-part') },
};
const recipeInfo = (name: string) => recipes[name] ?? null;

it('admits an item when the source and sink report separately decoded references', () => {
    const item = itemRef('iron-plate', 'uncommon');
    const form = build();
    const source = form.machines[0];
    const sink = form.machines[1];
    const arm = { ...form.inserters[0], sink: { type: 'machine' as const, id: sink.id } };
    const lookup = (recipe: string) => ({
        ingredients: recipe === sink.recipe ? [{ ...item }] : [],
        results: recipe === source.recipe ? [{ ...item }] : [],
    }) satisfies RecipeInfo;
    expect(inferInserterItems(arm, form.machines, [], [], lookup)).toEqual([item]);
});

/** Inserter 1 puts machine 1's lithium into container 1, and inserter 2 takes it to machine 2's lithium plates; belt 1 carries copper plates */
function build(type: 'car' | 'tank' | 'cargo-wagon' | 'rocket-silo' = 'rocket-silo') {
    return configToFormData({
        setpoint: { item: { name: "lithium-plate", quality: "normal" }, items_per_second: 1, copies: 1 },
        machines: [
            { id: 1, recipe: 'lithium', crafting_speed: 1, productivity: 0 },
            { id: 2, recipe: 'lithium-plate', crafting_speed: 1, productivity: 0 },
        ],
        belts: [{ id: 1, type: 'transport-belt', lanes: [{ ingredient: { name: "copper-plate", quality: "normal" }, stack_size: 1 }, { ingredient: null, stack_size: 1 }] }],
        chests: [{ id: 1, type }],
        inserters: [
            { id: 1, source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 1 } },
            { id: 2, source: { type: 'chest', id: 1 }, sink: { type: 'machine', id: 2 } },
        ],
    } satisfies Config);
}

describe('automatic filters through containers', () => {
    it('infers configured item keys, keeps fluid names and legacy labels, and distinguishes silo cargo', () => {
        const form = build();
        const [source, sink] = form.machines;
        source.recipe_quality = sink.recipe_quality = 'uncommon';
        source.use_recipe_quality = sink.use_recipe_quality = true;
        const configuredRecipeInfo = (name: string, settings?: { use_recipe_quality?: boolean; recipe_quality?: string }) => {
            if (!settings?.use_recipe_quality) return recipeInfo(name);
            if (name === 'lithium') return { ingredients: [itemRef('holmium-plate', 'uncommon'), itemRef('ammonia')], results: [itemRef('lithium', 'uncommon')] };
            if (name === 'lithium-plate') return { ingredients: [itemRef('lithium', 'uncommon')], results: [itemRef('lithium-plate', 'uncommon')] };
            return { ingredients: [itemRef('processing-unit', 'uncommon')], results: [itemRef('rocket-part', 'uncommon')] };
        };
        const offered = (type: 'machine' | 'chest', id: number) =>
            sourceItemsOf({ type, id }, form.machines, form.belts, form.chests, configuredRecipeInfo, form.inserters);

        expect(offered('machine', 1)).toEqual([itemRef('lithium', 'uncommon')]);
        expect(itemsAround(form.inserters[0], form.machines, [], form.chests, configuredRecipeInfo)).toEqual([
            itemRef('lithium', 'uncommon'), itemRef('holmium-plate', 'uncommon'), itemRef('ammonia'),
        ]);
        expect(inferInserterItems(form.inserters[1], form.machines, form.belts, form.chests, configuredRecipeInfo, form.inserters)).toEqual([itemRef('lithium', 'uncommon')]);
        delete source.use_recipe_quality;
        expect(offered('machine', 1)).toEqual(items('lithium'));

        form.chests[0] = containerChest(1, 'rocket-silo', { recipe_quality: 'uncommon', contents: [
            { item: { name: "processing-unit", quality: "uncommon" }, count: 1 }, { item: { name: "processing-unit", quality: "normal" }, count: 1 },
        ] });
        expect(offered('chest', 1)).toEqual(items('processing-unit', 'lithium'));
    });

    it.each(['car', 'tank', 'cargo-wagon', 'rocket-silo'] as const)('follows incoming supply through an empty %s and shows it on its selector, without configured contents or filters', type => {
        const form = build(type);
        expect(inferInserterItems(form.inserters[1], form.machines, form.belts, form.chests, recipeInfo, form.inserters)).toEqual(items('lithium'));
        const options = entityOptionsOf(form.machines, form.belts, form.chests, { item: upper, recipe: id => id },
            { inserters: form.inserters, getRecipeInfo: recipeInfo });
        expect(findOption(options, 'chest', 1)).toMatchObject({ icon: type, sublabel: 'LITHIUM', ingredientIcons: items('lithium') });
        expect(form.chests[0]).not.toHaveProperty('slot_filters');
        expect(form.chests[0]).not.toHaveProperty('contents');
    });

    it('updates selector indicators when incoming routes change, and says when no items are known', () => {
        const form = build('car');
        const option = () => findOption(entityOptionsOf(form.machines, form.belts, form.chests, { item: id => isItemRef(id) ? id.name : id, recipe: id => id },
            { inserters: form.inserters, getRecipeInfo: recipeInfo }), 'chest', 1);
        expect(option()?.ingredientIcons).toEqual(items('lithium'));
        form.inserters[0].source = { type: 'belt', id: 1 };
        expect(option()?.ingredientIcons).toEqual(items('copper-plate'));
        form.inserters.splice(0, 1);
        expect(option()).toMatchObject({ sublabel: 'No items inferred', ingredientIcons: undefined });
    });

    it('shows the current route in the selected silo field, separating incoming ingredients from outgoing cargo', () => {
        const form = build();
        const silo = form.chests[0];
        if (silo.type !== 'rocket-silo') throw new Error('not a silo');
        silo.contents = [{ item: { name: "lithium", quality: "normal" }, count: 10 }, { item: { name: "copper-plate", quality: "normal" }, count: 10 }];
        form.inserters[0].source = { type: 'belt', id: 1 };
        form.belts[0].lanes[0].ingredient = { name: "processing-unit", quality: "normal" };
        show(<>{form.inserters.map((value, index) => <InserterEditor key={value.id} value={value} label={`Inserter ${index + 1}`}
            layout="stacked" machines={form.machines} belts={form.belts} chests={form.chests} inserters={form.inserters}
            itemNames={['lithium', 'copper-plate', 'processing-unit']} getRecipeInfo={recipeInfo} onChange={vi.fn()} />)}</>);
        const field = (name: string) => screen.getByRole<HTMLInputElement>('combobox', { name }).value;
        expect(field('Destination, Inserter 1')).toBe('Rocket silo 1 - processing-unit');
        expect(field('Source, Inserter 2')).toBe('Rocket silo 1 - lithium');
    });

    const silo = containerChest(1, 'rocket-silo');
    const blockedCar = containerChest(1, 'car', { slot_filters: [{ slot: 1, blocked: true, _marker: 'deconstruction-planner' }, { slot: 2, blocked: true }] });
    const stockedCar = containerChest(1, 'car', { slot_filters: [{ slot: 1, item: { name: "lithium", quality: "normal" } }], contents: [{ slot: 2, item: { name: "copper-plate", quality: "normal" }, count: 10 }] });
    const rocketPartFilters = { filters: items('lithium', 'processing-unit') };

    // Each row puts in its own container 1 and changes inserter 1 as given; `routes` says whether the inserters (the incoming
    // routes) are known. `supply` is what the container offers inserter 2, `inferred` what inserter 2 takes for machine 2.
    it('infers items and provenance for the supported chest supply states', () => {
        const cases: { why: string; chest: ContainerChestFormData; incoming?: Partial<InserterFormData>; routes: boolean; supply: string[]; inferred: string[] }[] = [
            { why: 'never advertises blocked slots as available items', chest: blockedCar, routes: false, supply: [], inferred: [] },
            { why: 'never advertises blocked slots as automatic filters, following the incoming route alone', chest: blockedCar, routes: true, supply: ['lithium'], inferred: ['lithium'] },
            { why: 'does not invent supply from the destination when the container has no contents or incoming route', chest: silo, routes: false, supply: [], inferred: [] },
            { why: 'follows an incoming route from a belt', chest: silo, incoming: { source: { type: 'belt', id: 1 } }, routes: true, supply: ['copper-plate'], inferred: [] },
            { why: 'follows the cargo that survives an incoming blacklist', chest: silo, incoming: { source: { type: 'belt', id: 1 },
                filters: [{ name: "iron-plate", quality: "normal" }], filter_mode: 'blacklist' }, routes: true, supply: ['copper-plate'], inferred: [] },
            { why: 'follows the filters of the incoming inserter', chest: silo, incoming: { source: { type: 'belt', id: 1 }, filters: [{ name: "lithium", quality: "normal" }] }, routes: true,
                supply: ['lithium'], inferred: ['lithium'] },
            { why: 'keeps rocket-part ingredients in the input inventory at normal recipe quality', chest: silo, incoming: rocketPartFilters, routes: true,
                supply: ['lithium'], inferred: ['lithium'] },
            { why: 'offers rocket-part ingredients at a higher recipe quality', chest: containerChest(1, 'rocket-silo', { recipe_quality: 'rare' }), incoming: rocketPartFilters,
                routes: true, supply: ['lithium', 'processing-unit'], inferred: ['lithium'] },
            { why: 'includes slot filters and starting contents, restricted to the destination recipe', chest: stockedCar, routes: false,
                supply: ['copper-plate', 'lithium'], inferred: ['lithium'] },
            { why: 'handles a container feeding itself without recursing or inventing stock', chest: silo, incoming: { source: { type: 'chest', id: 1 } }, routes: true,
                supply: [], inferred: [] },
        ];
        for (const { chest, incoming, routes, supply, inferred } of cases) {
            const form = build();
            form.chests[0] = chest;
            Object.assign(form.inserters[0], incoming);
            const inserters = routes ? form.inserters : undefined;
            expect(sourceItemsOf(form.inserters[1].source, form.machines, form.belts, form.chests, recipeInfo, inserters)).toEqual(items(...supply));
            expect(inferInserterItems(form.inserters[1], form.machines, form.belts, form.chests, recipeInfo, inserters)).toEqual(items(...inferred));
        }
    });
});

it('explains empty automatic slots without labelling explicit filters as uninferred', () => {
    const slots = (filters?: string[]) => <FilterSlotSelector filters={filters && items(...filters)} itemNames={[]} onFilterChange={vi.fn()} onRemoveFilter={vi.fn()} />;
    const { rerender } = show(slots());
    expect(screen.getByText('No items inferred. Choose an item to set an explicit filter.')).toBeDefined();
    rerender(slots(['lithium']));
    expect(screen.queryByText(/No items inferred/)).toBeNull();
    // nor in any name or description a screen reader announces: the group and every slot, filled or empty
    expect(screen.getByRole('group', { name: 'Inserter filter slots' })).toBeDefined();
    expect(screen.queryByRole('group', { name: /No items inferred/ })).toBeNull();
    expect(screen.queryByRole('group', { description: /No items inferred/ })).toBeNull();
    expect(screen.queryAllByRole('button', { name: /No items inferred/ })).toEqual([]);
    expect(screen.queryAllByRole('button', { description: /No items inferred/ })).toEqual([]);
    expect(screen.getByRole('button', { name: 'Filter 1: lithium' })).toBeDefined();
    for (const slot of [2, 3, 4, 5]) expect(screen.getByRole('button', { name: `Add filter ${slot}` })).toBeDefined();
});

describe('a container filled by drills', () => {
    // the car build: a big mining drill drops iron ore into a car, two inserters take it to two furnaces
    const car = () => configToFormData({
        setpoint: { item: { name: "iron-plate", quality: "normal" }, items_per_second: 1, copies: 1 },
        machines: [{ id: 1, recipe: 'iron-plate', crafting_speed: 5, productivity: 0 }, { id: 2, recipe: 'iron-plate', crafting_speed: 5, productivity: 0 }],
        drills: { configs: [{ id: 1, type: 'big-mining-drill', mined_item_name: { name: "iron-ore", quality: "normal" }, speed_bonus: 0, productivity: 0, target: { type: 'chest', id: 1 } }] },
        belts: [],
        inserters: [
            { id: 1, source: { type: 'chest', id: 1 }, sink: { type: 'machine', id: 1 } },
            { id: 2, source: { type: 'chest', id: 1 }, sink: { type: 'machine', id: 2 } },
        ],
        chests: [{ id: 1, type: 'car' }, { id: 2, type: 'tank' }],
    } satisfies Config);
    const smelting: Record<string, RecipeInfo> = { 'iron-plate': { ingredients: items('iron-ore'), results: items('iron-plate') } };
    const smeltingInfo = (name: string) => smelting[name] ?? null;

    it("infers the drill's ore for the car's takers, as the engine counts it", () => {
        const form = car(), drills = form.drills!.configs;
        expect(drillItemsInto(1, drills)).toEqual(items('iron-ore'));
        expect(sourceItemsOf({ type: 'chest', id: 1 }, form.machines, form.belts, form.chests, smeltingInfo, form.inserters, drills)).toEqual(items('iron-ore'));
        for (const taker of form.inserters) {
            expect(inferInserterItems(taker, form.machines, form.belts, form.chests, smeltingInfo, form.inserters, undefined, drills)).toEqual(items('iron-ore'));
            expect(itemsAround(taker, form.machines, form.belts, form.chests, smeltingInfo, form.inserters, undefined, drills)).toContainEqual(itemRef('iron-ore'));
        }
        // without the drills, nothing is known of the car: what the form showed before
        expect(inferInserterItems(form.inserters[0], form.machines, form.belts, form.chests, smeltingInfo, form.inserters)).toEqual([]);
    });

    it("shows the ore on the car's option, with or without the incoming routes, and not on another container", () => {
        const form = car(), drills = form.drills!.configs;
        const labels = { item: upper, recipe: (id: string) => id };
        for (const context of [{ inserters: form.inserters, getRecipeInfo: smeltingInfo, drills }, { drills }]) {
            const options = entityOptionsOf(form.machines, form.belts, form.chests, labels, context);
            expect(findOption(options, 'chest', 1)).toMatchObject({ icon: 'car', sublabel: 'IRON-ORE', ingredientIcons: items('iron-ore') });
            expect(findOption(options, 'chest', 2)).toMatchObject({ sublabel: 'No items inferred', ingredientIcons: undefined });
        }
    });

    it('follows the drill: retargeted, without a resource, or into a machine, it puts nothing into the car', () => {
        const form = car(), drill = form.drills!.configs[0];
        const into = (changes: Partial<typeof drill>) => sourceItemsOf({ type: 'chest', id: 1 }, form.machines, form.belts, form.chests, smeltingInfo, form.inserters, [{ ...drill, ...changes }]);
        expect(into({ target: { type: 'chest', id: 2 } })).toEqual([]);
        expect(into({ mined_item_name: null })).toEqual([]);
        expect(into({ target: { type: 'machine', id: 1 } })).toEqual([]);
        expect(into({ mined_item_name: { name: "copper-ore", quality: "normal" } })).toEqual(items('copper-ore'));
    });

    it("draws the ore on the car's diagram node and on its takers", () => {
        const form = car();
        const { nodes } = buildFlowGraph(form.machines, form.inserters, form.belts, form.chests, form.drills!.configs, smeltingInfo);
        const icons = (type: string, id: number) => nodes.filter(node => flowNodeEntity(node).type === type && flowNodeEntity(node).id === id)
            .map(node => (node.data as { filterIcons?: ItemRef[] }).filterIcons);
        expect(icons('chest', 1)).toContainEqual(items('iron-ore'));
        expect(icons('inserter', 1)).toEqual([items('iron-ore')]);
    });
});

const data = JSON.parse(factorioData) as FactorioData;
const ALL_RESEARCH = JSON.parse(allResearchJson) as ImportInputs['research'];
const craftingMachines: CraftingMachineData = {
    machines: Object.values(data.crafting_machine),
    recipeCategories: Object.fromEntries(Object.entries(data.recipe).map(([name, recipe]) => [name, recipe.categories])),
};
const getRecipeInfo = (name: string): RecipeInfo | null => {
    const recipe = data.recipe[name as keyof typeof data.recipe];
    const list = (value: unknown) => (Array.isArray(value) ? value as { name: string }[] : []);
    return recipe ? { ingredients: list(recipe.ingredients).map(i => itemRef(i.name)), results: list(recipe.results).map(r => itemRef(r.name)) } : null;
};

type Entity = Record<string, unknown> & { name: string; position: { x: number; y: number } };

/** A blueprint string's zlib bytes through the platform's streams, as `shareLink.ts` compresses */
async function throughStream(bytes: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
    return new Uint8Array(await new Response(new Blob([bytes as BlobPart]).stream().pipeThrough(stream)).arrayBuffer());
}

/**
 * The rocket fuel sample's scaffold cut out of a factory: no infinity chest gives anything, and the nutrients chest and its
 * inserter are taken out, so only the jellynut seeds drop onto the nutrients row and its lanes are asked
 */
async function cutOut(): Promise<string> {
    const packed = Uint8Array.from(atob(scaffold.trim().slice(1)), c => c.charCodeAt(0));
    const json = JSON.parse(new TextDecoder().decode(await throughStream(packed, new DecompressionStream('deflate')))) as { blueprint: { entities: Entity[] } };
    const entities = json.blueprint.entities;
    const named = (e: Entity, item: string) => ((e.infinity_settings as { filters?: { name: string }[] } | undefined)?.filters ?? []).some(f => f.name === item);
    const chest = entities.find(e => e.name === 'infinity-chest' && named(e, 'nutrients'));
    const feeder = entities.find(e => chest !== undefined && e.name === 'stack-inserter' && e.position.x === chest.position.x && e.position.y === chest.position.y - 1);
    if (chest === undefined || feeder === undefined) throw new Error('no nutrients chest and inserter in the scaffold');
    json.blueprint.entities = entities
        .filter(e => e !== chest && e !== feeder)
        .map(e => (e.infinity_settings ? { ...e, infinity_settings: { ...(e.infinity_settings as object), filters: [] } } : e));
    const bytes = await throughStream(new TextEncoder().encode(JSON.stringify(json)), new CompressionStream('deflate'));
    return '0' + btoa(Array.from(bytes, b => String.fromCharCode(b)).join(''));
}

/**
 * Belt 1 answered bioflux and jellynut, as the sample's belt 1; the nutrients row's lanes answered nutrients and jellynut seeds,
 * since a fuel lane is never settled by its first candidate; every other question with its first candidate
 */
async function settled(): Promise<ImportBuild> {
    const text = await cutOut();
    const answers: Record<string, ItemRef | string | null> = { 'lane-item:13:1': { name: "nutrients", quality: "normal" }, 'lane-item:13:2': { name: "jellynut-seed", quality: "normal" } };
    for (let round = 0; round < 20; round++) {
        const outcome = importBlueprint(text, { research: ALL_RESEARCH, answers }, data);
        if (outcome.kind !== 'build') throw new Error('no build');
        if (outcome.questions.length === 0) return outcome;
        for (const q of outcome.questions) {
            if (q.key in answers) continue;
            answers[q.key] = q.kind === 'lane-item' && q.subject.label === 'Belt 1' ? itemRef(q.subject.lane === 1 ? 'bioflux' : 'jellynut')
                : q.kind === 'lane-export' ? '10' : q.kind === 'lane-sharing' ? 'per_copy' : q.candidates[0];
        }
    }
    throw new Error('the questions did not settle');
}

describe('the inserters that take a pasted belt\'s nutrients into biochambers', () => {
    it('move nutrients, each of the three, once the nutrients lane beside the dropped seeds is answered nutrients', async () => {
        const build = await settled();
        const config = ConfigSchema.parse({
            setpoint: { item: { name: "rocket-fuel", quality: "normal" }, items_per_second: 60, copies: 1 },
            machines: build.machines, drills: { configs: build.drills }, inserters: build.inserters, belts: build.belts, chests: build.chests,
        });
        const form = configToFormData(config);
        const belt1 = build.layout.lines.find(l => l.place === 1)!.belt;
        const takers = form.inserters.filter(i => i.source.type === 'belt' && i.source.id !== belt1 && i.sink.type === 'machine');
        expect(takers).toHaveLength(3);
        const moved = takers.map(i => inferInserterItems(i, form.machines, form.belts, form.chests, getRecipeInfo, form.inserters, craftingMachines, form.drills?.configs ?? []));
        expect(moved).toEqual([items('nutrients'), items('nutrients'), items('nutrients')]);
    });
});
