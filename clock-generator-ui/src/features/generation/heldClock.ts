import type { Config } from 'clock-generator/browser';
import { canonicalVerificationJson, deeperVerificationSignature, type OrdinaryState } from 'clock-generator/light';
import { recommendedIndexOf } from '@/features/results';
import { occurrenceOf } from '@/features/results/selection';
import type { ShownResults } from '@/features/results/storage/keptResults';
import { generatedForOf } from '@/utils/resultsStaleness';
import type { ClockAlternativeRunView, ClockAlternativeView } from '@/worker/resultTypes';
import { proofClocksOf, type ProofReplays } from '@/worker/types';
import type { Generation, PlanWait } from './simulationWorkerState';

/** Checked recommendation kept from a completed default run so a deeper search never ends worse. */
export interface HeldClock {
    config_key: string;
    data_revision: string;
    wait: PlanWait | 'any';
    planner: NonNullable<OrdinaryState['request']['held']>;
    view: ClockAlternativeRunView;
    proof_replay?: NonNullable<ProofReplays[number]>;
}

export function heldMatchesWait(held: HeldClock | undefined, wait: PlanWait): boolean {
    return held !== undefined && (held.wait === 'any' || held.wait === wait);
}

function heldConfigKey(config: Config): string {
    if (!config.overrides || !('search_for_fewer_wake_ups' in config.overrides)) return canonicalVerificationJson(config);
    const rest = { ...config.overrides };
    delete rest.search_for_fewer_wake_ups;
    return canonicalVerificationJson({ ...config, ...(Object.keys(rest).length > 0 ? { overrides: rest } : { overrides: undefined }) });
}

function parseHeldOccurrence(raw: string | undefined): { task?: string; origin?: string; lineage?: string[] } | undefined {
    if (raw === undefined) return undefined;
    try {
        const parsed: unknown = JSON.parse(raw);
        if (!Array.isArray(parsed)) return undefined;
        return {
            ...(typeof parsed[5] === 'string' && { task: parsed[5] }),
            ...(typeof parsed[6] === 'string' && { origin: parsed[6] }),
            ...(Array.isArray(parsed[7]) && parsed[7].every(item => typeof item === 'string') && { lineage: parsed[7] }),
        };
    } catch {
        return undefined;
    }
}

function heldClockFromShown(shown: ShownResults | null, original: Config, data_revision: string): HeldClock | undefined {
    if (shown === null || shown.results.stopped || shown.results.alternatives.length === 0) return undefined;
    const shown_config = shown.results.generatedFor.config;
    const matches = shown_config !== undefined
        ? heldConfigKey(shown_config) === heldConfigKey(original)
        : shown.results.generatedFor.key === generatedForOf(original).key;
    if (!matches) return undefined;
    const rec_index = recommendedIndexOf(shown.results.alternatives);
    const view_clock = rec_index === null ? undefined : shown.results.alternatives[rec_index];
    if (!view_clock) return undefined;
    const parsed = parseHeldOccurrence(occurrenceOf(view_clock));
    const signature = `held:shown:${view_clock.id}`;
    const planner_row: NonNullable<OrdinaryState['request']['held']>['run']['alternatives'][number] = {
        id: view_clock.id,
        label: view_clock.label,
        ranking: view_clock.ranking,
        qualification: view_clock.qualification,
        verdict: view_clock.verdict,
        judged_output_wait: view_clock.judged_output_wait,
        assessment: { holds: view_clock.assessment.holds },
        origin: parsed?.origin ?? view_clock.id,
        lineage: parsed?.lineage ?? [],
    };
    const clean_view: ClockAlternativeView = { ...view_clock, proofIdentity: undefined };
    return {
        config_key: heldConfigKey(original),
        data_revision,
        wait: 'any',
        planner: { run: { signature, alternatives: [planner_row] }, source_task: parsed?.task, modified: false },
        view: { signature, alternatives: [clean_view] },
    };
}

export function captureHeldClock(generation: Generation): HeldClock | undefined {
    const result = generation.search?.result;
    if (generation.searched_deeper || generation.finding || !result || result.display === null) return undefined;
    const occ = result.occurrences[result.display];
    const source_run = generation.runs[occ.slot];
    const view_clock = proofClocksOf(source_run)[occ.offset];
    if (!source_run || !view_clock) return undefined;
    const signature = `held:${deeperVerificationSignature(source_run.signature)}`;
    const planner_row = { ...result.alternatives[result.display] };
    delete planner_row.finished;
    delete planner_row.confirmation_cut;
    const replay = generation.proof_replays.get(view_clock);
    const clean_view: ClockAlternativeView = { ...view_clock, proofIdentity: replay?.identity };
    const modified = (generation.untightened !== undefined && generation.runs[occ.slot] !== generation.untightened[occ.slot])
        || (generation.search?.changes ?? []).some(change =>
            (change.kind === 'pre_tighten' || change.kind === 'neighbour' || change.kind === 'displaced') && change.slot === occ.slot);
    return {
        config_key: heldConfigKey(generation.original),
        data_revision: generation.data_revision,
        wait: generation.plan_wait,
        planner: { run: { signature, alternatives: [planner_row] }, source_task: occ.task, modified },
        view: { signature, alternatives: [clean_view] },
        ...(replay && { proof_replay: replay }),
    };
}

/** The clock that a deeper run holds on to: the one kept from the last run of this build, else the one on screen */
export function heldForDeeperRun(kept: HeldClock | undefined, shown: ShownResults | null, original: Config, data_revision: string): HeldClock | undefined {
    return kept !== undefined && kept.data_revision === data_revision && kept.config_key === heldConfigKey(original)
        ? kept
        : heldClockFromShown(shown, original, data_revision);
}
