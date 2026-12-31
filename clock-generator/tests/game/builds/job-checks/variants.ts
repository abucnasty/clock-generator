// Per-job checks of the variant jobs (group `variants`): a sample with the options a test or a game recording sets on it. What the generation
// test of each build checked on the result that the record does not hold (see samples.ts for what the record does hold).
import { createHash } from 'crypto';
import { expect } from 'vitest';
import { oracle, programFor } from '../../../crafting/witness-feed-gates-oracle';
import { CIRCUIT_LATENCY_TICKS } from '../../../../src/common/rule-constants';
import { validWitnessWires, witnessCircuitParity } from '../../../../src/crafting/installation';
import type { JobCheck } from '../record-job-checks';
import { disturbanceTrialOf } from '../../../../src/crafting/trial/trial-long-run';
import { COORDINATED_SOURCES_MAKER, type ClockAlternative, type ClockAlternativesResult } from '../../../../src/crafting/alternatives/alternatives-types';
import { selectableAsStable } from '../../../../src/crafting/search';
import { lossId, verdictOf, type DisturbanceTrial, type DisturbanceTrialReport } from '../../../../src/crafting/trial/disturbance-trial';
import { startDependenceNotChecked } from '../../../../src/crafting/trial/start-dependence';
import { entityRouteProblems, SEARCH_MAKERS } from '../../../../src/crafting/generate-blueprint-test-helpers';
import { judgedStartOf, type Config } from '../../../../src/config/schema';
import { withoutOutsideSupply } from '../../../../src/config/outside-supply';
import { judgeSharedLanes } from '../../../../src/crafting/shared-lanes/shared-lane-verdict';
import { clockSeamInputs, withExportedWiring } from '../../../../src/crafting/trial/trial-core';
import { disturbanceTrialsOf } from '../../../../src/crafting/trial/disturbance-trial';
import { createEntityRegistryFromConfig } from '../../../../src/crafting/sequence/config-registry';
import { fractionalSwingsOf } from '../../../../src/crafting/plan/unclocked-run-types';
import { verificationPlanningConfigOf } from '../../../../src/crafting/candidates/round-robin-polling-primitive-policy';
import { currentRunBackend, requestOf } from '../../../../src/crafting/plan/run-backend';
import { lossOutcomeOf, membersAsked } from '../../../../src/crafting/plan/core-result-stock';
import { OpenRange } from '../../../../src/data-types/open-range';
import { ofOtherStrategies, selectedBeforeLastStep } from '../../../crafting/backward-scheduling-test-helpers';

const quiet = { log() { }, info() { }, warn() { }, error() { }, debug() { } };
const selectedOf = (generated: ClockAlternativesResult): ClockAlternative => generated.alternatives[generated.selected_index];
const byMaker = (generated: ClockAlternativesResult, maker: string): ClockAlternative => generated.alternatives.find(alternative => alternative.maker === maker)!;

// Agricultural science with its belts backed up, which is the sample as it is (config-AGRICULTURAL_SCIENCE_250, whose checks in samples.ts
// these run beside: each lane of the sample states a dead end). Three inserters (1, 2 and 11) take bioflux off a belt
// for their biochambers, and the nutrients the biochambers burn, with the nutrients on their near lane. The one-swing batched clock
// holds the expected output on the backed-up belts without extra window time for a hand of fuel, so its description names none.
// The words of the room on a clock that keeps it: fuel-on-near-lane.generation.test.ts.
export const agricultural_backed_up: JobCheck[] = [{
    name: 'offers the batched swings for a backed-up belt with no room for fuel, and their description names none',
    run: ({ generated }) => {
        const batched = byMaker(generated, 'planned-belt-slack');
        expect(batched.label).toBe('Takt Batches: 1 output swing in a row');
        expect(batched.result.fuel_hand_room_ticks).toEqual({});
        expect(batched.description).not.toContain('take fuel off the belt as well as an ingredient');
    },
}];

// The processing unit circuit export with "Backed-up belts" on (PROCESSING_UNIT_80_CIRCUIT_EXPORT_BACKED_UP); the other case is the config's job.
// From the backpressure start the explicit plan is made on two output cycles and the per-hand clock comes from the one-swing maker (see
// samples.ts, the config's job); from the cold start the checks read as they did before.
const coldStart = (config: Config) => judgedStartOf(config.overrides) === 'cold';
const circuit_export_backed_up: JobCheck[] = [
    {
        name: 'Behavior: the explicit plan is offered for a backed-up belt, in 24 ticks with 32 items from the cold start, 48 with 64 from the backpressure start',
        run: ({ config, generated }) => {
            const plan = byMaker(generated, 'planned-belt-slack');
            expect(plan, 'the explicit behavior plan is offered, independently of the selector').toBeDefined();
            const { ticks, items } = coldStart(config) ? { ticks: 24, items: 32 } : { ticks: 48, items: 64 };
            expect(plan.result.simulation_duration.ticks).toBe(ticks);
            expect(plan.result.stability_check.as_built).toMatchObject({ holds: true, actual_output_items: items });
            expect(plan.belt).toEqual({ kind: 'backed_up' });
        },
    },
    {
        // the guard per taker gates the 12 takers whose hands and a start more take the 24-tick window cycle; that clock does not get back
        // from every loss, so it is remade once with the takers into the target machines (the processing unit machines 2 and 3) unguarded
        // of the per-hand clock the grouped hands make, which the per-branch clock composed from it is recommended over
        name: 'Selection: the 4 inserters with no window are the circuits into the processing unit machines, which the remake leaves unguarded',
        run: ({ config, generated }) => {
            expect(byMaker(generated, coldStart(config) ? 'planned-belt-slack-per-hand' : 'swings-1-per-hand').result.always_on_reasons).toEqual(Object.fromEntries([3, 4, 7, 8]
                .map(number => [`inserter:${number}`, { kind: 'full-duty-cycle', window_cycle_ticks: 24 }])));
        },
    },
];

// The inserter crafting build with its belts backed up (INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK_BACKED_UP): the one copy of the sample's scaffold, whose belts end closed
const inserter_crafting_backed_up: JobCheck[] = [{
    // the game's cuts (the ore, the circuits, the output) are the losses the simulator tries, and it recovers from each
    name: 'the simulator tries the loss of the ore, the circuits and the output not taken away, and gets back from each',
    run: ({ config, generated }) => {
        const selected = selectedOf(generated);
        const report = disturbanceTrialOf(config, selected.result.clock_windows, selected.result.simulation_duration.ticks,
            selected.result.stability_check.expected_output_items, quiet);
        expect(report.undisturbed.recovers).toBe(true);
        expect(report.losses.map(outcome => [lossId(outcome.loss), outcome.recovers])).toEqual(
            [['supply:iron-ore', true], ['supply:electronic-circuit', true], ['output:inserter', true]]);
    },
}];

// Automation science with one output swing a cycle (AUTOMATION_SCIENCE_240_ONE_OUTPUT_SWING): the sample no longer forces it, and with it no
// clock made without a search is stable, which the last group needs
const reports = new WeakMap<object, DisturbanceTrialReport>();
/** The backpressure-loss report of an alternative, made once for the checks of a job that read it */
const reportOf = (config: Config, alternative: ClockAlternative): DisturbanceTrialReport => {
    if (!reports.has(alternative)) {
        // on the build the generation clocks: its outside supply (the feeders) is no output of the build
        reports.set(alternative, disturbanceTrialOf(withoutOutsideSupply(config), alternative.result.clock_windows, alternative.result.simulation_duration.ticks,
            alternative.result.stability_check.expected_output_items, quiet));
    }
    return reports.get(alternative)!;
};
/**
 * The fractional swings clock of AUTOMATION_SCIENCE_240_ONE_OUTPUT_SWING as it was made before its enable windows were shaped against
 * ghost wakeups: it has no recovery after any of the build's three losses. The recommended clock today has recovery after every
 * disturbance trial on one copy, and none after the trials on the copies that share a lane.
 */
const BROKEN_AUTOMATION_WINDOWS = { "inserter:1": [{ start: 1, end: 20 }], "inserter:2": [{ start: 1, end: 21 }, { start: 37, end: 56 }, { start: 73, end: 73 }] };
const brokenReportOf = (config: Config, generated: ClockAlternativesResult): DisturbanceTrialReport => {
    const fractional = byMaker(generated, 'fractional');
    return disturbanceTrialOf(withoutOutsideSupply(config), BROKEN_AUTOMATION_WINDOWS, fractional.result.simulation_duration.ticks,
        fractional.result.stability_check.expected_output_items, quiet);
};
const automation: JobCheck[] = [
    // No machine of the sample burns fuel: its selected clock has no fuel plan and no fuel consumption view
    {
        name: 'has no fuel plan and no fuel consumption view, as no machine burns fuel',
        run: ({ generated }) => {
            expect(selectedOf(generated).result.fuel_plan).toBeUndefined();
            expect(selectedOf(generated).result.fuel_consumption_view).toBeUndefined();
        },
    },
    {
        // the trials of disturbanceTrialOf are of one copy; the clock's verdict also has the trials on the copies that share a lane.
        // There the build's own feeders bring the items back after a supply loss, and no clock of the build recovers on every copy
        name: 'a clock that gets the disturbance trials is run once with nothing cut on one copy, where it recovers and makes what the generator\'s own check found; on the copies that share a lane the clock selected before Backward Scheduling does not recover, and none of the other strategies is stable',
        run: ({ config, generated }) => {
            const selected = selectedBeforeLastStep(generated);
            const report = reportOf(config, selected);
            expect(report.undisturbed.trials).toHaveLength(1);
            expect(report.undisturbed.recovers).toBe(true);
            expect(report.undisturbed.expected_per_bin).toBe(selected.result.stability_check.expected_output_items);
            expect(report.survives).toBe(true);
            expect([selected.id, selected.verdict]).toEqual(['euclidean_swings', 'no recovery']);
            expect(selected.assessment.disturbance_trial?.on_copies?.survives).toBe(false);
            expect(selected.assessment.disturbance_trial?.broken_by.every(loss => loss.endsWith('on the copies that share a lane'))).toBe(true);
            expect(ofOtherStrategies(generated).alternatives.filter(it => it.verdict === 'stable')).toEqual([]);
        },
    },
    {
        name: 'makes the 16 trials of every loss: 4 that run their course and 12 that end part of the way',
        run: ({ config, generated }) => {
            const report = reportOf(config, selectedOf(generated));
            expect(report.losses.map(outcome => lossId(outcome.loss)).sort()).toEqual(['output:automation-science-pack', 'supply:copper-plate', 'supply:iron-gear-wheel']);
            for (const outcome of report.losses) {
                expect(outcome.trials.filter(trial => trial.until_stopped)).toHaveLength(4);
                expect(outcome.trials.filter(trial => !trial.until_stopped)).toHaveLength(12);
            }
        },
    },
    {
        name: 'stops the build with every loss that runs its course: the machine runs dry or fills up',
        run: ({ config, generated }) => {
            for (const outcome of reportOf(config, selectedOf(generated)).losses) {
                expect(outcome.stopped_after_ticks, lossId(outcome.loss)).not.toBeNull();
                expect(outcome.trials.filter(trial => trial.until_stopped).every(trial => trial.loss_ticks > 0)).toBe(true);
            }
        },
    },
    {
        name: 'survives when it is back at its expected output after every trial, and names the losses that break it when not',
        run: ({ config, generated }) => {
            const report = reportOf(config, selectedOf(generated));
            expect(report.survives).toBe(report.undisturbed.recovers && report.losses.every(outcome => outcome.recovers));
            expect(report.broken_by).toEqual(report.losses.filter(outcome => !outcome.recovers).map(outcome => lossId(outcome.loss)));
            expect(report.recovered_after_window_cycles === null).toBe(!report.survives);
        },
    },
    {
        name: 'is put in the words a list of clocks needs: whether it survives, and the losses it does not get back from',
        run: ({ config, generated }) => {
            const report = reportOf(config, selectedOf(generated));
            const verdict = verdictOf(report);
            expect(verdict.survives).toBe(report.survives);
            expect(verdict.recovered_after_window_cycles).toBe(report.recovered_after_window_cycles);
            expect(verdictOf({ ...report, survives: false, losses: report.losses.map(outcome => ({ ...outcome, recovers: outcome.loss.kind !== 'supply' })) }).broken_by)
                .toEqual(['copper plate stops arriving', 'iron gear wheel stops arriving']);
        },
    },
    {
        name: 'cuts at fewer places when asked, to make the run shorter',
        run: ({ config, generated }) => {
            const selected = selectedOf(generated);
            const shorter = disturbanceTrialOf(config, selected.result.clock_windows, selected.result.simulation_duration.ticks,
                selected.result.stability_check.expected_output_items, quiet, { places: [0] });
            expect(shorter.losses.every(outcome => outcome.trials.length === 4)).toBe(true);
        },
    },
    {
        // automation science has a clock that gets back from none of its three losses
        name: 'a clock that does not get back from a loss is tried on the first loss that breaks it only, and the others are not tried',
        run: ({ config, generated }) => {
            const report = brokenReportOf(config, generated);
            expect(report.losses.map(outcome => lossId(outcome.loss))).toEqual(['supply:copper-plate']);
            expect(report.not_tried.map(lossId)).toEqual(['supply:iron-gear-wheel', 'output:automation-science-pack']);
            expect(verdictOf(report)).toMatchObject({
                survives: false,
                broken_by: ['copper plate stops arriving'],
                not_tried: ['iron gear wheel stops arriving', 'automation science pack is not taken away'],
            });
        },
    },
    {
        name: 'runs the trials of that loss up to the first that does not get back, and no further',
        run: ({ config, generated }) => {
            const trials = brokenReportOf(config, generated).losses[0].trials;
            expect(trials.length).toBeLessThanOrEqual(16);
            expect(trials.slice(0, -1).every(trial => trial.recovers)).toBe(true);
            expect(trials[trials.length - 1].recovers).toBe(false);
        },
    },
    {
        name: 'runs the searches by default, where no clock made without a search is stable',
        run: ({ generated }) => {
            expect(generated.skipped_searches).toEqual([]);
            // the per-branch clock and those of Backward Scheduling are made after the searches and do not count toward the gate
            expect(ofOtherStrategies(generated).alternatives.filter(a => !SEARCH_MAKERS.includes(a.maker) && a.maker !== COORDINATED_SOURCES_MAKER).some(a => selectableAsStable(a.ranking))).toBe(false);
        },
    },
    {
        name: 'says plainly that start dependence was not checked, by default',
        run: ({ config, generated }) => {
            expect(generated.start_dependence_checked).toBe(false);
            expect(generated.start_dependence_note).toBe(startDependenceNotChecked(judgedStartOf(config.overrides)));
            expect(generated.alternatives.every(it => it.assessment.start_dependence === null)).toBe(true);
        },
    },
];

// The logistic science build with direct insertion and a forced output swing count (LOGISTIC_SCIENCE_240_DIRECT_INSERT_TWO_OUTPUT_SWINGS):
// the planner alone reaches 4 output swings on this build; the override asks for 2
const forced_swings: JobCheck[] = [{
    name: 'uses the terminal_swing_count override as-is instead of backing off, for every clock alternative',
    run: ({ config, generated }) => {
        expect(config.overrides?.terminal_swing_count).toBe(2);
        // batched swings is the plan's own run, with the backoff that run has
        expect(generated.alternatives[0].result.swing_backoff_report?.triggered).toBe(false);
        expect(generated.alternatives.map(a => a.result.used_terminal_swing_count).every(count => count === 2)).toBe(true);
    },
}];

// The production science sample with the pickups of its input belt made one inserter with two filters, and the packs put onto that belt, so that
// the input inserter has 3/2 hands a cycle (PRODUCTION_SCIENCE_120_TWO_BELTS_SHARED_PICKUP): the fractional swings alternative
const fractional_swings: JobCheck[] = [{
    name: 'the primary clock has whole swings: no swing distribution and no cycle multiplier',
    run: ({ generated }) => {
        const { output_cycle_plan } = byMaker(generated, 'planned-belt-slack').result;
        expect(output_cycle_plan.fractional_swings_enabled).toBe(false);
        expect(output_cycle_plan.swing_distribution).toBeUndefined();
        expect(output_cycle_plan.cycle_multiplier).toBeUndefined();
    },
}, {
    name: 'the fractional swings alternative: a cycle multiplier, a swing distribution that sums to the totals and alternates, a duration extended by the multiplier',
    run: ({ generated }) => {
        const result = byMaker(generated, 'fractional').result;
        expect(result.output_cycle_plan.fractional_swings_enabled).toBe(true);
        expect(result.output_cycle_plan.cycle_multiplier).toBeDefined();
        expect(result.output_cycle_plan.cycle_multiplier).toBeGreaterThan(1);
        expect(result.output_cycle_plan.swing_distribution).toBeDefined();
        expect(result.output_cycle_plan.swing_distribution!.size).toBeGreaterThan(0);
        const distribution = result.output_cycle_plan.swing_distribution!;
        const cycle_multiplier = result.output_cycle_plan.cycle_multiplier!;
        for (const swing_dist of distribution.values()) {
            const sum = swing_dist.swings_per_subcycle.reduce((a, b) => a + b, 0);
            expect(sum).toBe(swing_dist.total_swings);
            expect(swing_dist.swings_per_subcycle.length).toBe(cycle_multiplier);
        }
        // Should have alternating distribution (values differ by at most 1)
        const swings = distribution.get('inserter:1')!.swings_per_subcycle;
        expect(Math.max(...swings) - Math.min(...swings)).toBeLessThanOrEqual(1);
        expect(result.simulation_duration.ticks).toBe(result.output_cycle_plan.total_duration.ticks * cycle_multiplier);
    },
}];

// The inserter crafting build on 2.75 copies with its ore lanes an infinite end (INSERTER_CRAFTING_220_PART_COPY_INFINITE_ENDS): copy 3 is a part
// copy, which the rate judge leaves to the run of one copy alone (`open_case`), and a clock with a taker short by at most one hand in the
// judged window cycles is judged again on a run twice as long
const part_copy_longer_run: JobCheck[] = [{
    name: 'the rate judge leaves the part copy to the run of one copy alone, and a clock of it is judged on the run twice as long',
    run: ({ config, generated }) => {
        // as the generator judges them: only a clock that holds, on the wiring its blueprint exports and its exact window cycle
        const judged = generated.alternatives.filter(alternative => alternative.assessment.holds).map(alternative => {
            const duration = alternative.result.simulation_duration;
            const judgement = judgeSharedLanes(withExportedWiring(config, alternative.result, alternative.rounded !== undefined),
                alternative.result.clock_windows, duration.exact_ticks ?? duration.ticks, quiet);
            return { id: alternative.id, open_case: judgement.by_rate?.open_case, longer_run: judgement.longer_run };
        });
        expect(judged.some(it => it.open_case === 'part_copy' && it.longer_run), JSON.stringify(judged)).toBe(true);
    },
}, {
    // FIO-6: the partial copy holds every machine and inserter of the config (0.75 rounds up to every taker on its lanes), so the core
    // judges it as a full copy; each stable clock's verdict of the copies is master 7fb26ae04's, with the takers' map positions
    name: 'the partial copy holds every output inserter, so each stable clock judges it as a full copy and leaves no copy unjudged',
    run: ({ generated }) => {
        expect(Object.fromEntries(ofOtherStrategies(generated).alternatives.filter(alternative => alternative.verdict === 'stable')
            .map(alternative => [alternative.id, alternative.assessment.disturbance_trial?.on_copies]))).toEqual(PART_COPY_220_ON_COPIES);
    },
}];

const PART_COPY_220_LANES = ['1/1', '1/2', '2/1', '2/2', '4/1', '4/2'];
/** Inserter crafting 220's verdict of the copies on each stable clock (FIO-6; partial-copy-220.generation.test.ts runs it without positions) */
export const PART_COPY_220_ON_COPIES: Record<string, object> = {
    euclidean_swings: { survives: true, lanes: PART_COPY_220_LANES, expected_output_items: 32, recovered_after_window_cycles: 54 },
    euclidean_swings_per_hand: { survives: true, lanes: PART_COPY_220_LANES, expected_output_items: 32, recovered_after_window_cycles: 54 },
    round_robin_polling_swings_4: { survives: true, lanes: PART_COPY_220_LANES, expected_output_items: 64, recovered_after_window_cycles: 27 },
    round_robin_polling_swings_4_per_hand: { survives: true, lanes: PART_COPY_220_LANES, expected_output_items: 64, recovered_after_window_cycles: 27 },
    coordinated_sources: { survives: true, lanes: PART_COPY_220_LANES, expected_output_items: 64, recovered_after_window_cycles: 27 },
};

// The Super Capacitor build at 960/11 items a second (SUPERCAPACITOR_960_11_WITNESS): the selected clock
// of the strategies before Backward Scheduling is the takt output witness, which times the 20 inserters inside the build (inserter:6 to inserter:25) through its feed gates and holds
const super_capacitor_witness: JobCheck[] = [{
    name: 'the takt output witness is selected before Backward Scheduling, gates the 20 inside inserters through its feed gates and holds',
    run: ({ generated }) => {
        const selected = selectedBeforeLastStep(generated);
        expect(selected).toMatchObject({ id: 'takt_batches_observed_witness', maker: 'takt-witness', verdict: 'stable',
            assessment: { holds: true, disturbance_trial: { survives: true } } });
        expect(selected.result.output_witness?.feed_gates).toBeDefined();
        expect(selected.result.stability_check.as_built?.holds).toBe(true);
        expect(Object.keys(selected.result.clock_windows).sort()).toEqual(Array.from({ length: 20 }, (_, i) => `inserter:${i + 6}`).sort());
    },
}, {
    name: 'the witness puts out 15,488 items in each of 12 settled bins and from 12 starts, and recovers from all 242 losses',
    run: ({ config, generated }) => {
        const selected = selectedBeforeLastStep(generated);
        const { result, assessment } = selected;
        expect(ofOtherStrategies(generated).alternatives.filter(clock => clock.maker !== 'takt-witness')).toHaveLength(4);
        expect(result.simulation_duration.ticks).toBe(10648);
        expect(result.stability_check).toMatchObject({ actual_output_items: 15488, expected_output_items: 15488,
            as_built: { holds: true, start_phases_checked: 12 } });
        const hands = { 'inserter:7': 248, 'inserter:11': 236, 'inserter:21': 236, 'inserter:24': 248 };
        expect(result.output_witness).toMatchObject({ settled_bins: 12, start_shifts: Array.from({ length: 12 }, (_, i) => i * 887) });
        expect(Object.fromEntries(result.output_witness!.terminal.map(row => [row.inserter, row.hands]))).toEqual(hands);
        expect(Object.fromEntries(result.output_witness!.terminal.map(row => [row.inserter, row.items / 16]))).toEqual(hands);
        expect(entityRouteProblems(withoutOutsideSupply(config), result, selected.id)).toEqual([]);

        expect(assessment.disturbance_trial).toMatchObject({ survives: true, on_copies: { survives: true } });
        const cuts = (assessment.proof_ledger ?? []).flatMap(row => row.part === 'recovery' && row.status !== 'not_tried' && row.loss !== 'none' ? [row] : []);
        expect(cuts.filter(row => row.status === 'contradicted')).toEqual([]);
        expect({ one_copy: cuts.filter(row => row.copies_run === undefined).length, on_copies: cuts.filter(row => row.copies_run !== undefined).length })
            .toEqual({ one_copy: 82, on_copies: 160 });
        // every loss is tried at each of its 16 places; on one copy the circuits also stop twice between hands that make one output hand
        const places = new Map<string, number[]>();
        for (const row of cuts) places.set(`${row.loss}/${row.copies_run}`, [...places.get(`${row.loss}/${row.copies_run}`) ?? [], row.plan_index]);
        for (const [loss, tried] of places) expect(tried.sort((a, b) => a - b), loss).toEqual(Array.from({ length: loss === 'supply:electronic-circuit/undefined' ? 18 : 16 }, (_, i) => i));
    },
}, {
    // the saved masks were witnessed apart from the generator (src/crafting/fixtures/witness-feed-gates.json.zst)
    name: 'the exported clock switches all 20 inserters with the independently witnessed masks',
    run: ({ generated }) => {
        const selected = selectedBeforeLastStep(generated);
        const { result } = selected;
        expect(Object.values(result.always_on_reasons ?? {}).filter(reason => reason.kind === 'output-witness')).toEqual([]);
        expect(result.schedule?.counted_ticks).toBe(oracle.period);
        expect(result.schedule?.inserter_combinators.flatMap(gate => gate.inserter_ids)).toEqual(oracle.masks.map(mask => Number(mask.arm.split(':')[1])));
        expect(result).not.toHaveProperty('subtick');
        const wakes = 28874 * 3600 / (2 * oracle.period);
        expect(result.output_witness?.feed_gates).toEqual({ wake_ups_per_minute: wakes, reference_wake_ups_per_minute: 49882 * 3600 / (2 * oracle.period) });
        expect(selected.assessment.wake_ups_per_minute).toBe(wakes);
        expect(selected.description).toContain('verified supply inserters together');

        const { blueprint } = result;
        expect(blueprint.entities).toHaveLength(29);
        expect(blueprint.entities.reduce((n, entity) => n + (entity.control_behavior?.decider_conditions?.conditions?.length ?? 0), 0)).toBe(168);
        expect(validWitnessWires(blueprint)).toBe(true);
        const arithmetic = blueprint.entities.flatMap(entity => entity.control_behavior?.arithmetic_conditions ?? []);
        expect(arithmetic.flatMap((mult, i) => i % 2 ? [] : [{ q: mult.second_constant, p: arithmetic[i + 1].second_constant }])).toEqual(oracle.buses);
        const wire_lengths = blueprint.wires.map(([from, , to]) => {
            const a = blueprint.entities[from - 1].position, b = blueprint.entities[to - 1].position;
            return Math.hypot(a.x - b.x, a.y - b.y);
        });
        expect(Math.max(...wire_lengths)).toBeLessThanOrEqual(9);
        expect(witnessCircuitParity(blueprint, programFor(oracle.masks), result.schedule!)).toBe(true);
        for (const { arm, sha256 } of oracle.masks) {
            const enabled = new Uint8Array(oracle.period);
            for (const { start, end } of result.clock_windows[arm]) {
                for (let tick = start; tick <= end; tick++) enabled[(tick + CIRCUIT_LATENCY_TICKS) % oracle.period] = 1;
            }
            expect(createHash('sha256').update(enabled).digest('hex'), arm).toBe(sha256);
        }
    },
}];

// The copper cable sample with the proof of every start phase asked for (COPPER_CABLE_FAST_PROOF_PHASES, `prove_start_phases`), which the
// blast's cleared CLOCK_PROOF_PHASES leaves off on every other job: the selected clock's check proves every phase of its window cycle
// (exhaustiveStartPhases) in place of the sampled start offsets
const proof_phases: JobCheck[] = [{
    name: 'the selected clock proves every start phase of its window cycle',
    run: ({ generated }) => {
        const check = selectedOf(generated).result.stability_check.as_built;
        const seen = { proven: check?.start_phases_proven, checked: check?.start_phases_checked, unresolved: check?.unresolved_start_phases };
        expect(check?.start_phases_proven, JSON.stringify(seen)).toBe(true);
    },
}];

// The advanced circuit build of one copy whose electronic circuits are made inside it (ADVANCED_CIRCUIT_240_CIRCUIT_PLANT_CHAIN):
// two +175% stages in series give the plan's hands denominators of 121, so a full-period clock runs on a window cycle of 121 output
// cycles; a part of the build that needs no supply works on under a cut, so the cut never goes quiet. The check runs one supply
// loss of the clock again, one trial that lasts until the build stops, with the loss limit of the trials (no loss_limit_ticks),
// and reads each feed's pickups and the crafts of the cut's last window cycle from the core's member `loss_feeds`.
const LOSS_CAP_WINDOW_CYCLES = 200;
const FULL_PERIOD_LCM = 121;
/** One until-stopped trial of `loss` on the clock of `alternative`, as the generator runs its trials (triedDisturbanceTrial), with the member loss_feeds */
const cutWithFeeds = (config: Config, alternative: ClockAlternative, loss: Extract<DisturbanceTrial, { kind: 'supply' }>) => {
    const result = alternative.result;
    const built = withExportedWiring(verificationPlanningConfigOf(config, result), result);
    const checked = { ...built, overrides: { ...built.overrides, derive_clock_windows: false } };
    const windows = new Map(Object.entries(result.clock_windows).map(([id, ranges]) => [id, ranges.map(range => OpenRange.from(range.start, range.end))] as const));
    const window_cycle_ticks = result.simulation_duration.ticks;
    const [seam_config, seam_options] = clockSeamInputs(checked, windows, window_cycle_ticks, quiet, {
        ...fractionalSwingsOf(result.output_cycle_plan, result.simulation_duration.exact_ticks), factorio_states: false, without_output_lines: true,
        disturbance_trial: { loss, window_cycle_ticks, expected_output_items: result.stability_check.expected_output_items, places: [0], shares: [1] } });
    const backend = currentRunBackend();
    expect(backend, 'the simulator').toBeDefined();
    const request = requestOf(seam_config, seam_options, { ...membersAsked(seam_options), loss_feeds: true });
    const answer = JSON.parse(backend!.core.run(request.text));
    expect(answer.ok, JSON.stringify(answer).slice(0, 400)).toBe(true);
    return { outcome: lossOutcomeOf(answer), feeds: answer.loss_feeds as { cut_tick: number; restore_tick: number; bin_ticks: number;
        picked_up: Record<string, number>; crafts_in_last_bin: number }[] };
};
const full_period_cut_works_on: JobCheck[] = [{
    name: 'a full-period clock that holds has a supply cut that runs to the cap: the hands on the cut item take nothing, and a machine finishes a craft in the cut\'s last window cycle',
    run: ({ config, generated }) => {
        expect(config.setpoint.items_per_second, 'the setpoint').toBe(240);
        const full = generated.alternatives.filter(alternative => alternative.assessment.holds
            && alternative.result.stability_check.used_lcm === FULL_PERIOD_LCM
            && alternative.result.simulation_duration.ticks === alternative.result.output_cycle_plan.total_duration.ticks * FULL_PERIOD_LCM);
        expect(full.map(alternative => alternative.id), 'the clocks that hold on a window cycle of 121 output cycles; every clock: ' + JSON.stringify(generated.alternatives.map(alternative => [alternative.id, alternative.assessment.holds,
            alternative.result.stability_check.used_lcm, alternative.result.simulation_duration.ticks]))).not.toEqual([]);
        // the 121 comes from two +175% stages in series: a hand from one +175% machine into another
        const plus175 = new Set(config.machines.filter(machine => machine.productivity === 175).map(machine => machine.id));
        expect(config.inserters.some(it => it.source.type === 'machine' && plus175.has(it.source.id) && it.sink.type === 'machine' && plus175.has(it.sink.id)),
            'a hand from a +175% machine into a +175% machine').toBe(true);
        const clock = full[0];
        const window_cycle_ticks = clock.result.simulation_duration.ticks;
        const supplies = disturbanceTrialsOf(createEntityRegistryFromConfig(config), config.setpoint.item).filter(loss => loss.kind === 'supply');
        expect(supplies, 'the supply losses of the build').not.toEqual([]);
        const loss = supplies[0] as Extract<DisturbanceTrial, { kind: 'supply' }>;
        const { outcome, feeds } = cutWithFeeds(config, clock, loss);
        const [trial] = outcome.trials;
        // the cut never went quiet: it lasted to the cap, and the build was still doing something as it ended
        expect({ until_stopped: trial.until_stopped, loss_ticks: trial.loss_ticks, stopped_after_ticks: trial.stopped_after_ticks, of_the_loss: outcome.stopped_after_ticks })
            .toEqual({ until_stopped: true, loss_ticks: LOSS_CAP_WINDOW_CYCLES * window_cycle_ticks, stopped_after_ticks: null, of_the_loss: null });
        expect(feeds).toHaveLength(1);
        const [feed] = feeds;
        expect(feed.restore_tick - feed.cut_tick).toBe(trial.loss_ticks);
        expect(feed.bin_ticks).toBe(window_cycle_ticks);
        // the gate acted: every hand that takes the cut item off a belt took nothing from the cut to the restore
        const gated = config.inserters.filter(it => it.source.type === 'belt' && (it.filters ?? []).some(filter => filter.name === loss.item.name))
            .map(it => `inserter:${it.id}`);
        expect(gated, 'the hands that take the cut item off a belt').not.toEqual([]);
        expect(Object.fromEntries(gated.map(id => [id, feed.picked_up[id]]))).toEqual(Object.fromEntries(gated.map(id => [id, 0])));
        // and work went on: a machine finished a craft in the cut's last window cycle
        expect(feed.crafts_in_last_bin, JSON.stringify(feed)).toBeGreaterThan(0);
    },
}];

export const VARIANT_CHECKS: Record<string, JobCheck[]> = {
    'variants-PROCESSING_UNIT_80_CIRCUIT_EXPORT_BACKED_UP': circuit_export_backed_up,
    'variants-INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK_BACKED_UP': inserter_crafting_backed_up,
    'variants-AUTOMATION_SCIENCE_240_ONE_OUTPUT_SWING': automation,
    'variants-LOGISTIC_SCIENCE_240_DIRECT_INSERT_TWO_OUTPUT_SWINGS': forced_swings,
    'variants-PRODUCTION_SCIENCE_120_TWO_BELTS_SHARED_PICKUP': fractional_swings,
    'variants-INSERTER_CRAFTING_220_PART_COPY_INFINITE_ENDS': part_copy_longer_run,
    'variants-COPPER_CABLE_FAST_PROOF_PHASES': proof_phases,
    'variants-SUPERCAPACITOR_960_11_WITNESS': super_capacitor_witness,
    'variants-ADVANCED_CIRCUIT_240_CIRCUIT_PLANT_CHAIN': full_period_cut_works_on,
};
