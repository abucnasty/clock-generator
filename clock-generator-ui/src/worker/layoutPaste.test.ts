import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as engine from 'clock-generator/browser';
import type { ImportInputs, ImportProblem, LayoutBuild, LayoutBuildRead, SuggestedTarget } from 'clock-generator/browser';
import { itemRef, Option } from 'clock-generator/light';
import allResearch from 'clock-generator/test-data/import/parts/all-research.json';
import { cableLayout } from '@/test/layoutBuild';
import { startWorker } from '@/test/simulationWorker';
import { circuitsRemovedText } from '@/utils/blueprintPaste';
import { suggestedPasteSetpoint, targetRowCaption, targetToFill } from '@/utils/pasteTarget';
import { answerLayoutQuery } from './layoutQueries';
import type { EngineAnswers, EngineQuery, PastedBlueprint, WorkerRequest, WorkerResponse } from './types';
import type { WorkerClockGenerator } from './workerViews';

declare const process: {
    getBuiltinModule(name: 'node:fs'): {
        readdirSync(dir: string, options: { recursive: true; encoding: 'utf8' }): string[];
        readFileSync(file: string, encoding: 'utf8'): string;
    };
    getBuiltinModule(name: 'node:path'): {
        dirname(file: string): string;
        join(...parts: string[]): string;
    };
    getBuiltinModule(name: 'node:url'): {
        fileURLToPath(url: string): string;
    };
};

const { readdirSync, readFileSync } = process.getBuiltinModule('node:fs');
const { dirname, join } = process.getBuiltinModule('node:path');
const { fileURLToPath } = process.getBuiltinModule('node:url');

const SAMPLES_DIR = join(dirname(fileURLToPath(import.meta.resolve('clock-generator/resources/data-filtered.json'))), 'config-samples');
const SAMPLE_BLUEPRINTS = readdirSync(SAMPLES_DIR, { recursive: true, encoding: 'utf8' })
    .filter(file => /\.(scaffold|blueprint)$/.test(file))
    .sort()
    .map(file => ({ file, text: readFileSync(join(SAMPLES_DIR, file), 'utf8').trim() }));

const { profile, template, bonuses } = allResearch as ImportInputs['research'];
const RESEARCH: ImportInputs['research'] = { profile, template, bonuses };
const cable = cableLayout(engine);

const BP_VERSION = 562949954076673;
const encode = (blueprint: object) => engine.encodeBlueprintFileBrowser(blueprint as Parameters<typeof engine.encodeBlueprintFileBrowser>[0]);
const at = (entity_number: number, name: string, x: number, y: number, fields: object = {}) => ({
    entity_number, name, position: { x, y }, ...fields,
});

let worker: (request: WorkerRequest) => Promise<WorkerResponse>;
beforeAll(async () => { worker = await startWorker([]); });
afterAll(() => { vi.unstubAllGlobals(); });

/** Asks the real worker, both ways as the browser copies a message */
async function ask<K extends EngineQuery['kind']>(query: Extract<EngineQuery, { kind: K }>): Promise<EngineAnswers[K]> {
    const response = structuredClone(await worker({ type: 'query', requestId: 1, query: structuredClone(query) }));
    if (response.type !== 'answer') throw new Error(JSON.stringify(response));
    return response.answer as EngineAnswers[K];
}

/** Today's import-window flow (`ConfigImportExport.settle` + `layout-of-paste` + `layout-read`), for one pasted text */
async function todayWindowPaste(text: string): Promise<
    | { kind: 'problem'; problem: ImportProblem }
    | {
        kind: 'pasted';
        setpoint: { item: ReturnType<typeof itemRef> | null; items_per_second: number; copies: number };
        settled: PastedBlueprint;
        settled_numbered: PastedBlueprint;
        build: LayoutBuild;
        read: LayoutBuildRead;
    }
> {
    const base_inputs: ImportInputs = { research: RESEARCH, answers: {}, setpoint: { copies: 1 } };
    const first = await ask({ kind: 'pasted-blueprint', text, inputs: base_inputs });
    if (first.kind === 'problem') return first;

    let setpoint: { item: ReturnType<typeof itemRef> | null; items_per_second: number; copies: number } = { item: null, items_per_second: 1, copies: 1 };
    let settled = first;
    let final_inputs = base_inputs;
    if ((first.products?.length ?? 0) <= 1) {
        const suggestion = Option.toNullable(first.suggested_target);
        if (suggestion !== null) {
            const filled = targetToFill(suggestion);
            setpoint = { item: filled.item, items_per_second: filled.items_per_second, copies: 1 };
            final_inputs = { research: RESEARCH, answers: {}, setpoint: { item: filled.item, copies: 1 } };
            const second = await ask({ kind: 'pasted-blueprint', text, inputs: final_inputs });
            if (second.kind === 'problem') return second;
            settled = second;
        }
    }

    const build = await ask({ kind: 'layout-of-paste', text, inputs: final_inputs, choices: { items_per_second: setpoint.items_per_second } });
    if ('kind' in build) return build;
    const read = await ask({ kind: 'layout-read', build });
    if (read.kind !== 'read') throw new Error(JSON.stringify(read));
    const settled_numbered = await ask({ kind: 'pasted-blueprint', text, inputs: { ...final_inputs, numbers: read.numbers } });
    if (settled_numbered.kind !== 'build') throw new Error(JSON.stringify(settled_numbered));
    return { kind: 'pasted', setpoint, settled, settled_numbered, build, read };
}

describe('layout-paste query', () => {
    it('matches today’s import window across every sample blueprint', async () => {
        expect(SAMPLE_BLUEPRINTS.length).toBeGreaterThan(0);
        for (const { file, text } of SAMPLE_BLUEPRINTS) {
            const [direct, today] = [
                await ask({ kind: 'layout-paste', text, research: RESEARCH }),
                await todayWindowPaste(text),
            ];
            expect(direct.kind, file).toBe(today.kind);
            if (direct.kind !== 'pasted' || today.kind !== 'pasted') continue;

            // Setpoint and LayoutBuild match today's window flow
            expect(direct.build.setpoint, `${file}: setpoint`).toEqual(today.setpoint);
            expect(direct.build, `${file}: LayoutBuild`).toEqual(today.build);
            // Read, rows, questions, and suggestion match today's Layout view read and window (with Layout row numbers)
            expect(direct.read.status, `${file}: read status`).toBe(today.read.status);
            expect(direct.read.questions, `${file}: questions vs layout-read`).toEqual(today.read.questions);
            expect(direct.read.questions, `${file}: questions vs window`).toEqual(today.settled_numbered.questions);
            for (const list of ['machines', 'drills', 'inserters', 'belts', 'chests'] as const) {
                expect(direct.read.build[list], `${file}: ${list} vs layout-read`).toEqual(today.read.build[list]);
                expect(direct.read.build[list], `${file}: ${list} vs window`).toEqual(today.settled_numbered[list]);
            }
            expect(direct.suggestion, `${file}: suggestion vs window`).toEqual(Option.toNullable(today.settled_numbered.suggested_target));
            // Also confirm the unnumbered window had the exact same question keys and row counts
            expect(direct.read.questions.map(q => q.key), `${file}: question keys vs unnumbered window`).toEqual(today.settled.questions.map(q => q.key));
            for (const list of ['machines', 'drills', 'inserters', 'belts', 'chests'] as const) {
                expect(direct.read.build[list].length, `${file}: ${list} count vs unnumbered window`).toBe(today.settled[list].length);
            }
            if (direct.suggestion?.belt_limit !== undefined) {
                expect(direct.read.build.belts.some(belt => belt.id === direct.suggestion!.belt_limit!.belt_id), `${file}: belt_limit id exists in Layout belts`).toBe(true);
            }
        }
    }, 60_000);

    it('returns a partial read with no setpoint item for a blueprint with two end products', async () => {
        const two_products = encode({
            blueprint: {
                item: 'blueprint',
                version: BP_VERSION,
                entities: [
                    at(1, 'infinity-chest', 0.5, 0.5, { infinity_settings: { filters: [{ index: 1, name: 'iron-plate', quality: 'normal', count: 100, mode: 'at-least' }] } }),
                    at(2, 'bulk-inserter', 1.5, 0.5, { direction: 12 }),
                    at(3, 'assembling-machine-3', 3.5, 0.5, { recipe: 'iron-gear-wheel' }),
                    at(4, 'bulk-inserter', 5.5, 0.5, { direction: 12 }),
                    at(5, 'infinity-chest', 6.5, 0.5),

                    at(11, 'infinity-chest', 0.5, 8.5, { infinity_settings: { filters: [{ index: 1, name: 'copper-plate', quality: 'normal', count: 100, mode: 'at-least' }] } }),
                    at(12, 'bulk-inserter', 1.5, 8.5, { direction: 12 }),
                    at(13, 'assembling-machine-3', 3.5, 8.5, { recipe: 'copper-cable' }),
                    at(14, 'bulk-inserter', 5.5, 8.5, { direction: 12 }),
                    at(15, 'infinity-chest', 6.5, 8.5),
                ],
            },
        });
        const answer = await ask({ kind: 'layout-paste', text: two_products, research: RESEARCH });
        expect(answer.kind).toBe('pasted');
        if (answer.kind !== 'pasted') return;
        expect(answer.build.setpoint).toEqual({ item: null, items_per_second: 1, copies: 1 });
        expect(answer.build.section).toBeUndefined();
        expect(answer.suggestion).toBeNull();
        expect(answer.read.status).toBe('partial');
        if (answer.read.status === 'partial') {
            expect(answer.read.missing).toContainEqual({ kind: 'setpoint-item' });
        }
        expect(answer.read.build.products?.map(product => product.item)).toEqual([
            itemRef('copper-cable'),
            itemRef('iron-gear-wheel'),
        ]);
    });

    it('returns a partial read with no setpoint item for a blueprint with known entities and no machine', async () => {
        const chest_only = encode({
            blueprint: {
                item: 'blueprint',
                version: BP_VERSION,
                entities: [at(1, 'steel-chest', 0.5, 0.5)],
            },
        });
        const answer = await ask({ kind: 'layout-paste', text: chest_only, research: RESEARCH });
        expect(answer.kind).toBe('pasted');
        if (answer.kind !== 'pasted') return;
        expect(answer.build.setpoint).toEqual({ item: null, items_per_second: 1, copies: 1 });
        expect(answer.suggestion).toBeNull();
        expect(answer.read.status).toBe('partial');
        if (answer.read.status === 'partial') {
            expect(answer.read.missing).toContainEqual({ kind: 'setpoint-item' });
        }
    });

    it('returns each ImportProblem as itself', async () => {
        const silo_mismatch = encode({
            blueprint: {
                item: 'blueprint',
                version: BP_VERSION,
                entities: [
                    at(1, 'infinity-chest', 0.5, -1.5, { infinity_settings: { filters: [{ index: 1, name: 'iron-plate', quality: 'normal', count: 100, mode: 'at-least' }] } }),
                    at(2, 'stack-inserter', 0.5, -0.5, { quality: 'legendary', direction: 0 }),
                    at(8, 'steel-chest', -0.5, 0.5),
                    at(3, 'turbo-transport-belt', 0.5, 0.5, { direction: 4 }),
                    at(4, 'turbo-transport-belt', 1.5, 0.5, { direction: 4 }),
                    at(5, 'turbo-transport-belt', 2.5, 0.5, { direction: 4 }),
                    at(6, 'stack-inserter', 1.5, 1.5, {
                        quality: 'legendary',
                        direction: 0,
                        use_filters: true,
                        filter_mode: 'whitelist',
                        filters: [{ index: 1, name: 'iron-plate', quality: 'rare', comparator: '=' }],
                    }),
                    at(7, 'rocket-silo', 1.5, 6.5, { recipe: 'rocket-part', recipe_quality: 'rare' }),
                ],
            },
        });
        const cases: [ImportProblem, string][] = [
            ['not-a-blueprint', 'no blueprint'],
            ['book', encode({ blueprint_book: { blueprints: [], item: 'blueprint-book', active_index: 0, version: BP_VERSION } })],
            ['planner', encode({ upgrade_planner: { item: 'upgrade-planner', version: BP_VERSION } })],
            ['no-entities', encode({ blueprint: { item: 'blueprint', version: BP_VERSION, entities: [] } })],
            ['no-entities', encode({ blueprint: { item: 'blueprint', version: BP_VERSION, entities: [at(1, 'constant-combinator', 0.5, 0.5)] } })],
            ['game-version', encode({ blueprint: { item: 'blueprint', version: 281479278886912, entities: [at(1, 'assembling-machine-3', 0.5, 0.5)] } })],
            ['labs', encode({ blueprint: { item: 'blueprint', version: BP_VERSION, entities: [at(1, 'lab', 0.5, 0.5)] } })],
            ['silo-belt-filter-quality-mismatch', silo_mismatch],
        ];
        for (const [problem, text] of cases) {
            expect(await ask({ kind: 'layout-paste', text, research: RESEARCH }), problem).toMatchObject({ kind: 'problem', problem });
        }
    });

    it('imports the blueprint only once for a paste', () => {
        const importBlueprint = vi.fn(engine.importBlueprint);
        const layoutBuildOfPaste = vi.fn(engine.layoutBuildOfPaste);
        const readLayoutBuild = vi.fn(engine.readLayoutBuild);
        const spy_engine = { ...engine, importBlueprint, layoutBuildOfPaste, readLayoutBuild } as unknown as WorkerClockGenerator;

        const answer = answerLayoutQuery({ kind: 'layout-paste', text: cable.text, research: RESEARCH }, spy_engine, cable.factorio_data);
        expect(answer).toMatchObject({ kind: 'pasted' });
        expect(importBlueprint).toHaveBeenCalledTimes(1);
        expect(importBlueprint.mock.calls[0][1].setpoint).toEqual({ copies: 1 });
        expect(layoutBuildOfPaste).toHaveBeenCalledTimes(1);
        expect(readLayoutBuild).toHaveBeenCalledTimes(1);
    });

    it('carries circuit:removed once from the pasted blueprint and omits it when no circuits exist', async () => {
        const base_entities = [
            at(1, 'assembling-machine-2', 1.5, 1.5, { recipe: 'iron-gear-wheel' }),
            at(11, 'infinity-chest', 1.5, -1.5, { infinity_settings: { filters: [{ index: 1, name: 'iron-plate', count: 50, mode: 'at-least' }] } }),
            at(12, 'fast-inserter', 1.5, -0.5, { direction: 0 }),
            at(13, 'fast-inserter', 1.5, 3.5, { direction: 0 }),
            at(14, 'steel-chest', 1.5, 4.5),
        ];
        const plain = encode({ blueprint: { item: 'blueprint', version: BP_VERSION, entities: base_entities } });
        const wired = encode({
            blueprint: {
                item: 'blueprint',
                version: BP_VERSION,
                entities: [...base_entities, at(20, 'constant-combinator', 5.5, 1.5)],
                wires: [[12, 1, 20, 1]],
            },
        });

        const plain_answer = await ask({ kind: 'layout-paste', text: plain, research: RESEARCH });
        expect(plain_answer.kind).toBe('pasted');
        if (plain_answer.kind === 'pasted') {
            expect(circuitsRemovedText(plain_answer.read.build)).toBeNull();
            expect(plain_answer.suggestion).not.toBeNull();
            const caption = targetRowCaption(plain_answer.suggestion!.source, plain_answer.suggestion!.belt_limit, plain_answer.suggestion!.build_limit);
            expect(caption).toBe('Estimated maximum output of the machines, rounded down. You can lower the rate in Setpoint.');
        }

        const wired_answer = await ask({ kind: 'layout-paste', text: wired, research: RESEARCH });
        expect(wired_answer.kind).toBe('pasted');
        if (wired_answer.kind === 'pasted') {
            expect(wired_answer.read.build.notes.filter(note => note.code === 'circuit:removed')).toHaveLength(1);
            expect(circuitsRemovedText(wired_answer.read.build)).toBe(
                'Circuit wires and combinators were removed. The clock generator builds its own clock circuit.',
            );
        }
    });
});

describe('suggestedPasteSetpoint', () => {
    const sample_suggestion: SuggestedTarget = {
        target: { item: itemRef('copper-cable'), items_per_second: 12.75, copies: 1 },
        source: 'inferred',
    };

    it('fills the rounded suggestion for a single product', () => {
        expect(suggestedPasteSetpoint({ suggested_target: sample_suggestion, products: [{ item: itemRef('copper-cable'), units: [1] }] })).toEqual({
            setpoint: { item: itemRef('copper-cable'), items_per_second: 12, copies: 1 },
            suggestion: sample_suggestion,
        });
    });

    it('returns no setpoint item and no suggestion when several end products exist', () => {
        expect(suggestedPasteSetpoint({
            suggested_target: sample_suggestion,
            products: [{ item: itemRef('copper-cable'), units: [1] }, { item: itemRef('iron-gear-wheel'), units: [2] }],
        })).toEqual({
            setpoint: { item: null, items_per_second: 1, copies: 1 },
            suggestion: null,
        });
    });

    it('returns no setpoint item when the import suggests none', () => {
        expect(suggestedPasteSetpoint({ suggested_target: null, products: undefined }, 3)).toEqual({
            setpoint: { item: null, items_per_second: 1, copies: 3 },
            suggestion: null,
        });
    });
});
