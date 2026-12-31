import { sameItem } from '../../data/item-ref';
import { assumedCopySpacings, droppedOntoSharedLanes } from '../shared-lanes/shared-lane-verdict-types';
import { buildLanesOf, sharedLanesOf } from '../shared-lanes/checked-lanes-types';
import type { DisturbanceTrialVerdict } from '../trial/disturbance-trial';
import { describeSharedItem, type SharedItemDeadlockRisk } from './deadlock-risk';
import type { BlueprintGenerationResult } from '../plan/unclocked-run-types';
import { DEFAULT_KICK_START_ITEMS } from './kick-start';
import type { StartDependence } from '../trial/start-dependence';
import type { WakeUpsFromStarts } from '../wake-ups/wake-ups-from-starts';
import { notTriedSentence } from './why-not-stable';
import { OTHER_INSERTER_BELT_PICKUP, describeUncalibratedPickup, uncalibratedBeltPickups } from '../../config/pickup-calibration';
import type { Config } from '../../config/schema';
import { describeSideLoadedDrop, SIDE_LOADED_DROP_ADVICE, SIDE_LOADED_DROP_TITLE, sideLoadedDrops } from '../../config/side-loaded-drop';
import { pushTo } from '../../common/group-by';
import { chestName } from '../../common/entity-types';
import { chestDrillBecause, ownWindowsText } from '../generate/chest-drill-windows';
import { describeDropSpacing, dropSpacing, dropSpacingTable } from '../../config/drop-spacing';
import { partUncheckedText, uncheckedPartDrops } from '../../config/drop-spacing-lines';
import { describeOnePerCopyFeed, lanesExactlyFull, lanesExactlyFullNote, onePerCopyFeeds } from '../../config/lane-capacity-validator';
import type { MachineToName } from '../names/machine-name';
import { buildToNameOf } from '../names/build-names';
import type { BuildRegions } from '../graph/build-regions';
import { joinedRegionsOfConfig } from '../graph/regions';
import { beltNameInText, capitalized, chestNameInText, drillNameInText, lanesInSentence, listedInText, NO_BUILD, textWords, theName, type BuildToName } from '../names/entity-name';
import { carriedItemsOf } from '../../entities/traits/build-traits';
import type { OutputLinesEvidence } from '../plan/core-result';
import { OUTPUT_BELT_MISS_COPY, OUTPUT_LINE_ADVISORY_COPY, UNMAPPED_SIDE_LOAD_ADVICE, UNMAPPED_SIDE_LOAD_TITLE, UNMAPPED_SIDE_LOAD_WHY, outputDropName, outputLineAdvisoryGroups, outputLineFallbackFact } from '../../config/output-line-advisories';
import { outputBeltsNotRun, outputLineDropKey } from '../../entities/belt/join/output-line';
import { dropTicks, entityNamer, insertionLimitsInsight, itemInText, loopingRecipeInsight, outputHandInsight, planVersusClockInsight, round, spareTimeInsight, wakeUpsInsight } from './insights-core';
import type { ClockInsight } from './insights-core';
import { movedText, unitOf, unstableClockInsight } from './refused-clock';
import { ownWindowsShort } from './own-windows-short';
import { containerDeadlockRiskText, underItsTitle } from './container-deadlock-risk';


/**
 * The wake-ups insight of a clock of a build with a loop, whose wake-ups depend on how it starts (see wake-ups-from-starts.ts): its title is the mean it is
 * ranked by, and it says the range over the starts before what the long run from the judged start found, which its table
 * stays of. The other insights are returned as they are.
 */
export function withWakeUpsFromStarts(insights: readonly ClockInsight[], from_starts: WakeUpsFromStarts): ClockInsight[] {
    const figures = from_starts.wake_ups_per_minute;
    return insights.map(insight => insight.id !== "wake-ups" ? insight : {
        ...insight,
        title: `The inserters are woken ${round(from_starts.mean)} times a minute on average`,
        what: `With a loop in the build, how often depends on where the clock is when the build starts: ${round(Math.min(...figures))} to `
            + `${round(Math.max(...figures))} times a minute from ${figures.length} start points, ${round(from_starts.mean)} on average. `
            + insight.what.replace("In a long run of this clock the inserters", "In a long run of this clock from the cold start the inserters"),
        explanation: `${insight.explanation} A build with a loop can settle into more than one steady state, and which one depends `
            + "on how it starts; each wakes the inserters a different number of times, so a clock is compared by their average.",
    });
}


/** The config of a clock, and the ticks after which the clock repeats as it is listed: whole ones where it is rounded down */
interface ClockOfConfig {
    config: Config;
    ticks: number;
}

/**
 * The note of a clock that misses the expected output, and after its reason that nothing takes an item out of a container of
 * the build, where that is so. The user's own enable windows, where they are the reason, stand in its Why, so it goes there.
 */
function withUntakenCargo(note: ClockInsight, config: Config | undefined): ClockInsight {
    const untaken = config === undefined ? "" : containerDeadlockRiskText(config, true);
    if (untaken === "") return note;
    return note.own_windows_short === undefined ? { ...note, what: `${note.what} ${untaken}` } : { ...note, why: `${note.why} ${untaken}` };
}

/** Why a clock that misses the expected output, below or above it, is listed as unstable */
function unstableInsight(result: BlueprintGenerationResult, build: BuildToName, clock?: ClockOfConfig): ClockInsight {
    const check = result.stability_check;
    const as_built = check.as_built;
    const container_deadlock_risk = (as_built ?? check).container_deadlock_risk;
    if (container_deadlock_risk !== undefined) return { id: "unstable", scope: "clock", title: "Deadlock risk", what: underItsTitle(container_deadlock_risk), why: "", explanation: "" };
    // a long-run mean is not a whole number of items: shown to two decimals
    const actual = round(as_built?.actual_output_items ?? check.actual_output_items, 2);
    const unit = unitOf(result.output_cycle_plan.fluid_per_cycle === undefined ? undefined : "fluid");
    const repeats = as_built?.repeat_window_cycles !== undefined && as_built.repeat_output_items !== undefined
        ? ` The build repeats every ${as_built.repeat_window_cycles} periods and moves ${as_built.repeat_output_items} of `
            + `${check.expected_output_items * as_built.repeat_window_cycles} ${unit} over them.`
        : "";
    const offset = as_built?.failed_start_offset;
    // by the judged output against the expected output: below, it underproduces; above, it overproduces
    const judged = as_built?.actual_output_items ?? check.actual_output_items;
    const what = movedText(actual, check.expected_output_items, as_built?.output_basis === "long-run mean", unit)
        + (offset ? ` when the clock started ${offset} ticks later relative to the machines` : "") + `.${repeats}`;
    // above the expected output only what was measured is said: the reason below is of a clock that falls behind
    if (judged > check.expected_output_items) {
        return withUntakenCargo({ id: "unstable", scope: "clock", title: "This clock overproduces", what, why: "", explanation: "Use a clock marked Stable." }, clock?.config);
    }
    return withUntakenCargo(unstableClockInsight(what, judged < check.expected_output_items, clock && ownWindowsShort(clock.config, clock.ticks, build)), clock?.config);
}


/** Why a clock that reaches its target from some starts only is listed as unstable, with where it settles elsewhere */
export function startDependenceInsight(note: string, dependence: StartDependence): ClockInsight {
    return {
        id: "start-dependence",
        scope: "clock",
        title: dependence.verdict === "start-dependent" ? "This clock depends on how it is started"
            : dependence.verdict === "stable" ? "This clock reaches the target from every sampled start"
                : "This clock does not reach the target from any sampled start",
        what: note,
        why: "The simulator tried empty machines with initial clock phases and competing-taker orders: "
            + dependence.starts.map(start => start.label).join("; ") + ". These are cold starts, not filled or free-running builds.",
        explanation: "The sampled outcomes above show which starts reached the target. These samples do not cover every possible "
            + "state of a running build or every build order; inspect them before choosing the clock.",
    };
}


/** The insights for one potential clock, the ones about the whole build first */
/** Why a clock that holds its expected output is still not listed as stable (GOALS.md, "Backpressure Loss") */
export function disturbanceTrialInsight(verdict: DisturbanceTrialVerdict, expected_output_items: number, product_kind?: "fluid"): ClockInsight {
    const what = verdict.broken_by.length > 0
        ? `This clock moves its ${expected_output_items} ${unitOf(product_kind)} every period for as long as nothing runs out and nothing backs up. `
            + `It does not go back to them by itself after a supply stop or an output blockage: ${verdict.broken_by.join("; ")}.${notTriedSentence(verdict.not_tried)}`
        : `The run the losses are tried on did not hold ${expected_output_items} ${unitOf(product_kind)} a period with nothing cut, so no supply stop or output blockage says `
            + "anything about this clock.";
    return {
        id: "backpressure-loss",
        scope: "clock",
        title: "This clock does not go back to its rate by itself after a supply stop or an output blockage",
        what,
        why: "When an item stops arriving, or the output is not taken away, the machines run dry or fill up. Once it is back, "
            + "every machine goes on from what it holds then, and the enable windows of this clock do not bring the build back from "
            + "there. Each supply stop and output blockage is tried in the simulator: "
            + "cut at four places in the period, and for a quarter, a half, three quarters and all of the time the build "
            + "takes to stop. A supply is also stopped between hands of an item that a machine needs together for one hand "
            + "of its product.",
        explanation: "Such a build has to be restarted by hand after an input ran out or the output backed up. Use a "
            + "clock marked Stable. Where no clock of a build is, the build may not be able to go back to its rate by itself after a supply stop or an output blockage, whatever the clock, "
            + "and its clocks are offered for what they are.",
    };
}


/** That the build can deadlock whatever its clock is, and which inserters it is about */
export function deadlockRiskInsight(risks: readonly SharedItemDeadlockRisk[], build: BuildToName = NO_BUILD): ClockInsight {
    return {
        id: "deadlock-risk",
        scope: "build",
        title: "This build has a deadlock risk: two inserters bring the same item",
        what: risks.map(risk => describeSharedItem(risk, build)).join(" "),
        why: "An inserter that starts picking an item up after the other has already put it in finds the item at its insertion "
            + "limit by the time its hand is ready, and holds the hand until the machine has used enough for it to drop. While it "
            + "holds it, it takes nothing else. If the machine then runs out of what only that inserter brings while "
            + "the shared item is still at its limit, the machine cannot craft, the item never goes down, and the inserter never "
            + "lets go.",
        explanation: "The build then stops for good, whatever the clock does afterwards, and has to be cleared by hand. Whether it "
            + "happens depends on the timing of the two inserters against each other. The loss trials do not see "
            + "it, so on this build they do not decide which clock is recommended: the clocks that hold the setpoint are ranked "
            + "by their wakeups. A build is free of the risk when each item is brought to a machine by one inserter only, or "
            + "when an inserter that shares an item brings nothing else.",
    };
}


/**
 * That belt pickups of the build are outside what belt pickup timing was calibrated on, and which: an item taken in
 * belt stacks other than 4 or with a hand other than 16. None when every belt pickup is inside it.
 */
export function beltPickupNotTestedInsights(config: Config): ClockInsight[] {
    const pickups = uncalibratedBeltPickups(config);
    const described = (list: typeof pickups) => list.map(pickup => describeUncalibratedPickup(pickup, { build: buildToNameOf(config), numbered: false })).join(" ");
    const explanation = "The clock may not match the game: its rate, stability and wakeups are worked out from pickup timing "
        + "never checked there.";
    // the legendary stack inserter's pickups against its calibration; the other inserters' against their game recordings
    const calibrated_kind = pickups.filter(pickup => pickup.recorded_hands === undefined);
    const other = pickups.filter(pickup => pickup.recorded_hands !== undefined);
    const insights: ClockInsight[] = [];
    if (calibrated_kind.length > 0) {
        insights.push({
            id: "belt-pickup-not-tested",
            scope: "build",
            title: "Not tested: belt pickup outside 16-item hands on 4-item belt stacks",
            what: described(calibrated_kind),
            why: "The timing of this belt pickup is not tested in the game.",
            explanation,
        });
    }
    if (other.length > 0) {
        insights.push({
            id: "belt-pickup-not-recorded",
            scope: "build",
            title: "Not tested: belt pickup outside the game recordings",
            what: described(other),
            why: `${OTHER_INSERTER_BELT_PICKUP}.`,
            explanation,
        });
    }
    return insights;
}


/**
 * That drops of the build are marked as side-loading onto a belt downstream: a known limit, as the config
 * describes the belts as one belt or leaves out the routes of some copies. None when no drop is marked.
 */
export function sideLoadedDropInsights(config: Config): ClockInsight[] {
    const drops = sideLoadedDrops(config);
    if (drops.length === 0) {
        return [];
    }
    const unmapped = drops.some(drop => drop.unmapped_copies !== undefined);
    return [{
        id: unmapped ? "output-line-fallback-unmapped-drop" : "side-loaded-drop",
        scope: "build",
        title: unmapped ? UNMAPPED_SIDE_LOAD_TITLE : SIDE_LOADED_DROP_TITLE,
        what: drops.map(drop => describeSideLoadedDrop(drop, { build: buildToNameOf(config), numbered: false })).join(" "),
        why: unmapped ? UNMAPPED_SIDE_LOAD_WHY : "",
        explanation: unmapped ? UNMAPPED_SIDE_LOAD_ADVICE : SIDE_LOADED_DROP_ADVICE,
        ...(unmapped && { mark: "caution" as const, inserters: drops.map(drop => drop.inserter_id) }),
    }];
}


/**
 * Where the drops of the output inserters onto a shared belt land, for the clock the result follows (config/drop-spacing.ts):
 * whether the hands of all the copies fit between each other or land on each other. None when the config does not say enough
 * (no places, copies without a gap) or no output inserter drops on a belt. `run_with_copies`: whether the run of the copies was
 * made for the clock and ran the output belt (checked-lanes.ts), which decides whether the explanation says the simulator counts the
 * wait of the drops the output belt states. Where copies have a fraction and the model gives no part copy, lines are not judged: the
 * note says so, and is the only note then.
 */
export function dropSpacingInsights(result: Pick<BlueprintGenerationResult, "clock_only_run" | "serializable_state_transition_history">, config: Config,
    run_with_copies = false): ClockInsight[] {
    const run = result.clock_only_run?.state_transition_history ?? result.serializable_state_transition_history;
    const starts = new Map<number, number[]>();
    config.inserters.forEach((inserter, index) => {
        const id = inserter.id ?? index + 1;
        if (inserter.sink.type === "belt") starts.set(id, dropTicks(run, `inserter:${id}`));
    });
    const spacing = dropSpacing(config, starts, run.total_duration_ticks);
    // the names are made only where a note is made: building them reads the recipe data of every machine
    const names = () => ({ build: buildToNameOf(config), numbered: false });
    if (spacing === null) {
        const part = uncheckedPartDrops(config);
        return part.length === 0 ? [] : [{ id: "drop-spacing", scope: "clock", title: "Drops of a partial copy are not checked", what: partUncheckedText(part, names()), why: "", explanation: "" }];
    }
    const text = describeDropSpacing(spacing, names(), run_with_copies);
    return [{ id: "drop-spacing", scope: "clock", title: text.title, what: text.what, why: text.why, explanation: text.explanation, table: dropSpacingTable(spacing) }];
}


/** That the drops of the copies fill the lanes of a belt exactly, so that nothing is left over for a wait */
export function lanesExactlyFullInsights(config: Config, judged?: OutputLinesEvidence): ClockInsight[] {
    let issues;
    try {
        issues = lanesExactlyFull(config, judged ?? null);
    } catch {
        return [];
    }
    const build = buildToNameOf(config);
    const note = lanesExactlyFullNote(issues, { build, numbered: false });
    if (note === null) {
        return [];
    }
    const lanes = issues.map(issue => lanesInSentence(issue.lanes.map(lane => ({ belt_id: issue.belt_id, lane })), build)).join(" and ");
    const title = `${capitalized(lanes)} ${issues.length === 1 && issues[0].lanes.length === 1 ? "is" : "are"} exactly full`;
    return [{ id: "lanes-exactly-full", scope: config.output_lines === undefined ? "build" : "clock", title, what: note, why: "", explanation: "" }];
}



/** Observations on the output lines for this listing. Imported reasons are available even without a run. */
export function outputLinesInsights(config: Config, evidence: OutputLinesEvidence | undefined, judged: boolean): ClockInsight[] {
    if (config.output_lines === undefined) return [];
    const insights: ClockInsight[] = [];
    const reasons = new Map(config.output_lines.fallbacks.map(row => [outputLineDropKey(row.inserter, row.copy), outputLineFallbackFact(row)] as const));
    if (judged) {
        for (const row of evidence?.statuses ?? []) {
            if (row.status === "fallback" && row.rule === "runtime-refused" && row.reason !== undefined) {
                reasons.set(outputLineDropKey(row.inserter, row.copy), outputLineFallbackFact({ ...row, rule: "runtime-refused", reason: row.reason }));
            }
        }
    }
    for (const { kind, drops } of outputLineAdvisoryGroups([...reasons.values()])) {
        const words = OUTPUT_LINE_ADVISORY_COPY[kind];
        insights.push({
            id: `output-line-fallback-${kind}`,
            scope: kind === "runtime-position" ? "clock" : "build",
            title: words.title,
            what: `${listedInText(drops.map(outputDropName))}. ${words.why}`,
            why: "",
            explanation: words.fix,
            inserters: [...new Set(drops.map(drop => drop.inserter))],
        });
    }
    // A wait can end without costing a swing. Surface the shortfall that the user can act on.
    const misses = judged ? evidence?.misses : undefined;
    if (misses?.length) {
        const inserters = [...new Set(misses.map(miss => miss.inserter))].sort((a, b) => a - b);
        insights.push({ ...OUTPUT_BELT_MISS_COPY, scope: "clock", inserters });
    }
    return insights;
}


/**
 * That the copies were checked on the lanes they share at a spacing the config does not give (no `copy_offset`): a
 * warning with the spacing assumed, as the result of the check depends on it. None where the config gives it.
 */
export function assumedCopySpacingInsights(config: Config): ClockInsight[] {
    const spacings = assumedCopySpacings(config);
    if (spacings.length === 0) return [];
    const build = buildToNameOf(config);
    const by_tiles = new Map<number, Map<number, number[]>>();
    for (const { belt_id, lane, tiles } of spacings) {
        const of_tiles = by_tiles.get(tiles) ?? new Map<number, number[]>();
        pushTo(of_tiles, belt_id, lane);
        by_tiles.set(tiles, of_tiles);
    }
    const places = [...by_tiles].map(([tiles, belts]) => `The check puts the copies ${Number.isInteger(tiles) ? tiles : tiles.toFixed(1)} `
        + `${tiles === 1 ? "tile" : "tiles"} apart on ${[...belts].map(([belt_id, lanes]) => lanesInSentence(lanes.map(lane => ({ belt_id, lane })), build)).join(" and ")}.`);
    return [{ id: "assumed-copy-spacing", scope: "build", title: "The copies are checked at a spacing the configuration does not give",
        what: `The configuration has no copy_offset. ${places.join(" ")} `
            + "Set copy_offset to the distance from one copy to the next.",
        why: "", explanation: "" }];
}


/** That the check of the shared lanes leaves out each lane the copies share on a belt the build drops onto */
export function droppedOntoSharedLaneInsights(config: Config): ClockInsight[] {
    const lanes = droppedOntoSharedLanes(config);
    const build = lanes.length === 0 ? NO_BUILD : buildToNameOf(config);
    // a build of one copy has its lane checked with every inserter that takes from it, not with copies
    const every = config.setpoint.copies > 1 ? "every copy" : "every inserter that takes from it";
    return lanes.map(({ belt_id, lane }) => ({ id: `shared-lane-not-checked-${belt_id}-${lane}`, scope: "build" as const,
        title: `${capitalized(lanesInSentence([{ belt_id, lane }], build))} is not checked with ${every} on it`,
        what: `${capitalized(lanesInSentence([{ belt_id, lane }], build))} is not checked with ${every} on it. The build drops items onto this belt, and the check of a `
            + "shared lane does not run those drops yet.",
        why: "", explanation: "" }));
}


/**
 * That the output hands that share a belt are not judged as one line: two or more output inserters drop the target onto a
 * belt, counting those of every copy, and the config states neither an `output_belt` nor a drop spot (`sink.drop`) for the
 * hands on that belt. The clock is judged as if each hand dropped onto a free belt (checked-lanes.ts: a plain output lane).
 * Without output lines this applies only to shared output lanes. A stated graph uses the listed clock's evidence for
 * each output belt. A stated `output_belt` that the simulator cannot run gives one note for the build. The note does not decide
 * the clock's verdict.
 */
export function outputLineNotJudgedInsights(config: Config, judged?: OutputLinesEvidence): ClockInsight[] {
    // a config that states its output belt states its line: judged with the copies where the simulator can run it
    if (config.output_lines === undefined && config.output_belt !== undefined) {
        return outputBeltsNotRun(config).size === 0 ? [] : [{ id: "output-belt-not-checked", scope: "build", title: "The output belt was not checked",
            what: "The simulator runs a stated output belt only where the output inserters drop onto turbo belts with stacks of 4. "
                + "The clock was judged without this output belt.",
            why: "", explanation: "A clock that is stable here can make less in the game. Check the output rate in the game." }];
    }
    let lanes;
    try {
        const candidates = config.output_lines === undefined ? sharedLanesOf(config) : buildLanesOf(config);
        lanes = candidates.filter(lane => lane.role === "output" && sameItem(lane.item, config.setpoint.item));
    } catch {
        return [];
    }
    const graph = new Set(judged?.statuses.filter(row => row.status === "graph").map(row => outputLineDropKey(row.inserter, row.copy)));
    const carried = config.output_lines !== undefined && lanes.length > 0 ? carriedItemsOf(config) : null;
    const geometry = (belt_id: number) => config.inserters.every((inserter, index) => {
        if (inserter.sink.type !== "belt" || inserter.sink.id !== belt_id) return true;
        if (carried === null) return inserter.sink.drop !== undefined;
        if (!carried(index).has(config.setpoint.item)) return true;
        const id = inserter.id ?? index + 1;
        return Array.from({ length: Math.ceil(config.setpoint.copies) }, (_, copy) => outputLineDropKey(id, copy + 1)).every(key => graph.has(key));
    });
    const belts = [...new Set(lanes.map(lane => lane.belt_id))].filter(belt_id => !geometry(belt_id)).sort((a, b) => a - b);
    const build = belts.length === 0 ? NO_BUILD : buildToNameOf(config);
    return belts.map(belt_id => {
        const belt = theName(beltNameInText(belt_id, build));
        if (config.output_lines !== undefined) return { id: `output-line-not-judged-${belt_id}`, scope: "clock" as const,
            title: `Output lines of ${belt} were not judged`,
            what: `The run did not judge every output drop onto ${belt} on the output lines.`, why: "",
            explanation: "See the notes for drops outside the output lines. Check the clock in the game." };
        return { id: `output-line-not-judged-${belt_id}`, scope: "build" as const,
            title: `The output line of ${belt} was not judged`,
            what: `Two or more output inserters drop onto ${belt}, counting those of every copy, and the configuration does not state its output line. `
                + "The clock was judged as if each output inserter dropped onto a belt of its own.",
            why: "",
            explanation: "A clock that is stable here can make less in the game. State the output line: set output_belt, or give each of these inserters "
                + "a drop (the lane and the position)." };
    });
}


/**
 * Where the build would have repeated groups of machines but for the lanes that arms of two or more groups drop on (`joinedRegionsOf`):
 * one notice for each such group of the planner, naming those lanes, or their belt where the model's lane is a default (no arm that
 * drops on it states its drop, and the belt lists two lanes of its item), and the inserters by number. None where the copies
 * conversion can make the build one unit with copies: that is the step to take there.
 */
export function regionsJoinedInsights(config: Config, regions: BuildRegions | undefined): ClockInsight[] {
    if (regions === undefined || regions.copies_conversion === "available") return [];
    let joined;
    try {
        joined = joinedRegionsOfConfig(config, regions.orbits);
    } catch {
        return [];
    }
    const number = (key: string) => Number(key.split(":")[1]);
    const keys = config.inserters.map((inserter, index) => `inserter:${inserter.id ?? index + 1}`);
    return joined.map(({ anchor, lanes }) => {
        const places = new Map<string, string>();
        const order = (key: string) => key.split("/").map(number);
        const sorted = [...lanes].sort((a, b) => order(a.lane)[0] - order(b.lane)[0] || order(a.lane)[1] - order(b.lane)[1]);
        for (const { lane, inserters } of sorted) {
            const [belt, side] = lane.split("/").map(number);
            const item = config.belts.find(it => it.id === belt)?.lanes[side - 1]?.ingredient;
            const listed = config.belts.find(it => it.id === belt)?.lanes.filter(it => sameItem(it.ingredient, item)).length ?? 0;
            const stated = inserters.some(key => {
                const sink = config.inserters[keys.indexOf(key)]?.sink;
                return sink?.type === "belt" && sink.drop !== undefined;
            });
            const place = stated || listed === 1 ? `lane ${side} of belt ${belt}` : `belt ${belt}`;
            if (!places.has(place)) places.set(place, "");
        }
        const where = listedInText([...places.keys()]);
        const arms = [...new Set(lanes.flatMap(it => it.inserters))].map(number).sort((a, b) => a - b);
        return { id: `repeated-groups-joined-${anchor.replace(":", "-")}`, scope: "build" as const,
            title: `${capitalized(where)} ${places.size === 1 ? "keeps" : "keep"} the repeated groups of machines from sharing one clock`,
            what: `The build has groups of machines that repeat, but inserters ${listedInText(arms.map(String))} of more than one group drop onto ${where}. `
                + "So the generator plans the build as one group.",
            why: "",
            explanation: "Where each group drops onto a lane of its own, the generator can try one group's clock on every group." };
    });
}


/** The supply rate each copy's lane needs, for every lane that is per copy */
export function onePerCopyFeedInsights(config: Config): ClockInsight[] {
    let feeds;
    try {
        feeds = onePerCopyFeeds(config);
    } catch {
        return [];
    }
    const build = feeds.length === 0 ? NO_BUILD : buildToNameOf(config);
    return feeds.map(feed => {
        const lanes = lanesInSentence(feed.lanes.map(lane => ({ belt_id: feed.belt_id, lane })), build);
        return { id: `one-per-copy-feed-${feed.belt_id}-${feed.lanes.join("-")}`, scope: "build" as const,
            title: `The supply rate that ${lanes} ${feed.lanes.length === 1 ? "needs" : "need"} in each copy`,
            what: describeOnePerCopyFeed(feed, { build, numbered: false }), why: "", explanation: "" };
    });
}


/** A machine that the target does not need, whose inserters the clock keeps off but for those with an enable rule of the user's */
function unusedMachineInsights(result: BlueprintGenerationResult, machines: readonly MachineToName[]): ClockInsight[] {
    return (result.unused_machines ?? []).flatMap(({ machine: key, off, kept }) => {
        const machine = machines.find(it => `machine:${it.id}` === key);
        if (machine === undefined || off.length + kept.length === 0) return [];
        const name = `Machine ${machine.id} (${textWords().recipe(machine.recipe)}) is not needed for this setpoint`;
        const set = kept.map(id => Number(id.slice("inserter:".length))).sort((a, b) => a - b).map(String);
        const [keep, rule] = set.length === 1 ? [`Inserter ${set[0]} keeps`, "rule"] : [`Inserters ${listedInText(set)} keep`, "rules"];
        const title = kept.length === 0 ? `${name}, so the clock keeps its inserters off.`
            : off.length === 0 ? `${name}. Its inserters keep the enable rules that you set.`
                : `${name}. ${keep} the enable ${rule} that you set; the clock keeps its other inserters off.`;
        return [{ id: `unused-machine-${machine.id}`, scope: "clock" as const, title, what: "", why: "", explanation: "" }];
    });
}


/**
 * The insights of a clock; `machines`, the config's, name the machines in them (machine-name.ts), and `build` the belts,
 * inserters, chests and drills (entity-name.ts). With the `clock` it is known whether the user's own enable windows are why it is
 * unstable (own-windows-short.ts)
 */
export function clockInsights(result: BlueprintGenerationResult, holds: boolean, machines: readonly MachineToName[], kick_start_items = DEFAULT_KICK_START_ITEMS,
    build: BuildToName = NO_BUILD, clock?: ClockOfConfig): ClockInsight[] {
    // the run the blueprint follows; build-wide numbers are only read from a clock that holds the target
    const run = result.clock_only_run?.state_transition_history ?? result.serializable_state_transition_history;
    // an inserter that never moved in one run is only listed in the other
    const entities = [...run.entities, ...result.serializable_state_transition_history.entities];
    const nameOf = entityNamer(machines, build);
    const insights: (ClockInsight | null)[] = [
        result.splitter_route_note === undefined ? null : {
            id: "splitter-route-unchecked", scope: "build", title: "Clock unchecked across the splitter",
            what: result.splitter_route_note, why: "", explanation: "",
        },
        ...unusedMachineInsights(result, machines),
        loopingRecipeInsight(result, entities, kick_start_items, machines, nameOf),
        holds ? spareTimeInsight(result, run, nameOf) : null,
        insertionLimitsInsight(result, entities, nameOf),
        outputHandInsight(result, entities, nameOf),
        holds ? null : unstableInsight(result, build, clock),
        holds ? planVersusClockInsight(result, nameOf) : null,
        wakeUpsInsight(result, entities, nameOf),
    ];
    return insights.filter((it): it is ClockInsight => it !== null);
}


/**
 * What the clock gives each drill that drops into a chest (see chestDrillWindows): windows that keep the chest's takers
 * supplied just in time, or why it stays always enabled. None for a build without such a drill.
 */
export function chestDrillInsights(result: Pick<BlueprintGenerationResult, "chest_drills" | "simulation_duration">, build: BuildToName = NO_BUILD): ClockInsight[] {
    const drills = result.chest_drills ?? [];
    if (drills.length === 0) {
        return [];
    }
    const clocked = drills.filter(drill => drill.enabled_ticks !== null);
    const others = drills.filter(drill => drill.own_windows === undefined);
    const own = "The generator changes none of your enable windows. A clock that does not hold with them is listed as unstable.";
    const planned = "enable window ends the tick before an inserter takes from the chest, and is as long as the drill needs to mine "
        + "what is taken until its next enable window, checked by running the drill against the takes. The enable windows are not part of "
        + "the swing counts and do not change the inserters' enable windows; the clock-only check and the loss trials are run "
        + "with them. A clock that does not hold with them is made again with them a tick longer, then with the drill always "
        + "enabled. A drill stays always enabled where nothing times it: no inserter of the plan takes its item out of the "
        + "chest, something else fills the chest with the same item, or the configuration sets it so.";
    const window_cycle_ticks = Number(result.simulation_duration.ticks.toFixed(2));
    return [{
        id: "chest-drill-windows",
        scope: "clock",
        title: others.length === 0 ? "The drills into containers use your enable windows"
            : clocked.length === drills.length ? others.length < drills.length ? "Some drills into containers use your enable windows" : "The drills into containers are enabled just in time"
            : clocked.length === 0 ? "The drills into containers are always enabled" : "Some drills into containers are always enabled",
        what: drills.map(drill => {
            // a drill by what it mines and its chest by its kind (entity-name.ts) where the build names them, else by their numbers
            const named = build.drills.some(it => it.id === drill.drill_id);
            const chest = build.chests.some(it => it.id === drill.chest_id) ? theName(chestNameInText(drill.chest_id, build))
                : chestName(drill.chest_type, drill.chest_id);
            const into = `${named ? capitalized(theName(drillNameInText(drill.drill_id, build))) : `Drill ${drill.drill_id}`} `
                + `drops ${itemInText(drill.item)} into ${chest}`;
            if (drill.enabled_ticks === null) {
                return `${into} and is always enabled: ${drill.always_enabled_because === undefined ? "nothing times it" : chestDrillBecause(drill.always_enabled_because, build)}.`;
            }
            if (drill.own_windows) return `${into} and is ${ownWindowsText(drill.own_windows)}.`;
            const ticks = Number(drill.enabled_ticks.toFixed(2));
            return `${into} and is enabled ${ticks} tick${ticks === 1 ? "" : "s"} of the ${window_cycle_ticks}-tick period, in ${Number(drill.window_count.toFixed(2))} enable window${drill.window_count === 1 ? "" : "s"}.`;
        }).join(" "),
        why: "A drill mines into a hold of its own and, each tick it is enabled, first drops what it holds into the chest, as far "
            + "as the chest has room. What it mines in its last enabled tick stays in the hold while it is disabled and drops "
            + "first in its next enable window. Disabled, it keeps its hold and its progress.",
        explanation: others.length === drills.length ? `Each ${planned}` : others.length === 0 ? own : `${own} For the other drills, each ${planned}`,
    }];
}

/**
 * Why a drill into a machine stays always enabled on a clock: its enable windows would cover the whole period, or the
 * clock did not hold with them (nor with them a tick longer). Emits nothing when every machine drill has windows or is
 * set to Always on in the configuration.
 */
export function machineDrillInsights(
    result: Pick<BlueprintGenerationResult, "always_on_reasons" | "simulation_duration">,
    build: BuildToName = NO_BUILD,
): ClockInsight[] {
    const entries = Object.entries(result.always_on_reasons ?? {}).flatMap(([id, reason]) => {
        if (!id.startsWith("drill:") || (reason.kind !== "full-duty-cycle" && reason.kind !== "machine-drill")) return [];
        return [{ drill_id: Number(id.slice("drill:".length)), reason }];
    }).sort((a, b) => a.drill_id - b.drill_id);
    if (entries.length === 0) return [];
    const window_cycle_ticks = Number(result.simulation_duration.ticks.toFixed(2));
    return [{
        id: "machine-drill-windows",
        scope: "clock",
        title: entries.length === 1 ? "A drill into a machine is always enabled" : "Drills into machines are always enabled",
        what: entries.map(({ drill_id, reason }) => {
            const named = build.drills.some(it => it.id === drill_id);
            const drill = named ? capitalized(theName(drillNameInText(drill_id, build))) : `Drill ${drill_id}`;
            return reason.kind === "full-duty-cycle"
                ? `${drill} is always enabled: its enable windows would cover the whole ${window_cycle_ticks}-tick period.`
                : `${drill} is always enabled: the clock is not stable with its enable windows, nor with them a tick longer.`;
        }).join(" "),
        why: "No combinator is exported for a drill that stays always enabled, so no always-on decider sits on the clock.",
        explanation: "A drill into a machine receives evenly spaced enable windows unless they would cover the whole period, "
            + "the clock is not stable with them (nor with them a tick longer), or the configuration sets it to Always on.",
    }];
}
