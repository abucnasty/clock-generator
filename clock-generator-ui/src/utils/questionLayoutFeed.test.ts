import { itemRef as fixtureItem } from 'clock-generator/light';
import { describe, expect, it } from 'vitest';
import { placeOfQuestion, questionLanes, questionLayoutFeed, pictureOf, type FeedQuestion, type FeedSource } from './questionLayoutFeed';
import { madeBuild } from '../test/madeBuild';
import { tileKey } from './layoutLanes';

const machine = (id: number) => ({ id, recipe: { name: 'iron-gear-wheel', quality: 'normal' as const }, productivity: 0, crafting_speed: 1, position: { x: id * 4, y: 0 } });
const belt = (id: number, [first, second]: [string, string]): FeedSource['belts'][number] => ({
    id, type: 'transport-belt', lanes: [first, second].map(name => ({ ingredient: name ? fixtureItem(name) : null, stack_size: 1 })) as FeedSource['belts'][number]['lanes'],
});
const inserter = (id: number, source: { type: 'machine' | 'belt' | 'chest'; id: number }, sink: { type: 'machine' | 'belt' | 'chest'; id: number }) =>
    ({ id, source, sink, position: { x: id, y: 2 }, direction: 0 });
const drill = (id: number, item: string) =>
    ({ id, type: 'electric-mining-drill' as const, mined_item_name: item ? fixtureItem(item) : null, speed_bonus: 0, productivity: 0, target: { type: 'machine' as const, id: 1 }, position: { x: 0, y: 9 }, direction: 0 });
const piece = (entity_number: number, x: number) => ({ entity_number, x, y: 5, direction: 4, shape: 'straight' as const });

/**
 * A paste whose belt 1 of the lists spans two lines (places 2 and 4), one line of a belt of its own (place 3), and one line
 * that an open question keeps out (place 1, its row and its inserter held back, after the kept ones). Its drill 1 is the
 * drill of place 2; the drill of place 1 is asked.
 */
const paste = (): FeedSource => ({
    machines: [machine(1), machine(2)] as FeedSource['machines'],
    drills: [drill(1, 'iron-ore')] as FeedSource['drills'],
    inserters: [inserter(1, { type: 'machine', id: 1 }, { type: 'belt', id: 1 }), inserter(2, { type: 'belt', id: 1 }, { type: 'machine', id: 2 }),
        inserter(3, { type: 'belt', id: 2 }, { type: 'machine', id: 2 })] as FeedSource['inserters'],
    belts: [belt(1, ['iron-plate', '']), belt(2, ['', 'copper-plate'])] as FeedSource['belts'],
    chests: [] as FeedSource['chests'],
    layout: {
        drop_lanes: [], drop_positions: [], output_lines: [],
        lines: [
            { first: 10, place: 2, belt: 1, lane_lines: [1, 2], pieces: [piece(10, 1)] },
            { first: 20, place: 4, belt: 1, lane_lines: [1, 2], pieces: [piece(20, 9)] },
            { first: 30, place: 3, belt: 2, lane_lines: [1, 2], pieces: [piece(30, 13)] },
            { first: 40, place: 1, belt: null, lane_lines: [1, 2], pieces: [piece(40, 17)] },
        ],
        drills: [{ entity_number: 100, place: 2, drill: 1 }, { entity_number: 101, place: 1, drill: null }],
        inserter_lines: [
            { entity_number: 200, id: 1, held_back: false, source_line: null, sink_line: 10 },
            { entity_number: 201, id: 2, held_back: false, source_line: 20, sink_line: null },
            { entity_number: 202, id: 3, held_back: false, source_line: 30, sink_line: null },
            { entity_number: 203, id: 4, held_back: true, source_line: 40, sink_line: null },
        ],
        held_back: {
            belts: [belt(1, ['', ''])],
            inserters: [inserter(4, { type: 'belt', id: 1 }, { type: 'machine', id: 1 })],
            drills: [drill(1, '')],
        },
        not_clocked: [],
    } as unknown as FeedSource['layout'],
});

/** The paste, with one lane of line 10 filled by the import from its sibling lane's answer */
const filledOn = (lane: 1 | 2): FeedSource => {
    const pasted = paste();
    return { ...pasted, layout: { ...pasted.layout, lines: pasted.layout.lines.map(line => line.first === 10 ? { ...line, filled_lanes: [lane] } : line) } };
};

const ids = (rows: readonly { id: number }[]) => rows.map(row => row.id);

describe('the lists the layout view is given while the import is asked', () => {
    it('no two rows of a list share an id', () => {
        const feed = questionLayoutFeed(paste());
        for (const list of [feed.machines, feed.inserters, feed.belts, feed.chests, feed.drills]) expect(new Set(ids(list)).size).toBe(list.length);
        expect(ids(feed.belts).sort()).toEqual([1, 2, 3, 4]);
        expect(ids(feed.drills).sort()).toEqual([1, 2]);
    });

    it('every inserter\'s belt end names a belt row of the lists', () => {
        const feed = questionLayoutFeed(paste());
        const belt_ids = new Set(ids(feed.belts));
        const ends = feed.inserters.flatMap(it => [it.source, it.sink]).filter(end => end.type === 'belt');
        expect(ends.length).toBe(4);
        for (const end of ends) expect(belt_ids.has(end.id)).toBe(true);
        // the kept inserters are on the place of their line, the held-back one on the place it came with
        expect(feed.inserters.map(it => [it.id, it.source.type === 'belt' ? it.source.id : 0, it.sink.type === 'belt' ? it.sink.id : 0]))
            .toEqual([[1, 0, 2], [2, 4, 0], [3, 3, 0], [4, 1, 0]]);
    });

    it('a belt whose id spans two lines gives two rows, each with its lanes', () => {
        const feed = questionLayoutFeed(paste());
        const rows = feed.belts.filter(row => row.id === 2 || row.id === 4);
        expect(rows.map(row => row.lanes.map(lane => lane.ingredient))).toEqual([[{ name: "iron-plate", quality: "normal" }, null], [{ name: "iron-plate", quality: "normal" }, null]]);
        expect(feed.belts.find(row => row.id === 3)?.lanes.map(lane => lane.ingredient)).toEqual([null, fixtureItem('copper-plate')]);
        expect(feed.belts.find(row => row.id === 1)?.lanes.map(lane => lane.ingredient)).toEqual([null, null]);
    });

    it('a drill takes the place of its drill and the held-back drill keeps its own', () => {
        const feed = questionLayoutFeed(paste());
        expect(feed.drills.map(row => [row.id, row.mined_item_name])).toEqual([[2, fixtureItem('iron-ore')], [1, null]]);
    });

    it('a paste with no chest gives no chest, and no machine of an empty form is drawn', () => {
        const feed = questionLayoutFeed(paste());
        expect(feed.chests).toEqual([]);
        expect(ids(feed.machines)).toEqual([1, 2]);
        expect(questionLayoutFeed({ ...paste(), machines: [] }).machines).toEqual([]);
    });
});

const question = (first: number, lane: 1 | 2, candidates = ['iron-plate', 'copper-plate']): FeedQuestion =>
    ({ key: `lane-item:${first}:${lane}`, kind: 'lane-item', subject: { label: `Belt ${first}`, entity_number: first, lane }, candidates: candidates.map(name => fixtureItem(name)) });
const shownOf = (...questions: FeedQuestion[]) => new Map(questions.map(q => [q.key, q]));

/** The paste of the feed, with the questions that are asked now */
const asking = (...asked: FeedQuestion[]) => ({ ...paste(), questions: asked });

describe('the lanes the layout view edits, from a paste, the questions the panel has shown and the answers', () => {
    it('maps each asked lane of a line to the key of its question, with its candidates, on the belt of the line\'s place', () => {
        const asked = [question(40, 1), question(40, 2, ['steel-plate'])];
        const { belts, keyOf } = questionLanes(asking(...asked), shownOf(...asked), {});
        expect(belts.get(1)?.lanes.map(lane => [lane.id, lane.side, lane.item, lane.candidates])).toEqual([[1, 'left', null, [fixtureItem('iron-plate'), fixtureItem('copper-plate')]], [2, 'right', null, [fixtureItem('steel-plate')]]]);
        expect(keyOf(1, 1)).toEqual({ first: 40, key: 'lane-item:40:1' });
        expect(keyOf(1, 2)).toEqual({ first: 40, key: 'lane-item:40:2' });
        expect(keyOf(9, 1)).toBeNull();
    });

    it('gives a lane that is answered, and no longer asked, its answer as the item and the candidates of its shown question', () => {
        const first = question(40, 1);
        const { belts } = questionLanes(asking(question(40, 2)), shownOf(first, question(40, 2)), { 'lane-item:40:1': { name: "copper-plate", quality: "normal" } });
        expect(belts.get(1)?.lanes.map(lane => [lane.item, lane.candidates])).toEqual([[fixtureItem('copper-plate'), [{ name: "iron-plate", quality: "normal" }, { name: "copper-plate", quality: "normal" }]], [null, [{ name: "iron-plate", quality: "normal" }, { name: "copper-plate", quality: "normal" }]]]);
    });

    it('keeps a lane inferred from its sibling answer editable with the inferred item as default and original candidates', () => {
        // lane 1 of the line is answered; lane 2 was asked in the first round and is inferred now
        const filled = { ...filledOn(2), questions: [], belts: [belt(1, ['copper-plate', 'iron-plate']), belt(2, ['', 'copper-plate'])] as FeedSource['belts'] };
        const { belts } = questionLanes(filled, shownOf(question(10, 1), question(10, 2)), { 'lane-item:10:1': { name: "copper-plate", quality: "normal" } });
        expect(belts.get(2)?.lanes.map(lane => [lane.id, lane.item, lane.candidates])).toEqual([
            [1, fixtureItem('copper-plate'), [fixtureItem('iron-plate'), fixtureItem('copper-plate')]],
            [2, fixtureItem('iron-plate'), [fixtureItem('iron-plate'), fixtureItem('copper-plate')]],
        ]);
    });

    it('keeps lane 1 editable when lane 2 is answered first and lane 1 is inferred', () => {
        const filled = { ...filledOn(1), questions: [], belts: [belt(1, ['iron-plate', 'copper-plate']), belt(2, ['', 'copper-plate'])] as FeedSource['belts'] };
        const { belts } = questionLanes(filled, shownOf(question(10, 1), question(10, 2)), { 'lane-item:10:2': { name: "copper-plate", quality: "normal" } });
        expect(belts.get(2)?.lanes.map(lane => [lane.id, lane.item, lane.candidates])).toEqual([
            [1, fixtureItem('iron-plate'), [fixtureItem('iron-plate'), fixtureItem('copper-plate')]],
            [2, fixtureItem('copper-plate'), [fixtureItem('iron-plate'), fixtureItem('copper-plate')]],
        ]);
    });

    it('keeps non-inferred lanes read-only: drop-fed, empty, or with an unanswered sibling', () => {
        // drop-fed provenance: drop_fed_lanes includes lane 2 even though lane 2 was previously shown and lane 1 answered
        const drop_fed_layout = {
            ...paste().layout,
            lines: paste().layout.lines.map(line => line.first === 10 ? { ...line, drop_fed_lanes: [2] as (1 | 2)[] } : line),
        };
        const drop_fed = { ...paste(), layout: drop_fed_layout, questions: [], belts: [belt(1, ['copper-plate', 'iron-plate']), belt(2, ['', 'copper-plate'])] as FeedSource['belts'] };
        const { belts: drop_fed_belts } = questionLanes(drop_fed as never, shownOf(question(10, 1), question(10, 2)), { 'lane-item:10:1': { name: "copper-plate", quality: "normal" } });
        expect(drop_fed_belts.get(2)?.lanes.map(lane => [lane.id, lane.item, lane.candidates !== null])).toEqual([
            [1, fixtureItem('copper-plate'), true],
            [2, fixtureItem('iron-plate'), false],
        ]);
        // empty sibling lane stays read-only even when lane 1 is answered
        const empty_sibling = { ...paste(), questions: [], belts: [belt(1, ['copper-plate', '']), belt(2, ['', 'copper-plate'])] as FeedSource['belts'] };
        const { belts: empty_belts } = questionLanes(empty_sibling, shownOf(question(10, 1), question(10, 2)), { 'lane-item:10:1': { name: "copper-plate", quality: "normal" } });
        expect(empty_belts.get(2)?.lanes.map(lane => [lane.id, lane.item, lane.candidates !== null])).toEqual([
            [1, fixtureItem('copper-plate'), true],
            [2, null, false],
        ]);
        // sibling unanswered: previously shown lane not currently asked stays read-only
        const { belts: unanswered_belts } = questionLanes(
            { ...paste(), questions: [], belts: [belt(1, ['copper-plate', 'iron-plate']), belt(2, ['', 'copper-plate'])] as FeedSource['belts'] },
            shownOf(question(10, 1), question(10, 2)),
            {},
        );
        expect(unanswered_belts.get(2)?.lanes.map(lane => [lane.id, lane.item, lane.candidates !== null])).toEqual([
            [1, fixtureItem('copper-plate'), false],
            [2, fixtureItem('iron-plate'), false],
        ]);
    });

    it('keeps a lane with an item that the import did not fill read-only, as one fed by the other lane', () => {
        // lane 2 of line 10 holds an item, its sibling is answered, and it is neither drop-fed nor filled
        const other_lane = { ...paste(), questions: [], belts: [belt(1, ['copper-plate', 'iron-plate']), belt(2, ['', 'copper-plate'])] as FeedSource['belts'] };
        const { belts } = questionLanes(other_lane, shownOf(question(10, 1), question(10, 2)), { 'lane-item:10:1': { name: "copper-plate", quality: "normal" } });
        expect(belts.get(2)?.lanes.map(lane => [lane.id, lane.item, lane.candidates !== null])).toEqual([
            [1, fixtureItem('copper-plate'), true],
            [2, fixtureItem('iron-plate'), false],
        ]);
    });

    it('gives a lane with an item and no shown question a fixed item, and a lane with neither no item and no control', () => {
        const { belts } = questionLanes(asking(), shownOf(), {});
        // belt 3 is a line whose lanes are the one lane 2
        expect(belts.get(3)?.lanes.map(lane => [lane.id, lane.item, lane.candidates])).toEqual([[1, null, null], [2, fixtureItem('copper-plate'), null]]);
    });

    describe('the rate of a lane', () => {
        const rateQuestion = (first: number, lane: 1 | 2): FeedQuestion => ({ key: `lane-export:${first}:${lane}`, kind: 'lane-export', subject: { label: 'Belt 1', entity_number: first, lane, item: { name: "iron-plate", quality: "normal" } }, candidates: [] });

        it('gives a lane its rate where its question is shown and asked, empty until it is answered, with the key of that question', () => {
            const asked = [rateQuestion(40, 1)];
            const { belts, rateKeyOf } = questionLanes(asking(...asked), shownOf(...asked), {});
            expect(belts.get(1)?.lanes.map(lane => [lane.id, lane.rate])).toEqual([[1, null], [2, undefined]]);
            expect(rateKeyOf(1, 1)).toEqual({ first: 40, key: 'lane-export:40:1' });
            expect(rateKeyOf(1, 2)).toEqual({ first: 40, key: 'lane-export:40:2' });
            expect(rateKeyOf(9, 1)).toBeNull();
        });

        it('gives a lane that is answered, and no longer asked, the rate answered', () => {
            const { belts } = questionLanes(asking(), shownOf(rateQuestion(40, 1)), { 'lane-export:40:1': '40' });
            expect(belts.get(1)?.lanes.map(lane => lane.rate)).toEqual([40, undefined]);
        });

        it('gives a lane no rate where its question was never shown, or is neither asked nor answered, and leaves the lane\'s item key as it was', () => {
            expect(questionLanes(asking(), shownOf(), {}).belts.get(1)?.lanes.map(lane => lane.rate)).toEqual([undefined, undefined]);
            expect(questionLanes(asking(), shownOf(rateQuestion(40, 1)), {}).belts.get(1)?.lanes.map(lane => lane.rate)).toEqual([undefined, undefined]);
            expect(questionLanes(asking(), shownOf(), {}).keyOf(1, 1)).toEqual({ first: 40, key: 'lane-item:40:1' });
        });

        it('takes an answer that is no positive number for an empty field', () => {
            const asked = [rateQuestion(40, 1)];
            expect(questionLanes(asking(...asked), shownOf(...asked), { 'lane-export:40:1': 'abc' }).belts.get(1)?.lanes[0].rate).toBeNull();
        });
    });

    it('gives each tile a piece covers the direction of the piece: one tile, and two for a piece whose centre is on a tile edge', () => {
        const lines = [{ first: 10, place: 1, belt: null, lane_lines: [1, 2], pieces: [
            { entity_number: 10, x: 0.5, y: 0.5, direction: 4, shape: 'straight' }, { entity_number: 11, x: 2, y: 0.5, direction: 0, shape: null }, { entity_number: 12, x: 4.5, y: 3, direction: 8, shape: null },
        ] }];
        const { belts } = questionLanes({ ...asking(), layout: { ...paste().layout, lines } } as never, shownOf(), {});
        expect([...belts.get(1)!.directions].sort()).toEqual([
            [tileKey(0.5, 0.5), 4], [tileKey(1.5, 0.5), 0], [tileKey(2.5, 0.5), 0], [tileKey(4.5, 2.5), 8], [tileKey(4.5, 3.5), 8],
        ].sort());
    });

    it('has no belt for a line that no inserter end reaches', () => {
        const lines = [{ first: 10, place: 1, belt: null, lane_lines: [1, 2], pieces: [] }];
        expect(questionLanes({ ...asking(), layout: { ...paste().layout, lines } } as never, shownOf(), {}).belts.size).toBe(0);
    });
});

describe('the picture of a selection is the whole paste', () => {
    const whole = madeBuild();
    const cut = madeBuild({ selection: [100, 105, 110] });
    // each row of the feed has a fresh uuid
    const plain = (feed: unknown) => JSON.parse(JSON.stringify(feed, (key, value) => key === '_uuid' ? undefined : value));
    const boundsOf = (feed: ReturnType<typeof questionLayoutFeed>) => feed.machines.map(machine => machine.position);

    it('draws the whole paste at every selection, with the whole\'s ids, so the extent of the picture does not move across picks', () => {
        expect(cut.machines).toHaveLength(3);
        const feed = questionLayoutFeed(pictureOf(cut));
        expect(plain(feed)).toEqual(plain(questionLayoutFeed(pictureOf(whole))));
        expect(feed.machines).toHaveLength(7);
        expect(boundsOf(feed)).toEqual(boundsOf(questionLayoutFeed(whole)));
        // the cut's own lists draw less: that is why the picture is not fed from them
        expect(questionLayoutFeed(cut).machines).toHaveLength(3);
    });

    it('numbers the lines of the picture by the whole paste\'s places, with the cut\'s questions on its lanes', () => {
        const questions = new Map(cut.questions.map(question => [question.key, question] as const));
        expect(questions.size).toBeGreaterThan(0);
        const lanes = questionLanes({ ...pictureOf(cut), questions: cut.questions }, questions, {});
        const whole_lanes = questionLanes({ ...pictureOf(whole), questions: [] }, new Map(), {});
        expect([...lanes.belts.keys()]).toEqual([...whole_lanes.belts.keys()]);
        const asked = cut.questions.find(question => question.kind === 'lane-item')!;
        const place = pictureOf(cut).layout.lines.find(line => line.first === asked.subject.entity_number)!.place;
        expect(lanes.keyOf(place, asked.subject.lane!)).toEqual({ first: asked.subject.entity_number, key: asked.key });
        expect(lanes.belts.get(place)!.lanes.find(lane => lane.id === asked.subject.lane)!.candidates).not.toBeNull();
    });
});

describe('the belt or drill a question is about', () => {
    const at = (key: string): FeedQuestion => {
        const [kind, entity, lane] = key.split(':');
        return { key, kind: kind as FeedQuestion['kind'], subject: { label: key, entity_number: Number(entity), ...(lane && { lane: Number(lane) as 1 | 2 }) }, candidates: [] };
    };
    const routed = (route_pieces?: object[]) => ({
        ...paste().layout, output_lines: [{ first: 10, pieces: [10, 11, 12] }],
        ...(route_pieces && { route_pieces }),
    }) as unknown as FeedSource['layout'];

    it('gives a lane, rate and sharing question the place of the line of its first piece, and a drill question the drill\'s', () => {
        expect(placeOfQuestion(routed(), at('lane-item:30:2'))).toEqual({ kind: 'belt', place: 3, first: 30 });
        expect(placeOfQuestion(routed(), at('lane-export:20:1'))).toEqual({ kind: 'belt', place: 4, first: 20 });
        expect(placeOfQuestion(routed(), at('lane-sharing:40'))).toEqual({ kind: 'belt', place: 1, first: 40 });
        expect(placeOfQuestion(routed(), at('drill-ore:101'))).toEqual({ kind: 'drill', place: 1, first: 101 });
        expect(placeOfQuestion(routed(), at('lane-item:99:1'))).toBeNull();
    });

    it('resolves an output entrance through the route pieces, even on a line that is not an output line', () => {
        const pieces = [{ entity_number: 12, line: 30, kind: 'underground' }, { entity_number: 77, line: 40, kind: 'underground' }];
        expect(placeOfQuestion(routed(pieces), at('output-end:77'))).toEqual({ kind: 'belt', place: 1, first: 40 });
        expect(placeOfQuestion(routed(pieces), at('output-end:12'))).toEqual({ kind: 'belt', place: 3, first: 30 });
    });

    it('falls back to the output lines where the layout has no route pieces', () => {
        expect(placeOfQuestion(routed(), at('output-end:12'))).toEqual({ kind: 'belt', place: 2, first: 10 });
        expect(placeOfQuestion(routed(), at('output-end:77'))).toBeNull();
    });
});
