/**
 * One model for the confirm dialog of a pasted blueprint: the drawing, the editor, Find a belt and Review all read the same
 * table of question keys. Nothing here writes an answer: a default or an inferred lane stays unanswered, and every move to
 * another subject is the user's (Next, a jump or Back), never a side effect of an answer or a recheck.
 */
import { isBlockingQuestion, isItemRef, sameItem, type ItemRef } from 'clock-generator/light';
import type { ImportCutLane, ImportInputs, ImportLayout, ImportQuestion } from 'clock-generator/browser';
import { inferredLaneDefault, laneItemAt, placeOfQuestion, type QuestionPlace } from './questionLayoutFeed';
import { lineAtPlace } from './selectionIds';

type Answers = ImportInputs['answers'];
type Answer = Answers[string];

/**
 * A placed piece of the whole paste's belt network, as far as this model reads it. The import adds these to its layout for
 * display only (`ImportLayout.route_pieces`); the fields are typed loosely, so the engine's own type fits them.
 */
interface SessionRoutePiece {
    entity_number: number;
    /** The first piece of its line (`LayoutLine.first`) */
    line: number;
    kind: string;
    x: number;
    y: number;
    width: number;
    height: number;
    /** 0 north, 4 east, 8 south, 12 west */
    direction: number;
    shape?: string;
    reached?: true;
}

/**
 * The import's layout with its optional display geometry: the route pieces and the unpaired output entrances, which an older
 * import does not give. Without route pieces an entrance is found on the output lines and a belt's stretch on its pieces.
 */
export type SessionLayout = ImportLayout & {
    route_pieces?: readonly SessionRoutePiece[];
    unpaired_output_entrances?: readonly number[];
};

type BeltRows = readonly { id: number; lanes: readonly { ingredient: ItemRef | null; lane_end?: { kind: string } }[] }[];

/**
 * What the model reads of a pasted blueprint. `layout`, `questions` and `selection` are the selected result's: they decide
 * what still applies and give the lanes' items (inference, a rate's item). `picture` is the whole paste (`pictureOf`, with the
 * route pieces the dialog keeps per paste): it only places each key on the drawing; where it is left out, the selected
 * result is the picture too.
 */
export interface SessionSource {
    layout: SessionLayout;
    belts: BeltRows;
    questions: readonly ImportQuestion[];
    selection: { lanes: readonly ImportCutLane[] } | null;
    picture?: { layout: SessionLayout; belts: BeltRows };
}

const pictureOfSource = (source: SessionSource) => source.picture ?? source;

// ---------------------------------------------------------------------------------------------------------------------
// Lane sides on the picked stretch

type Heading = 'north' | 'east' | 'south' | 'west';

/** Where the two lanes of a belt are on the screen, on the stretch they were picked on */
interface LaneSides {
    /** The side of lane 1 and the side of lane 2; null where no side can be placed */
    sides: readonly [string, string] | null;
    heading: Heading | null;
}

/** Lane 1 is on the left as you face the way the belt runs. 0 north, 4 east, 8 south, 12 west; anything else has no side. */
export function laneSides(direction: number | null): LaneSides {
    switch (direction) {
        case 4: return { sides: ['top', 'bottom'], heading: 'east' };
        case 12: return { sides: ['bottom', 'top'], heading: 'west' };
        case 0: return { sides: ['screen left', 'screen right'], heading: 'north' };
        case 8: return { sides: ['screen right', 'screen left'], heading: 'south' };
        default: return { sides: null, heading: null };
    }
}

const DIRECTIONS = new Set([0, 4, 8, 12]);

/** The piece a visit reads the lane sides from, with the turn of a curve that is the only piece there is */
interface StretchReference {
    entity_number: number;
    x: number;
    y: number;
    direction: number;
    /** A curve's incoming and outgoing way; the physical side stays the same lane through it */
    turn?: { from: number; to: number };
}

/** A curve's incoming way: a left turn came from the way to the right of where it goes, a right turn from the left */
const incoming = (direction: number, shape: string) => (direction + (shape === 'left' ? 4 : 12)) % 16;

/**
 * The reference of a belt's stretch: the piece a direct pick lands on, else a straight piece (one an inserter reaches first,
 * then by entity number), else a curve by its outgoing way. A splitter, underground or loader counts as straight. Null where
 * the line has no placed piece with a direction.
 */
export function referenceOf(layout: { route_pieces?: readonly SessionRoutePiece[]; lines: SessionLayout['lines'] }, first: number, pick?: { x: number; y: number }): StretchReference | null {
    const routed = layout.route_pieces?.filter(piece => piece.line === first) ?? [];
    const pieces = (routed.length > 0 ? routed
        : (layout.lines.find(line => line.first === first)?.pieces ?? []).map(piece => ({ ...piece, width: 1, height: 1, shape: piece.shape ?? undefined, reached: true as const })))
        .filter(piece => DIRECTIONS.has(piece.direction));
    const of = (piece: (typeof pieces)[number]): StretchReference => ({
        entity_number: piece.entity_number, x: piece.x, y: piece.y, direction: piece.direction,
        ...(piece.shape === 'left' || piece.shape === 'right' ? { turn: { from: incoming(piece.direction, piece.shape), to: piece.direction } } : {}),
    });
    if (pick !== undefined) {
        const picked = pieces.find(piece => Math.abs(piece.x - pick.x) <= piece.width / 2 && Math.abs(piece.y - pick.y) <= piece.height / 2);
        if (picked !== undefined) return of(picked);
    }
    const curved = (piece: (typeof pieces)[number]) => piece.shape === 'left' || piece.shape === 'right';
    const ranked = [...pieces].sort((a, b) => Number(curved(a)) - Number(curved(b)) || Number(b.reached === true) - Number(a.reached === true) || a.entity_number - b.entity_number);
    return ranked.length === 0 ? null : of(ranked[0]);
}

/**
 * The lane pair of the belt printed as `place`: its line, the reference of its stretch and the sides of its lanes. With
 * `pick`, the stretch is the one picked on the map, so a bent belt keeps the way and sides the map shows there.
 */
export function beltPair(layout: SessionLayout, place: number, pick?: { x: number; y: number }): (LaneSides & { place: number; first: number; reference: StretchReference | null }) | null {
    const first = lineAtPlace({ layout }, place);
    if (first === null) return null;
    const reference = referenceOf(layout, first, pick);
    return { place, first, reference, ...laneSides(reference?.direction ?? null) };
}

// ---------------------------------------------------------------------------------------------------------------------
// The key table

type SessionKind = ImportQuestion['kind'] | 'lane-supply';

/** Where a value came from and whether the user can change it; no probability is made up */
type SessionSourceState = 'open' | 'answered' | 'inferred' | 'default' | 'fixed' | 'conflict';

export interface SessionRow {
    /** The importer's key: `drill-ore:<drill>`, `lane-item:<line>:<lane>`, `lane-export:<line>:<lane>`, `lane-sharing:<line>`, `output-end:<entrance>`, `lane-supply:<line>:<lane>` */
    key: string;
    kind: SessionKind;
    /** The belt or drill by its printed place; place null where the picture has no such belt or drill */
    subject: QuestionPlace | { kind: 'belt' | 'drill'; place: null; first: number };
    lane?: 1 | 2;
    entrance?: number;
    /** The question as last shown; none for a supply */
    question?: ImportQuestion;
    /** What the import uses: the answer, else the default, the inferred item or the capacity */
    value: Answer | number | undefined;
    /** The user's own answer, where there is one (accepted or not: see `source`) */
    override: Answer | undefined;
    /** The item a rate field depends on: the lane's item of a `lane-export` or `lane-supply`; a draft typed for another item does not apply */
    item?: ItemRef | null;
    candidates: readonly (ItemRef | string)[];
    source: SessionSourceState;
    /** An unresolved required key: counted once, and it keeps Import off */
    blocking: boolean;
    editable: boolean;
}

/** The number of answers Import still needs: the blocking questions, never every question asked */
export const unresolvedCount = (questions: readonly Pick<ImportQuestion, 'default_answer'>[]): number => questions.filter(isBlockingQuestion).length;

const positiveRate = (answer: Answer | undefined): number | null => {
    if (answer === undefined || answer === null || isItemRef(answer)) return null;
    const rate = Number(answer);
    return Number.isFinite(rate) && rate > 0 ? rate : null;
};

/**
 * The table every view reads: one row per key the panel has shown (`seen`, reconciled with `reconcileSeen`) and per supply
 * the cut offers. A default or an inferred lane is resolved without an answer; a conflict is open until it is answered again.
 */
export function sessionRows(source: SessionSource, seen: ReadonlyMap<string, ImportQuestion>, answers: Answers): SessionRow[] {
    const asked = new Map(source.questions.map(question => [question.key, question]));
    const picture = pictureOfSource(source);
    const rows: SessionRow[] = [];
    for (const [key, shown] of seen) {
        const question = asked.get(key) ?? shown;
        const is_asked = asked.has(key);
        const override = answers[key];
        // the lanes' items are the selected result's; the picture only places the key
        const inferred = !is_asked && question.kind === 'lane-item' ? inferredLaneDefault(source, question, answers) : null;
        // a key the import still asks is not accepted, whatever was typed: it stays open (or conflicting, or at its default)
        // until a reply stops asking it. A default applies untouched, asked or not (an entrance whose answer was just taken
        // away is not asked until the recheck).
        const state: SessionSourceState = is_asked ? (question.feed_conflict !== undefined ? 'conflict' : question.default_answer !== undefined ? 'default' : 'open')
            : override !== undefined ? 'answered'
                : question.default_answer !== undefined ? 'default'
                    : inferred !== null ? 'inferred' : 'fixed';
        rows.push({
            key, kind: question.kind,
            subject: placeOfQuestion(picture.layout, question) ?? placeOfQuestion(source.layout, question)
                ?? { kind: question.kind === 'drill-ore' ? 'drill' : 'belt', place: null, first: question.subject.entity_number },
            ...(question.subject.lane !== undefined && { lane: question.subject.lane }),
            ...(question.kind === 'output-end' && { entrance: question.subject.entity_number }),
            question,
            // an accepted explicit null (no item) is an answer too
            value: state === 'answered' ? override : question.default_answer ?? inferred ?? undefined,
            override,
            ...(question.kind === 'lane-export' && { item: question.subject.item ?? null }),
            candidates: question.candidates,
            source: state,
            blocking: is_asked && isBlockingQuestion(question),
            editable: state !== 'fixed',
        });
    }
    for (const lane of source.selection?.lanes ?? []) {
        if (lane.supply_key === undefined) continue;
        const override = answers[lane.supply_key];
        const typed = positiveRate(override);
        rows.push({
            key: lane.supply_key, kind: 'lane-supply',
            subject: { kind: 'belt', place: lane.place, first: lane.line }, lane: lane.lane, item: lane.item,
            value: typed ?? lane.capacity, override, candidates: [],
            source: typed === null ? 'default' : 'answered', blocking: false, editable: true,
        });
    }
    return rows;
}

// ---------------------------------------------------------------------------------------------------------------------
// Retention after a recheck

/** Whether a shown question that the import no longer asks is still the user's to edit, by the selected result's geometry */
function stillApplies(source: SessionSource, question: ImportQuestion, answers: Answers, copies: number): boolean {
    const { layout } = source;
    const number = question.subject.entity_number;
    const answered = answers[question.key] !== undefined;
    const line = layout.lines.find(candidate => candidate.first === number);
    const lane = question.subject.lane;
    switch (question.kind) {
        case 'drill-ore': return answered && layout.drills.some(drill => drill.entity_number === number);
        // one copy shares nothing: the answer goes with the copies that asked it
        case 'lane-sharing': return answered && line !== undefined && copies > 1;
        case 'lane-item':
            return line !== undefined && lane !== undefined && line.drop_fed_lanes?.includes(lane) !== true
                && (answered || inferredLaneDefault(source, question, answers) !== null);
        case 'lane-export': {
            if (!answered || line === undefined || lane === undefined) return false;
            // an export states no end: the import gave this lane one, as a by-product's, and asks it no rate
            const row = line.belt === null ? layout.held_back.belts.find(belt => belt.id === line.place) : source.belts.find(belt => belt.id === line.belt);
            if (row?.lanes[line.lane_lines?.indexOf(lane) ?? -1]?.lane_end?.kind === 'infinite') return false;
            // the rate depends on the lane's item: a changed or unknown item drops it
            const item_answer = answers[`lane-item:${number}:${lane}`];
            const item = isItemRef(item_answer) ? item_answer : laneItemAt(source, number, lane);
            return item !== null && (question.subject.item === undefined || sameItem(item, question.subject.item));
        }
        case 'output-end':
            return layout.unpaired_output_entrances !== undefined ? layout.unpaired_output_entrances.includes(number)
                : layout.output_lines.some(output => output.pieces.includes(number));
    }
}

/**
 * The shown questions of one selection to keep after a reply: every question asked now, as the import gives it, and each
 * earlier one that still applies (its drill, line, lane, item or entrance is still there). `stale` lists the answers to
 * drop: those of this selection's shown keys that no longer apply, and of the supplies the previous cut offered
 * (`previousSupplies`) that the current one does not, and every sharing answer once the setpoint has one copy (`copies`).
 * Answers of other selections are left alone. A question missing from the reply proves nothing by itself.
 */
export function reconcileSeen(seen: ReadonlyMap<string, ImportQuestion>, source: SessionSource, answers: Answers,
    previous_supplies: readonly string[] = [], copies = Number.POSITIVE_INFINITY): { seen: Map<string, ImportQuestion>; stale: string[] } {
    const kept = new Map(source.questions.map(question => [question.key, question]));
    for (const [key, question] of seen) {
        if (!kept.has(key) && stillApplies(source, question, answers, copies)) kept.set(key, question);
    }
    const supplies = new Set((source.selection?.lanes ?? []).flatMap(lane => lane.supply_key === undefined ? [] : [lane.supply_key]));
    const sharing_stale = copies <= 1 ? Object.keys(answers).filter(key => key.startsWith('lane-sharing:')) : [];
    const stale = [...seen.keys(), ...previous_supplies.filter(key => !supplies.has(key)), ...sharing_stale]
        .filter(key => answers[key] !== undefined && !kept.has(key) && !supplies.has(key));
    return { seen: kept, stale: [...new Set(stale)] };
}

/** Whether the import read this lane's answer: a belt row that holds another item, or none, shows that it did not */
function usesLaneAnswer(source: SessionSource, question: ImportQuestion, answers: Answers): boolean {
    const answer = answers[question.key];
    const { entity_number: first, lane } = question.subject;
    const line = source.layout.lines.find(candidate => candidate.first === first);
    if (answer === undefined || lane === undefined || line === undefined || line.belt === null) return true;
    const item = laneItemAt(source, first, lane);
    return isItemRef(answer) ? item !== null && sameItem(item, answer) : item === null;
}

/**
 * The shown questions of a selection, with the lane items asked under another selection of the paste (`others`) for a belt
 * this selection has too: the user can still change what they answered there, and the lane that answer filled. The current
 * result decides, as in `reconcileSeen`, and an answer it does not use (a lane the whole paste leaves empty) is not added. For the table only: they are not kept as shown here, so none of their answers is
 * dropped with this selection. Gives `seen` itself where there is none to add.
 */
export function withLanesSeenElsewhere(seen: ReadonlyMap<string, ImportQuestion>, others: Iterable<ReadonlyMap<string, ImportQuestion>>,
    source: SessionSource, answers: Answers): ReadonlyMap<string, ImportQuestion> {
    const added = new Map<string, ImportQuestion>();
    const asked = new Set(source.questions.map(question => question.key));
    // a belt with a lane still asked has no belt row yet, but the selection has it
    const on_belt = new Set([...source.layout.lines.filter(line => line.belt !== null).map(line => line.first),
        ...source.questions.filter(question => question.kind === 'lane-item').map(question => question.subject.entity_number)]);
    // a belt with both lanes answered with nothing has no belt row either: it is here where an inserter of the selection reaches it
    for (const line of source.layout.lines) {
        if (line.belt === null && line.pieces.length > 0 && [1, 2].some(lane => answers[`lane-item:${line.first}:${lane}`] === null)) on_belt.add(line.first);
    }
    for (const other of others) {
        for (const [key, question] of other) {
            if (question.kind === 'lane-item' && !seen.has(key) && !added.has(key) && !asked.has(key) && on_belt.has(question.subject.entity_number)
                && stillApplies(source, question, answers, Number.POSITIVE_INFINITY) && usesLaneAnswer(source, question, answers)) added.set(key, question);
        }
    }
    return added.size === 0 ? seen : new Map([...seen, ...added]);
}

// ---------------------------------------------------------------------------------------------------------------------
// Stops and Next

/** `items` holds the supplies of the belt's lanes too */
export type BeltPart = 'items' | 'rates' | 'sharing' | 'end';

/** A place the editor shows: one belt part holds both lanes of a belt */
export type Stop =
    | { kind: 'scope' }
    | { kind: 'product' }
    | { kind: 'drill'; place: number }
    | { kind: 'belt'; place: number; part: BeltPart }
    /** A key the picture cannot place; still reachable by its text */
    | { kind: 'key'; key: string }
    | { kind: 'review' }
    | { kind: 'settings' };

export interface StopState {
    stop: Stop;
    keys: readonly string[];
    /** It holds an unresolved key or a rate entry that keeps Import off */
    open: boolean;
}

const PART_OF: Record<SessionKind, BeltPart | null> = {
    'drill-ore': null, 'lane-item': 'items', 'lane-export': 'rates', 'lane-sharing': 'sharing', 'output-end': 'end', 'lane-supply': 'items',
};
const PARTS: readonly BeltPart[] = ['items', 'rates', 'sharing', 'end'];
const STOP_RANK: Record<Stop['kind'], number> = { scope: 0, product: 1, drill: 2, belt: 3, key: 4, review: 5, settings: 6 };

function stopOf(row: SessionRow): Stop {
    if (row.subject.place === null) return { kind: 'key', key: row.key };
    if (row.kind === 'drill-ore') return { kind: 'drill', place: row.subject.place };
    return { kind: 'belt', place: row.subject.place, part: PART_OF[row.kind]! };
}

/** Scope, product, drills by place, then belts by place with items before rates before sharing, then keys with no place */
function compareStops(a: Stop, b: Stop): number {
    const rank = STOP_RANK[a.kind] - STOP_RANK[b.kind];
    if (rank !== 0) return rank;
    if (a.kind === 'drill' && b.kind === 'drill') return a.place - b.place;
    if (a.kind === 'belt' && b.kind === 'belt') return a.place - b.place || PARTS.indexOf(a.part) - PARTS.indexOf(b.part);
    if (a.kind === 'key' && b.kind === 'key') return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
    return 0;
}

const sameStop = (a: Stop | null, b: Stop | null): boolean => a !== null && b !== null && a.kind === b.kind && compareStops(a, b) === 0;

/** The rows that hold up Next: an unresolved required key, or a rate entry that keeps Import off. An untouched supply never does. */
export function openRowsOf(rows: readonly SessionRow[], blocking_drafts: readonly string[]): SessionRow[] {
    const drafts = new Set(blocking_drafts);
    return rows.filter(row => row.blocking || drafts.has(row.key));
}

/** The stops of the table in their order, each open where a row in it holds up Next */
export function stopsOf(rows: readonly SessionRow[], blocking_drafts: readonly string[] = []): StopState[] {
    const open = new Set(openRowsOf(rows, blocking_drafts));
    const stops = new Map<string, { stop: Stop; keys: string[]; open: boolean }>();
    for (const row of rows) {
        const stop = stopOf(row);
        const id = JSON.stringify(stop);
        const known = stops.get(id) ?? stops.set(id, { stop, keys: [], open: false }).get(id)!;
        known.keys.push(row.key);
        known.open ||= open.has(row);
    }
    return [...stops.values()].sort((a, b) => compareStops(a.stop, b.stop));
}

/**
 * Where Next goes from `current`: the first open stop after it, else (wrapping once) the first open stop before it. Valid
 * defaults, inferred lanes and optional fields are not open, so they are skipped. Null where nothing else is open.
 */
export function nextStop(stops: readonly StopState[], current: Stop | null): { stop: Stop; wrapped: boolean } | null {
    const open = stops.filter(state => state.open && !sameStop(state.stop, current));
    if (open.length === 0) return null;
    const after = current === null ? open[0] : open.find(state => compareStops(state.stop, current) > 0);
    return after !== undefined ? { stop: after.stop, wrapped: false } : { stop: open[0].stop, wrapped: true };
}

// ---------------------------------------------------------------------------------------------------------------------
// Visits and Back

interface ViewBox { x: number; y: number; zoom: number }
export type ReviewFilter = 'open' | 'inferred' | 'defaults' | 'all';

/** What a visit restores on Back: the subject, the reference tile, the camera, the list filter and the Review scroll */
interface Visit {
    stop: Stop;
    reference: { x: number; y: number } | null;
    view: ViewBox | null;
    filter: ReviewFilter;
    review_scroll: number;
}

interface Navigation {
    current: Visit;
    /** The earlier visits, the last one most recent */
    history: readonly Visit[];
}

type VisitPatch = Partial<Omit<Visit, 'stop'>>;

export const openVisit = (stop: Stop): Navigation => ({ current: { stop, reference: null, view: null, filter: 'all', review_scroll: 0 }, history: [] });

/** A change within the visit (a pick of a reference tile, a pan, a filter, a scroll): no history */
export const updateVisit = (navigation: Navigation, patch: VisitPatch): Navigation => ({ ...navigation, current: { ...navigation.current, ...patch } });

/** A deliberate move to another subject; the visit it leaves goes on the history. The same subject only updates the visit. */
export function jump(navigation: Navigation, stop: Stop, patch: VisitPatch = {}): Navigation {
    if (sameStop(navigation.current.stop, stop)) return updateVisit(navigation, patch);
    return { current: { ...navigation.current, stop, reference: null, ...patch }, history: [...navigation.history, navigation.current] };
}

/** Next: waits while the current stop is open, and otherwise moves to the next open stop, if any */
export function advance(navigation: Navigation, stops: readonly StopState[]): Navigation {
    if (stops.some(state => state.open && sameStop(state.stop, navigation.current.stop))) return navigation;
    const next = nextStop(stops, navigation.current.stop);
    return next === null ? navigation : jump(navigation, next.stop);
}

export const canGoBack = (navigation: Navigation): boolean => navigation.history.length > 0;

/** Back to the visit before; the answers are not touched */
export function goBack(navigation: Navigation): Navigation {
    if (!canGoBack(navigation)) return navigation;
    return { current: navigation.history[navigation.history.length - 1], history: navigation.history.slice(0, -1) };
}

// ---------------------------------------------------------------------------------------------------------------------
// Drafts of rate fields

export interface DraftContext { paste: string; scope: string }
export interface RateDraft { text: string; error: string | null }
/** The rate fields' kept entries, by key and the item the field depends on */
export interface DraftAccess {
    get(key: string, item: ItemRef | null): RateDraft | null;
    set(key: string, item: ItemRef | null, draft: RateDraft | null): void;
}
export type DraftStore = ReadonlyMap<string, RateDraft & { context: DraftContext; key: string; item: string | null }>;

const itemId = (item: ItemRef | null | undefined) => item == null ? null : `${item.name}:${item.quality}`;

/** A draft belongs to its paste, scope, field key and the item the field depends on */
export const draftKey = (context: DraftContext, key: string, item: ItemRef | null): string => JSON.stringify([context.paste, context.scope, key, itemId(item)]);

export const withDraft = (store: DraftStore, context: DraftContext, key: string, item: ItemRef | null, draft: RateDraft): DraftStore =>
    new Map(store).set(draftKey(context, key, item), { ...draft, context, key, item: itemId(item) });

export function withoutDraft(store: DraftStore, context: DraftContext, key: string, item: ItemRef | null): DraftStore {
    const next = new Map(store);
    next.delete(draftKey(context, key, item));
    return next;
}

/**
 * The rate fields whose kept entry keeps Import off: an entry with a problem, in this paste and scope, on a rate field that
 * still applies with the same item. A key that is already open is counted with the questions, not again here.
 */
export function blockingDraftKeys(store: DraftStore, context: DraftContext, rows: readonly SessionRow[]): string[] {
    const by_key = new Map(rows.map(row => [row.key, row]));
    const keys = new Set<string>();
    for (const draft of store.values()) {
        if (draft.error === null || draft.context.paste !== context.paste || draft.context.scope !== context.scope) continue;
        const row = by_key.get(draft.key);
        if (row === undefined || row.blocking || (row.kind !== 'lane-export' && row.kind !== 'lane-supply')) continue;
        if (draft.item !== itemId(row.item)) continue;
        keys.add(draft.key);
    }
    return [...keys].sort();
}
