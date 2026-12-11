import { describe, expect, it } from 'vitest';
import { ConfigSchema, importBlueprint, type FactorioData, type ImportBuild, type ImportInputs } from 'clock-generator/browser';
import factorioData from '../../../clock-generator/resources/data-filtered.json?raw';
import scaffold from '../../../clock-generator/resources/config-samples/gleba/rocket-fuel/rocket-fuel-60.scaffold?raw';
import allResearchJson from '../../../clock-generator/src/import/fixtures/parts/all-research.json?raw';
import type { CraftingMachineData, RecipeInfo } from '../worker/types';
import { configToFormData } from './configForm/configMapping';
import { inferInserterItems } from './inferInserterItems';

const data = JSON.parse(factorioData) as FactorioData;
const ALL_RESEARCH = JSON.parse(allResearchJson) as ImportInputs['research'];
const craftingMachines: CraftingMachineData = {
    machines: Object.values(data.crafting_machine),
    recipeCategories: Object.fromEntries(Object.entries(data.recipe).map(([name, recipe]) => [name, recipe.categories])),
};
const getRecipeInfo = (name: string): RecipeInfo | null => {
    const recipe = data.recipe[name as keyof typeof data.recipe];
    const list = (value: unknown) => (Array.isArray(value) ? value as { name: string }[] : []);
    return recipe ? { ingredients: list(recipe.ingredients).map(i => i.name), results: list(recipe.results).map(r => r.name) } : null;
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
    const answers: Record<string, string> = { 'lane-item:13:1': 'nutrients', 'lane-item:13:2': 'jellynut-seed' };
    for (let round = 0; round < 20; round++) {
        const outcome = importBlueprint(text, { research: ALL_RESEARCH, answers }, data);
        if (outcome.kind !== 'build') throw new Error('no build');
        if (outcome.questions.length === 0) return outcome;
        for (const q of outcome.questions) {
            if (q.key in answers) continue;
            answers[q.key] = q.kind === 'lane-item' && q.subject.label === 'Belt 1' ? (q.subject.lane === 1 ? 'bioflux' : 'jellynut')
                : q.kind === 'lane-export' ? '10' : q.kind === 'lane-sharing' ? 'per_copy' : q.candidates[0];
        }
    }
    throw new Error('the questions did not settle');
}

describe('the inserters that take a pasted belt\'s nutrients into biochambers', () => {
    it('move nutrients, each of the three, once the nutrients lane beside the dropped seeds is answered nutrients', async () => {
        const build = await settled();
        const config = ConfigSchema.parse({
            setpoint: { item: 'rocket-fuel', items_per_second: 60, copies: 1 },
            machines: build.machines, drills: { configs: build.drills }, inserters: build.inserters, belts: build.belts, chests: build.chests,
        });
        const form = configToFormData(config);
        const belt1 = build.layout.lines.find(l => l.place === 1)!.belt;
        const takers = form.inserters.filter(i => i.source.type === 'belt' && i.source.id !== belt1 && i.sink.type === 'machine');
        expect(takers).toHaveLength(3);
        const moved = takers.map(i => inferInserterItems(i, form.machines, form.belts, form.chests, getRecipeInfo, form.inserters, craftingMachines, form.drills?.configs ?? []));
        expect(moved).toEqual([['nutrients'], ['nutrients'], ['nutrients']]);
    });
});
