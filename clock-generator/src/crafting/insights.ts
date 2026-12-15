import { ItemSet, sameItem } from "../data/item-ref";
import { type ItemRef } from "../data/item-ref";
import { assumedCopySpacings, droppedOntoSharedLanes } from "./shared-lane-verdict";
import { buildLanesOf, sharedLanesOf } from "./checked-lanes";
import { SerializableMachineFacts } from "../data-types/machine-facts";
import { InserterStatus, MachineStatus } from "../state";
import { recoveryBinsOf, type DisturbanceTrialVerdict } from "./disturbance-trial";
import { subtickClockForWindowCycle } from "../common/subtick-window-cycle";
import { describeSharedItem, type SharedItemDeadlockRisk } from "./deadlock-risk";
import type { BlueprintGenerationResult } from "./generate-blueprint";
import { CompactEntityStateTransitions, CompactStateTransitionHistory, transitionsOf } from "./sequence/compact-history";
import { DEFAULT_KICK_START_ITEMS, kickStartTaken } from "./kick-start";
import type { StartDependence } from "./start-dependence";
import type { WakeUpsFromStarts } from "./wake-ups-from-starts";
import { notTriedSentence, type SpareTime } from "./why-not-stable";
import { recipeForItemTransfers } from "../config/output-transfer";
import { BELT_PICKUP_CALIBRATION, OTHER_INSERTER_BELT_PICKUP, describeUncalibratedPickup, uncalibratedBeltPickups } from "../config/pickup-calibration";
import type { Config } from "../config/schema";
import { describeSideLoadedDrop, SIDE_LOADED_DROP_ADVICE, SIDE_LOADED_DROP_TITLE, sideLoadedDrops } from "../config/side-loaded-drop";
import { chestName } from "../common/entity-types";
import { chestDrillBecause } from "./chest-drill-windows";
import { describeDropSpacing, dropSpacing, dropSpacingTable, partUncheckedText, uncheckedPartDrops } from "../config/drop-spacing";
import { describeOnePerCopyFeed, lanesExactlyFull, lanesExactlyFullNote, onePerCopyFeeds } from "../config/lane-capacity-validator";
import { machineNameOf, type MachineToName } from "./machine-name";
import { buildToNameOf } from "./build-names";
import type { BuildRegions } from "./graph/build-regions";
import { joinedRegionsOfConfig } from "./graph/regions";
import { beltNameInText, capitalized, chestNameInText, drillNameInText, entityNameOf, lanesInSentence, listedInText, NO_BUILD, textWords, theName, type BuildToName } from "./entity-name";
import { carriedItemsOf } from "../entities/traits/build-traits";
import type { OutputLinesEvidence, OutputLinesJoin } from "./plan/core-result";
import { OUTPUT_LINE_ADVISORY_COPY, outputDropName, outputLineAdvisoryGroups, outputLineFallbackFact } from "../config/output-line-advisories";
import { outputLineDropKey } from "../entities/belt/join/output-line";

export { outputSwingLimitInsights } from "./output-swing-pass";

/** Facts of one machine of the build, for explaining what its limits allow */
export interface MachineFactsEntry {
    entity_id: string;
    facts: SerializableMachineFacts;
}

/**
 * Something the simulation found that is worth explaining to someone reading a potential clock, as a what, a why
 * and an explanation.
 */
export interface ClockInsight {
    id: string;
    /** "build" holds for every potential clock of the configuration, "clock" for the one it is listed under */
    scope: "build" | "clock";
    title: string;
    /** What the simulation found, with this build's numbers */
    what: string;
    /** Why the game behaves that way; empty where the insight gives no reason, and the page then shows no Why part */
    why: string;
    /** What that means for the clock */
    explanation: string;
    /** The numbers behind the text */
    table?: { columns: string[]; rows: string[][] };
    /** Drop ticks of the plan and of the exported clock per inserter, for drawing them against each other */
    swing_comparison?: SwingComparison;
    /** The spare-time insight's tightest machine, in numbers (see whyNotStable) */
    spare_time?: SpareTime;
}

export interface SwingComparison {
    /** Length of the compared run in ticks */
    window_cycle_ticks: number;
    inserters: { label: string; planned: number[]; clocked: number[] }[];
}

/** Drop ticks further apart than this between the plan and the clock-only run count as a different swing */
const SAME_SWING_TOLERANCE_TICKS = 4;

const round = (value: number, digits = 1) => Number(value.toFixed(digits));

/**
 * How the insights name an entity of the history: a machine by its kind and recipe (machine-name.ts), a belt, an inserter, a
 * chest and a drill by their items (entity-name.ts), anything else by its label
 */
interface EntityName {
    /** In a table cell: "foundry that makes casting iron", "accumulator belt (belt 1)" */
    cell: string;
    /** In a sentence: "the foundry that makes casting iron", "the inserter that moves battery" */
    in_sentence: string;
}

/** Names an entity of the history by its id among the config's machines and the build's other entities, or by its label where it is none of them */
function entityNamer(machines: readonly MachineToName[], build: BuildToName): (entity: { entity_id: string; label: string }) => EntityName {
    return entity => {
        const name = machineNameOf(entity.entity_id, machines) ?? entityNameOf(entity.entity_id, build);
        return name === undefined || /^(belt|inserter|chest|drill) \d/.test(name) ? { cell: entity.label, in_sentence: entity.label } : { cell: name, in_sentence: `the ${name}` };
    };
}

/** A sentence's first letter upper case */
const capital = capitalized;
/** An item or a recipe as a sentence writes it (entity-name.ts, textWords); a table cell keeps the id */
const itemInText = (id: ItemRef) => textWords().item(id);
const recipeInText = (id: string) => textWords().recipe(id);
const ticksList = (ticks: number[]) => ticks.length === 0 ? "never" : ticks.join(", ");

function workingTicks(run: CompactStateTransitionHistory, entity: CompactEntityStateTransitions, window_cycle_ticks: number): number {
    const sorted = transitionsOf(run, entity).sort((a, b) => a.tick - b.tick);
    const segments = [
        { status: entity.initial_status, start: 0, end: sorted[0]?.tick ?? window_cycle_ticks },
        ...sorted.map(it => ({ status: it.to_status, start: it.tick, end: it.tick + it.duration_ticks })),
    ];
    return segments
        .filter(it => it.status === MachineStatus.WORKING)
        .reduce((sum, it) => sum + Math.max(0, Math.min(it.end, window_cycle_ticks) - Math.max(it.start, 0)), 0);
}

function dropTicks(history: CompactStateTransitionHistory, entity_id: string): number[] {
    const entity = history.entities.find(it => it.entity_id === entity_id);
    return (entity === undefined ? [] : transitionsOf(history, entity))
        .filter(it => it.to_status === InserterStatus.DROP_OFF && it.from_status !== InserterStatus.TARGET_FULL)
        .map(it => it.tick)
        .sort((a, b) => a - b);
}

/** How much of each window cycle the machines are not needed, the slack all timing has to fit in */
function spareTimeInsight(result: BlueprintGenerationResult, run: CompactStateTransitionHistory, nameOf: (entity: { entity_id: string; label: string }) => EntityName): ClockInsight | null {
    // a fractional window cycle runs on a subtick clock, whose run is the whole ticks it repeats in: many window cycles, so the
    // ticks of the run are told per window cycle. A whole-tick window cycle's run is told as it is.
    const subtick = subtickClockForWindowCycle(result.simulation_duration.ticks, result.simulation_duration.exact_ticks);
    const run_window_cycles = subtick === null ? 1 : Math.max(1, Math.round(run.total_duration_ticks / result.simulation_duration.ticks));
    const window_cycle_ticks = run.total_duration_ticks / run_window_cycles;
    // the window cycles a build is given to be back after a loss, in the whole bins its trials count (recoveryBinsOf)
    const bin_window_cycles = subtick?.scale ?? 1;
    const recovery_window_cycles = recoveryBinsOf(bin_window_cycles).recovery_bins * bin_window_cycles;
    const machines = run.entities.filter(it => it.entity_type === "machine").map(entity => {
        const working = workingTicks(run, entity, run.total_duration_ticks) / run_window_cycles;
        const facts = result.machine_facts.find(it => it.entity_id === entity.entity_id)?.facts;
        return { entity, working, spare: window_cycle_ticks - working, facts };
    });
    if (machines.length === 0) {
        return null;
    }
    const tightest = machines.reduce((a, b) => b.spare < a.spare ? b : a);
    const crafts = tightest.facts ? Math.round(tightest.working / tightest.facts.ticks_per_craft) : null;
    const name = nameOf(tightest.entity).in_sentence;
    return {
        id: "spare-time",
        scope: "build",
        title: `${capital(name)} has ${round(tightest.spare)} ticks to spare each window cycle`,
        what: `${capital(name)} crafts for ${round(tightest.working)} of the ${round(window_cycle_ticks, 3)} ticks in a window cycle`
            + (crafts !== null && tightest.facts ? ` (${crafts} crafts of ${round(tightest.facts.ticks_per_craft)} ticks)` : "")
            + ` and is stopped for the other ${round(tightest.spare)}.`
            + (machines.length > 1 ? " It is the machine with the least time to spare." : ""),
        why: "At the setpoint a machine is not needed the whole time. The ticks left over are the only spare time it has: "
            + "every tick it waits for an ingredient, or stops because its output has not been taken, comes out of them.",
        explanation: `The swings can make ${name} wait up to ${round(tightest.spare)} ticks each window cycle. `
            + "Any more and it cannot catch up, so the build falls behind the target. The less there is to spare, the less room "
            + "there is to move swings around and the less a late belt pickup is forgiven.",
        table: {
            columns: ["Machine", "Crafting (ticks)", "Stopped (ticks)", "Ticks per craft"],
            rows: machines.map(it => [nameOf(it.entity).cell, `${round(it.working)}`, `${round(it.spare)}`,
                it.facts ? `${round(it.facts.ticks_per_craft)}` : ""]),
        },
        spare_time: { machine: name, spare_ticks: tightest.spare, working_ticks: tightest.working,
            recovery_window_cycles },
    };
}

/** Per ingredient: when the machine takes it, how much comes per hand and how many hands a window cycle needs */
function insertionLimitsInsight(result: BlueprintGenerationResult, entities: CompactEntityStateTransitions[],
    nameOf: (entity: { entity_id: string; label: string }) => EntityName): ClockInsight | null {
    const rows: { machine: EntityName; item: ItemRef; per_craft: number; limit: number; inserter: EntityName; hand: number; hands: number }[] = [];
    for (const planned of result.serializable_transfer_plan.entities) {
        const inserter = entities.find(it => it.entity_id === planned.entity_id);
        const machine = result.machine_facts.find(it => it.entity_id === inserter?.sink?.entity_id);
        if (planned.entity_type !== "inserter" || inserter === undefined || machine === undefined) {
            continue;
        }
        for (const transfer of planned.item_transfers) {
            const input = machine.facts.inputs.find(it => sameItem(it.item_name, transfer.item_name));
            if (input === undefined) {
                continue;
            }
            rows.push({
                machine: nameOf(inserter.sink!),
                item: transfer.item_name,
                per_craft: input.amount_per_craft,
                limit: input.automated_insertion_limit,
                inserter: nameOf(inserter),
                hand: planned.stack_size,
                hands: transfer.numerator / transfer.denominator * result.used_lcm,
            });
        }
    }
    if (rows.length === 0) {
        return null;
    }
    // the ingredient with the most hands per window cycle is the one whose hands have to be spaced by the limit
    const example = rows.reduce((a, b) => b.hands > a.hands ? b : a);
    return {
        id: "insertion-limits",
        scope: "build",
        title: "Each machine only takes an ingredient while it is below its insertion limit",
        what: `${capital(example.machine.in_sentence)} takes ${itemInText(example.item)} only while it holds fewer than ${example.limit}. `
            + `${capital(example.inserter.in_sentence)} brings ${example.hand} at a time and the window cycle needs ${round(example.hands, 2)} `
            + `hand${example.hands === 1 ? "" : "s"} of it.`,
        why: "An inserter puts an item into a machine only while the machine holds less of it than the insertion limit: the amount "
            + "for one craft times a multiplier that grows with the machine's crafting speed. A hand that starts under the limit goes "
            + "in whole, even past the limit, but the next hand has to wait until crafting has used enough.",
        explanation: "An enable window only does something while its machine is under the limit. An inserter enabled too early waits until "
            + "enough has been crafted, and its enable window can close before that. An ingredient that needs several hands each window cycle "
            + "cannot have them back to back once the machine holds the limit or more.",
        table: {
            columns: ["Machine", "Ingredient", "Per craft", "Insertion limit", "Brought by", "Per hand", "Hands each window cycle"],
            rows: rows.map(it => [it.machine.cell, itemInText(it.item), `${it.per_craft}`, `${it.limit}`, it.inserter.cell, `${it.hand}`, `${round(it.hands, 2)}`]),
        },
    };
}

/** Machines whose recipe makes one of its own ingredients, which the simulation starts already holding that ingredient */
function loopingRecipeInsight(result: BlueprintGenerationResult, entities: CompactEntityStateTransitions[], kick_start_items: number,
    nameOf: (entity: { entity_id: string; label: string }) => EntityName): ClockInsight | null {
    const rows = result.machine_facts.flatMap(({ entity_id, facts }) => {
        // Older facts without an outputs vector came from normal item recipes.
        const outputs = new ItemSet(facts.outputs?.map(output => output.item_name)
            ?? recipeForItemTransfers(facts).results.map(output => output.name));
        return facts.inputs.filter(input => outputs.has(input.item_name)).map(input => ({
            machine: nameOf({ entity_id, label: entities.find(it => it.entity_id === entity_id)?.label ?? entity_id }),
            recipe: facts.recipe,
            item: input.item_name,
            per_craft: input.amount_per_craft,
            started_with: kickStartTaken(input.item_name, input.automated_insertion_limit, kick_start_items),
        }));
    });
    if (rows.length === 0) {
        return null;
    }
    const example = rows[0];
    return {
        id: "looping-recipe",
        scope: "build",
        title: `The ${recipeInText(example.recipe)} recipe needs ${itemInText(example.item)} to make ${itemInText(example.item)}`,
        what: "The modeled cold trial gives a one-time seed: "
            + rows.map(it => `${it.machine.in_sentence} starts with ${it.started_with} ${itemInText(it.item)}`).join("; ") + ". These recipes consume an item they also produce.",
        why: "A machine does not craft from what it has just made: its products go to the output, and the ingredient has to be "
            + "brought to it by an inserter. With none inside, the recipe never starts, and nothing is made to bring.",
        explanation: `Each modeled self-feeding machine is given this seed once at the cold trial start. Planning uses a separate `
            + `prepared state. A real build needs its own initial ${itemInText(example.item)}; this seed assumption does not establish recovery after it is lost.`,
        table: {
            columns: ["Machine", "Recipe", "Item", "In per craft", "Cold trial seed"],
            rows: rows.map(it => [it.machine.cell, it.recipe, itemInText(it.item), `${round(it.per_craft, 2)}`, `${it.started_with}`]),
        },
    };
}

/** How long a machine takes to make a full hand for the inserter that empties it */
function outputHandInsight(result: BlueprintGenerationResult, entities: CompactEntityStateTransitions[],
    nameOf: (entity: { entity_id: string; label: string }) => EntityName): ClockInsight | null {
    const rows: { machine: EntityName; item: ItemRef; inserter: EntityName; hand: number; per_craft: number; crafts: number; ticks: number }[] = [];
    for (const planned of result.serializable_transfer_plan.entities) {
        const inserter = entities.find(it => it.entity_id === planned.entity_id);
        const machine = result.machine_facts.find(it => it.entity_id === inserter?.source?.entity_id);
        if (planned.entity_type !== "inserter" || inserter === undefined || machine === undefined || machine.facts.output_per_craft <= 0) {
            continue;
        }
        const crafts = planned.stack_size / machine.facts.output_per_craft;
        rows.push({
            machine: nameOf(inserter.source!),
            item: machine.facts.output_item,
            inserter: nameOf(inserter),
            hand: planned.stack_size,
            per_craft: machine.facts.output_per_craft,
            crafts,
            ticks: crafts * machine.facts.ticks_per_craft,
        });
    }
    if (rows.length === 0) {
        return null;
    }
    const example = rows.reduce((a, b) => b.ticks > a.ticks ? b : a);
    return {
        id: "output-hand",
        scope: "build",
        title: `A full hand of ${itemInText(example.item)} takes ${round(example.ticks)} ticks to make`,
        what: `${capital(example.machine.in_sentence)} makes ${round(example.per_craft, 2)} ${itemInText(example.item)} per craft (productivity included), so the `
            + `${example.hand} that ${example.inserter.in_sentence} carries take ${round(example.crafts)} crafts, about ${round(example.ticks)} ticks.`,
        why: "A stack inserter leaves with a full hand. If it finds less, it picks up what is there and waits, and when its enable "
            + "window closes it keeps holding those items until the next enable window.",
        explanation: `A swing that comes sooner than ${round(example.ticks)} ticks after the last one finds a partial hand unless the machine `
            + "had items left over. That is not a problem by itself: the held items leave the machine's output free so it keeps "
            + "crafting, and the swing completes in a later enable window. It does mean drops need not line up one to one with enable windows.",
        table: {
            columns: ["Machine", "Item", "Taken by", "Hand", "Per craft", "Crafts per hand", "Ticks per hand"],
            rows: rows.map(it => [it.machine.cell, itemInText(it.item), it.inserter.cell, `${it.hand}`, `${round(it.per_craft, 2)}`, `${round(it.crafts)}`, `${round(it.ticks)}`]),
        },
    };
}

/** Inserters that drop at other ticks when only the clock drives them than they did in the plan */
function planVersusClockInsight(result: BlueprintGenerationResult, nameOf: (entity: { entity_id: string; label: string }) => EntityName): ClockInsight | null {
    const clock_only = result.clock_only_run?.state_transition_history;
    // shifted swings were moved off the plan on purpose; their own insight says where to
    if (clock_only === undefined || (result.search?.kind === "shifted cycle" && result.search.picked !== null)) {
        return null;
    }
    const plan = result.serializable_state_transition_history;
    const differing = plan.entities.filter(it => it.entity_type === "inserter").map(entity => ({
        label: entity.label,
        name: nameOf(entity).in_sentence,
        planned: dropTicks(plan, entity.entity_id),
        clocked: dropTicks(clock_only, entity.entity_id),
    })).filter(({ planned, clocked }) => planned.length !== clocked.length
        || planned.some((tick, index) => Math.abs(tick - clocked[index]) > SAME_SWING_TOLERANCE_TICKS));
    if (differing.length === 0) {
        return null;
    }
    const example = differing[0];
    return {
        id: "plan-versus-clock",
        scope: "clock",
        title: "Swings land a few ticks off the plan, as the blueprint runs them",
        what: `The plan has ${example.name} drop at ticks ${ticksList(example.planned)}. Run by the clock alone, as in the game, `
            + `it drops at ticks ${ticksList(example.clocked)}.`
            + (differing.length > 1 ? ` ${capital(differing.slice(1).map(it => it.name).join(" and "))} differ${differing.length === 2 ? "s" : ""} too.` : "")
            + " The clock still holds its rate.",
        why: "The plan lets each inserter wait for its machine. The blueprint has only the clock, which switches inserters on and "
            + "off. An enable window also stays on 2 ticks after the clock closes it, so an inserter that is back in time can start "
            + "another swing if a full hand is waiting, and one that finds less keeps what it picked up for a later enable window.",
        explanation: "The same number of items moves each window cycle either way, but the swings can bunch together instead of landing "
            + "one to an enable window. The Timeline tab shows both runs; the clock in the blueprint is the one the blueprint follows.",
        table: {
            columns: ["Inserter", "Plan drops at", "Blueprint clock drops at"],
            rows: differing.map(it => [it.label, ticksList(it.planned), ticksList(it.clocked)]),
        },
        swing_comparison: {
            window_cycle_ticks: Math.max(plan.total_duration_ticks, clock_only.total_duration_ticks),
            inserters: differing.map(({ label, planned, clocked }) => ({ label, planned, clocked })),
        },
    };
}

/** Inserters enabled for at least this share of the long run are named as (nearly) always enabled */
const MOSTLY_ENABLED_SHARE = 0.8;

/** How often the machines wake the inserters under this clock (goal 2 of GOALS.md), and which inserters most */
function wakeUpsInsight(result: BlueprintGenerationResult, entities: CompactEntityStateTransitions[],
    nameOf: (entity: { entity_id: string; label: string }) => EntityName): ClockInsight | null {
    const wake_ups = result.stability_check.as_built?.wake_ups;
    if (wake_ups === undefined || wake_ups.inserters.length === 0) {
        return null;
    }
    const percent = (share: number) => `${round(share * 100)}%`;
    const rows = wake_ups.inserters.map(it => {
        const entity = entities.find(entity => entity.entity_id === it.inserter_id);
        const ends = entity?.source && entity.sink ? `${nameOf(entity.source).cell} to ${nameOf(entity.sink).cell}` : "";
        return { ...it, label: entity?.label ?? it.inserter_id, name: entity === undefined ? it.inserter_id : nameOf(entity).in_sentence, ends };
    }).sort((a, b) => b.wake_ups_per_minute - a.wake_ups_per_minute);
    const most = rows[0];
    const mostly_enabled = rows.filter(it => it.enabled_share >= MOSTLY_ENABLED_SHARE && it.alarms_per_minute > 0);
    return {
        id: "wake-ups",
        scope: "clock",
        title: `Machines wake the inserters ${round(wake_ups.wake_ups_per_minute)} times a minute`,
        what: `In a long run of this clock the machines of one copy of the build woke its inserters ${round(wake_ups.wake_ups_per_minute)} `
            + `times a minute. ${capital(most.name)} is woken most, ${round(most.wake_ups_per_minute)} times a minute: it is on `
            + `${percent(most.enabled_share)} of the time and is on and waiting for ${percent(most.waiting_share)} of it.`
            + (mostly_enabled.length === 0 ? "" : ` On ${percent(MOSTLY_ENABLED_SHARE)} of the time or more: `
                + `${mostly_enabled.map(it => `${it.name} (${percent(it.enabled_share)})`).join(", ")}.`),
        why: "An enabled inserter with nothing to move sleeps on the wakeup list of the machine it waits on, and that machine "
            + "wakes it every time it finishes a craft. The inserter looks for something to move, finds nothing or part of a "
            + "hand, and sleeps again. An inserter its clock has disabled is on no list and is never woken. In game the debug "
            + "option show-wakeup-lists draws a line from a waiting inserter to its machine; a line that flickers is this.",
        explanation: "Each wakeup is a check that moves little or nothing, so among clocks that hold the target the one with the "
            + "fewest is the lightest on update time. An inserter that is enabled most of the time is woken at most of the crafts "
            + "of the machine it waits on, whether its enable windows are long, it is left always enabled in a loop of machines, or "
            + "the configuration sets it to always enabled.",
        table: {
            columns: ["Inserter", "Between", "Wakeups a minute", "Most it could be woken a minute", "On", "On and waiting"],
            rows: rows.map(it => [it.label, it.ends, `${round(it.wake_ups_per_minute)}`, `${round(it.alarms_per_minute)}`,
                percent(it.enabled_share), percent(it.waiting_share)]),
        },
    };
}

/**
 * The wake-ups insight of a clock of a build with a loop, whose wake-ups depend on how it starts (see wake-ups-from-starts.ts): its title is the mean it is
 * ranked by, and it says the range over the starts before what the long run from the cold start found, which its table
 * stays of. The other insights are returned as they are.
 */
export function withWakeUpsFromStarts(insights: readonly ClockInsight[], from_starts: WakeUpsFromStarts): ClockInsight[] {
    const figures = from_starts.wake_ups_per_minute;
    return insights.map(insight => insight.id !== "wake-ups" ? insight : {
        ...insight,
        title: `Machines wake the inserters ${round(from_starts.mean)} times a minute on average`,
        what: `With a loop in the build, how often depends on where the clock is when the build starts: ${round(Math.min(...figures))} to `
            + `${round(Math.max(...figures))} times a minute from ${figures.length} start points, ${round(from_starts.mean)} on average. `
            + insight.what.replace("In a long run of this clock the machines", "In a long run of this clock from the cold start the machines"),
        explanation: `${insight.explanation} A build with a loop can settle into more than one steady state, and which one depends `
            + "on how it starts; each wakes the inserters a different number of times, so a clock is compared by their average.",
    });
}

/** Why a clock that misses the expected output, below or above it, is listed as unstable */
function unstableInsight(result: BlueprintGenerationResult): ClockInsight {
    const check = result.stability_check;
    const as_built = check.as_built;
    // a long-run mean is not a whole number of items: shown to two decimals
    const actual = round(as_built?.actual_output_items ?? check.actual_output_items, 2);
    const repeats = as_built?.repeat_window_cycles !== undefined && as_built.repeat_output_items !== undefined
        ? ` The build repeats every ${as_built.repeat_window_cycles} window cycles and moves ${as_built.repeat_output_items} of `
            + `${check.expected_output_items * as_built.repeat_window_cycles} items over them.`
        : "";
    const offset = as_built?.failed_start_offset;
    // by the judged output against the expected output: below, it underproduces; above, it overproduces
    const judged = as_built?.actual_output_items ?? check.actual_output_items;
    const what = `Driven only by its enable windows, the build moved ${actual} of ${check.expected_output_items} items `
        + (as_built?.output_basis === "long-run mean" ? "a window cycle on average over a long run" : "in a window cycle")
        + (offset ? ` when the clock started ${offset} ticks later relative to the machines` : "") + `.${repeats}`;
    // above the expected output only what was measured is said: the reason below is of a clock that falls behind
    if (judged > check.expected_output_items) {
        return { id: "unstable", scope: "clock", title: "This clock overproduces", what, why: "", explanation: "Use a clock marked Stable." };
    }
    return {
        id: "unstable",
        scope: "clock",
        title: judged < check.expected_output_items ? "This clock underproduces" : "This clock does not hold the setpoint",
        what,
        why: "A clock has to work from wherever the machines happen to be when it starts, so it is simulated from several start "
            + "points. A swing that arrives while its machine is at an insertion limit, out of ingredients or without a full hand "
            + "does nothing useful, and once a machine has waited longer than its spare time it cannot catch up.",
        explanation: "Use a clock marked Stable. If none is, lower the setpoint, force fewer output swings (which gives "
            + "the machines more buffer between swings), or yell at abuc to go fix his algorithm by opening an issue on GitHub (https://github.com/abucnasty/clock-generator/issues/new).",
    };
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
export function disturbanceTrialInsight(verdict: DisturbanceTrialVerdict, expected_output_items: number): ClockInsight {
    const what = verdict.broken_by.length > 0
        ? `This clock moves its ${expected_output_items} items every window cycle for as long as nothing runs out and nothing backs up. `
            + `It does not go back to them by itself after a supply stop or an output blockage: ${verdict.broken_by.join("; ")}.${notTriedSentence(verdict.not_tried)}`
        : `The run the losses are tried on did not hold ${expected_output_items} items a window cycle with nothing cut, so no supply stop or output blockage says `
            + "anything about this clock.";
    return {
        id: "backpressure-loss",
        scope: "clock",
        title: "This clock does not go back to its rate by itself after a supply stop or an output blockage",
        what,
        why: "When an item stops arriving, or the output is not taken away, the machines run dry or fill up. Once it is back, "
            + "every machine goes on from what it holds then, and the enable windows of this clock do not bring the build back from "
            + "there. Each supply stop and output blockage is tried in the simulator: "
            + "cut at four places in the window cycle, and for a quarter, a half, three quarters and all of the time the build "
            + "takes to stop.",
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
            + "holds it, it takes nothing else off the belt. If the machine then runs out of what only that inserter brings while "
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
            why: `${BELT_PICKUP_CALIBRATION}. At other belt stack sizes and hand sizes the simulator's pickup timing has not been `
                + "compared with the game.",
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
 * That drops of the build are marked as side-loading onto a belt downstream (Sidecar 0.13.0): a known limit, as the config
 * describes the belts as one belt. There is no separate why: the advice is the explanation. None when no drop is marked.
 */
export function sideLoadedDropInsights(config: Config): ClockInsight[] {
    const drops = sideLoadedDrops(config);
    if (drops.length === 0) {
        return [];
    }
    return [{
        id: "side-loaded-drop",
        scope: "build",
        title: SIDE_LOADED_DROP_TITLE,
        what: drops.map(drop => describeSideLoadedDrop(drop, { build: buildToNameOf(config), numbered: false })).join(" "),
        why: "",
        explanation: SIDE_LOADED_DROP_ADVICE,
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
    const title = `${capital(lanes)} ${issues.length === 1 && issues[0].lanes.length === 1 ? "is" : "are"} exactly full`;
    return [{ id: "lanes-exactly-full", scope: config.output_lines === undefined ? "build" : "clock", title, what: note, why: "", explanation: "" }];
}


const inserterOnLines = (inserter: number, copy: number) => `Inserter ${inserter}${copy > 1 ? ` of copy ${copy}` : ""}`;
const joinOnLines = (join: OutputLinesJoin | null) => {
    if (join === null) return "the output lines";
    switch (join.kind) {
        case "side_load": return `the join from line ${join.sender} to line ${join.receiver}`;
        case "splitter": return `the splitter from line ${join.input} to line ${join.output}`;
        case "end": return `the end of line ${join.line}`;
    }
};

/** Observations on the output lines for this listing. Imported reasons are available even without a run. */
export function outputLinesInsights(config: Config, evidence: OutputLinesEvidence | undefined, judged: boolean, holds = true): ClockInsight[] {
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
        });
    }
    if (!judged) return insights;
    if (holds) {
        for (const [index, wait] of (evidence?.waits ?? []).entries()) {
            insights.push({ id: `output-line-wait-${index + 1}`, scope: "clock", title: "Held hand on the output lines",
                what: `${inserterOnLines(wait.inserter, wait.copy)} waits at ${joinOnLines(wait.join)} from tick ${wait.start}. `
                    + (wait.recovery === "open" ? "Recovery is open at the end of the run." : `It recovers at tick ${wait.recovery}.`),
                why: "", explanation: "" });
        }
    }
    for (const [index, miss] of (evidence?.misses ?? []).entries()) {
        const lane = miss.belt === undefined ? "" : ` on lane ${miss.lane} of belt ${miss.belt}`;
        const tick = miss.tick === null ? "" : ` at tick ${miss.tick}`;
        insights.push({ id: `output-line-miss-${index + 1}`, scope: "clock", title: "Missed swings on the output lines",
            what: `${inserterOnLines(miss.inserter, miss.copy)} misses swings${lane}. The join is ${joinOnLines(miss.join)}${tick}.`,
            why: "", explanation: "" });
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
        of_tiles.set(belt_id, [...(of_tiles.get(belt_id) ?? []), lane]);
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
        title: `${capital(lanesInSentence([{ belt_id, lane }], build))} is not checked with ${every} on it`,
        what: `${capital(lanesInSentence([{ belt_id, lane }], build))} is not checked with ${every} on it. The build drops items onto this belt, and the check of a `
            + "shared lane does not run those drops yet.",
        why: "", explanation: "" }));
}

/**
 * That the output hands that share a belt are not judged as one line: two or more output inserters drop the target onto a
 * belt, counting those of every copy, and the config states neither an `output_belt` nor a drop spot (`sink.drop`) for the
 * hands on that belt. The clock is judged as if each hand dropped onto a free belt (checked-lanes.ts: a plain output lane).
 * Without output lines this applies only to shared output lanes. A stated graph uses the listed clock's evidence for
 * each output belt. The note does not decide the clock's verdict.
 */
export function outputLineNotJudgedInsights(config: Config, judged?: OutputLinesEvidence): ClockInsight[] {
    // a config that states its output belt states its line: its own checks refuse what the generator does not model there
    if (config.output_lines === undefined && config.output_belt !== undefined) return [];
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

/**
 * The insights of a clock; `machines`, the config's, name the machines in them (machine-name.ts), and `build` the belts,
 * inserters, chests and drills (entity-name.ts)
 */
export function clockInsights(result: BlueprintGenerationResult, holds: boolean, machines: readonly MachineToName[], kick_start_items = DEFAULT_KICK_START_ITEMS,
    build: BuildToName = NO_BUILD): ClockInsight[] {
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
        loopingRecipeInsight(result, entities, kick_start_items, nameOf),
        holds ? spareTimeInsight(result, run, nameOf) : null,
        insertionLimitsInsight(result, entities, nameOf),
        outputHandInsight(result, entities, nameOf),
        holds ? null : unstableInsight(result),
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
    const window_cycle_ticks = Number(result.simulation_duration.ticks.toFixed(2));
    return [{
        id: "chest-drill-windows",
        scope: "clock",
        title: clocked.length === drills.length ? "The drills into containers are enabled just in time"
            : clocked.length === 0 ? "The drills into containers are always enabled" : "Some drills into containers are always enabled",
        what: drills.map(drill => {
            // a drill by what it mines and its chest by its kind (entity-name.ts) where the build names them, else by their numbers
            const named = build.drills.some(it => it.id === drill.drill_id);
            const chest = build.chests.some(it => it.id === drill.chest_id) ? theName(chestNameInText(drill.chest_id, build))
                : chestName(drill.chest_type, drill.chest_id);
            const into = `${named ? capital(theName(drillNameInText(drill.drill_id, build))) : `Drill ${drill.drill_id}`} `
                + `drops ${itemInText(drill.item)} into ${chest}`;
            if (drill.enabled_ticks === null) {
                return `${into} and is always enabled: ${drill.always_enabled_because === undefined ? "nothing times it" : chestDrillBecause(drill.always_enabled_because, build)}.`;
            }
            const ticks = Number(drill.enabled_ticks.toFixed(2));
            return `${into} and is enabled ${ticks} tick${ticks === 1 ? "" : "s"} of the ${window_cycle_ticks}-tick window cycle, in ${drill.window_count} enable window${drill.window_count === 1 ? "" : "s"}.`;
        }).join(" "),
        why: "A drill mines into a hold of its own and, each tick it is enabled, first drops what it holds into the chest, as far "
            + "as the chest has room. What it mines in its last enabled tick stays in the hold while it is disabled and drops "
            + "first in its next enable window. Disabled, it keeps its hold and its progress.",
        explanation: "Each enable window ends the tick before an inserter takes from the chest, and is as long as the drill needs to mine "
            + "what is taken until its next enable window, checked by running the drill against the takes. The enable windows are not part of "
            + "the swing counts and do not change the inserters' enable windows; the clock-only check and the loss trials are run "
            + "with them. A clock that does not hold with them is made again with them a tick longer, then with the drill always "
            + "enabled. A drill stays always enabled where nothing times it: no inserter of the plan takes its item out of the "
            + "chest, something else fills the chest with the same item, or the configuration sets it so.",
    }];
}
