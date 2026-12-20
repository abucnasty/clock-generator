import { isItemRef, ItemMap, type ItemRef } from "../../data/item-ref";
import type { ProofLedgerRow, RecoveryProof } from "./proof-ledger";

export type ReturnWitnessKind = "machines" | "hands" | "lanes";
export type ReturnWitnessPart = "long_run" | "recovery";

export interface ReturnWitnessItemCount {
    item: ItemRef;
    count: number;
}

export interface ReturnWitnessMachine {
    entity_id: string;
    copy: number;
    inputs: ReturnWitnessItemCount[];
    outputs: ReturnWitnessItemCount[];
    crafting_progress: number;
    productivity_progress: number;
}

export interface ReturnWitnessHand {
    inserter_id: string;
    copy: number;
    item?: ItemRef;
    count: number;
}

export interface ReturnWitnessLane {
    belt_id: number;
    lane: 1 | 2;
    items: ReturnWitnessItemCount[];
}

export interface ReturnWitnessPartialCopyPart {
    branch: string;
    sink: string;
    product: string;
    share: number;
}

export interface ReturnWitnessPartialCopy {
    copy: number;
    parts: ReturnWitnessPartialCopyPart[];
}

export type ReturnWitnessScope =
    | { kind: "single_copy"; copy: 1 }
    | {
        kind: "copies";
        copies_run: number;
        reading: number;
        layout_index: number;
        copies: number[];
        judged_copies: number[];
        copies_not_judged?: number[];
        partial_copies?: ReturnWitnessPartialCopy[];
    };

export interface ReturnWitness {
    clock: string;
    ledger_index: number;
    part: ReturnWitnessPart;
    loss?: string;
    plan_index?: number;
    copies_run?: number;
    exact: boolean;
    scope: ReturnWitnessScope;
    bins: {
        from: number;
        to: number;
        bin_ticks: number;
        period_ticks: number;
    };
    machines: ReturnWitnessMachine[];
    hands: ReturnWitnessHand[];
    lanes: ReturnWitnessLane[];
    covered: ReturnWitnessKind[];
}

interface CoreWitnessState {
    machines: ReturnWitnessMachine[];
    hands: ReturnWitnessHand[];
    lanes: ReturnWitnessLane[];
    covered: ReturnWitnessKind[];
}

interface CoreReturnWitness extends CoreWitnessState {
    bins: ReturnWitness["bins"];
}

/** Shared compact wire state: holds raw JSON until materialized for a listed alternative. */
interface StoredWitnessState {
    json: string;
    copies: number[];
    parsed?: CoreWitnessState;
}

interface StoredWireWitness {
    bins: ReturnWitness["bins"];
    state: StoredWitnessState;
}

interface StoredRowWitness {
    box: StoredWireWitness;
    scope: ReturnWitnessScope;
}

const wire_witnesses = new WeakMap<object, StoredWireWitness>();
const row_witnesses = new WeakMap<ProofLedgerRow, StoredRowWitness>();
export const row_layouts = new WeakMap<RecoveryProof, { reading: number; layout_index: number }>();

export const SINGLE_COPY_SCOPE: ReturnWitnessScope = { kind: "single_copy", copy: 1 };

const MAX_INTERN_ENTRIES = 4096;
let interned_items = new ItemMap<ItemRef>();
const interned_ids = new Map<string, string>();
const interned_states = new Map<string, StoredWitnessState>();
const interned_item_counts = new Map<string, ReturnWitnessItemCount>();
const interned_hands = new Map<string, ReturnWitnessHand>();
const interned_lanes = new Map<string, ReturnWitnessLane>();
const interned_machines = new Map<string, ReturnWitnessMachine>();
const interned_covered = new Map<string, ReturnWitnessKind[]>();

/**
 * Ends the sharing of the witnesses made so far: each cache above is emptied, so that no state, string or object is held
 * after a generation (or a pricing) ends. What a published witness holds stays with it, and a stored state stays with
 * its proof object while that lives (`wire_witnesses` is weak).
 */
export function releaseReturnWitnessInterning(): void {
    interned_items = new ItemMap<ItemRef>();
    interned_ids.clear();
    interned_states.clear();
    interned_item_counts.clear();
    interned_hands.clear();
    interned_lanes.clear();
    interned_machines.clear();
    interned_covered.clear();
}

function internItem(item: ItemRef): ItemRef {
    const existing = interned_items.get(item);
    if (existing !== undefined) return existing;
    const canonical: ItemRef = { name: item.name, quality: item.quality };
    interned_items.set(canonical, canonical);
    return canonical;
}

function internId(id: string): string {
    const existing = interned_ids.get(id);
    if (existing !== undefined) return existing;
    if (interned_ids.size >= MAX_INTERN_ENTRIES) interned_ids.clear();
    interned_ids.set(id, id);
    return id;
}

function internIn<T>(cache: Map<string, T>, key: string, make: () => T): T {
    const existing = cache.get(key);
    if (existing !== undefined) return existing;
    if (cache.size >= MAX_INTERN_ENTRIES) cache.clear();
    const created = make();
    cache.set(key, created);
    return created;
}

function internStateBox(json: string, copies: number[]): StoredWitnessState {
    const existing = interned_states.get(json);
    if (existing !== undefined) return existing;
    if (interned_states.size >= MAX_INTERN_ENTRIES) interned_states.clear();
    const created: StoredWitnessState = { json, copies };
    interned_states.set(json, created);
    return created;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isNum(value: unknown): value is number {
    return typeof value === "number" && Number.isFinite(value);
}

function isWitnessKind(value: unknown): value is ReturnWitnessKind {
    return value === "machines" || value === "hands" || value === "lanes";
}

function isRawItemCounts(value: unknown): value is ReturnWitnessItemCount[] {
    if (!Array.isArray(value)) return false;
    for (let i = 0; i < value.length; i++) {
        const entry = value[i];
        if (!isRecord(entry) || !isItemRef(entry.item) || !isNum(entry.count)) return false;
    }
    return true;
}

function isRawWitnessState(value: unknown): value is CoreWitnessState {
    if (!isRecord(value)) return false;
    const { machines, hands, lanes, covered } = value;
    if (!Array.isArray(machines) || !Array.isArray(hands) || !Array.isArray(lanes) || !Array.isArray(covered)) {
        return false;
    }
    for (let i = 0; i < machines.length; i++) {
        const m = machines[i];
        if (!isRecord(m) || typeof m.entity_id !== "string" || !isNum(m.copy)
            || !isRawItemCounts(m.inputs) || !isRawItemCounts(m.outputs)
            || !isNum(m.crafting_progress) || !isNum(m.productivity_progress)) {
            return false;
        }
    }
    for (let i = 0; i < hands.length; i++) {
        const h = hands[i];
        if (!isRecord(h) || typeof h.inserter_id !== "string" || !isNum(h.copy) || !isNum(h.count)) return false;
        if (h.item !== undefined && !isItemRef(h.item)) return false;
    }
    for (let i = 0; i < lanes.length; i++) {
        const l = lanes[i];
        if (!isRecord(l) || !isNum(l.belt_id) || (l.lane !== 1 && l.lane !== 2) || !isRawItemCounts(l.items)) {
            return false;
        }
    }
    for (let i = 0; i < covered.length; i++) {
        if (!isWitnessKind(covered[i])) return false;
    }
    return true;
}

function isRawCoreReturnWitness(value: unknown): value is CoreReturnWitness {
    if (!isRecord(value)) return false;
    const { bins } = value;
    if (!isRecord(bins) || !isNum(bins.from) || !isNum(bins.to) || !isNum(bins.bin_ticks) || !isNum(bins.period_ticks)) {
        return false;
    }
    return isRawWitnessState(value);
}

function distinctCopiesOf(raw: CoreWitnessState): number[] {
    const seen = new Set<number>();
    for (let i = 0; i < raw.machines.length; i++) seen.add(raw.machines[i].copy);
    for (let i = 0; i < raw.hands.length; i++) seen.add(raw.hands[i].copy);
    return [...seen].sort((a, b) => a - b);
}

function itemCountKey(ic: ReturnWitnessItemCount): string {
    return `${ic.item.name}\0${ic.item.quality}\0${ic.count}`;
}

function internItemCounts(items: readonly ReturnWitnessItemCount[]): { list: ReturnWitnessItemCount[]; key: string } {
    const list = new Array<ReturnWitnessItemCount>(items.length);
    let key = "";
    for (let i = 0; i < items.length; i++) {
        const ic = items[i];
        const k = itemCountKey(ic);
        if (i > 0) key += ";";
        key += k;
        list[i] = internIn(interned_item_counts, k, () => ({ item: internItem(ic.item), count: ic.count }));
    }
    return { list, key };
}

function parseAndIntern(state: StoredWitnessState): CoreWitnessState | undefined {
    if (state.parsed !== undefined) return state.parsed;
    const raw: unknown = JSON.parse(state.json);
    if (!isRawWitnessState(raw)) return undefined;

    const machines = new Array<ReturnWitnessMachine>(raw.machines.length);
    for (let i = 0; i < raw.machines.length; i++) {
        const m = raw.machines[i];
        const inputs = internItemCounts(m.inputs);
        const outputs = internItemCounts(m.outputs);
        const key = `${m.entity_id}\0${m.copy}\0${m.crafting_progress}\0${m.productivity_progress}\0${inputs.key}\0${outputs.key}`;
        machines[i] = internIn(interned_machines, key, () => ({
            entity_id: internId(m.entity_id),
            copy: m.copy,
            inputs: inputs.list,
            outputs: outputs.list,
            crafting_progress: m.crafting_progress,
            productivity_progress: m.productivity_progress,
        }));
    }

    const hands = new Array<ReturnWitnessHand>(raw.hands.length);
    for (let i = 0; i < raw.hands.length; i++) {
        const h = raw.hands[i];
        const item = h.item;
        const key = item === undefined
            ? `${h.inserter_id}\0${h.copy}\0\0${h.count}`
            : `${h.inserter_id}\0${h.copy}\0${item.name}\0${item.quality}\0${h.count}`;
        hands[i] = internIn(interned_hands, key, () => (item === undefined
            ? { inserter_id: internId(h.inserter_id), copy: h.copy, count: h.count }
            : { inserter_id: internId(h.inserter_id), copy: h.copy, item: internItem(item), count: h.count }));
    }

    const lanes = new Array<ReturnWitnessLane>(raw.lanes.length);
    for (let i = 0; i < raw.lanes.length; i++) {
        const l = raw.lanes[i];
        const items = internItemCounts(l.items);
        const key = `${l.belt_id}\0${l.lane}\0${items.key}`;
        lanes[i] = internIn(interned_lanes, key, () => ({
            belt_id: l.belt_id,
            lane: l.lane,
            items: items.list,
        }));
    }

    const covered_key = raw.covered.join(",");
    const covered = internIn(interned_covered, covered_key, () => [...raw.covered]);
    const parsed: CoreWitnessState = { machines, hands, lanes, covered };
    state.parsed = parsed;
    state.json = "";
    return parsed;
}

export function rememberWireWitness(target: object | undefined, raw: unknown): void {
    if (target === undefined || raw === undefined || raw === null) return;
    if (!isRawCoreReturnWitness(raw)) return;
    const state_json = JSON.stringify({
        machines: raw.machines,
        hands: raw.hands,
        lanes: raw.lanes,
        covered: raw.covered,
    });
    const state = internStateBox(state_json, distinctCopiesOf(raw));
    wire_witnesses.set(target, {
        bins: {
            from: raw.bins.from,
            to: raw.bins.to,
            bin_ticks: raw.bins.bin_ticks,
            period_ticks: raw.bins.period_ticks,
        },
        state,
    });
}

interface CopyShareInput {
    copy: number;
    part?: {
        shares: readonly {
            branch: string;
            sink: string;
            product: string;
            share: number;
        }[];
    };
}

function copiesScopeOf(
    witness: StoredWireWitness,
    copies_run: number,
    at: { reading: number; layout_index: number },
    copy_entries: readonly CopyShareInput[],
    copies_not_judged?: readonly number[],
): ReturnWitnessScope {
    const partial_copies: ReturnWitnessPartialCopy[] = copy_entries
        .filter((entry): entry is CopyShareInput & { part: NonNullable<CopyShareInput["part"]> } => entry.part !== undefined)
        .map(entry => ({
            copy: entry.copy,
            parts: entry.part.shares.map(({ branch, sink, product, share }) => ({ branch, sink, product, share })),
        }));
    return {
        kind: "copies",
        copies_run,
        reading: at.reading,
        layout_index: at.layout_index,
        copies: witness.state.copies,
        judged_copies: copy_entries.map(entry => entry.copy),
        ...(copies_not_judged !== undefined && copies_not_judged.length > 0 && { copies_not_judged: [...copies_not_judged] }),
        ...(partial_copies.length > 0 && { partial_copies }),
    };
}

export function attachRowWitness(row: ProofLedgerRow, source: object | undefined, scope: ReturnWitnessScope): void {
    if (row.status !== "proved" || row.part === "first_span" || source === undefined) return;
    const box = wire_witnesses.get(source);
    if (box === undefined) return;
    row_witnesses.set(row, { box, scope });
}

export function attachRecoveryWitness(
    row: ProofLedgerRow,
    source: object | undefined,
    copies_run: number | undefined,
    at: { reading: number; layout_index: number } | undefined,
    copies: readonly CopyShareInput[] | null | undefined,
    copies_not_judged: readonly number[] | undefined,
): void {
    if (row.status !== "proved" || source === undefined) return;
    if (copies_run === undefined) {
        attachRowWitness(row, source, SINGLE_COPY_SCOPE);
        return;
    }
    if (at === undefined) return;
    const raw_witness = wire_witnesses.get(source);
    if (raw_witness !== undefined) {
        attachRowWitness(row, source, copiesScopeOf(raw_witness, copies_run, at, copies ?? [], copies_not_judged));
    }
}

export function materializeReturnWitnesses(
    clock: string,
    ledger: readonly ProofLedgerRow[],
    prior?: readonly ReturnWitness[],
): ReturnWitness[] | undefined {
    const prior_by_index = prior === undefined ? undefined : new Map(prior.map(entry => [entry.ledger_index, entry]));
    const witnesses: ReturnWitness[] = [];
    for (let ledger_index = 0; ledger_index < ledger.length; ledger_index++) {
        const row = ledger[ledger_index];
        if (row.status !== "proved" || row.part === "first_span") continue;
        const stored = row_witnesses.get(row);
        const state = stored === undefined ? undefined : parseAndIntern(stored.box.state);
        const source = state !== undefined && stored !== undefined
            ? { scope: stored.scope, bins: stored.box.bins, ...state }
            : prior_by_index?.get(ledger_index);
        if (source === undefined) continue;
        witnesses.push({
            clock,
            ledger_index,
            part: row.part,
            ...(row.part === "recovery" && {
                loss: row.loss,
                plan_index: row.plan_index,
                ...(row.copies_run !== undefined && { copies_run: row.copies_run }),
            }),
            exact: row.evidence.drift_per_repeat === 0,
            scope: source.scope,
            bins: source.bins,
            machines: source.machines,
            hands: source.hands,
            lanes: source.lanes,
            covered: source.covered,
        });
    }
    return witnesses.length > 0 ? witnesses : undefined;
}
