import { itemRef as fixtureItem } from 'clock-generator/light';
import { describe, expect, it } from 'vitest';
import { placeOfQuestion, questionLayoutFeed, pictureOf, type FeedQuestion, type FeedSource } from './questionLayoutFeed';
import { madeBuild, workerAnswerOfEntities } from '../test/madeBuild';
import { pictureNumberOf } from './selectionIds';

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
        left_out_drills: [],
    } as unknown as FeedSource['layout'],
});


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

    it('a drill onto a belt is drawn at the place of its belt\'s line, and a held-back one at the place it came with', () => {
        const source = paste();
        const onto = (id: number) => ({ type: 'belt' as const, id, drop: { kind: 'side-straight' as const, lane: 2 as const, tile: 2 as const, front_end_position: 6 as const } });
        source.drills = source.drills.map(row => ({ ...row, target: onto(2) }));
        source.layout.held_back.drills = source.layout.held_back.drills.map(row => ({ ...row, target: onto(1) }));
        expect(questionLayoutFeed(source).drills.map(row => row.target)).toEqual([onto(3), onto(1)]);
    });

    it('a paste with no chest gives no chest, and no machine of an empty form is drawn', () => {
        const feed = questionLayoutFeed(paste());
        expect(feed.chests).toEqual([]);
        expect(ids(feed.machines)).toEqual([1, 2]);
        expect(questionLayoutFeed({ ...paste(), machines: [] }).machines).toEqual([]);
    });
});

describe('the numbers of the machines without a row', () => {
    const made = (entity_number: number, x: number, recipe?: string) => ({ entity_number, name: 'assembling-machine-2', position: { x, y: 1.5 }, ...(recipe && { recipe }) });
    // the machines with a recipe are Machine 1 and Machine 2; those without are entities 1, 2 and 9
    const pasted = workerAnswerOfEntities([made(1, 1.5), made(2, 11.5), made(3, 21.5, 'iron-gear-wheel'), made(4, 31.5, 'copper-cable'), made(9, 41.5)]);

    it('are the blueprint\'s where no other machine has it, else the next free one', () => {
        const feed = questionLayoutFeed(pictureOf(pasted));
        expect(ids(feed.machines)).toEqual([1, 2]);
        expect(feed.not_clocked.map(row => [row.entity_number, row.number])).toEqual([[1, 3], [2, 4], [9, 9]]);
    });

    it('are the ones a message uses', () => {
        expect([1, 2, 3, 4, 9].map(number => pictureNumberOf(pasted, number))).toEqual([3, 4, 1, 2, 9]);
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

    it('numbers the lines of the picture by the whole paste\'s places, with the cut\'s questions on them', () => {
        const asked = cut.questions.find(question => question.kind === 'lane-item')!;
        expect(asked).toBeDefined();
        const whole_place = pictureOf(whole).layout.lines.find(line => line.first === asked.subject.entity_number)!.place;
        expect(placeOfQuestion(pictureOf(cut).layout, asked)).toMatchObject({ kind: 'belt', place: whole_place, first: asked.subject.entity_number });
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
