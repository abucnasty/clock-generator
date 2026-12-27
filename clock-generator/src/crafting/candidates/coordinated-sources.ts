import type { Config } from '../../config';
import { default_logger } from '../../common/logger';
import type { AlwaysOnReason } from '../clock/enable-control-router';
import type { SerializableClockWindows } from '../clock/clock';
import { BlueprintGenerationResult, GenerateClockOptions } from '../plan/unclocked-run-types';
import { marginReasonOf, marginText } from './round-robin-polling';
import { partEvent, partKey, type CoordinatedSourcesInput, type CoordinatedSourcesPart } from './coordinated-sources-parts';
import { localChoiceStarts, localChoiceWithCopies, type LocalChoiceJudge } from '../search/ordinary/coordinated-sources';
import { emitMakerLog, makerLogOn, reasonOf, type MakerReason } from '../run-log/maker-log';
import { groupedInsertersOf, sourceAssembly, notAdmittedNote, notHeldFields, notHeldOf, partGroups, partName, refuse, sharedPlan, tiledWindows } from './coordinated-sources-groups';
import type { GroupedInserter, NotAdmittedPart, Trial } from './coordinated-sources-groups';
import { compositionTrials, countOf } from './composition-trials';
import { finishedComposition } from './finished-composition';
import { sourcesEndOf, type SourcesEnd } from './sources-end';


/** The per-branch clock of a build from its parts (see CoordinatedSourcesNotApplicable above) */
export function coordinatedSourcesClock(
    config: Config,
    input: CoordinatedSourcesInput,
    options: GenerateClockOptions = {},
    /** Given the parts whose windows are not taken, and why, once that is known: before the clock is composed or refused */
    onAdmission?: (not_admitted: readonly NotAdmittedPart[]) => void,
    /** Given the settings the local choice ended on, also where the clock they make is refused */
    onEnd?: (end: SourcesEnd) => void,
): BlueprintGenerationResult {
    const logger = options.logger ?? default_logger;
    const recommended = input.parts.find(part => part.alternative_id === input.recommended_id);
    if (recommended === undefined) refuse(`the recommended clock ${input.recommended_id} is not among the clocks made for the build`, reasonOf("recommended_not_a_part"));
    const shared_ticks = recommended.window_cycle_ticks;
    // the parts of one fractional window cycle compose as they are, but the selection they make there is not yet
    // recorded in the game
    if (!Number.isInteger(shared_ticks)) refuse(`not offered on a fractional window cycle (${shared_ticks} ticks)`,
        reasonOf("window_cycle_not_whole", { window_cycle_ticks: shared_ticks }));
    const made = sharedPlan(config, recommended);
    if (made.run.duration.exact_ticks && made.run.duration.exact_ticks.denominator !== 1) refuse(`not offered on a fractional window cycle (${shared_ticks} ticks)`,
        reasonOf("window_cycle_not_whole", { window_cycle_ticks: shared_ticks }));
    const inserters = groupedInsertersOf(made.run.entity_registry);
    const trials = compositionTrials(config, made, recommended);
    const { trialOf, holdsOf, lossOf, marginOf, holdsWithCopies, copiesReasonOf, deadlock_risk, recommended_key } = trials;
    // an alternative that is not stable gives windows where it holds on one copy: the composition is judged as a whole
    const fits = (part: CoordinatedSourcesPart) => Number.isInteger(part.window_cycle_ticks) && Number.isInteger(shared_ticks / part.window_cycle_ticks)
        && (part === recommended || part.alternative_id === undefined || part.verdict === "stable" || part.holds === true);
    const composeOf = sourceAssembly(inserters, recommended, shared_ticks);

    // the parts whose windows are not taken, with why, in the order of the parts
    const refused = new Map<CoordinatedSourcesPart, string>();
    // the same, as the codes the log gives
    const refused_reasons = new Map<CoordinatedSourcesPart, MakerReason[]>();
    const candidates = input.parts.filter(part => {
        if (part === recommended) return false;
        const divides = Number.isInteger(part.window_cycle_ticks) && Number.isInteger(shared_ticks / part.window_cycle_ticks);
        const why = !divides
            ? `its window cycle of ${part.window_cycle_ticks} ticks does not divide the shared one of ${shared_ticks}`
            : !fits(part) ? `it is ${part.verdict}` : undefined;
        if (why !== undefined) {
            refused.set(part, why);
            refused_reasons.set(part, [!divides ? reasonOf("cycle_does_not_divide", { part_window_cycle_ticks: part.window_cycle_ticks, shared_window_cycle_ticks: shared_ticks })
                : reasonOf("not_stable", { verdict: part.verdict })]);
        }
        return why === undefined;
    });
    // a part gives windows where its own clock on the shared window cycle was counted as built: one of that window cycle counted already (its own
    // check), any other counted here, once, where it gives a group a choice the parts before it do not
    const given = new Set(partGroups(inserters, [recommended], shared_ticks).map(group => `${group.source}|${JSON.stringify(group.choices[0].windows)}`));
    let counted_here = 0;
    // a part without a count, one source at a time: the sources whose windows it gives
    const taken_for = new Map<CoordinatedSourcesPart, string[]>();
    let tried_alone = 0;
    const admitted = candidates.filter(part => {
        const own = partGroups(inserters, [part], shared_ticks).map(group => `${group.source}|${JSON.stringify(group.choices[0].windows)}`);
        if (own.every(key => given.has(key))) return false;
        let counted = part.counted === true && part.window_cycle_ticks === shared_ticks;
        let why = "the long run of its own clock was not counted";
        let why_reason = reasonOf("not_counted");
        if (!counted && part.counted !== false) {
            counted_here++;
            const windows = tiledWindows(part.windows, part.window_cycle_ticks, shared_ticks);
            const trial = trialOf(windows, leftOpenOf(part, inserters, windows));
            counted = trial.result.stability_check.as_built?.wake_ups !== undefined;
            why = `its clock ${notHeldOf(trial, shared_ticks)}`;
            why_reason = reasonOf("does_not_hold_alone", { source: null, ...notHeldFields(trial) });
        }
        if (counted) {
            own.forEach(key => given.add(key));
            return true;
        }
        // each source it gives new windows, alone: today's recommended clock with only that source's windows taken from the part
        const pair = partGroups(inserters, [recommended, part], shared_ticks);
        const sources: string[] = [];
        const failed: string[] = [];
        const failed_reasons: MakerReason[] = [];
        for (const group of pair) {
            const key = group.choices.length < 2 ? undefined : `${group.source}|${JSON.stringify(group.choices[1].windows)}`;
            if (key === undefined || given.has(key)) continue;
            tried_alone++;
            const { windows, left_open } = composeOf(pair, new Map(pair.map(it => [it.source, it === group ? 1 : 0])));
            const trial = trialOf(windows, left_open);
            if (trial.holds_to_long_run) {
                given.add(key);
                sources.push(group.source);
            } else {
                failed.push(`with only its windows for ${group.source}, the recommended clock ${notHeldOf(trial, shared_ticks)}`);
                failed_reasons.push(reasonOf("does_not_hold_alone", { source: group.source, ...notHeldFields(trial) }));
            }
        }
        if (sources.length > 0) taken_for.set(part, sources);
        if (failed.length > 0) {
            refused.set(part, [why, ...failed, ...(sources.length > 0 ? [`its windows are taken for ${sources.join(", ")}`] : [])].join("; "));
            refused_reasons.set(part, [why_reason, ...failed_reasons]);
        }
        return false;
    });
    const not_admitted = input.parts.filter(part => refused.has(part)).map(part => ({ part: partName(part), why: refused.get(part)! }));
    onAdmission?.(not_admitted);
    if (makerLogOn()) {
        for (const part of input.parts) {
            const sources = taken_for.get(part) ?? [];
            if (part === recommended) partEvent(part, "recommended");
            else if (refused.has(part)) partEvent(part, "refused", { reasons: refused_reasons.get(part) ?? [], sources });
            else partEvent(part, admitted.includes(part) ? "admitted" : "no_new_windows", { sources });
        }
    }
    if (not_admitted.length > 0) logger.log(`Coordinated Sources: ${notAdmittedNote(not_admitted)}`);
    const taking = candidates.filter(part => admitted.includes(part) || taken_for.has(part));
    const groups = partGroups(inserters, [recommended, ...taking], shared_ticks, (part, source) => taken_for.get(part)?.includes(source) ?? true);
    const choosing = groups.filter(group => group.choices.length > 1);
    logger.log(`Coordinated Sources: the clocks ${[recommended, ...taking].map(part => `${partName(part)} (${part.window_cycle_ticks} ticks`
        + `${taken_for.has(part) ? `, for ${taken_for.get(part)!.join(", ")} alone` : ""})`).join(", ")}`);
    logger.log(`Coordinated Sources: ${taking.length + 1} clocks on ${shared_ticks} ticks (${counted_here} counted here, ${tried_alone} sources tried alone), `
        + `${groups.length} groups of inserters, ${choosing.length} with a choice: ${choosing.map(group => `${group.source} ${group.choices.length}`).join(", ") || "none"}`);
    if (choosing.length === 0) refuse("no source has another choice than the recommended clock's", reasonOf("no_source_has_choice"));

    const compose = (choice: ReadonlyMap<string, number>) => composeOf(groups, choice);
    const trialOfChoice = (choice: ReadonlyMap<string, number>): Trial => {
        const { windows, left_open } = compose(choice);
        return trialOf(windows, left_open);
    };
    // each judged composition once for each outcome, as the log gives it: the clock of each source, its window cycle and its wakeups on one copy
    const logged = new Set<string>();
    const compositionEvent = (choice: ReadonlyMap<string, number>, trial: Trial, outcome: string, reason: MakerReason | null, final = false): void => {
        if (!makerLogOn() || [...choice.values()].every(index => index === 0)) return;
        const key = `${JSON.stringify([...choice])}|${outcome}|${final}`;
        if (logged.has(key)) return;
        logged.add(key);
        emitMakerLog(() => ({ event: "composition", outcome, final, window_cycle_ticks: shared_ticks, wake_ups: trial.wake_ups,
            parts: Object.fromEntries(groups.map(group => [group.source, partName(group.choices[choice.get(group.source)!].parts[0])])),
            reason }));
    };

    // the judge of the local choice; with the copies, a composition is taken, or kept as the current choice, only where it also holds with
    // the copies, and a clock that does not is no result. A composition whose loss trial on one copy fails is passed as before, unjudged.
    const judgeOf = (with_copies: boolean): LocalChoiceJudge => {
        const judged = (choice: ReadonlyMap<string, number>, trial: Trial): boolean => {
            if (!with_copies || holdsWithCopies(trial)) return true;
            compositionEvent(choice, trial, "dropped", copiesReasonOf(trial));
            return false;
        };
        return {
            wakeUpsOf: choice => {
                const trial = trialOfChoice(choice);
                if (!trial.holds_to_long_run) compositionEvent(choice, trial, "dropped", reasonOf("does_not_hold", { stage: "long_run" }));
                return countOf(trial);
            },
            // the current choice where it holds as a whole; another where it also holds a tick either way and gets back from every loss (on a
            // build with a deadlock risk the losses do not decide), else where its losses could not be tried
            takes: (choice, current) => {
                const trial = trialOfChoice(choice);
                if (!holdsOf(trial)) { compositionEvent(choice, trial, "dropped", reasonOf("does_not_hold", { stage: "whole_check" })); return "passed"; }
                if (current) return judged(choice, trial) ? "taken" : "passed";
                const margin = marginOf(trial);
                if (margin !== null) { compositionEvent(choice, trial, "dropped", marginReasonOf(margin)); return "passed"; }
                const loss = deadlock_risk ? undefined : lossOf(trial);
                if (deadlock_risk || loss?.survives === true) {
                    if (!judged(choice, trial)) return "passed";
                    compositionEvent(choice, trial, "taken", null);
                    return "taken";
                }
                if (loss === null && !judged(choice, trial)) return "passed";
                compositionEvent(choice, trial, loss === null ? "untried" : "dropped", reasonOf("loss_trial_one_copy", { tried: loss !== null }));
                return loss === null ? "untried" : "passed";
            },
            refusal: choice => {
                const { windows, left_open } = compose(choice);
                if (partKey({ window_cycle_ticks: shared_ticks, windows }) === recommended_key) return "the local choice keeps the recommended clock";
                const trial = trialOf(windows, left_open);
                const margin = marginOf(trial);
                if (margin !== null) compositionEvent(choice, trial, "dropped", marginReasonOf(margin), true);
                if (margin === null && with_copies && !holdsWithCopies(trial)) return "the composed clock does not hold with the copies";
                return margin === null ? null : `the composed clock: ${marginText(margin)}`;
            },
            refusalReason: choice => {
                const { windows, left_open } = compose(choice);
                if (partKey({ window_cycle_ticks: shared_ticks, windows }) === recommended_key) return reasonOf("keeps_recommended_clock");
                const trial = trialOf(windows, left_open);
                const margin = marginOf(trial);
                if (margin === null && with_copies && !holdsWithCopies(trial)) return copiesReasonOf(trial);
                return margin === null ? null : marginReasonOf(margin);
            },
        };
    };
    const starts = localChoiceStarts(inserters, groups, recommended, candidates, shared_ticks);
    // the end of the local choice on one copy is judged with the copies; where it does not hold, the local choice runs again with them
    const endHolds = (choice: ReadonlyMap<string, number>): boolean => {
        const trial = trialOfChoice(choice);
        if (holdsWithCopies(trial)) return true;
        compositionEvent(choice, trial, "dropped", copiesReasonOf(trial));
        return false;
    };
    const { start, choice: current } = localChoiceWithCopies(groups, starts, { one_copy: judgeOf(false), with_copies: judgeOf(true) }, endHolds, logger,
        choice => onEnd?.(sourcesEndOf(recommended, groups, choice, composed => trials.knownCountOf(compose(composed).windows))));
    logger.log(`Coordinated Sources: ${starts.length > 1 ? `from ${partName(start.part)}, ` : ""}`
        + `${groups.map(group => `${group.source} from ${partName(group.choices[current.get(group.source)!].parts[0])}`).join(", ")}; `
        + `${trials.size} clocks simulated`);
    return finishedComposition({ config, made, trials, groups, inserters }, current, compose(current), options);
}


/** The inserters a part leaves always enabled, with its reasons */
function leftOpenOf(part: CoordinatedSourcesPart, inserters: readonly GroupedInserter[], windows: SerializableClockWindows): Map<string, AlwaysOnReason> {
    return new Map(inserters.flatMap(it => {
        const reason = windows[it.id]?.length ? undefined : part.always_on?.[it.id];
        return reason === undefined ? [] : [[it.id, reason] as const];
    }));
}
