import { itemRef } from 'clock-generator/light';
import type { ImportCutLane, ImportQuestion } from 'clock-generator/browser';
import { describe, expect, it } from 'vitest';
import {
    advance, beltPair, blockingDraftKeys, canGoBack, draftKey, goBack, jump, laneSides, nextStop, openVisit,
    reconcileSeen, referenceOf, sessionRows, stopsOf, unresolvedCount, updateVisit,
    withDraft, withLanesSeenElsewhere, withoutDraft, type DraftStore, type SessionLayout, type SessionSource, type Stop,
} from './importSessionModel';
import { pasteBlockers } from './pasteBlockers';

const iron = itemRef('iron-plate');
const copper = itemRef('copper-plate');
const coal = itemRef('coal', 'uncommon');

const straight = (entity_number: number, x: number, y: number, direction: number) => ({ entity_number, x, y, direction, shape: 'straight' as const });
const line = (first: number, place: number, pieces: ReturnType<typeof straight>[] | { entity_number: number; x: number; y: number; direction: number; shape: 'left' | 'right' | 'straight' | null }[], extra: object = {}) =>
    ({ first, place, belt: null, lane_lines: [1, 2] as (1 | 2)[], pieces, ...extra });

/** Seven belts: one each way, a curve, a splitter and one with no placed piece; two drills; one walked entrance */
function layout(extra: Partial<SessionLayout> = {}): SessionLayout {
    return {
        drop_lanes: [], drop_positions: [], output_lines: [{ first: 20, pieces: [20, 21, 99] }], not_clocked: [], inserter_lines: [],
        held_back: { belts: [], inserters: [], drills: [] },
        lines: [
            line(10, 1, [straight(10, 0.5, 0.5, 4)]),
            line(20, 2, [straight(20, 0.5, 2.5, 12)]),
            line(30, 3, [straight(30, 4.5, 0.5, 0)]),
            line(40, 4, [straight(40, 6.5, 0.5, 8)], { drop_fed_lanes: [2] }),
            line(50, 5, [{ entity_number: 50, x: 8.5, y: 0.5, direction: 0, shape: 'left' }]),
            line(60, 6, [{ entity_number: 60, x: 11, y: 0.5, direction: 8, shape: null }]),
            line(70, 7, []),
        ],
        drills: [{ entity_number: 100, place: 1, drill: null }, { entity_number: 101, place: 2, drill: 1 }],
        unpaired_output_entrances: [99],
        route_pieces: [
            { entity_number: 50, name: 'transport-belt', line: 50, kind: 'belt', x: 8.5, y: 0.5, width: 1, height: 1, direction: 0, shape: 'left' },
            { entity_number: 51, name: 'transport-belt', line: 50, kind: 'belt', x: 8.5, y: 3.5, width: 1, height: 1, direction: 0, shape: 'straight' },
            { entity_number: 60, name: 'splitter', line: 60, kind: 'splitter', x: 11, y: 0.5, width: 2, height: 1, direction: 8 },
            { entity_number: 99, name: 'underground-belt', line: 30, kind: 'underground', x: 4.5, y: -3.5, width: 1, height: 1, direction: 0, end: 'input' },
        ],
        ...extra,
    } as unknown as SessionLayout;
}

const question = (key: string, extra: Partial<ImportQuestion> = {}): ImportQuestion => {
    const [kind, entity, lane] = key.split(':');
    return {
        key, kind: kind as ImportQuestion['kind'], subject: { label: key, entity_number: Number(entity), ...(lane && { lane: Number(lane) as 1 | 2 }) },
        candidates: kind === 'lane-item' || kind === 'drill-ore' ? [iron, copper] : kind === 'output-end' ? ['drain', 'shut'] : kind === 'lane-sharing' ? ['shared', 'per_copy'] : [],
        ...extra,
    };
};

const drain = (entrance: number) => question(`output-end:${entrance}`, { default_answer: 'drain' });

function source(questions: ImportQuestion[], extra: Partial<SessionSource> = {}): SessionSource {
    return { layout: layout(), belts: [], questions, selection: null, ...extra } as SessionSource;
}

const seenOf = (...questions: ImportQuestion[]) => new Map(questions.map(it => [it.key, it]));

describe('lane sides on the picked stretch', () => {
    it('puts lane 1 on the left of the way of travel in all four directions', () => {
        expect(laneSides(4)).toMatchObject({ sides: ['top', 'bottom'], heading: 'east' });
        expect(laneSides(12)).toMatchObject({ sides: ['bottom', 'top'], heading: 'west' });
        expect(laneSides(0)).toMatchObject({ sides: ['screen left', 'screen right'], heading: 'north' });
        expect(laneSides(8)).toMatchObject({ sides: ['screen right', 'screen left'], heading: 'south' });
    });

    it('names no side where none can be placed', () => {
        expect(laneSides(null)).toEqual({ sides: null, heading: null });
        expect(laneSides(3)).toEqual({ sides: null, heading: null });
    });

    it('takes a straight piece of the line before a curve, and a curve alone by its outgoing way with its turn', () => {
        const curved = referenceOf(layout(), 50);
        expect(curved).toMatchObject({ entity_number: 51, direction: 0 });
        const only_curve = referenceOf(layout({ route_pieces: undefined }), 50);
        expect(only_curve).toMatchObject({ entity_number: 50, direction: 0, turn: { from: 4, to: 0 } });
    });

    it('keeps a direct pick on its own piece', () => {
        expect(referenceOf(layout(), 50, { x: 8.5, y: 0.5 })).toMatchObject({ entity_number: 50 });
    });

    it('names the sides of a splitter by its own direction, on its own line', () => {
        expect(beltPair(layout(), 6)).toMatchObject({ first: 60, sides: ['screen right', 'screen left'], heading: 'south', reference: { entity_number: 60 } });
    });

    it('names the sides of a bent belt by the stretch picked on the map', () => {
        const bent = layout({ route_pieces: [
            { entity_number: 51, name: 'transport-belt', line: 50, kind: 'belt', x: 8.5, y: 3.5, width: 1, height: 1, direction: 8, shape: 'straight' },
            { entity_number: 52, name: 'transport-belt', line: 50, kind: 'belt', x: 5.5, y: 5.5, width: 1, height: 1, direction: 12, shape: 'straight' },
            { entity_number: 53, name: 'transport-belt', line: 50, kind: 'belt', x: 2.5, y: 5.5, width: 1, height: 1, direction: 4, shape: 'straight' },
        ] } as Partial<SessionLayout>);
        expect(beltPair(bent, 5)).toMatchObject({ heading: 'south', sides: ['screen right', 'screen left'], reference: { entity_number: 51 } });
        expect(beltPair(bent, 5, { x: 5.5, y: 5.5 })).toMatchObject({ heading: 'west', sides: ['bottom', 'top'], reference: { entity_number: 52 } });
        expect(beltPair(bent, 5, { x: 2.5, y: 5.5 })).toMatchObject({ heading: 'east', sides: ['top', 'bottom'], reference: { entity_number: 53 } });
        expect(beltPair(bent, 5, { x: 40, y: 40 })).toMatchObject({ reference: { entity_number: 51 } });
    });

    it('names no side for a belt with no placed piece', () => {
        expect(beltPair(layout({ route_pieces: undefined }), 7)).toMatchObject({ first: 70, sides: null, reference: null });
    });

    it('gives the pair of a belt the sides of its stretch', () => {
        expect(beltPair(layout(), 1)).toMatchObject({ sides: ['top', 'bottom'], heading: 'east' });
        expect(beltPair(layout(), 2)).toMatchObject({ sides: ['bottom', 'top'], heading: 'west' });
        expect(beltPair(layout(), 3)).toMatchObject({ sides: ['screen left', 'screen right'], heading: 'north' });
        expect(beltPair(layout(), 4)).toMatchObject({ sides: ['screen right', 'screen left'], heading: 'south' });
        expect(beltPair(layout(), 9)).toBeNull();
    });
});

describe('the key table', () => {
    it('gives every key a subject, a source and whether it blocks', () => {
        const asked = [question('drill-ore:100'), question('lane-item:10:1'), question('lane-item:10:2'), drain(99), question('lane-sharing:30')];
        const rows = sessionRows(source(asked), seenOf(...asked), { 'lane-item:10:2': iron });
        const by = new Map(rows.map(row => [row.key, row]));
        expect(by.get('drill-ore:100')).toMatchObject({ kind: 'drill-ore', subject: { kind: 'drill', place: 1 }, source: 'open', blocking: true });
        expect(by.get('lane-item:10:1')).toMatchObject({ subject: { kind: 'belt', place: 1, first: 10 }, lane: 1, source: 'open', blocking: true });
        // the import still asks it: the edit is not accepted yet, so the key stays open
        expect(by.get('lane-item:10:2')).toMatchObject({ source: 'open', value: undefined, override: iron, blocking: true });
        // an entrance on a downstream line resolves to its belt through the route pieces
        expect(by.get('output-end:99')).toMatchObject({ subject: { kind: 'belt', place: 3 }, entrance: 99, source: 'default', value: 'drain', override: undefined, blocking: false });
        expect(by.get('lane-sharing:30')).toMatchObject({ subject: { kind: 'belt', place: 3 }, source: 'open' });
    });

    it('resolves an entrance through the output lines where the layout has no route pieces', () => {
        const rows = sessionRows(source([drain(99)], { layout: layout({ route_pieces: undefined }) }), seenOf(drain(99)), {});
        expect(rows[0].subject).toMatchObject({ kind: 'belt', place: 2, first: 20 });
    });

    it('marks an inferred sibling without writing an answer, and a conflict as open', () => {
        const filled = source([question('lane-item:20:1', { feed_conflict: { entity_number: 7, item: copper, source: 'inserter' } })], {
            belts: [{ id: 5, lanes: [{ ingredient: iron }, { ingredient: copper }] }],
            layout: layout({ lines: [line(10, 1, [straight(10, 0.5, 0.5, 4)], { belt: 5, filled_lanes: [2] }), line(20, 2, [straight(20, 0.5, 2.5, 12)])] }),
        });
        const answers = { 'lane-item:10:1': iron };
        const rows = sessionRows(filled, seenOf(question('lane-item:10:1'), question('lane-item:10:2'), question('lane-item:20:1')), answers);
        const by = new Map(rows.map(row => [row.key, row]));
        expect(by.get('lane-item:10:2')).toMatchObject({ source: 'inferred', value: copper, override: undefined, blocking: false });
        expect(by.get('lane-item:20:1')).toMatchObject({ source: 'conflict', blocking: true });
        expect(answers).toEqual({ 'lane-item:10:1': iron });
    });

    it('lists an optional supply from the cut with its capacity as the default', () => {
        const lane: ImportCutLane = { line: 10, place: 1, lane: 1, item: iron, role: 'takes', capacity: 15, supply_key: 'lane-supply:10:1', target: false };
        const rows = sessionRows(source([], { selection: { lanes: [lane, { ...lane, lane: 2, supply_key: undefined }] } }), new Map(), {});
        expect(rows).toEqual([expect.objectContaining({ key: 'lane-supply:10:1', kind: 'lane-supply', lane: 1, source: 'default', value: 15, blocking: false })]);
    });
});

describe('the unresolved count', () => {
    it('counts the blocking questions, never the raw number of questions', () => {
        const questions = [question('lane-item:10:1'), drain(99), drain(98), question('lane-export:10:2')];
        expect(questions.length).toBe(4);
        expect(unresolvedCount(questions)).toBe(2);
    });

    it('blocks import on an invalid rate draft once, and not again for a key that is already open', () => {
        const asked = [question('lane-export:10:1'), question('lane-export:10:2')];
        const rows = sessionRows(source([asked[0]]), seenOf(...asked), { 'lane-export:10:2': '4' });
        const context = { paste: 'p', scope: '' };
        let drafts: DraftStore = new Map();
        drafts = withDraft(drafts, context, 'lane-export:10:1', null, { text: 'x', error: 'Enter a number.' });
        drafts = withDraft(drafts, context, 'lane-export:10:2', null, { text: '-3', error: 'Enter a rate above 0.' });
        expect(blockingDraftKeys(drafts, context, rows)).toEqual(['lane-export:10:2']);
        const blockers = pasteBlockers({ preview: { counts: [{ replacing: true, incoming: 1 }], crossings: [], geometry_problem: null }, writes_setpoint: false,
            blueprint: { questions: unresolvedCount([asked[0]]), failed: false, asking: false }, acknowledged: false,
            lane_rate_drafts: blockingDraftKeys(drafts, context, rows).length });
        expect(blockers.map(cause => cause.code)).toEqual(['questions', 'lane-rate']);
        expect(blockers.find(cause => cause.code === 'questions')?.text).toBe('Answer the 1 open question.');
    });

    it('keeps an invalid draft verbatim across Back, a jump and Review, until it is corrected or no longer applies', () => {
        const context = { paste: 'p', scope: '' };
        const rows = sessionRows(source([]), seenOf(question('lane-export:10:2')), { 'lane-export:10:2': '4' });
        let drafts: DraftStore = withDraft(new Map(), context, 'lane-export:10:2', null, { text: '1/0', error: 'Enter a rate above 0.' });
        let nav = openVisit({ kind: 'belt', place: 1, part: 'rates' });
        nav = jump(nav, { kind: 'belt', place: 4, part: 'items' });
        nav = jump(nav, { kind: 'review' });
        nav = goBack(goBack(nav));
        expect(nav.current.stop).toEqual({ kind: 'belt', place: 1, part: 'rates' });
        expect(drafts.get(draftKey(context, 'lane-export:10:2', null))?.text).toBe('1/0');
        expect(blockingDraftKeys(drafts, context, rows)).toEqual(['lane-export:10:2']);
        // the rate no longer applies: the draft no longer blocks
        expect(blockingDraftKeys(drafts, context, [])).toEqual([]);
        // another scope has its own drafts
        expect(blockingDraftKeys(drafts, { paste: 'p', scope: '1' }, rows)).toEqual([]);
        drafts = withoutDraft(drafts, context, 'lane-export:10:2', null);
        expect(blockingDraftKeys(drafts, context, rows)).toEqual([]);
    });
});

describe('Next', () => {
    const rowsOf = (asked: ImportQuestion[], answers = {}, seen = asked) => sessionRows(source(asked), seenOf(...seen), answers);

    it('stops once per belt per kind: drills, then the items pair, the export pair and sharing, belt by belt', () => {
        const asked = [question('lane-sharing:10'), question('lane-export:10:1'), question('lane-export:10:2'), question('lane-item:20:2'),
            question('lane-item:10:2'), question('lane-item:10:1'), question('drill-ore:101')];
        expect(stopsOf(rowsOf(asked)).map(stop => stop.stop)).toEqual([
            { kind: 'drill', place: 2 },
            { kind: 'belt', place: 1, part: 'items' }, { kind: 'belt', place: 1, part: 'rates' }, { kind: 'belt', place: 1, part: 'sharing' },
            { kind: 'belt', place: 2, part: 'items' },
        ]);
    });

    it('skips a valid default and an inferred lane', () => {
        const filled = source([question('lane-item:20:1'), drain(99)], { belts: [{ id: 5, lanes: [{ ingredient: iron }, { ingredient: copper }] }],
            layout: layout({ lines: [line(10, 1, [straight(10, 0.5, 0.5, 4)], { belt: 5, filled_lanes: [2] }), line(20, 2, [straight(20, 0.5, 2.5, 12)]), line(30, 3, [straight(30, 4.5, 0.5, 0)])] }) });
        const rows = sessionRows(filled, seenOf(question('lane-item:10:1'), question('lane-item:10:2'), question('lane-item:20:1'), drain(99)), { 'lane-item:10:1': iron });
        const stops = stopsOf(rows);
        expect(nextStop(stops, { kind: 'belt', place: 1, part: 'items' })).toEqual({ stop: { kind: 'belt', place: 2, part: 'items' }, wrapped: false });
        expect(stops.find(stop => stop.stop.kind === 'belt' && stop.stop.part === 'end')?.open).toBe(false);
    });

    it('goes to a new rate on this belt before the next belt, after a recheck', () => {
        const before = rowsOf([question('lane-item:10:1'), question('lane-item:20:1')]);
        expect(nextStop(stopsOf(before), { kind: 'belt', place: 1, part: 'items' })?.stop).toEqual({ kind: 'belt', place: 2, part: 'items' });
        const after = rowsOf([question('lane-export:10:1', { subject: { label: '', entity_number: 10, lane: 1, item: iron } }), question('lane-item:20:1')],
            { 'lane-item:10:1': iron }, [question('lane-item:10:1'), question('lane-export:10:1'), question('lane-item:20:1')]);
        expect(nextStop(stopsOf(after), { kind: 'belt', place: 1, part: 'items' })?.stop).toEqual({ kind: 'belt', place: 1, part: 'rates' });
    });

    it('wraps once to an open stop before the current one, and offers nothing when all are settled', () => {
        const stops = stopsOf(rowsOf([question('drill-ore:100'), question('lane-item:30:1')]));
        expect(nextStop(stops, { kind: 'belt', place: 3, part: 'items' })).toEqual({ stop: { kind: 'drill', place: 1 }, wrapped: true });
        expect(nextStop(stopsOf(rowsOf([question('lane-item:30:1')])), { kind: 'belt', place: 3, part: 'items' })).toBeNull();
        expect(nextStop(stopsOf(rowsOf([])), null)).toBeNull();
    });

    it('waits while the current pair has an open field', () => {
        const stops = stopsOf(rowsOf([question('lane-item:10:2'), question('lane-item:20:1')], { 'lane-item:10:1': iron }, [question('lane-item:10:1'), question('lane-item:10:2'), question('lane-item:20:1')]));
        const nav = advance(openVisit({ kind: 'belt', place: 1, part: 'items' }), stops);
        expect(nav.current.stop).toEqual({ kind: 'belt', place: 1, part: 'items' });
        expect(canGoBack(nav)).toBe(false);
    });

    it('never moves on an answer: only Next or a deliberate jump moves', () => {
        const stops = stopsOf(rowsOf([question('lane-item:20:1')], { 'lane-item:10:1': iron, 'lane-item:10:2': iron }, [question('lane-item:10:1'), question('lane-item:10:2'), question('lane-item:20:1')]));
        const nav = openVisit({ kind: 'belt', place: 1, part: 'items' });
        // answering, focusing and rechecking only update the visit; the subject stays
        const updated = updateVisit(nav, { reference: { x: 0.5, y: 0.5 } });
        expect(updated.current.stop).toEqual({ kind: 'belt', place: 1, part: 'items' });
        expect(canGoBack(updated)).toBe(false);
        expect(advance(updated, stops).current.stop).toEqual({ kind: 'belt', place: 2, part: 'items' });
    });
});

describe('Back', () => {
    it('restores the subject, reference tile, view, filter and Review scroll of each visit without undoing answers', () => {
        const answers = { 'lane-item:10:1': coal };
        let nav = openVisit({ kind: 'belt', place: 1, part: 'items' });
        expect(canGoBack(nav)).toBe(false);
        nav = updateVisit(nav, { reference: { x: 0.5, y: 0.5 }, view: { x: 3, y: 4, zoom: 2 } });
        nav = jump(nav, { kind: 'review' });
        nav = updateVisit(nav, { filter: 'inferred', review_scroll: 240 });
        nav = jump(nav, { kind: 'belt', place: 4, part: 'items' }, { reference: { x: 6.5, y: 0.5 } });
        expect(nav.current).toMatchObject({ stop: { kind: 'belt', place: 4 }, reference: { x: 6.5, y: 0.5 }, filter: 'inferred' });
        nav = goBack(nav);
        expect(nav.current).toMatchObject({ stop: { kind: 'review' }, filter: 'inferred', review_scroll: 240 });
        nav = goBack(nav);
        expect(nav.current).toMatchObject({ stop: { kind: 'belt', place: 1, part: 'items' }, reference: { x: 0.5, y: 0.5 }, view: { x: 3, y: 4, zoom: 2 } });
        expect(canGoBack(nav)).toBe(false);
        expect(goBack(nav)).toBe(nav);
        expect(answers).toEqual({ 'lane-item:10:1': coal });
    });

    it('pushes no history on a jump to the same subject', () => {
        const stop: Stop = { kind: 'drill', place: 1 };
        expect(canGoBack(jump(openVisit(stop), stop))).toBe(false);
    });
});

describe('retention and reconciliation after a recheck', () => {
    const answered = {
        'drill-ore:100': iron, 'lane-sharing:30': 'shared', 'lane-item:10:1': iron, 'lane-export:10:2': '4', 'output-end:99': 'shut',
    };
    const seen = seenOf(question('drill-ore:100'), question('lane-sharing:30'), question('lane-item:10:1'),
        question('lane-export:10:2', { subject: { label: '', entity_number: 10, lane: 2, item: iron } }), drain(99));
    const belts = [{ id: 5, lanes: [{ ingredient: iron }, { ingredient: iron }] }];
    const withBelt = (extra: Partial<SessionLayout> = {}) => layout({ lines: [line(10, 1, [straight(10, 0.5, 0.5, 4)], { belt: 5, filled_lanes: [2] }), ...layout().lines.slice(1)], ...extra });

    it('keeps answered drill-ore, lane-sharing, lane-item, lane-export and output-end editable while they apply', () => {
        const { seen: kept, stale } = reconcileSeen(seen, source([], { belts, layout: withBelt() }), answered);
        expect([...kept.keys()].sort()).toEqual(['drill-ore:100', 'lane-export:10:2', 'lane-item:10:1', 'lane-sharing:30', 'output-end:99']);
        expect(stale).toEqual([]);
        const rows = sessionRows(source([], { belts, layout: withBelt() }), kept, answered);
        expect(rows.every(row => row.source === 'answered' && row.editable)).toBe(true);
    });

    it('drops each when its drill, line, item or entrance no longer applies, and keeps the unaffected answers', () => {
        const changed = withBelt({
            drills: [{ entity_number: 101, place: 1, drill: 1 }],
            lines: [line(10, 1, [straight(10, 0.5, 0.5, 4)], { belt: 5, drop_fed_lanes: [1] })],
            unpaired_output_entrances: [],
        });
        const { seen: kept, stale } = reconcileSeen(seen, source([], { belts: [{ id: 5, lanes: [{ ingredient: iron }, { ingredient: copper }] }], layout: changed }), answered);
        expect([...kept.keys()]).toEqual([]);
        expect(stale.sort()).toEqual(['drill-ore:100', 'lane-export:10:2', 'lane-item:10:1', 'lane-sharing:30', 'output-end:99']);
    });

    it('drops the rate of a lane that the import gives an infinite end, as a by-product has', () => {
        const by_product = [{ id: 5, lanes: [{ ingredient: iron }, { ingredient: iron, lane_end: { kind: 'infinite' } }] }];
        const { seen: kept, stale } = reconcileSeen(seen, source([], { belts: by_product, layout: withBelt() }), answered);
        expect([kept.has('lane-export:10:2'), stale]).toEqual([false, ['lane-export:10:2']]);
    });

    it('drops a supply answer that the previous cut offered and the current one no longer does', () => {
        const lane: ImportCutLane = { line: 10, place: 1, lane: 1, item: iron, role: 'takes', capacity: 15, supply_key: 'lane-supply:10:1', target: false };
        const answers = { 'lane-supply:10:1': '7', 'lane-supply:20:1': '3' };
        expect(reconcileSeen(new Map(), source([], { selection: { lanes: [lane] } }), answers, ['lane-supply:10:1', 'lane-supply:20:1']).stale).toEqual(['lane-supply:20:1']);
    });

    it('takes the questions asked now as they are', () => {
        const asked = question('lane-item:20:1', { candidates: [coal] });
        const { seen: kept } = reconcileSeen(seenOf(question('lane-item:20:1')), source([asked]), {});
        expect(kept.get('lane-item:20:1')).toBe(asked);
    });
});

describe('the selected result and the whole picture', () => {
    it('places a question on the whole picture and its routes while applicability follows the selected result', () => {
        const picture = { layout: layout(), belts: [] };
        // the cut keeps belt 1 only: no drill, no line 30, no walked entrance, no route pieces
        const cut = layout({ lines: [line(10, 1, [straight(10, 0.5, 0.5, 4)])], drills: [], unpaired_output_entrances: [], route_pieces: undefined, output_lines: [] });
        const asked = [question('lane-item:10:1'), drain(99)];
        const source: SessionSource = { layout: cut, picture, belts: [], questions: asked, selection: null };
        const rows = sessionRows(source, seenOf(...asked), {});
        expect(rows.find(row => row.key === 'output-end:99')?.subject).toMatchObject({ kind: 'belt', place: 3, first: 30 });
        const answers = { 'drill-ore:100': iron, 'lane-sharing:30': 'shared', 'lane-item:10:1': iron };
        const { seen: kept, stale } = reconcileSeen(seenOf(question('drill-ore:100'), question('lane-sharing:30'), question('lane-item:10:1')),
            { ...source, questions: [] }, answers);
        expect([...kept.keys()]).toEqual(['lane-item:10:1']);
        expect(stale.sort()).toEqual(['drill-ore:100', 'lane-sharing:30']);
    });
});

describe('sharing answers and copies', () => {
    it('drops an answered sharing question of a belt still there once the setpoint has one copy', () => {
        const seen = seenOf(question('lane-sharing:10'));
        const answers = { 'lane-sharing:10': 'shared' };
        const kept = source([], { layout: layout({ lines: [line(10, 1, [straight(10, 0.5, 0.5, 4)])] }) });
        expect(reconcileSeen(seen, kept, answers, [], 3).stale).toEqual([]);
        expect(reconcileSeen(seen, kept, answers, [], 1).stale).toEqual(['lane-sharing:10']);
    });
});

describe('answers of another selection', () => {
    it('leaves the answers of keys this selection never showed, and of supplies it never offered, alone', () => {
        const answers = { 'lane-item:40:1': copper, 'lane-supply:20:1': '3', 'lane-item:10:1': iron };
        const { stale } = reconcileSeen(seenOf(question('lane-item:10:1')), source([question('lane-item:10:1')]), answers);
        expect(stale).toEqual([]);
    });
});

describe('lanes asked under another selection', () => {
    const belts = [{ id: 5, lanes: [{ ingredient: iron }, { ingredient: copper }] }];
    const on = (extra: object = {}) => source([], { belts, layout: layout({ lines: [line(10, 1, [straight(10, 0.5, 0.5, 4)], { belt: 5, ...extra })] }) });
    const others = [seenOf(question('lane-item:10:1'), question('lane-item:10:2'), question('lane-item:20:1'), drain(99))];
    const answers = { 'lane-item:10:1': iron, 'lane-item:20:1': coal };

    it('adds the answered lane and the lane it filled, and no belt outside the selection', () => {
        expect([...withLanesSeenElsewhere(new Map(), others, on({ filled_lanes: [2] }), answers).keys()]).toEqual(['lane-item:10:1', 'lane-item:10:2']);
    });

    it('adds the answered lane of a belt whose other lane is still asked, though it has no belt row yet', () => {
        const open = source([question('lane-item:10:2')], { layout: layout({ lines: [line(10, 1, [straight(10, 0.5, 0.5, 4)]), line(20, 2, [straight(20, 0.5, 2.5, 12)])] }) });
        const rows = sessionRows(open, withLanesSeenElsewhere(seenOf(question('lane-item:10:2')), others, open, answers), answers);
        expect(rows.map(row => [row.key, row.source, row.editable])).toEqual([['lane-item:10:2', 'open', true], ['lane-item:10:1', 'answered', true]]);
    });

    it('leaves an answer out that this selection does not use, and keeps an answer of no item for an empty lane', () => {
        const empty = [{ id: 5, lanes: [{ ingredient: null }, { ingredient: copper }] }];
        const line_10 = layout({ lines: [line(10, 1, [straight(10, 0.5, 0.5, 4)], { belt: 5 })] });
        const seen = new Map();
        expect(withLanesSeenElsewhere(seen, others, source([], { belts: empty, layout: line_10 }), answers)).toBe(seen);
        expect(withLanesSeenElsewhere(seen, others, on(), { 'lane-item:10:1': coal })).toBe(seen);
        expect([...withLanesSeenElsewhere(seen, others, source([], { belts: empty, layout: line_10 }), { 'lane-item:10:1': null }).keys()]).toEqual(['lane-item:10:1']);
    });

    it('leaves a lane out that the import did not fill or that a drop feeds, and gives the same map with nothing to add', () => {
        expect([...withLanesSeenElsewhere(new Map(), others, on(), answers).keys()]).toEqual(['lane-item:10:1']);
        const seen = seenOf(question('lane-sharing:10'));
        expect(withLanesSeenElsewhere(seen, others, on({ drop_fed_lanes: [1] }), answers)).toBe(seen);
    });
});

describe('the sources of the table', () => {
    it('keeps an explicit empty answer as the value', () => {
        const rows = sessionRows(source([]), seenOf(question('lane-item:10:1')), { 'lane-item:10:1': null });
        expect(rows[0]).toMatchObject({ source: 'answered', value: null, override: null });
    });

    it('shows an entrance whose answer was just taken away as its default, still editable', () => {
        const rows = sessionRows(source([]), seenOf(drain(99)), {});
        expect(rows[0]).toMatchObject({ source: 'default', value: 'drain', editable: true, blocking: false });
    });
});

describe('an edit the import has not accepted yet', () => {
    it('keeps a still-asked key open and blocking, as many as the count, and Next does not skip it', () => {
        const asked = [question('lane-item:10:1'), question('lane-item:10:2'), drain(99), question('lane-item:20:1', { feed_conflict: { entity_number: 7, item: copper, source: 'inserter' } })];
        const answers = { 'lane-item:10:1': iron, 'lane-item:10:2': copper, 'output-end:99': 'shut', 'lane-item:20:1': iron };
        const rows = sessionRows(source(asked), seenOf(...asked), answers);
        const by = new Map(rows.map(row => [row.key, row]));
        expect(by.get('lane-item:10:1')).toMatchObject({ source: 'open', value: undefined, blocking: true });
        expect(by.get('output-end:99')).toMatchObject({ source: 'default', value: 'drain', override: 'shut', blocking: false });
        expect(by.get('lane-item:20:1')).toMatchObject({ source: 'conflict', blocking: true });
        expect(rows.filter(row => row.blocking)).toHaveLength(unresolvedCount(asked));
        const stops = stopsOf(rows);
        expect(stops.find(stop => stop.stop.kind === 'belt' && stop.stop.place === 1)?.open).toBe(true);
        const nav = advance(openVisit({ kind: 'belt', place: 1, part: 'items' }), stops);
        expect(nav.current.stop).toEqual({ kind: 'belt', place: 1, part: 'items' });
        expect(nextStop(stops, { kind: 'belt', place: 2, part: 'items' })).toEqual({ stop: { kind: 'belt', place: 1, part: 'items' }, wrapped: true });
    });
});

describe('a cut whose belt rows differ from the whole picture', () => {
    const cutLayout = () => layout({ lines: [line(10, 1, [straight(10, 0.5, 0.5, 4)], { belt: 5, filled_lanes: [2] })] });
    const wholeLayout = () => layout({ lines: [line(10, 1, [straight(10, 0.5, 0.5, 4)], { belt: 9 })] });

    it('infers a sibling lane from the selected result\'s belt rows', () => {
        const cut: SessionSource = { layout: cutLayout(), belts: [{ id: 5, lanes: [{ ingredient: iron }, { ingredient: coal }] }], questions: [], selection: null,
            picture: { layout: wholeLayout(), belts: [{ id: 9, lanes: [{ ingredient: iron }, { ingredient: copper }] }] } };
        const rows = sessionRows(cut, seenOf(question('lane-item:10:1'), question('lane-item:10:2')), { 'lane-item:10:1': iron });
        expect(rows.find(row => row.key === 'lane-item:10:2')).toMatchObject({ source: 'inferred', value: coal });
    });

    it('keeps a rate while the selected result\'s lane item still matches, whatever the picture says', () => {
        const rate = question('lane-export:10:2', { subject: { label: '', entity_number: 10, lane: 2, item: coal } });
        const cut = (lane2: typeof coal): SessionSource => ({ layout: cutLayout(), belts: [{ id: 5, lanes: [{ ingredient: iron }, { ingredient: lane2 }] }], questions: [], selection: null,
            picture: { layout: wholeLayout(), belts: [{ id: 9, lanes: [{ ingredient: iron }, { ingredient: copper }] }] } });
        expect([...reconcileSeen(seenOf(rate), cut(coal), { 'lane-export:10:2': '4' }).seen.keys()]).toEqual(['lane-export:10:2']);
        expect(reconcileSeen(seenOf(rate), cut(iron), { 'lane-export:10:2': '4' }).stale).toEqual(['lane-export:10:2']);
    });
});

describe('a supply draft', () => {
    const context = { paste: 'p', scope: '1' };
    const supply = (item: typeof iron | null): ImportCutLane => ({ line: 10, place: 1, lane: 1, item, role: 'takes', capacity: 15, supply_key: 'lane-supply:10:1', target: false });

    it('blocks import while its lane carries the item it was typed for, and stops when the item changes', () => {
        const drafts = withDraft(new Map(), context, 'lane-supply:10:1', iron, { text: '0', error: 'Rate must be more than 0.' });
        const rowsFor = (item: typeof iron | null) => sessionRows(source([], { selection: { lanes: [supply(item)] } }), new Map(), {});
        expect(rowsFor(iron)[0]).toMatchObject({ kind: 'lane-supply', item: iron });
        expect(blockingDraftKeys(drafts, context, rowsFor(iron))).toEqual(['lane-supply:10:1']);
        expect(blockingDraftKeys(drafts, context, rowsFor(copper))).toEqual([]);
        expect(blockingDraftKeys(drafts, context, rowsFor(null))).toEqual([]);
    });
});

describe('sharing answers across scopes', () => {
    it('drops every sharing answer when copies falls to 1 even outside the current scope', () => {
        const answers = { 'lane-sharing:10': 'shared', 'lane-item:99:1': iron };
        expect(reconcileSeen(new Map(), source([]), answers, [], 1).stale).toEqual(['lane-sharing:10']);
        expect(reconcileSeen(new Map(), source([]), answers, [], 2).stale).toEqual([]);
    });
});

describe('the supply of a belt', () => {
    const context = { paste: 'p', scope: '1' };
    const cut = (first: number, place: number, lane: 1 | 2): ImportCutLane => ({ line: first, place, lane, item: iron, role: 'takes', capacity: 15, supply_key: `lane-supply:${first}:${lane}`, target: false });
    const rowsOf = (asked: ImportQuestion[], lanes: ImportCutLane[]) => sessionRows(source(asked, { selection: { lanes } }), seenOf(...asked), {});

    it('belongs to the stop of the belt\'s items, with items or alone', () => {
        const asked = [question('lane-item:10:2'), question('lane-export:10:1')];
        expect(stopsOf(rowsOf(asked, [cut(10, 1, 1), cut(20, 2, 1), cut(20, 2, 2)]))).toEqual([
            { stop: { kind: 'belt', place: 1, part: 'items' }, keys: ['lane-item:10:2', 'lane-supply:10:1'], open: true },
            { stop: { kind: 'belt', place: 1, part: 'rates' }, keys: ['lane-export:10:1'], open: true },
            { stop: { kind: 'belt', place: 2, part: 'items' }, keys: ['lane-supply:20:1', 'lane-supply:20:2'], open: false },
        ]);
    });

    it('never holds up Next untouched, and with a mistake is the first open answer, on the belt\'s items', () => {
        const rows = rowsOf([], [cut(10, 1, 1), cut(20, 2, 1)]);
        expect(nextStop(stopsOf(rows), null)).toBeNull();
        const drafts = withDraft(new Map(), context, 'lane-supply:20:1', iron, { text: '1/0', error: 'Enter a number.' });
        const stops = stopsOf(rows, blockingDraftKeys(drafts, context, rows));
        expect(nextStop(stops, null)).toEqual({ stop: { kind: 'belt', place: 2, part: 'items' }, wrapped: false });
        const waiting = openVisit({ kind: 'belt', place: 2, part: 'items' });
        expect(advance(waiting, stops)).toBe(waiting);
    });
});
