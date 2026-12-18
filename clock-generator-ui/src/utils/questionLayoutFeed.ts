import * as O from 'fp-ts/Option';
import { isItemRef, type ItemRef } from "clock-generator/light";
import type { ImportInputs, ImportQuestion } from 'clock-generator/browser';
import type { BeltFormData, ChestFormData, DrillFormData, InserterFormData, MachineFormData } from '../hooks/useConfigForm';
import type { PastedBlueprint, PastedWhole } from '../worker/types';
import { createDefaultConfig } from './configForm/formData';
import { tileKey, type LaneEditorBelt, type LaneEditorLane } from './layoutLanes';
import { notClockedText } from './blueprintPaste';
import type { NotClockedRow } from './layoutOf';
import { applyPaste } from './pastePreview';

/** What the picture is drawn from: the whole paste's lists and layout, whatever the selection is. */
export const pictureOf = (pasted: PastedBlueprint): PastedWhole => pasted.whole ?? pasted;

/** The five lists that the layout view draws, and the machines it marks as not clocked */
interface LayoutFeed {
    machines: MachineFormData[];
    inserters: InserterFormData[];
    belts: BeltFormData[];
    chests: ChestFormData[];
    drills: DrillFormData[];
    not_clocked: NotClockedRow[];
}

/** What the feed reads of a pasted blueprint */
export type FeedSource = Pick<PastedBlueprint, 'machines' | 'drills' | 'inserters' | 'belts' | 'chests' | 'layout'>;

const EVERY_LIST = { machines: true, drills: true, inserters: true, belts: true, chests: true, target: false } as const;

/**
 * The lists the layout view is given while a pasted blueprint is asked about. They share one numbering, the one the questions
 * use: a belt is its line's place and a drill is its drill's place, so a belt that a question names is the belt that is drawn.
 * Each line has a belt row of its own (a belt of the lists that spans lines is copied for each), the inserters' belt ends are
 * on the place of their line, and the rows that the open questions keep out of the lists come in as they are. The lists are
 * made on an empty form, never on the open build, so no row of the open build is drawn. They go to the view only.
 */
export function questionLayoutFeed(pasted: FeedSource): LayoutFeed {
    const { lines, drills: drill_places, inserter_lines, held_back } = pasted.layout;
    const place_of_line = new Map(lines.map(line => [line.first, line.place]));
    const belt_by_id = new Map(pasted.belts.map(belt => [belt.id, belt]));
    const belts = lines.flatMap(line => {
        const row = line.belt === null ? undefined : belt_by_id.get(line.belt);
        return row === undefined ? [] : [{ ...row, id: line.place }];
    });
    const place_of_drill = new Map(drill_places.flatMap(drill => drill.drill === null ? [] : [[drill.drill, drill.place] as const]));
    const lines_of_inserter = new Map(inserter_lines.filter(row => !row.held_back).map(row => [row.id, row]));
    const inserters = pasted.inserters.map(inserter => {
        const row = lines_of_inserter.get(inserter.id ?? 0);
        const pointed = <End extends { type: string; id: number }>(end: End, first: number | null | undefined): End => {
            const place = first === null || first === undefined ? undefined : place_of_line.get(first);
            return end.type === 'belt' && place !== undefined ? { ...end, id: place } : end;
        };
        return { ...inserter, source: pointed(inserter.source, row?.source_line), sink: pointed(inserter.sink, row?.sink_line) };
    });
    const empty_form = { ...createDefaultConfig(), machines: [] };
    const made = applyPaste(empty_form, {
        machines: pasted.machines,
        drills: pasted.drills.map(drill => ({ ...drill, id: place_of_drill.get(drill.id) ?? drill.id })),
        inserters: [...inserters, ...held_back.inserters],
        belts: [...belts, ...held_back.belts],
        chests: pasted.chests,
        guidance: O.none,
        suggested_target: O.none,
    }, EVERY_LIST);
    const not_clocked = pasted.layout.not_clocked.map(row => ({ ...row, words: notClockedText(row.code) }));
    return { machines: made.machines, inserters: made.inserters, belts: made.belts, chests: made.chests, drills: [...made.drills?.configs ?? [], ...held_back.drills.map(drill => ({ ...drill, _uuid: crypto.randomUUID() }))], not_clocked };
}

/** What the lanes read of a question */
export type FeedQuestion = Pick<ImportQuestion, 'key' | 'kind' | 'subject' | 'candidates'>;

/** The lanes of the lines of a pasted blueprint, for the layout view's lane editor */
interface QuestionLanes {
    /** By belt id of the lists of `questionLayoutFeed`, which is the place of the line */
    belts: ReadonlyMap<number, LaneEditorBelt>;
    /** The line, by its first piece, and the key of the question of a lane of a belt of the view; null for a belt that is none */
    keyOf(beltId: number, lane: number): { first: number; key: string } | null;
    /** The same for the question of the lane's rate */
    rateKeyOf(beltId: number, lane: number): { first: number; key: string } | null;
}

/** The tiles a piece covers: one at a whole tile's centre, and two across a tile's edge (a splitter, a loader) */
const tilesOf = (x: number, y: number): [number, number][] => {
    const around = (at: number) => Number.isInteger(at) ? [at - 0.5, at + 0.5] : [Math.floor(at) + 0.5];
    return around(x).flatMap(column => around(y).map((row): [number, number] => [column, row]));
};

/** What the lanes of a line are read from: the belt rows, and the lines and held-back rows of the layout */
interface LaneSource {
    belts: readonly { id: number; lanes: readonly { ingredient: ItemRef | null }[] }[];
    layout: Pick<FeedSource['layout'], 'lines' | 'held_back'>;
}

/**
 * The item on a belt line's physical lane, from the pasted belt row (or held-back belt row).
 */
function laneItemOf(pasted: LaneSource, line: FeedSource['layout']['lines'][number], lane: 1 | 2): ItemRef | null {
    const row = line.belt === null
        ? pasted.layout.held_back.belts.find(belt => belt.id === line.place)
        : pasted.belts.find(belt => belt.id === line.belt);
    const at = line.lane_lines?.indexOf(lane) ?? -1;
    return at < 0 ? null : row?.lanes[at]?.ingredient ?? null;
}

/** The item the import gives a physical lane of the line that starts at `first`; null where none is known */
export function laneItemAt(pasted: LaneSource, first: number, lane: 1 | 2): ItemRef | null {
    const line = pasted.layout.lines.find(candidate => candidate.first === first);
    return line === undefined ? null : laneItemOf(pasted, line, lane);
}

/** The pieces of the whole paste's belt network, where the import gives them (display only), by what the question model reads */
interface RoutedPieces {
    route_pieces?: readonly { entity_number: number; line: number }[];
}

/** The belt or drill a question is about, by the place the picture prints and the first piece (or the drill) the key names */
export interface QuestionPlace {
    kind: 'belt' | 'drill';
    place: number;
    /** The first piece of the belt's line, or the drill's entity number */
    first: number;
}

/**
 * Where a question is on the picture. A lane, rate or sharing question names the first piece of its line; an output-end
 * question names its entrance, whose line the route pieces give (an entrance downstream of a splitter or a side-load too),
 * else the output line that holds it. Null where the picture has no such belt or drill.
 */
export function placeOfQuestion(layout: Pick<FeedSource['layout'], 'lines' | 'drills' | 'output_lines'> & RoutedPieces, question: Pick<FeedQuestion, 'kind' | 'subject'>): QuestionPlace | null {
    const number = question.subject.entity_number;
    if (question.kind === 'drill-ore') {
        const drill = layout.drills.find(candidate => candidate.entity_number === number);
        return drill === undefined ? null : { kind: 'drill', place: drill.place, first: number };
    }
    const first = question.kind !== 'output-end' ? number
        : layout.route_pieces !== undefined ? layout.route_pieces.find(piece => piece.entity_number === number)?.line
            : layout.output_lines.find(line => line.pieces.includes(number))?.first;
    const line = first === undefined ? undefined : layout.lines.find(candidate => candidate.first === first);
    return line === undefined ? null : { kind: 'belt', place: line.place, first: line.first };
}

/**
 * Shared eligibility for an inferred external input sibling lane: when a previously shown `lane-item` question is no
 * longer asked and not explicitly answered, its sibling lane IS explicitly answered, and the engine filled the lane with
 * the one item left by that answer (`filled_lanes`), return its inferred belt-lane item so both Questions and the layout popover keep
 * it editable with that default.
 */
export function inferredLaneDefault(pasted: LaneSource, question: FeedQuestion, answers: ImportInputs['answers']): ItemRef | null {
    if (question.kind !== 'lane-item' || question.subject.lane === undefined) return null;
    if (answers[question.key] !== undefined) return null;
    const lane = question.subject.lane;
    const sibling_key = `lane-item:${question.subject.entity_number}:${3 - lane}`;
    if (answers[sibling_key] === undefined) return null;
    const line = pasted.layout.lines.find(candidate => candidate.first === question.subject.entity_number);
    if (line === undefined || line.filled_lanes?.includes(lane) !== true) return null;
    return laneItemOf(pasted, line, lane);
}

/**
 * The lanes of each belt line that an inserter end reaches, as the layout view's lane editor reads them. Lane 1 of a line is
 * the left side of the way it runs, lane 2 the right. A lane is edited where the panel has shown its question and the
 * question is asked now, has an answer, or was inferred from its sibling lane's answer; the answer (or inferred item) is its
 * item then, else the item the import gives it. A lane that has an item and no such question is fixed (the import filled it),
 * and a lane with neither has no item and no control.
 */
export function questionLanes(pasted: FeedSource & Pick<PastedBlueprint, 'questions'>, shown: ReadonlyMap<string, FeedQuestion>, answers: ImportInputs["answers"]): QuestionLanes {
    const { lines } = pasted.layout;
    const asked = new Set(pasted.questions.map(question => question.key));
    const keys = new Map<string, { first: number; key: string }>();
    const rate_keys = new Map<string, { first: number; key: string }>();
    const belts = new Map<number, LaneEditorBelt>();
    for (const line of lines) {
        if (line.pieces.length === 0) continue;
        const lanes = ([1, 2] as const).map((lane): LaneEditorLane => {
            const key = `lane-item:${line.first}:${lane}`;
            keys.set(`${line.place}:${lane}`, { first: line.first, key });
            const question = shown.get(key);
            const answer = answers[key];
            const inferred = question === undefined ? null : inferredLaneDefault(pasted, question, answers);
            const edited = question !== undefined && (asked.has(key) || answer !== undefined || inferred !== null);
            const given = laneItemOf(pasted, line, lane);
            const item = edited && (answer === null || isItemRef(answer)) ? answer : inferred ?? given;
            // a lane is given a rate where its rate question was shown and is asked now or has an answer
            const rate_key = `lane-export:${line.first}:${lane}`;
            rate_keys.set(`${line.place}:${lane}`, { first: line.first, key: rate_key });
            const rated = shown.has(rate_key) && (asked.has(rate_key) || answers[rate_key] !== undefined);
            const rate_answer = answers[rate_key];
            const typed = rate_answer == null || isItemRef(rate_answer) ? NaN : Number(rate_answer);
            const rate = rated ? (Number.isFinite(typed) && typed > 0 ? typed : null) : undefined;
            return { id: lane, side: lane === 1 ? 'left' : 'right', item, candidates: edited ? question.candidates.filter(isItemRef) : null, ...(rate !== undefined && { rate }) };
        });
        const directions = new Map(line.pieces.flatMap(piece => tilesOf(piece.x, piece.y).map(([x, y]) => [tileKey(x, y), piece.direction] as const)));
        belts.set(line.place, { lanes, directions });
    }
    return { belts, keyOf: (belt_id, lane) => keys.get(`${belt_id}:${lane}`) ?? null, rateKeyOf: (belt_id, lane) => rate_keys.get(`${belt_id}:${lane}`) ?? null };
}
