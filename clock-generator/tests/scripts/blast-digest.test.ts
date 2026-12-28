// The results digest of a blast job (scripts/blast/blast.digest.ts): the canonical walk, and the lazy expansion of a sealed history.
import { describe, expect, it } from 'vitest';
import { reasonId } from '../../src/state/reason-table';
import { factorioStateCode, statusCode } from '../../src/state/status-codes';
import { type CompactStateTransitionHistory, expandStateTransitionHistory } from '../../src/crafting/sequence/compact-history';
import { digestAlternative, digestJob, expandedLazily, Lazy, shaOf } from '../../scripts/blast/blast.digest';

const columnsOf = (transitions: [number, string, string, string][], states: [number, string][] = []) => {
    return {
        tick: Int32Array.from(transitions, row => row[0]), from: Uint8Array.from(transitions, row => statusCode(row[1])),
        to: Uint8Array.from(transitions, row => statusCode(row[2])), reason: Uint32Array.from(transitions, row => reasonId(row[3])),
        state_tick: Int32Array.from(states, row => row[0]), state: Uint8Array.from(states, row => factorioStateCode(row[1])),
    };
};

const history: CompactStateTransitionHistory = {
    total_duration_ticks: 100,
    entities: [
        {
            entity_id: 'machine:1', entity_type: 'machine', label: 'Machine 1', source: undefined, sink: undefined, items: [{ name: "gear", quality: "normal" }],
            initial_status: 'WORKING', initial_factorio_state: 'working',
            columns: columnsOf([[10, 'WORKING', 'OUTPUT_FULL', 'digest test: output full'], [40, 'OUTPUT_FULL', 'WORKING', 'digest test: taken']],
                [[0, 'working'], [10, 'full_output'], [40, 'working']]),
        },
        {
            entity_id: 'inserter:2', entity_type: 'inserter', label: 'Inserter 2',
            source: { entity_id: 'machine:1', entity_type: 'machine', label: 'Machine 1' },
            sink: { entity_id: 'chest:1', entity_type: 'chest', label: 'Chest 1' }, items: [{ name: "gear", quality: "normal" }],
            initial_status: 'IDLE', initial_factorio_state: 'unknown',
            columns: columnsOf([[20, 'IDLE', 'PICKUP', 'digest test: output full'], [20, 'PICKUP', 'SWING', 'digest test: hand full']]),
        },
    ],
};

describe('the canonical walk', () => {
    it('does not depend on the order of keys, and leaves out what is undefined', () => {
        expect(shaOf({ a: 1, b: [1, 2], c: undefined }).sha).toBe(shaOf({ b: [1, 2], a: 1 }).sha);
        expect(shaOf({ a: 1 }).sha).not.toBe(shaOf({ a: 2 }).sha);
        expect(shaOf([1, 2]).sha).not.toBe(shaOf([2, 1]).sha);
    });

    it('tells apart what JSON would not', () => {
        expect(shaOf('1').sha).not.toBe(shaOf(1).sha);
        expect(shaOf(new Map([[1, 2]])).sha).not.toBe(shaOf([[1, 2]]).sha);
        expect(shaOf(new Set([1])).sha).not.toBe(shaOf([1]).sha);
        expect(shaOf(-0).sha).not.toBe(shaOf(0).sha);
        expect(shaOf(null).sha).not.toBe(shaOf(undefined).sha);
    });

    it('hashes a lazy list as the array it makes', () => {
        expect(shaOf(new Lazy(3, index => ({ index }))).sha).toBe(shaOf([{ index: 0 }, { index: 1 }, { index: 2 }]).sha);
    });
});

describe('a sealed history', () => {
    it('hashes as its serializable form, made one entity at a time', () => {
        const lazy = expandedLazily(history, expandStateTransitionHistory);
        expect(lazy).not.toBe(history);
        expect(shaOf(lazy).sha).toBe(shaOf(expandStateTransitionHistory(history)).sha);
    });

    it('is left as it is where it is not sealed or there is no way to expand it', () => {
        const plain = { total_duration_ticks: 5, entities: [{ entity_id: 'a', transitions: [] }] };
        expect(expandedLazily(plain, expandStateTransitionHistory)).toBe(plain);
        expect(expandedLazily(history, undefined)).toBe(history);
        expect(expandedLazily(undefined, expandStateTransitionHistory)).toBeUndefined();
    });
});

describe('the digest of an alternative and of a job', () => {
    const alternative = (change: Record<string, unknown> = {}, run: Record<string, unknown> = {}) => ({
        id: 'x', label: 'L', description: 'D', insights: [{ text: 'i' }], verdict: 'stable', assessment: { holds: true },
        result: { serializable_transfer_history: { entities: [] }, serializable_state_transition_history: history,
            clock_only_run: { transfer_history: { entities: [] }, state_transition_history: history }, ...run },
        ...change,
    });

    it('names the component that moved, and only it', () => {
        const base = digestAlternative(alternative(), expandStateTransitionHistory);
        const moved = digestAlternative(alternative({ insights: [{ id: 'other', text: 'i' }] }), expandStateTransitionHistory);
        const names = Object.keys(base.results).filter(name => base.results[name] !== moved.results[name]);
        expect(names).toEqual(['insights', 'texts']);
        expect(moved.results_sha256).not.toBe(base.results_sha256);
        expect(digestAlternative(alternative(), expandStateTransitionHistory)).toEqual(base);
    });

    it('leaves a change of wording out, and takes a change of a result in', () => {
        const clock = (words: string, change: { tightest?: number; first_cut?: number; skipped?: string; pair?: string } = {}) => alternative({
            label: `label ${words}`, description: `description ${words}`,
            insights: [{ id: 'spare-time', scope: 'build', title: words, what: words, why: words, explanation: words,
                table: { columns: [words], rows: [[`machine ${words}`, `${change.tightest ?? 30}`, change.pair ?? '2 and 3']] }, spare_time: { machine: words, spare_ticks: 30 } }],
            assessment: { holds: true, shared_lane_losses: [{ copy: 4, text: words }],
                disturbance_trial: { survives: false, broken_by: [words], not_tried: [change.skipped ?? 'iron plate stops arriving'], trial_counts: [{ planned: 7, first_not_recovered: { cut_at: change.first_cut ?? 5 } }] } },
        });
        const digest = (...args: Parameters<typeof clock>) => digestAlternative(clock(...args), expandStateTransitionHistory);
        const base = digest('of the window cycle');
        const reworded = digest('of the period');
        expect(reworded.results_sha256).toBe(base.results_sha256);
        expect(reworded.results.texts).not.toBe(base.results.texts);
        expect(digest('of the window cycle', { tightest: 29 }).results_sha256).not.toBe(base.results_sha256);
        expect(digest('of the window cycle', { first_cut: 6 }).results_sha256).not.toBe(base.results_sha256);
        expect(digest('of the window cycle', { pair: '2, 3' }).results_sha256).toBe(base.results_sha256);
        expect(digest('of the window cycle', { pair: '2 and 4' }).results_sha256).not.toBe(base.results_sha256);
        expect(digest('of the window cycle', { skipped: 'copper plate stops arriving' }).results_sha256).not.toBe(base.results_sha256);

        const job = (cause: string, message: string) => digestJob({ why_not_stable: { cause, message }, selected_index: 0, alternatives: [{ id: 'a' }] });
        expect(job('no recovery', 'other words').results_sha256).toBe(job('no recovery', 'words').results_sha256);
        expect(job('nothing holds', 'words').results_sha256).not.toBe(job('no recovery', 'words').results_sha256);
    });

    it('attributes the record digest change to the proof ledger alone', () => {
        const baseline = digestAlternative(alternative(), expandStateTransitionHistory);
        const ledger = [{ part: 'long_run', status: 'sampled', window_cycles: 40 }];
        const extended = digestAlternative(alternative({ assessment: { holds: true, proof_ledger: ledger } }), expandStateTransitionHistory);
        expect(extended.results).toEqual({ ...baseline.results, proof_ledger: shaOf(ledger, true).sha });
        expect(extended.results_sha256).not.toBe(baseline.results_sha256);
    });

    it('digests the proof result independently of how many ticks the core stepped', () => {
        const proof = { pilot: 'proved', pilot_bins: 57, projected_ticks: 147485448, rerun_ticks: 109181828, fork_ticks: 46393336 };
        const digest = (priced_proof: typeof proof) =>
            digestAlternative(alternative({ assessment: { holds: true, priced_proof } }), expandStateTransitionHistory);
        const baseline = digest(proof);
        expect(digest({ ...proof, rerun_ticks: 109171212, fork_ticks: 46393000 })).toEqual(baseline);
        expect(digest({ ...proof, pilot_bins: 56 }).results.priced_proof).not.toBe(baseline.results.priced_proof);
    });

    it('sees a change in a history, and in the clock-only run', () => {
        const base = digestAlternative(alternative(), expandStateTransitionHistory);
        const shorter = { ...history, total_duration_ticks: 99 };
        const states = digestAlternative(alternative({}, { serializable_state_transition_history: shorter }), expandStateTransitionHistory);
        const clock_only = digestAlternative(alternative({}, { clock_only_run: { transfer_history: { entities: [] }, state_transition_history: shorter } }), expandStateTransitionHistory);
        const differ = (other: typeof base) => Object.keys(base.results).filter(name => base.results[name] !== other.results[name]);
        expect(differ(states)).toEqual(['state_transition_history']);
        expect(differ(clock_only)).toEqual(['clock_only_run']);
    });

    it('hashes the fuel view\'s history as the serializable form writes it, whatever the reason numbers', () => {
        const view = (state_transition_history: unknown) => ({ window_cycles: 2, fuel_levels: [], state_transition_history });
        const sealed = digestAlternative(alternative({}, { fuel_consumption_view: view(history) }), expandStateTransitionHistory);
        const written = digestAlternative(alternative({}, { fuel_consumption_view: view(expandStateTransitionHistory(history)) }), expandStateTransitionHistory);
        expect(sealed.results.fuel_consumption_view).toBe(written.results.fuel_consumption_view);
        expect(digestAlternative(alternative({}, { fuel_consumption_view: undefined }), expandStateTransitionHistory).results.fuel_consumption_view)
            .not.toBe(sealed.results.fuel_consumption_view);
    });

    it('digests why_not_stable, the selected index and the ids for the job', () => {
        const job = digestJob({ why_not_stable: null, selected_index: 0, alternatives: [{ id: 'a' }, { id: 'b' }] });
        expect(Object.keys(job.results)).toEqual(['why_not_stable', 'selected_index', 'ids', 'texts']);
        expect(digestJob({ why_not_stable: null, selected_index: 1, alternatives: [{ id: 'a' }, { id: 'b' }] }).results_sha256).not.toBe(job.results_sha256);
    });

    it.each(['native', 'as_built'] as const)('digests a change to the %s fluid verdict on its own', judge => {
        const digest = (native: string, as_built: string) => digestAlternative(alternative({}, {
            stability_check: { holds: true, fluid_balance: { verdict: native }, as_built: { holds: true, fluid_balance: { verdict: as_built } } },
        }), undefined);
        const before = digest('Steady', 'Steady');
        const after = judge === 'native' ? digest('Constrained', 'Steady') : digest('Steady', 'Constrained');
        expect(after.results_sha256).not.toBe(before.results_sha256);
        expect(Object.keys(before.results).filter(name => before.results[name] !== after.results[name])).toEqual([
            judge === 'native' ? 'fluid_balance' : 'as_built_fluid_balance',
        ]);
        expect(after.fluid_verdicts).toEqual({ native: judge === 'native' ? 'Constrained' : 'Steady', as_built: judge === 'as_built' ? 'Constrained' : 'Steady' });
    });
});
