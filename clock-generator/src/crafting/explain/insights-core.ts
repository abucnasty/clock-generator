import { recipeRef, sameItem } from '../../data/item-ref';
import type { ItemRef, RecipeRef } from '../../data/item-ref';
import type { SerializableMachineFacts } from '../../data-types/machine-facts';
import { InserterStatus, MachineStatus } from '../../state';
import { recoveryBinsOf } from '../trial/disturbance-trial';
import { subtickClockForWindowCycle } from '../../common/subtick-window-cycle';
import type { BlueprintGenerationResult } from '../plan/unclocked-run-types';
import { CompactEntityStateTransitions, CompactStateTransitionHistory, transitionsOf } from '../sequence/compact-history';
import { kickStartTaken } from './kick-start';
import type { SpareTime } from './why-not-stable';
import { Entity, handSizeFor, recipeLoopOf, type Inserter } from '../../entities';
import { fullHandOf } from '../../entities/traits/hand';
import { machineNameOf, theMachine, type MachineToName } from '../names/machine-name';
import { capitalized, entityNameOf, textWords, type BuildToName } from '../names/entity-name';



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
    /** A stable kind and reason within the scope. Put the affected inserters in `inserters`. */
    id: string;
    /** "build" holds for every potential clock of the configuration, "clock" for the one it is listed under */
    scope: "build" | "clock";
    title: string;
    /** The display mark where this finding sets one explicitly. */
    mark?: "caution" | "info";
    /** What the simulation found, with this build's numbers */
    what: string;
    /** Why the game behaves that way; empty where the insight gives no reason, and the page then shows no Why part */
    why: string;
    /** What that means for the clock */
    explanation: string;
    /** The affected inserter IDs in the build. Copies share the same ID. */
    inserters?: number[];
    /** The numbers behind the text */
    table?: { columns: string[]; rows: string[][] };
    /** Drop ticks of the plan and of the exported clock per inserter, for drawing them against each other */
    swing_comparison?: SwingComparison;
    /** The spare-time insight's tightest machine, in numbers (see whyNotStable) */
    spare_time?: SpareTime;
    /** Why the user's own enable windows are the cause, in the `unstable` note that says so (see whyNotStable) */
    own_windows_short?: string;
}


export interface SwingComparison {
    /** Length of the compared run in ticks */
    window_cycle_ticks: number;
    inserters: { label: string; planned: number[]; clocked: number[] }[];
}


/** Drop ticks further apart than this between the plan and the clock-only run count as a different swing */
const SAME_SWING_TOLERANCE_TICKS = 4;


export const round = (value: number, digits = 1) => Number(value.toFixed(digits));


/**
 * How the insights name an entity of the history: a machine by its kind and recipe (machine-name.ts), a belt, an inserter, a
 * chest and a drill by their items (entity-name.ts), anything else by its label
 */
interface EntityName {
    /** In a table cell: "foundry that makes casting iron", "accumulator belt (belt 1)" */
    cell: string;
    /** In a sentence that goes on after it: "the foundry that makes casting iron", "the inserter that moves battery" */
    in_sentence: string;
}


/** Names an entity of the history by its id among the config's machines and the build's other entities, or by its label where it is none of them */
export function entityNamer(machines: readonly MachineToName[], build: BuildToName): (entity: { entity_id: string; label: string }) => EntityName {
    return entity => {
        const machine = machineNameOf(entity.entity_id, machines);
        if (machine !== undefined) return { cell: machine, in_sentence: theMachine(machine) };
        const name = entityNameOf(entity.entity_id, build);
        return name === undefined || /^(belt|inserter|chest|drill) \d/.test(name) ? { cell: entity.label, in_sentence: entity.label } : { cell: name, in_sentence: `the ${name}` };
    };
}


/** A sentence's first letter upper case */

/** An item or a recipe as a sentence and a table cell write it (entity-name.ts, textWords) */
export const itemInText = (id: ItemRef) => textWords().item(id);

const recipeInText = (id: RecipeRef) => textWords().recipe(id);

const ticksList = (ticks: number[]) => ticks.length === 0 ? "never" : ticks.join(", ");

/** The inserters of the plan as the simulator has them: the prototype of each, what it carries and its hand of each item */
function plannedInserters(result: BlueprintGenerationResult): Map<string, Inserter> {
    const entities = [...result.output_cycle_plan.entity_transfer_map.values()].map(it => it.entity);
    return new Map(entities.filter(Entity.isInserter).map(it => [it.entity_id.id, it]));
}


/** What a craft gives of each product; facts without the list have the main product alone */
const outputsOf = (facts: SerializableMachineFacts) => facts.outputs ?? [{ item_name: facts.output_item, amount_per_craft: facts.output_per_craft }];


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


export function dropTicks(history: CompactStateTransitionHistory, entity_id: string): number[] {
    const entity = history.entities.find(it => it.entity_id === entity_id);
    return (entity === undefined ? [] : transitionsOf(history, entity))
        .filter(it => it.to_status === InserterStatus.DROP_OFF && it.from_status !== InserterStatus.TARGET_FULL)
        .map(it => it.tick)
        .sort((a, b) => a - b);
}


/** How much of each window cycle the machines are not needed, the slack all timing has to fit in */
export function spareTimeInsight(result: BlueprintGenerationResult, run: CompactStateTransitionHistory, nameOf: (entity: { entity_id: string; label: string }) => EntityName): ClockInsight | null {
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
        title: `${capitalized(name)} has ${round(tightest.spare)} ticks to spare each window cycle`,
        what: `${capitalized(name)} crafts for ${round(tightest.working)} of the ${round(window_cycle_ticks, 3)} ticks in a window cycle`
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
export function insertionLimitsInsight(result: BlueprintGenerationResult, entities: CompactEntityStateTransitions[],
    nameOf: (entity: { entity_id: string; label: string }) => EntityName): ClockInsight | null {
    const rows: { machine: EntityName; item: ItemRef; per_craft: number; limit: number; inserter: EntityName; hand: number; hands: number }[] = [];
    const arms = plannedInserters(result);
    for (const planned of result.serializable_transfer_plan.entities) {
        const arm = arms.get(planned.entity_id);
        const inserter = entities.find(it => it.entity_id === planned.entity_id);
        const machine = result.machine_facts.find(it => it.entity_id === inserter?.sink?.entity_id);
        if (arm === undefined || inserter === undefined || machine === undefined) {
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
                hand: handSizeFor(arm, transfer.item_name),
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
        what: `${capitalized(example.machine.in_sentence)} takes ${itemInText(example.item)} only while it holds fewer than ${example.limit}. `
            + `${capitalized(example.inserter.in_sentence)} brings ${example.hand} at a time and the window cycle needs ${round(example.hands, 2)} `
            + `hand${round(example.hands, 2) === 1 ? "" : "s"} of it.`,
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


/** Machines whose recipe makes at least as much of an ingredient as it uses, which the simulation starts already holding that ingredient; null where the config asks for a kick start of 0 */
export function loopingRecipeInsight(result: BlueprintGenerationResult, entities: CompactEntityStateTransitions[], kick_start_items: number,
    machines: readonly MachineToName[], nameOf: (entity: { entity_id: string; label: string }) => EntityName): ClockInsight | null {
    const rows = result.machine_facts.flatMap(({ entity_id, facts }) => {
        const { looping_ingredients } = recipeLoopOf(outputsOf(facts), item => facts.inputs.find(input => sameItem(input.item_name, item))?.amount_per_craft);
        return facts.inputs.filter(input => looping_ingredients.has(input.item_name)).map(input => ({
            machine: nameOf({ entity_id, label: entities.find(it => it.entity_id === entity_id)?.label ?? entity_id }),
            // the facts carry the recipe without its quality
            recipe: machines.find(it => `machine:${it.id}` === entity_id)?.recipe ?? recipeRef(facts.recipe),
            item: input.item_name,
            per_craft: input.amount_per_craft,
            started_with: kickStartTaken(input.item_name, input.automated_insertion_limit, kick_start_items),
        })).filter(row => row.started_with > 0);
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
            rows: rows.map(it => [it.machine.cell, recipeInText(it.recipe), itemInText(it.item), `${round(it.per_craft, 2)}`, `${it.started_with}`]),
        },
    };
}


/** How long a machine takes to make a full hand for the inserter that empties it */
export function outputHandInsight(result: BlueprintGenerationResult, entities: CompactEntityStateTransitions[],
    nameOf: (entity: { entity_id: string; label: string }) => EntityName): ClockInsight | null {
    const rows: { machine: EntityName; item: ItemRef; inserter: EntityName; hand: number; per_craft: number; crafts: number; ticks: number; waits: boolean }[] = [];
    for (const [entity_id, arm] of plannedInserters(result)) {
        const inserter = entities.find(it => it.entity_id === entity_id);
        const machine = result.machine_facts.find(it => it.entity_id === inserter?.source?.entity_id);
        if (inserter === undefined || machine === undefined) {
            continue;
        }
        for (const { item_name: item, amount_per_craft: per_craft } of outputsOf(machine.facts)) {
            if (per_craft <= 0 || !arm.filtered_items.has(item)) continue;
            const hand = handSizeFor(arm, item);
            const crafts = hand / per_craft;
            rows.push({ machine: nameOf(inserter.source!), item, inserter: nameOf(inserter), hand, per_craft, crafts,
                ticks: crafts * machine.facts.ticks_per_craft, waits: fullHandOf(arm.metadata.type).elsewhere });
        }
    }
    if (rows.length === 0) {
        return null;
    }
    const example = rows.reduce((a, b) => b.ticks > a.ticks ? b : a);
    return {
        id: "output-hand",
        scope: "build",
        title: `A full hand of ${itemInText(example.item)} takes ${round(example.ticks)} ticks to make`,
        what: `${capitalized(example.machine.in_sentence)} makes ${round(example.per_craft, 2)} ${itemInText(example.item)} per craft (productivity included), so the `
            + `${example.hand} that ${example.inserter.in_sentence} carries take ${round(example.crafts)} craft${round(example.crafts) === 1 ? "" : "s"}, about ${round(example.ticks)} ticks.`,
        why: example.waits ? "A stack inserter leaves with a full hand. If it finds less, it picks up what is there and waits, and when its enable "
            + "window closes it keeps holding those items until the next enable window."
            : "This inserter takes what is there and leaves, also with a partial hand. The clock is planned so that a full hand is ready when its "
            + "enable window opens.",
        explanation: `A swing that comes sooner than ${round(example.ticks)} ticks after the last one finds a partial hand unless the machine `
            + "had items left over." + (example.waits ? " That is not a problem by itself: the held items leave the machine's output free so it keeps "
            + "crafting, and the swing completes in a later enable window. It does mean drops need not line up one to one with enable windows." : ""),
        table: {
            columns: ["Machine", "Item", "Taken by", "Hand", "Per craft", "Crafts per hand", "Ticks per hand"],
            rows: rows.map(it => [it.machine.cell, itemInText(it.item), it.inserter.cell, `${it.hand}`, `${round(it.per_craft, 2)}`, `${round(it.crafts)}`, `${round(it.ticks)}`]),
        },
    };
}


/** Inserters that drop at other ticks when only the clock drives them than they did in the plan */
export function planVersusClockInsight(result: BlueprintGenerationResult, nameOf: (entity: { entity_id: string; label: string }) => EntityName): ClockInsight | null {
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
        what: (example.planned.length === 0 ? `In the plan, ${example.name} does not drop.` : `The plan has ${example.name} drop at ticks ${ticksList(example.planned)}.`)
            + " Run by the clock alone, as in the game, it " + (example.clocked.length === 0 ? "does not drop." : `drops at ticks ${ticksList(example.clocked)}.`)
            + (differing.length > 1 ? ` ${capitalized(differing.slice(1).map(it => it.name).join(" and "))} differ${differing.length === 2 ? "s" : ""} too.` : "")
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


/** How often the machines, containers and belts wake the inserters under this clock (goal 2 of GOALS.md), and which inserters most */
export function wakeUpsInsight(result: BlueprintGenerationResult, entities: CompactEntityStateTransitions[],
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
        title: `The inserters are woken ${round(wake_ups.wake_ups_per_minute)} times a minute`,
        what: `In a long run of this clock the inserters of one copy of the build were woken ${round(wake_ups.wake_ups_per_minute)} `
            + `times a minute. ${capitalized(most.name)} is woken most, ${round(most.wake_ups_per_minute)} times a minute: it is on `
            + `${percent(most.enabled_share)} of the time and is on and waiting for ${percent(most.waiting_share)} of it.`
            + (mostly_enabled.length === 0 ? "" : ` On ${percent(MOSTLY_ENABLED_SHARE)} of the time or more: `
                + `${mostly_enabled.map(it => `${it.name} (${percent(it.enabled_share)})`).join(", ")}.`),
        why: "An enabled inserter with nothing to move sleeps on the wakeup list of the machine, container or belt it waits on. "
            + "A machine wakes it when it starts or finishes a craft, a container when the items or the room it waits for "
            + "come, a belt when it begins to move. The inserter looks for something to move, finds nothing or part of a hand, and sleeps again. An inserter that its clock switches off in sleep can still be woken. In game the debug "
            + "option show-wakeup-lists draws a line from a waiting inserter to what it waits on; a line that flickers is this.",
        explanation: "Each wakeup is a check that moves little or nothing, so among clocks that hold the target the one with the "
            + "fewest is the lightest on update time. An inserter that is enabled most of the time is usually woken more "
            + "often, whether its enable windows are long, it is left always enabled in a loop of machines, or "
            + "the configuration sets it to always enabled.",
        table: {
            columns: ["Inserter", "Between", "Wakeups a minute", "Most it could be woken a minute", "On", "On and waiting"],
            rows: rows.map(it => [it.label, it.ends, `${round(it.wake_ups_per_minute)}`, `${round(it.alarms_per_minute)}`,
                percent(it.enabled_share), percent(it.waiting_share)]),
        },
    };
}
