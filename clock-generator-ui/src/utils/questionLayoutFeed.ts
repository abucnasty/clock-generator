import * as O from 'fp-ts/Option';
import type { ItemRef } from "clock-generator/light";
import type { ImportInputs, ImportQuestion } from 'clock-generator/browser';
import {
    createDefaultConfig,
    type BeltFormData,
    type ChestFormData,
    type DrillFormData,
    type InserterFormData,
    type MachineFormData,
} from '@/utils/configForm/formData';
import type { PastedBlueprint, PastedWhole } from '../worker/types';
import { leftOutDrillText, notClockedText } from './blueprintPaste';
import type { NotClockedRow } from './layoutOf';
import { applyPaste } from './pastePreview';
import { notClockedNumbers } from './selectionIds';

/** What the picture is drawn from: the whole paste's lists and layout, whatever the selection is. */
export const pictureOf = (pasted: PastedBlueprint): PastedWhole => pasted.whole ?? pasted;

/** The five lists that the layout view draws, and the machines and drills it marks as not clocked and as left out */
interface LayoutFeed {
    machines: MachineFormData[];
    inserters: InserterFormData[];
    belts: BeltFormData[];
    chests: ChestFormData[];
    drills: DrillFormData[];
    not_clocked: NotClockedRow[];
    left_out_drills: NotClockedRow[];
}

/** What the feed reads of a pasted blueprint */
export type FeedSource = Pick<PastedBlueprint, 'machines' | 'drills' | 'inserters' | 'belts' | 'chests' | 'layout'>;

const EVERY_LIST = { machines: true, drills: true, inserters: true, belts: true, chests: true, target: false } as const;

/**
 * The lists the layout view is given while a pasted blueprint is asked about. They share one numbering, the one the questions
 * use: a belt is its line's place and a drill is its drill's place, so a belt that a question names is the belt that is drawn.
 * Each line has a belt row of its own (a belt of the lists that spans lines is copied for each), the belt ends of the inserters
 * and drills are on the place of their line, and the rows that the open questions keep out of the lists come in as they are. The lists are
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
    // a drill drops onto a belt of one line
    const place_of_belt = new Map(lines.flatMap(line => line.belt === null ? [] : [[line.belt, line.place] as const]));
    const drills = pasted.drills.map(drill => ({
        ...drill, id: place_of_drill.get(drill.id) ?? drill.id,
        target: drill.target.type === 'belt' ? { ...drill.target, id: place_of_belt.get(drill.target.id) ?? drill.target.id } : drill.target,
    }));
    const empty_form = { ...createDefaultConfig(), machines: [] };
    const made = applyPaste(empty_form, {
        machines: pasted.machines,
        drills,
        inserters: [...inserters, ...held_back.inserters],
        belts: [...belts, ...held_back.belts],
        chests: pasted.chests,
        guidance: O.none,
        suggested_target: O.none,
    }, EVERY_LIST);
    const numbers = notClockedNumbers(pasted);
    const not_clocked = pasted.layout.not_clocked.map(row => ({ ...row, number: numbers.get(row.entity_number), words: notClockedText(row.code) }));
    const left_out_drills = pasted.layout.left_out_drills.map(row => ({ ...row, words: leftOutDrillText(row.code, row.reason) }));
    return { machines: made.machines, inserters: made.inserters, belts: made.belts, chests: made.chests, drills: [...made.drills?.configs ?? [], ...held_back.drills.map(drill => ({ ...drill, _uuid: crypto.randomUUID() }))], not_clocked, left_out_drills };
}

/** What the lanes read of a question */
export type FeedQuestion = Pick<ImportQuestion, 'key' | 'kind' | 'subject' | 'candidates'>;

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
