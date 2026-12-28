// The results digest of a blast job: what the clock hash leaves out. clock_sha256 hashes the exported clock's identity; the
// results digest hashes the rest of an alternative's results (its insights, verdict, assessment and strategy), what the
// simulation recorded (the transfer and state transition histories, the clock-only run, the fuel view), both fluid verdicts
// and, for the job, why_not_stable, the selected index and the alternatives' ids. Each component is hashed on its own, so that
// a difference names what moved; results_sha256 is the sha256 of the component lines without `texts`.
//
// A change of wording alone leaves results_sha256 as it is: the texts that a user reads (TEXTS, the label and the description
// of a clock, and the words in the table of an insight) are not in it. The component `texts` hashes the label, the description,
// the insights and the assessment with their words, and for the job why_not_stable, so that compare.py names a change of them.
//
// Values are walked in a canonical order (object keys sorted, Map and Set in entry order, members that are undefined left
// out as JSON does) and fed to the hash in chunks, never built into one string (the histories of processing units are
// hundreds of MB written out). A sealed history is hashed as expandStateTransitionHistory writes it, one entity at a time.
//
// Used by blast.blastrun.ts (blast.sh copies this file beside it); it imports nothing of the engine, so that a worktree
// from before the sealed histories can be measured too.
import { createHash } from 'crypto';

class Sha {
    private hash = createHash('sha256');
    private parts: string[] = [];
    private size = 0;
    private bytes = 0;
    put(text: string) { this.parts.push(text); this.size += text.length; if (this.size > (1 << 20)) this.flush(); }
    private flush() {
        if (!this.parts.length) return;
        const text = this.parts.join('');
        this.bytes += Buffer.byteLength(text);
        this.hash.update(text);
        this.parts = []; this.size = 0;
    }
    done() { this.flush(); return { sha: this.hash.digest('hex'), bytes: this.bytes }; }
}

/** An array whose members are made as they are walked, so that a long list of large members is never all in memory; it hashes as the array does */
export class Lazy {
    constructor(readonly length: number, readonly at: (index: number) => unknown) { }
}

/**
 * The members that hold words for a user: what they say follows from numbers, ids or items that are in the result too (the
 * loss that breaks a clock is in `trial_counts`, a machine's label in its `entity_id`). A text under any other name stays in
 * the digest, such as the reason of a state change with its quantities or the losses not tried: nothing else says it.
 */
const TEXTS: ReadonlySet<string> = new Set(['label', 'title', 'what', 'why', 'explanation', 'text', 'message', 'own_windows_short', 'broken_by']);

const isWords = (key: string, value: unknown): value is string | string[] => TEXTS.has(key)
    && (typeof value === 'string' || (Array.isArray(value) && value.every(it => typeof it === 'string')));

/** Walks a value into the hash. With `facts_only`, words (`isWords`) count as present and a list of them by its length */
function walk(value: unknown, sink: Sha, facts_only: boolean, depth = 0): void {
    switch (typeof value) {
        case 'undefined': sink.put('U'); return;
        case 'boolean': sink.put(value ? 'T' : 'F'); return;
        case 'number': sink.put(Object.is(value, -0) ? 'n-0;' : `n${value};`); return;
        case 'bigint': sink.put(`b${value};`); return;
        case 'string': sink.put(`s${value.length}:${value};`); return;
        case 'function': sink.put(`f<${value.name}>;`); return;
        case 'symbol': sink.put('y;'); return;
    }
    if (value === null) { sink.put('N'); return; }
    if (depth > 200) throw new Error('digest: value nests too deep (a cycle?)');
    if (value instanceof Lazy) {
        sink.put(`[${value.length}:`);
        for (let index = 0; index < value.length; index++) walk(value.at(index), sink, facts_only, depth + 1);
        sink.put(']');
    } else if (Array.isArray(value) || ArrayBuffer.isView(value)) {
        const list = value as ArrayLike<unknown>;
        sink.put(`[${list.length}:`);
        for (let index = 0; index < list.length; index++) walk(list[index], sink, facts_only, depth + 1);
        sink.put(']');
    } else if (value instanceof Map) {
        sink.put(`M${value.size}:`);
        for (const [k, v] of value) { walk(k, sink, facts_only, depth + 1); walk(v, sink, facts_only, depth + 1); }
        sink.put('}');
    } else if (value instanceof Set) {
        sink.put(`S${value.size}:`);
        for (const v of value) walk(v, sink, facts_only, depth + 1);
        sink.put('}');
    } else {
        const object = value as Record<string, unknown>;
        const keys = Object.keys(object).filter(k => object[k] !== undefined).sort();
        sink.put(`{${keys.length}:`);
        for (const k of keys) {
            const member = object[k];
            sink.put(`k${k.length}:${k};`);
            if (facts_only && isWords(k, member)) sink.put(Array.isArray(member) ? `t${member.length};` : 't;');
            else walk(member, sink, facts_only, depth + 1);
        }
        sink.put('}');
    }
}

/** The sha256 of a value in the canonical walk, and how many bytes the walk wrote; `facts_only` leaves out the words a user reads */
export function shaOf(value: unknown, facts_only = false): { sha: string; bytes: number } {
    const sink = new Sha();
    walk(value, sink, facts_only);
    return sink.done();
}

/** Turns a sealed history into its serializable form (expandStateTransitionHistory) */
export type ExpandHistory = (history: any) => any;

/**
 * A history as expandStateTransitionHistory writes it, made one entity at a time while it is hashed. A history that is
 * not sealed (no columns: a build from before them) and anything that is not a history are returned as they are.
 */
export function expandedLazily(history: any, expand: ExpandHistory | undefined): unknown {
    const entities: any[] | undefined = history?.entities;
    if (!expand || !Array.isArray(entities) || !entities.some(entity => entity?.columns !== undefined)) return history;
    return {
        total_duration_ticks: history.total_duration_ticks,
        entities: new Lazy(entities.length, index => expand({ ...history, entities: [entities[index]] }).entities[0]),
    };
}

/** A digest: the sha of every component, and the sha of them all but `texts` */
export interface ResultsDigest {
    results_sha256: string;
    results: Record<string, string>;
}

interface AlternativeDigest extends ResultsDigest {
    fluid_verdicts?: { native?: string; as_built?: string };
}

function digestOf(components: Record<string, unknown>, texts: unknown): ResultsDigest {
    const results: Record<string, string> = {};
    const whole = createHash('sha256');
    for (const name of Object.keys(components)) {
        results[name] = shaOf(components[name], true).sha;
        whole.update(`${name}\t${results[name]}\n`);
    }
    results.texts = shaOf(texts).sha;
    return { results_sha256: whole.digest('hex'), results };
}

/** The numbers in a text, in order: its figures and the numbers of the entities it names ("2 and 3", "Inserter 11", "88.5%") */
const numbersIn = (text: string): string[] => text.match(/\d+(?:\.\d+)?/g) ?? [];

/** An insight without the words that TEXTS does not name. The cells of its table and the names in its swing comparison keep their numbers */
function insightFacts(insight: any): unknown {
    const { table, spare_time, swing_comparison, ...rest } = insight;
    return {
        ...rest,
        ...(table !== undefined && { table: table.rows.map((row: string[]) => row.map(numbersIn)) }),
        ...(swing_comparison !== undefined && { swing_comparison: { ...swing_comparison,
            inserters: swing_comparison.inserters.map(({ label, ...ticks }: any) => ({ ...ticks, numbers: numbersIn(label) })) } }),
        // `machine` is the machine's name in a sentence
        ...(spare_time !== undefined && { spare_time: { ...spare_time, machine: undefined } }),
    };
}

/** The digest of one alternative of generateClockAlternatives' result */
export function digestAlternative(alternative: any, expand: ExpandHistory | undefined): AlternativeDigest {
    const run = alternative.result;
    const native = run.stability_check?.fluid_balance?.verdict;
    const as_built = run.stability_check?.as_built?.fluid_balance?.verdict;
    const { proof_ledger, priced_proof, ...assessment } = alternative.assessment ?? {};
    // Optimizations can step fewer ticks for the same proof. The raw job keeps those costs for measurement.
    const { rerun_ticks: _rerun_ticks, fork_ticks: _fork_ticks, credited_ticks: _credited_ticks, ...proof } = priced_proof ?? {};
    const digest = digestOf({
        insights: alternative.insights?.map(insightFacts),
        verdict: alternative.verdict,
        assessment: proof_ledger === undefined && priced_proof === undefined ? alternative.assessment : assessment,
        ...(proof_ledger !== undefined && { proof_ledger }),
        ...(priced_proof !== undefined && { priced_proof: proof }),
        // absent from a build from before it (undefined hashes the same on both sides of a before and after)
        strategy: alternative.strategy,
        transfer_history: run.serializable_transfer_history,
        state_transition_history: expandedLazily(run.serializable_state_transition_history, expand),
        clock_only_run: run.clock_only_run && {
            ...run.clock_only_run,
            state_transition_history: expandedLazily(run.clock_only_run.state_transition_history, expand),
        },
        // its history too as the serializable form writes it, so an engine that numbers its reasons by the process's reason
        // table and one that gives the history a table of its own hash the same
        fuel_consumption_view: run.fuel_consumption_view && {
            ...run.fuel_consumption_view,
            state_transition_history: expandedLazily(run.fuel_consumption_view.state_transition_history, expand),
        },
        ...(native !== undefined && { fluid_balance: native }),
        ...(as_built !== undefined && { as_built_fluid_balance: as_built }),
    }, { label: alternative.label, description: alternative.description, insights: alternative.insights, assessment });
    return native === undefined && as_built === undefined ? digest : { ...digest, fluid_verdicts: { native, as_built } };
}

/** The digest of what belongs to the job and no alternative: why_not_stable, the selected index and the ids */
export function digestJob(generated: any): ResultsDigest {
    return digestOf({
        why_not_stable: generated.why_not_stable,
        selected_index: generated.selected_index,
        ids: generated.alternatives.map((alternative: any) => alternative.id),
    }, generated.why_not_stable);
}
