// The comparison tool's join (CEB-1), outside the generator: the preflight's obligations against the rows the checker
// publishes (`CheckedLaneRow`), by Watson's lane key (belt/lane), with every outcome kept apart (a stopped check, a missing
// feature, a lane outside the model, a one-copy skip, an absent output run, a missing spacing, an unsupported feed). No
// outcome other than a completed pickup check takes a step label. And the receipt contract: only a registered, complete,
// unbroken chain to a run of the exact scope, lane and identity resolves to `pass` or `fail`; anything else is `unknown`.
// It reads published values only and wraps nothing of the generator.
import { createHash } from 'crypto';
import type { CheckedLaneRow } from '../../src/crafting/checked-lanes';
import { terminalRanOnGraph, type PreflightResult, type PreflightScope, type PreflightScopeCheck } from '../../src/crafting/preflight/verification-preflight';

type Lanes = Extract<PreflightResult, { lanes: unknown }>;
const keyOf = (row: { belt_id: number; lane: number }) => `${row.belt_id}/${row.lane}`;

/** What one checker call published: its rows, whether one copy held, and what is known of its run */
export interface PublishedCall {
    rows: readonly CheckedLaneRow[];
    held: boolean;
    /** The stop of the check, where it stopped: `check_stopped` or `missing_feature` */
    stopped?: { code: string };
    /** Whether the copies were run, and the lanes the run ran */
    simulated?: boolean;
    ran?: readonly string[];
    /** The run's output-line statuses, where it has them (not published yet: TCK request) */
    lines?: readonly { inserter: number; copy: number; status: string }[];
}

export type JoinReason = 'missing_spacing' | 'one_copy_failed' | 'unsupported_feed' | 'capacity' | 'stopped' | 'graph' | 'hand_section'
    | 'no_output_run' | 'not_modelled' | 'pickup';

export interface JoinedRow {
    k: string;
    method: string;
    code: string;
    reason: JoinReason;
    /** Whether the row may carry `copy_spacing_assumed`: a completed pickup check on a lane with an assumed step */
    step_eligible: boolean;
    assumed_order: boolean;
}

const codeOf = (row: CheckedLaneRow): string => ('reason' in row.state ? row.state.reason.code : undefined) ?? row.state.kind;
const methodOf = (codes: readonly string[]): string => codes[0] === 'unresolved_lane' ? 'unknown' : codes[0];

/**
 * Joins one call's published rows to the obligations. Throws on a row with no obligation or an obligation with no row: an
 * unexplained join is a failure of the comparison, never a pass.
 */
export function joinCall(preflight: Lanes, call: PublishedCall): { rows: JoinedRow[]; graph: [string, string, boolean][] } {
    const expected = new Map<string, { role: string | null; method: string; step?: number }>(preflight.obligations.map(o =>
        [keyOf(o), { role: o.role, method: methodOf(o.requirements.map(r => r.code)), step: o.assumed_step_tiles }]));
    const terminals = Array.isArray(preflight.terminals) ? preflight.terminals : [];
    const graph = new Set<string>();
    for (const terminal of terminals) {
        if (!terminalRanOnGraph(terminal, call.lines)) continue;
        graph.add(keyOf(terminal));
        if (!expected.has(keyOf(terminal))) expected.set(keyOf(terminal), { role: 'output', method: 'conditional_graph' });
    }
    if (new Set(call.rows.map(keyOf)).size !== call.rows.length) throw new Error('a lane has two rows');
    const rows: JoinedRow[] = [];
    for (const row of call.rows) {
        const k = keyOf(row), o = expected.get(k), code = codeOf(row);
        if (o === undefined) throw new Error(`extra ${k}`);
        const output = o.role === 'output', ran = call.simulated === true && (call.ran?.includes(k) ?? false), stopped = call.stopped;
        let reason: JoinReason, accept: string[];
        if (o.method === 'taker_spacing_unknown') [reason, accept] = ['missing_spacing', ['taker_spacing_unknown']];
        else if (!call.held) [reason, accept] = ['one_copy_failed', ['one_copy_does_not_hold']];
        else if (!output && o.method === 'build_drops_onto_belt') [reason, accept] = ['unsupported_feed', ['build_drops_onto_belt']];
        else if (output && !graph.has(k) && o.method !== 'judged_output_required') [reason, accept] = ['capacity', ['rate_fits', 'drops_more_than_lane_carries', 'drop_rate_unknown']];
        else if (stopped !== undefined) [reason, accept] = ['stopped', [stopped.code === 'missing_feature' ? 'missing_feature' : 'check_stopped']];
        else if (output) [reason, accept] = call.simulated ? [graph.has(k) ? 'graph' : 'hand_section', ['holds', 'join_full']] : ['no_output_run', ['output_belt_not_run']];
        else if (!ran) [reason, accept] = ['not_modelled', ['lane_not_in_model']];
        else [reason, accept] = ['pickup', ['short', 'takes_less', 'holds']];
        if (!accept.includes(code)) throw new Error(`unexplained ${k}: ${code} for ${reason} (${o.method})`);
        rows.push({ k, method: o.method, code, reason, step_eligible: o.step !== undefined && ran && stopped === undefined && reason === 'pickup',
            assumed_order: o.method === 'within_copy_order_assumed' });
        expected.delete(k);
    }
    if (expected.size > 0) throw new Error(`missing ${[...expected.keys()]}`);
    return { rows, graph: terminals.map(t => [keyOf(t), t.line, graph.has(keyOf(t))]) };
}

// The receipt contract (pass, fail or unknown), with the tool's own hash: the generator issues no receipt.
const sha = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const named = (x: unknown): x is string => typeof x === 'string' && x.trim().length > 0;

/** A scope bound to its source (the hash of the config it is read from), and its id */
export function boundScope(scope: PreflightScope, source: string): PreflightScope & { source: string; scope_id: string } {
    const body = { source, ...scope };
    return { ...body, scope_id: sha(body) };
}

export interface ReceiptIdentity { engine: string; policy: string; clock: string; config: string; candidate: string; method: string; run: string }

/**
 * The binding a receipt for one lane of one scope must name, or null where no receipt can stand for it: a scope whose id
 * does not match its body, a lane that waits for no judgement, an assumption, no takers, a method the lane does not need,
 * an identity with a blank field
 */
export function requestReceipt(scope: ReturnType<typeof boundScope>, lane: PreflightScopeCheck, identity: ReceiptIdentity): string | null {
    const { scope_id, ...body } = scope;
    if (!named(scope_id) || scope_id !== sha(body) || !scope.checks.includes(lane) || lane.why !== 'awaiting_judgement'
        || lane.assumptions.length > 0 || !lane.taker_ids?.length || !(lane.required_checks as readonly string[]).includes(identity.method)) return null;
    if (!(['engine', 'policy', 'clock', 'config', 'candidate', 'method', 'run'] as const).every(k => named(identity[k]))) return null;
    return sha([identity.engine, identity.policy, identity.config, identity.clock, identity.candidate, identity.method, identity.run,
        scope_id, lane.belt_id, lane.lane]);
}

export type ReceiptNode = { kind: 'run'; binding: string; outcome: string; complete: boolean }
    | { kind: 'proof'; binding: string; source: string; complete: boolean; outcome?: string };

/** What a reference resolves to under the expected binding: the run's own `pass` or `fail`, else `unknown` */
export function resolveReceipt(expected: string | null, reference: string, lookup: ReadonlyMap<string, ReceiptNode>): 'pass' | 'fail' | 'unknown' {
    if (!expected || !named(reference)) return 'unknown';
    const seen = new Set<string>();
    let ref = reference;
    for (let depth = 0; depth < 64; depth++) {
        if (seen.has(ref)) return 'unknown';
        seen.add(ref);
        const node = lookup.get(ref);
        if (!node || sha(node) !== ref || node.binding !== expected || node.complete !== true) return 'unknown';
        if (node.kind === 'run') return node.outcome === 'pass' || node.outcome === 'fail' ? node.outcome : 'unknown';
        if (node.kind !== 'proof' || !named(node.source) || node.outcome !== undefined) return 'unknown';
        ref = node.source;
    }
    return 'unknown';
}

export const receiptHash = sha;
