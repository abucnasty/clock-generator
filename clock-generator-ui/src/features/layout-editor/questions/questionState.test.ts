import { describe, expect, it, vi } from 'vitest';
import { itemRef } from 'clock-generator/light';
import type { ImportNote } from 'clock-generator/browser';
import type { Editor } from '../editorPart';
import type { EditorEntity } from '../model/entities';
import type { BeltConflict, BuildFacts, BuildQuestion } from '../model/facts';
import { beltConflictHeading, conflictValueText, unusedFieldLabel } from './formatConflict';
import { questionsLayerOf } from './questionsLayer';
import {
    allQuestionsOf, collectIssues, groundPickupNotesOf,
} from './questionState';

const itemLabel = (item: { name: string; quality?: string } | string) =>
    typeof item === 'string' ? item : item.quality && item.quality !== 'normal' ? `${item.quality} ${item.name}` : item.name;

function makeEntity(overrides: Partial<EditorEntity> & { entity_number: number; kind: EditorEntity['kind'] }): EditorEntity {
    const id = overrides.id ?? overrides.entity_number;
    return {
        key: `entity:${overrides.entity_number}`,
        label: overrides.label ?? `${overrides.kind[0].toUpperCase()}${overrides.kind.slice(1)} ${id}`,
        id,
        prototype: overrides.prototype ?? (overrides.kind === 'belt' ? 'turbo-transport-belt' : overrides.kind === 'inserter' ? 'bulk-inserter' : 'assembling-machine-3'),
        placed: { entity_number: overrides.entity_number, name: overrides.prototype ?? 'assembling-machine-3', position: { x: 0.5, y: 0.5 } },
        row: null,
        stated: {},
        ...overrides,
    } as EditorEntity;
}

function makeFacts(overrides: Partial<BuildFacts> = {}): BuildFacts {
    return {
        questions: [],
        notes: [],
        ignored: [],
        note_context: null,
        shared_lanes: [],
        single_item_lanes: [],
        research_bonuses: null,
        read_state: 'current',
        read_error: null,
        blockers: { missing_circuit_recipes: [], requester_blockers: [], silo_blockers: [], unsourced_chests: [], paste_causes: [], stated_contradictions: [] },
        circuit_recipes: new Map(),
        circuit_filters: new Map(),
        circuit_requests: new Set(),
        ground_inserters: new Map(),
        unsupplied_chests: new Set(),
        loader_fed_chests: new Set(),
        whole_rows: null,
        whole_row_index: null,
        held_back_rows: null,
        held_back_belts: new Map(),
        stated_map: new Map(),
        belt_line_of: new Map(),
        inserter_hands: new Map(),
        read_entity_type_of: new Map(),
        unused: [],
        groups: [],
        sections: [],
        products: [],
        chosen: null,
        has_section: false,
        reaches: new Map(),
        reached_by: new Map(),
        speedPartsOf: () => null,
        beltOf: () => null,
        unpaired_output_entrances: new Set(), drop_lanes: [],
        ...overrides,
    };
}

describe('questionState ordering, pending transitions, and read errors', () => {
    const output_q: BuildQuestion = {
        kind: 'output-end', key: 'output-end:10', subject: { label: 'Belt 2', entity_number: 10 },
        candidates: ['drain', 'shut'], default_answer: 'drain', blocks: false,
    };
    const drill_q: BuildQuestion = {
        kind: 'drill-ore', key: 'drill-ore:20', subject: { label: 'Drill 1', entity_number: 20 },
        candidates: [itemRef('iron-ore')], blocks: true,
    };
    const belt_q: BuildQuestion = {
        kind: 'lane-item', key: 'lane-item:30:1', subject: { label: 'Belt 1', entity_number: 30, lane: 1 },
        candidates: [itemRef('iron-plate')], blocks: true,
    };

    it('orders blocking questions before non-blocking defaults and outside-section circuit recipes so Show more never hides a blocker', () => {
        const entities = [
            makeEntity({ entity_number: 10, kind: 'belt' }),
            makeEntity({ entity_number: 20, kind: 'drill' }),
            makeEntity({ entity_number: 30, kind: 'belt' }),
            makeEntity({ entity_number: 40, kind: 'machine' }),
            makeEntity({ entity_number: 50, kind: 'machine' }),
        ];
        const by_number = new Map(entities.map(entity => [entity.entity_number, entity]));
        const facts = makeFacts({
            questions: [output_q, drill_q, belt_q],
            blockers: { missing_circuit_recipes: [40], requester_blockers: [], silo_blockers: [], unsourced_chests: [], paste_causes: [], stated_contradictions: [] },
            outside_circuit_recipes: [50],
            circuit_recipes: new Map([[40, ['iron-gear-wheel']], [50, ['copper-cable']]]),
            circuit_blueprint_recipes: new Map([[40, { name: 'iron-gear-wheel', quality: 'normal' }], [50, { name: 'copper-cable', quality: 'normal' }]]),
        });
        const ordered = allQuestionsOf(facts, n => by_number.get(n) ?? null);
        expect(ordered.map(q => q.key)).toEqual(['drill-ore:20', 'lane-item:30:1', 'circuit-recipe:40', 'output-end:10', 'circuit-recipe:50']);
        expect(ordered.map(q => q.blocks)).toEqual([true, true, true, false, false]);
        expect(ordered[2]).toMatchObject({ kind: 'circuit-recipe', blueprint_recipe: { name: 'iron-gear-wheel', quality: 'normal' } });
        expect(ordered[4]).toMatchObject({ kind: 'circuit-recipe', blocks: false, blueprint_recipe: { name: 'copper-cable', quality: 'normal' } });
    });

    it('clears questions when a finished read failed, was refused, or had a problem', () => {
        for (const read_state of ['failed', 'refused', 'problem'] as const) {
            expect(allQuestionsOf(makeFacts({ questions: [drill_q], read_state, read_error: 'Read failed.' }), () => null)).toEqual([]);
        }
    });
});

describe('collectIssues, ground pickups, unused statements, and future stated blockers', () => {
    it('collects read errors, blockers, stated blockers, ground pickup notes, unused statements, and missing-entity fallbacks', () => {
        const inserter = makeEntity({ entity_number: 5, kind: 'inserter', id: 2, label: 'Inserter 2' });
        const belt = makeEntity({ entity_number: 10, kind: 'belt', id: 1, label: 'Belt 1' });
        const by_number = new Map([[5, inserter], [10, belt]]);
        const notes: ImportNote[] = [
            { code: 'inserter-left-out:ground-pickup', entity_number: 5, please_check: false },
            { code: 'inserter:spoiled-first', entity_number: 5, please_check: false },
            // entity 999 was removed in the latest edit
            { code: 'machine:no-recipe', entity_number: 999, please_check: false },
        ];
        const facts = makeFacts({
            notes,
            read_state: 'current',
            blockers: {
                missing_circuit_recipes: [],
                requester_blockers: [{ entity_number: 77, reason: 'circuit' }], // entity 77 no longer in entities
                silo_blockers: [],
                unsourced_chests: [],
                paste_causes: [],
                stated_contradictions: [{
                    entity_number: 10, lane: 1, field: 'stack_size', value: 4,
                    reason: 'Belt 1, lane 1 is stated with stacks of 4, but only fast-inserter feeds it, which lays single items.',
                }],
            },
            unused: [{ entity_number: 10, field: 'secondary_setpoint', lane: 1 }],
        });
        const issues = collectIssues({
            entities: [inserter, belt],
            entityOf: n => by_number.get(n) ?? null,
            facts,
            validation_issues: [],
            setpoint: { copies: 1 },
            itemLabel,
        });
        expect(issues.problems.map(p => p.text)).toEqual([
            'Choose a recipe for Machine 999.',
            expect.stringContaining('Requester chest 77'),
            'Belt 1, lane 1 is stated with stacks of 4, but only fast-inserter feeds it, which lays single items.',
        ]);
        // Machine 999 and Requester chest 77 are gone, so they have no entity link target or mentions
        expect(issues.problems[0].entity_number).toBeNull();
        expect(issues.problems[0].mentions).toEqual([]);
        expect(issues.problems[1].entity_number).toBeNull();
        expect(issues.problems[1].mentions).toEqual([]);
        // Stated blocker for Belt 1 keeps its entity link
        expect(issues.problems[2].entity_number).toBe(10);
        // A refused read surfaces only the read error (matching Header's count)
        const refused = collectIssues({
            entities: [inserter, belt],
            entityOf: n => by_number.get(n) ?? null,
            facts: { ...facts, read_state: 'refused', read_error: 'The build could not be checked.' },
            validation_issues: [],
            setpoint: { copies: 1 },
            itemLabel,
        });
        expect(refused.problems.map(p => p.text)).toEqual(['The build could not be checked.']);
        // Ground pickup is non-blocking and present in ground_notes
        expect(issues.ground_notes).toHaveLength(1);
        expect(issues.ground_notes[0]).toMatchObject({ entity_number: 5, end: 'pickup' });
        // Unused statement is surfaced cleanly
        expect(issues.unused_notes).toHaveLength(1);
        expect(issues.unused_notes[0].text).toContain('Belt 1, lane 1: stated secondary setpoint is not used');
        // Non-blocking note is in notes_and_warnings
        expect(issues.notes_and_warnings.map(n => n.text)).toContain('Inserter 2: it takes spoiled items first. The clock does not model spoiling.');
    });

    it('surfaces ignored unknown mod entities, unread:* notes with context, and field_target setpoint navigation', () => {
        const belt = makeEntity({ entity_number: 10, kind: 'belt', id: 1, label: 'Belt 1' });
        const machine = makeEntity({ entity_number: 20, kind: 'machine', id: 1, label: 'Machine 1' });
        const inserter = makeEntity({ entity_number: 30, kind: 'inserter', id: 1, label: 'Inserter 1' });
        const by_number = new Map([[10, belt], [20, machine], [30, inserter]]);
        const facts = makeFacts({
            ignored: [{ name: 'a-mod-machine', count: 1 }, { name: 'a-mod-inserter', count: 2 }],
            note_context: {
                copy_offset: { x: 10, y: 0 },
                belts: [{
                    id: 1,
                    flow_direction: 4,
                    lanes: [
                        { ingredient: itemRef('iron-plate'), stack_size: 4, lane_end: { kind: 'dead_end' }, sharing: 'per_copy' },
                        { ingredient: itemRef('iron-plate'), stack_size: 4, lane_end: { kind: 'unknown' }, sharing: 'shared' },
                    ],
                }],
                inserters: [{ id: 1, source: { type: 'belt', id: 1 }, sink: { type: 'machine', id: 1 } }],
                chests: [],
                layout: { lines: [{ first: 10, belt: 1, lane_lines: [1, 2] }] as unknown as NonNullable<BuildFacts['note_context']>['layout']['lines'] },
                entities: [
                    { entity_number: 10, row: { list: 'belts', id: 1 } },
                    { entity_number: 20, row: { list: 'machines', id: 1 } },
                    { entity_number: 30, row: { list: 'inserters', id: 1 } },
                ],
            },
            notes: [
                { code: 'world:unknown-name', entity_number: 60, please_check: false },
                { code: 'unread:copy-offset', entity_number: 0, please_check: true },
                { code: 'unread:flow-direction', entity_number: 10, please_check: true },
                { code: 'unread:lane-end', entity_number: 10, lane: 1, please_check: true },
                { code: 'unread:lane-end', entity_number: 10, lane: 1, please_check: true }, // duplicate deduped
                { code: 'unread:sharing', entity_number: 10, lane: 1, please_check: true },
                { code: 'unread:inserter-ends', entity_number: 30, please_check: true },
            ],
        });
        const issues = collectIssues({
            entities: [belt, machine, inserter],
            entityOf: n => by_number.get(n) ?? null,
            facts,
            validation_issues: [{
                id: 'field:setpoint.items_per_second',
                source: 'field',
                text: 'Items per Second must be more than 0.',
                severity: 'error',
                blocks_generation: true,
                target: { kind: 'validation-issue', id: 'field:setpoint.items_per_second' },
                field_target: { kind: 'target-rate' },
            }],
            setpoint: { copies: 2 },
            itemLabel,
        });

        expect(issues.problems).toHaveLength(1);
        expect(issues.problems[0].target).toEqual({ kind: 'target-rate' });

        const note_texts = issues.notes_and_warnings.map(n => n.text);
        expect(note_texts).toEqual([
            'Not read: 1 × a-mod-machine, 2 × a-mod-inserter.',
            'The next copy stands 10 tiles east. Check Next copy stands in Configure.',
            'Belt 1: items flow east. Check Flow direction in the Layout view.',
            'Belt 1: lane 1 has a dead end. Check Lane end in the Layout view.',
            'Belt 1: each copy has its own lane 1. Check Sharing in the Layout view.',
            'Inserter 1: takes from Belt 1 and drops into Machine 1. Check Source and Destination in the Layout view.',
        ]);
        // unread:inserter-ends carries mentions for Inserter 1, Belt 1, and Machine 1
        expect(issues.notes_and_warnings[5].mentions.map(m => m.name)).toEqual(expect.arrayContaining(['Inserter 1', 'Belt 1', 'Machine 1']));
        // All notes share the same mention array instance without copying per note
        expect(issues.notes_and_warnings[2].mentions).toBe(issues.notes_and_warnings[5].mentions);
    });

    it('paints a distinct blue dashed ground-pickup mark and circular i badge in questionsLayerOf', () => {
        const inserter = makeEntity({ entity_number: 5, kind: 'inserter', id: 2, label: 'Inserter 2' });
        const facts = makeFacts({ notes: [{ code: 'inserter-left-out:ground-pickup', entity_number: 5, please_check: false }] });
        expect(groundPickupNotesOf(facts.notes, n => n === 5 ? inserter : null)).toHaveLength(1);
        const rect = { min_x: 0, min_y: 0, max_x: 1, max_y: 1 };
        const editor = {
            facts,
            entities: [inserter],
            entityOf: (n: number) => n === 5 ? inserter : null,
            scene: { by_key: new Map([[inserter.key, { key: inserter.key, rect }]]) },
        } as unknown as Editor;
        const layer = questionsLayerOf(editor);
        expect(layer).not.toBeNull();
        const setLineDash = vi.fn(), fillText = vi.fn(), stroke = vi.fn(), fill = vi.fn();
        const ctx = {
            setLineDash, fillText, stroke, fill,
            beginPath: vi.fn(), arc: vi.fn(), rect: vi.fn(), roundRect: vi.fn(),
            strokeStyle: '', fillStyle: '', lineWidth: 0, font: '', textAlign: '', textBaseline: '',
        } as unknown as CanvasRenderingContext2D;
        layer!.paint({
            ctx, scale: 32, width: 400, height: 300, now: 0,
            scene: editor.scene, camera: { x: 0, y: 0, zoom: 1 },
            at: p => p, boxOf: (r, pad = 0) => ({ x: r.min_x * 32 - pad, y: r.min_y * 32 - pad, width: 32 + 2 * pad, height: 32 + 2 * pad }),
            inView: () => [], icon: () => null, drawItems: () => {},
        });
        expect(setLineDash).toHaveBeenCalledWith([4, 3]);
        expect(fillText).toHaveBeenCalledWith('i', expect.any(Number), expect.any(Number));
    });

    it('preserves exact counts in questionsLayerOf when grouping per entity and for unassigned build problems', () => {
        const machine = makeEntity({ entity_number: 1, kind: 'machine', id: 1, label: 'Machine 1' });
        const belt = makeEntity({ entity_number: 10, kind: 'belt', id: 1, label: 'Belt 1' });
        const rect = { min_x: 0, min_y: 0, max_x: 3, max_y: 3 };
        const by_number = new Map<number, EditorEntity>([[1, machine], [10, belt]]);
        const runLayer = (problems: { key: string; kind: 'question' | 'problem'; text: string; target: null; entity_number: number | null }[]) => {
            const editor = {
                facts: makeFacts(),
                build_state: { kind: 'problems' as const, problems },
                entities: [machine, belt],
                entityOf: (n: number) => by_number.get(n) ?? null,
                scene: { by_key: new Map([[machine.key, { key: machine.key, rect }], [belt.key, { key: belt.key, rect }]]) },
            } as unknown as Editor;
            const layer = questionsLayerOf(editor);
            expect(layer).not.toBeNull();
            const fillText = vi.fn();
            const ctx = {
                setLineDash: vi.fn(), fillText, stroke: vi.fn(), fill: vi.fn(),
                beginPath: vi.fn(), arc: vi.fn(), rect: vi.fn(), roundRect: vi.fn(),
                moveTo: vi.fn(), lineTo: vi.fn(), closePath: vi.fn(),
                measureText: (t: string) => ({ width: t.length * 8 }),
                strokeStyle: '', fillStyle: '', lineWidth: 0, font: '', textAlign: '', textBaseline: '', lineJoin: 'miter',
            } as unknown as CanvasRenderingContext2D;
            const surface = {
                ctx, scale: 32, width: 400, height: 300, now: 0,
                scene: editor.scene, camera: { x: 0, y: 0, zoom: 1 },
                at: (p: { x: number; y: number }) => p,
                boxOf: (r: typeof rect, pad = 0) => ({ x: r.min_x * 32 - pad, y: r.min_y * 32 - pad, width: 96 + 2 * pad, height: 96 + 2 * pad }),
                inView: () => [], icon: () => null, drawItems: () => {},
            };
            layer!.paint(surface);
            layer!.paintOver?.(surface);
            return fillText.mock.calls.map(call => call[0]);
        };

        // 2 lane questions on Belt 1 -> ?2 badge
        expect(runLayer([
            { key: 'q1', kind: 'question', text: 'Belt 1, lane 1 holds', target: null, entity_number: 10 },
            { key: 'q2', kind: 'question', text: 'Belt 1, lane 2 holds', target: null, entity_number: 10 },
        ])).toEqual(['?2']);

        // 3 problems on Machine 1 + 1 unassigned setpoint problem -> !3 badge + "! 1 other problem" pill (total 4)
        expect(runLayer([
            { key: 'p0', kind: 'problem', text: 'Items per Second too high', target: null, entity_number: null },
            { key: 'p1', kind: 'problem', text: 'No iron', target: null, entity_number: 1 },
            { key: 'p2', kind: 'problem', text: 'No coal', target: null, entity_number: 1 },
            { key: 'p3', kind: 'problem', text: 'No output', target: null, entity_number: 1 },
        ])).toEqual(['!3', '! 1 other problem']);

        // 1 unassigned build problem alone -> "! 1 problem" pill
        expect(runLayer([
            { key: 'p0', kind: 'problem', text: 'Build cannot carry 252/s', target: null, entity_number: null },
        ])).toEqual(['! 1 problem']);

        // 2 unassigned questions -> "? 2 questions" pill (never mislabeled as problems)
        expect(runLayer([
            { key: 'q1', kind: 'question', text: 'Missing lane 1', target: null, entity_number: null },
            { key: 'q2', kind: 'question', text: 'Missing lane 2', target: null, entity_number: null },
        ])).toEqual(['? 2 questions']);

        // 1 unassigned problem + 1 unassigned question -> "! 1 problem, 1 question"
        expect(runLayer([
            { key: 'p0', kind: 'problem', text: 'Build cannot carry 252/s', target: null, entity_number: null },
            { key: 'q1', kind: 'question', text: 'Missing lane 1', target: null, entity_number: null },
        ])).toEqual(['! 1 problem, 1 question']);
    });
});

describe('formatConflict', () => {
    it('formats every belt conflict field and value in plain words', () => {
        const conflict: BeltConflict = {
            kind: 'belt-conflict', key: 'belt-addition:1:1:item',
            subject: { label: 'Belt 1', entity_number: 1, lane: 1 },
            field: 'item', values: [{ value: itemRef('iron-plate'), tiles: [1] }, { value: null, tiles: [2] }],
        };
        expect(beltConflictHeading(conflict)).toBe('Belt 1, lane 1: joined belts disagree on item');
        expect(conflictValueText('item', itemRef('iron-plate'), itemLabel)).toBe('iron-plate');
        expect(conflictValueText('item', null, itemLabel)).toBe('Nothing');
        expect(conflictValueText('supply_rate', 30, itemLabel)).toBe('30 a second');
        expect(conflictValueText('supply_rate', 1.001, itemLabel)).toBe('1.001 a second');
        expect(conflictValueText('supply_rate', 1.002, itemLabel)).toBe('1.002 a second');
        expect(conflictValueText('secondary_setpoint', 12.5, itemLabel)).toBe('12.5 a second');
        expect(conflictValueText('secondary_setpoint', { numerator: 10, denominator: 3 }, itemLabel)).toBe('10/3 a second');
        expect(conflictValueText('lane_end', 'dead_end', itemLabel)).toBe('Dead end');
        expect(conflictValueText('sharing', 'per_copy', itemLabel)).toBe('No, each copy has its own');
        expect(conflictValueText('stack_size', 4, itemLabel)).toBe('Stack size 4');
        expect(conflictValueText('flow_direction', 4, itemLabel)).toBe('East');
        expect(unusedFieldLabel('front_end_supply')).toBe('front-end supply');
    });
});

describe('section shared supply notes', () => {
    it('surfaces non-blocking check notes naming the belt or chest and left-out machines with clickable mentions', () => {
        const entities = [
            makeEntity({ entity_number: 101, kind: 'belt', id: 1, label: 'Belt 1' }),
            makeEntity({ entity_number: 110, kind: 'belt', id: 2, label: 'Belt 2' }),
            makeEntity({ entity_number: 15, kind: 'chest', id: 1, label: 'Chest 1', prototype: 'requester-chest' }),
            makeEntity({ entity_number: 16, kind: 'chest', id: 2, label: 'Chest 2', prototype: 'linked-chest' }),
            makeEntity({ entity_number: 17, kind: 'chest', id: 3, label: 'Chest 3', prototype: 'requester-chest' }),
            makeEntity({ entity_number: 20, kind: 'machine', id: 2, label: 'Machine 2' }),
            makeEntity({ entity_number: 30, kind: 'machine', id: 4, label: 'Machine 4' }),
            makeEntity({ entity_number: 40, kind: 'machine', id: 5, label: 'Machine 5' }),
        ];
        const by_number = new Map(entities.map(entity => [entity.entity_number, entity]));
        const collected = collectIssues({
            entities,
            entityOf: n => by_number.get(n) ?? null,
            facts: makeFacts({
                shared_supply: [
                    { kind: 'belt', line: 101, place: 1, way: 'takes', machines: [30, 20, 40] },
                    { kind: 'belt', line: 110, place: 2, way: 'upstream', machines: [20] },
                    { kind: 'chest', entity_number: 15, way: 'logistic', machines: [20] },
                    { kind: 'chest', entity_number: 17, way: 'logistic', machines: [20], possible: true },
                    { kind: 'chest', entity_number: 16, way: 'linked', machines: [20, 30] },
                ],
            }),
            validation_issues: [],
            setpoint: { copies: 1 },
            itemLabel,
        });

        expect(collected.problems).toEqual([]);
        expect(collected.check_notes).toHaveLength(5);
        expect(collected.check_notes.every(item => !item.blocks && item.severity === 'warning')).toBe(true);
        expect(collected.check_notes.map(item => item.text)).toEqual([
            'Belt 1: Machines 2, 4 and 5 also take from this belt and are left out. The clock assumes this section gets all it needs.',
            'Belt 2: Machine 2 shares upstream supply with this belt and is left out. The clock assumes this section gets all it needs.',
            'Chest 1: Machine 2 supplies this chest through the logistic network and is left out. The clock assumes this section gets all it needs.',
            'Chest 3: Machine 2 may supply this chest through the logistic network and is left out. The clock assumes this section gets all it needs.',
            'Chest 2: Machines 2 and 4 share linked chests with this chest and are left out. The clock assumes this section gets all it needs.',
        ]);
        expect(collected.check_notes[0].mentions).toEqual([
            { name: 'Belt 1', entity: { entity_number: 101 } },
            { name: 'Machine 2', entity: { entity_number: 20 }, listed: 2 },
            { name: 'Machine 4', entity: { entity_number: 30 }, listed: 4 },
            { name: 'Machine 5', entity: { entity_number: 40 }, listed: 5 },
        ]);
    });
});
