import { pushTo } from "../../common/group-by";
import { itemLabel } from "../../data/item-ref";
import { MIN_OFF_TARGET } from "../alternatives/product-status";
/**
 * Why the selected clock does not meet goal 1 (GOALS.md: hold the target rate and get back to it after a loss), in one
 * of the causes below, each told from what the alternatives already carry: no search is added and nothing is generated
 * again.
 *
 * - **Moving lane phases:** the clock is made for a moving belt and holds from the modeled start, but falls short from
 *   another lane phase of the belt at the start (`as_built.failed_pickup_phases`).
 * - **Output chest full:** the build puts its output into a chest nothing takes from, and where the run that failed the
 *   clock ended the chest had no room left for it: the same chest the web form warns can fill up.
 * - **Export belt short:** the clock moves the target, and a belt with a consumption rate gets less than its consumers
 *   take; the same words name the belt, the item and both rates.
 * - **Results not taken out:** the clock moves the target, and the results a machine places into a container are not all
 *   taken out as they come (`results_taken`), so the container fills up.
 * - **Shared lane short:** it holds the rate on one copy, and a copy loses swings on a lane the copies share
 *   (`assessment.shared_lane_losses`), or those lanes could not be checked: the message then says so, and why.
 * - **Join full:** it holds the rate on one copy, and the side belt of the outputs has no room for them at its join.
 * - **No recovery:** it holds the rate, and does not get back to it after the losses it names.
 * - **Deadlock risk:** the clock moves the target in every run, and nothing takes an item out of a container, or a drill
 *   fills a rocket silo and the build does not show that it uses up every item in it (`containerDeadlockRiskText`).
 * - **Nothing holds:** it does not hold the rate; the nearest clock is selected, and the clocks that could not be made
 *   are listed with their reasons. Where the user's own enable windows are why it falls short, it says so,
 *   and then that a container gets an item that nothing takes out, where one does.
 *
 * The UI calls this on its own view of the clocks, so the same words show there as in the result.
 */
import type { DisturbanceTrialVerdict } from "../trial/disturbance-trial";
import type { CopiesTrialVerdict } from "../shared-lanes/shared-lane-trial";
import { capitalized, theName } from "../names/entity-name";
import { theMachine } from "../names/machine-name";
import { exportRateTexts, unitOf } from "./refused-clock";
import type { TargetCounts } from "../../config";
import type { ClockBelt } from "../clock/clock";
import type { ExportShortfall } from "../trial/export-delivery";
import type { ResultsTaken } from "./results-taken";
import type { FullOutputChest } from "../trial/full-output-chests";
import type { ClockInsight } from "./insights-core";
import { distanceFromSetpointKey, nearerWithoutWindows, type ClockRanking } from "../search";
import type { AsBuiltStabilityCheck, ClockAssessment, ClockVerdict } from "../assessment";

export type WhyNotStableCause = "moving lane phases" | "output chest full" | "export belt short" | "results not taken out" | "shared lane short" | "join full" | "no recovery" | "deadlock risk" | "nothing holds";

export interface WhyNotStable {
    cause: WhyNotStableCause;
    /** What to tell the user, with the build's numbers */
    message: string;
}

/** A clock alternative that could not be made, with the generator's one-line reason */
export interface NotMadeClock {
    id: string;
    label: string;
    reason: string;
    /** The entry is shown in "nothing holds" only: a clock left out because its planning run moved nothing */
    only_where_nothing_holds?: true;
    /** Set where an inserter's own enable windows never open in the clock's window cycle: that cycle */
    closed_window_cycle_ticks?: number;
}

/** Why a build with no clock is refused: its own enable windows open in none, said for the longest window cycle; else undefined */
export function closedWindowsRefusal(not_made: readonly NotMadeClock[]): string | undefined {
    return not_made.reduce<NotMadeClock | undefined>((longest, clock) =>
        (clock.closed_window_cycle_ticks ?? 0) > (longest?.closed_window_cycle_ticks ?? 0) ? clock : longest, undefined)?.reason;
}

/** What the build's tightest machine has to spare a window cycle (the spare-time insight) */
export interface SpareTime {
    /**
     * The machine as a sentence names it, by its kind and recipe (machine-name.ts): "the foundry that makes
     * metallurgic-science-pack"; "Machine 3 (metallurgic-science-pack)" in results made before
     */
    machine: string;
    spare_ticks: number;
    /** The ticks of a window cycle it crafts */
    working_ticks: number;
    /** The window cycles after a loss a build is given to be back at its expected output (see disturbance-trial.ts) */
    recovery_window_cycles: number;
}

/** What the summary reads of a clock: fields the engine's alternatives and the UI's view of them both carry */
export interface WhyNotStableClock {
    label: string;
    verdict: ClockVerdict;
    /** Goal 1, as the selection reads it (`ClockRanking.meets_target_rate`) */
    meets_target_rate: boolean;
    /** Stable over the target rate, which the selection picks where none meets goal 1 (`ClockRanking.stable_above_target`) */
    stable_above_target?: boolean;
    /** The clock's whole ranking, as the selection reads it; absent from a clock made without it, which reads as one with enable windows */
    ranking?: ClockRanking;
    assessment: Pick<ClockAssessment, "holds" | "items_per_second" | "shared_lane_losses" | "product_kind" | "longer_run"> & {
        disturbance_trial: (Pick<DisturbanceTrialVerdict, "survives" | "broken_by" | "not_tried" | "trial_counts">
            & { on_copies?: Pick<CopiesTrialVerdict, "trial_counts"> }) | null;
    };
    /** Whether the clock is made for a moving belt (some input lane is not a dead end) */
    moving_belt: boolean;
    /** The lane phases, by inserter, of the first lane-phase start that fell short after the modeled start held */
    failed_pickup_phases?: Record<string, readonly [number, number]>;
    /** Items the output inserters move in a window cycle of the clock when it holds */
    expected_output_items: number;
    /** What the clock-only check moved from the start it reports: a window cycle, or over `repeat_window_cycles` */
    as_built_output?: { items: number; repeat_window_cycles?: number; repeat_output_items?: number };
    spare_time: SpareTime | null;
    /** Why the user's own enable windows are the cause that it is unstable, as its `unstable` note says it */
    own_windows_short?: string;
    /** The chests the output goes into that nothing empties and that were full where the run that failed the clock ended */
    full_output_chests: readonly FullOutputChest[];
    /** The export belts that got less than their consumers take, over the run that failed the clock */
    export_shortfalls: readonly ExportShortfall[];
    /** For a machine that places its results into a container: what was taken of them over the clock's long run */
    results_taken?: readonly ResultsTaken[];
    /** What says that a container of the build may fill, where only that refuses the clock */
    container_deadlock_risk?: string;
}

/**
 * What the summary reads of a clock, from the fields an alternative has under these names; `belt` may be missing from a
 * view kept before it was carried, and is then not taken for a moving belt
 */
export function whyNotStableClockOf(clock: {
    label: string;
    verdict: ClockVerdict;
    ranking: ClockRanking;
    assessment: WhyNotStableClock["assessment"];
    belt?: ClockBelt | null;
    as_built: AsBuiltStabilityCheck | null | undefined;
    expected_output_items: number;
    insights: readonly Pick<ClockInsight, "spare_time" | "own_windows_short">[];
}): WhyNotStableClock {
    const { as_built, assessment: { longer_run } } = clock;
    const longer_shortfalls = longer_run?.answer === "falls_short" ? longer_run.loss.export_shortfalls : undefined;
    const own_windows_short = clock.insights.find(it => it.own_windows_short !== undefined)?.own_windows_short;
    return {
        label: clock.label,
        verdict: clock.verdict,
        meets_target_rate: clock.ranking.meets_target_rate,
        ...(clock.ranking.stable_above_target === true && { stable_above_target: true }),
        ranking: clock.ranking,
        assessment: clock.assessment,
        moving_belt: clock.belt?.kind === "moving",
        ...(as_built?.failed_pickup_phases !== undefined && { failed_pickup_phases: as_built.failed_pickup_phases }),
        expected_output_items: clock.expected_output_items,
        ...(as_built && { as_built_output: { items: as_built.actual_output_items, repeat_window_cycles: as_built.repeat_window_cycles,
            repeat_output_items: as_built.repeat_output_items } }),
        spare_time: clock.insights.find(it => it.spare_time !== undefined)?.spare_time ?? null,
        ...(own_windows_short !== undefined && { own_windows_short }),
        full_output_chests: as_built?.full_output_chests ?? [],
        export_shortfalls: as_built?.export_shortfalls ?? longer_shortfalls ?? [],
        ...(as_built?.container_deadlock_risk !== undefined && { container_deadlock_risk: as_built.container_deadlock_risk }),
        ...(as_built?.results_taken !== undefined && { results_taken: as_built.results_taken }),
    };
}

/** A number as the messages print it: at most two decimals, no trailing zeros ("240", "12.5", "0.33") */
const figure = (value: number) => Number(value.toFixed(2)).toString();

/** "Inserter 2" or "inserters 2 and 4", from "inserter:2"-style keys */
function insertersOf(phases: Record<string, readonly [number, number]>, build: Pick<WhyNotStableBuild, "entity_names">): string {
    return insertersNamed(Object.keys(phases), build);
}

/** "inserter 2" or "inserters 2 and 4", from the inserters' numbers */
function insertersNumbered(ids: readonly string[]): string {
    return ids.length === 1 ? `inserter ${ids[0]}` : `inserters ${ids.slice(0, -1).join(", ")} and ${ids[ids.length - 1]}`;
}

/** "a, or after b, or after c" */
const lossList = (losses: readonly string[]) => losses.join(", or after ");

/**
 * The sentence for the losses a verdict did not try (`not_tried`), with a space before it to follow another sentence:
 * " Not tried, since one failure is enough: coal stops arriving, iron plate is not taken away." Empty when every loss was tried.
 */
export function notTriedSentence(not_tried: readonly string[] | undefined): string {
    return not_tried === undefined || not_tried.length === 0 ? ""
        : ` Not tried, since one failure is enough: ${not_tried.join(", ")}.`;
}

/** What the clock moved from the start that fell short: "880 of 1056 items over 6 periods" */
function shortfallOf(clock: WhyNotStableClock): string {
    const output = clock.as_built_output;
    if (output === undefined) {
        return "";
    }
    const unit = unitOf(clock.assessment.product_kind);
    if (output.repeat_window_cycles !== undefined && output.repeat_window_cycles > 1 && output.repeat_output_items !== undefined) {
        return `${output.repeat_output_items} of ${clock.expected_output_items * output.repeat_window_cycles} ${unit} over ${output.repeat_window_cycles} periods`;
    }
    return `${figure(output.items)} of ${clock.expected_output_items} ${unit} a period`;
}

/** What the config says of its target, which every clock of a generation shares */
export interface WhyNotStableBuild {
    /** The target over all copies, as the clocks' rates are */
    target_items_per_second: number;
    target_rate_text?: string;
    /** Whether the target counts the item made or destroyed; a build without it reads as one that destroys */
    counts?: TargetCounts;
    not_made: readonly NotMadeClock[];
    /**
     * The names a sentence gives the build's belts, inserters and chests, by entity id ("inserter:3"): by their items, in
     * the game's names in a sentence (entity-name.ts). Where an entity has none, the sentence gives its number.
     */
    entity_names?: Readonly<Record<string, string>>;
    /**
     * The infinity chests that keep the one item a belt pickup gives them (belt-buffer.ts): such a chest fills up like any
     * other, and one that removes the items refuses the belt pickup, so an infinity chest is no advice for it
     */
    belt_buffer_chests?: readonly number[];
    /** What says that nothing takes an item out of a container of the build, with its "Deadlock risk: "; absent where none is */
    untaken_cargo?: string;
}

/** "a", "a and b", "a, b and c" */
const listedNumbers = (values: readonly string[]) => values.length <= 1 ? values.join("") : `${values.slice(0, -1).join(", ")} and ${values[values.length - 1]}`;

/** "the inserter that takes coal and the inserter (inserter 6) that moves battery", or "inserters 2 and 4" where the names are not carried */
function insertersNamed(ids: readonly (string | number)[], build: Pick<WhyNotStableBuild, "entity_names">): string {
    const numbers = ids.map(id => String(id).replace(/^inserter:/, ""));
    const names = numbers.map(number => build.entity_names?.[`inserter:${number}`]);
    if (names.every((name): name is string => name !== undefined)) {
        // the alike, which have their numbers, said once: "the inserters (1 and 2) that drop grenade"
        const groups = new Map<string, string[]>();
        for (const [index, name] of names.entries()) {
            const alike = /^inserter \(inserter \d+\) that (takes|drops|moves) (.*)$/.exec(name);
            const key = alike === null ? name : `${alike[1].slice(0, -1)} ${alike[2]}`;
            pushTo(groups, key, alike === null ? name : numbers[index]);
        }
        const the = [...groups].map(([key, group]) => group.length === 1 && key === group[0] ? theName(key)
            : group.length === 1 ? theName(names[numbers.indexOf(group[0])]) : `the inserters (${listedNumbers(group)}) that ${key}`);
        return listedNumbers(the);
    }
    return insertersNumbered(numbers);
}

function movingLanePhases(clock: WhyNotStableClock, build: WhyNotStableBuild): WhyNotStable | null {
    if (!clock.moving_belt) {
        return null;
    }
    const lead = `The recommended clock (${clock.label}) is made for a moving belt. It holds the setpoint from the modeled start`;
    const in_the_game = "In the game a belt's lanes reach the pickups in whatever phase they happen to have, so the build can fall short.";
    if (clock.verdict === "unstable" && clock.failed_pickup_phases !== undefined) {
        const shortfall = shortfallOf(clock);
        return {
            cause: "moving lane phases",
            message: `${lead}, but not when the lanes reach ${insertersOf(clock.failed_pickup_phases, build)} in another phase`
                + `${shortfall ? `: from such a start it moves ${shortfall}` : ""}. ${in_the_game}`,
        };
    }
    return null;
}

/**
 * Whether the trials that broke the clock fell short of its expected output: not where every first trial it did not recover from
 * ended over it (`TrialCount.first_not_recovered.over`). Where the verdict counts no trial (a result made before it did, or a clock
 * off its expected output with nothing cut), as it was told before: short.
 */
function fellShort(trial: WhyNotStableClock["assessment"]["disturbance_trial"]): boolean {
    const counts = [...trial?.trial_counts ?? [], ...trial?.on_copies?.trial_counts ?? []];
    return counts.length === 0 || counts.some(count => count.first_not_recovered.over !== true);
}

/** The window cycles the machine takes to make up one window cycle of crafting at its spare ticks a window cycle */
const makeUpWindowCycles = (spare: SpareTime) => spare.spare_ticks > 0 ? spare.working_ticks / spare.spare_ticks : Infinity;

/** Whether the machine makes up one window cycle of crafting within the window cycles a build is given to get back after a loss */
const makesUpInTime = (spare: SpareTime) => makeUpWindowCycles(spare) <= spare.recovery_window_cycles;

/**
 * The spare-time sentence, when the trials that broke the clock fell short (fellShort) and the machine does not make up one
 * window cycle of crafting in time (makesUpInTime)
 */
function spareTimeSentence(spare: SpareTime | null, fell_short: boolean): string {
    if (spare === null || !fell_short || makesUpInTime(spare)) {
        return "";
    }
    const make_up_window_cycles = makeUpWindowCycles(spare);
    const ticks = figure(spare.spare_ticks);
    const window_cycles = Number.isFinite(make_up_window_cycles) ? `${Math.ceil(make_up_window_cycles)} periods` : "forever";
    return ` ${spare.machine.charAt(0).toUpperCase()}${spare.machine.slice(1)} crafts ${figure(spare.working_ticks)} ticks of a period and has ${ticks} ${ticks === "1" ? "tick" : "ticks"} `
        + `to spare: making up one period it lost takes it ${window_cycles}, more than the ${spare.recovery_window_cycles} a build is given to `
        + "go back to its rate. That is too little to make up what it lost.";
}

/**
 * A buffer or a faster machine is advised only where the clock is known not to get back, fell short, and its tightest machine is
 * not known to make up a window cycle in time: more to craft with does not help a clock that puts down too much
 */
function noRecovery(clock: WhyNotStableClock): WhyNotStable {
    const { spare_time, assessment: { disturbance_trial } } = clock;
    const broken_by = disturbance_trial?.broken_by ?? [];
    const fell_short = fellShort(disturbance_trial);
    const more_capacity_helps = broken_by.length > 0 && fell_short && !(spare_time !== null && makesUpInTime(spare_time));
    const losses = broken_by.length > 0 ? `does not go back to it by itself after ${lossList(broken_by)}.`
        : "was off its expected output in the run the loss trials are made on, so whether it goes back to it by itself after a supply stop or an output blockage is not known.";
    return {
        cause: "no recovery",
        message: `The recommended clock (${clock.label}) holds the setpoint, but ${losses}${notTriedSentence(disturbance_trial?.not_tried)}${spareTimeSentence(spare_time, fell_short)}`
            + (more_capacity_helps ? " A buffer, or a faster machine, lets it catch up." : ""),
    };
}

/**
 * The selected clock is the stable one nearest over the target, or else the nearest to it, where none meets goal 1 (see
 * combineClockAlternativeRuns), and one that holds the target and does not recover is told by noRecovery, so no clock
 * holds the target here
 */
function nothingHolds(clock: WhyNotStableClock, build: WhyNotStableBuild, nearer_without_windows: boolean): WhyNotStable {
    return {
        cause: "nothing holds",
        message: `No clock holds the setpoint of ${build.target_rate_text ?? figure(build.target_items_per_second)} a second. ${nearestOf(clock, build, nearer_without_windows)}${clock.own_windows_short === undefined ? "" : ` ${clock.own_windows_short}`}${build.untaken_cargo === undefined ? "" : ` ${build.untaken_cargo}`}${notMadeOf(build.not_made)}`,
    };
}

/**
 * The clock nearest to the target, with how far it is off, or the stable clock over it that is selected before nearer ones.
 * A clock with no enable windows is told as the unclocked run, and its rate only where its as-built check counted it (the
 * rate of a clock with no as-built check is its planning run's). Where a clock with no enable windows was nearer than the
 * selected one (`nearer_without_windows`), the selected one is the closest of the clocks with enable windows.
 */
function nearestOf(clock: WhyNotStableClock, build: WhyNotStableBuild, nearer_without_windows: boolean): string {
    const rate = clock.assessment.items_per_second;
    const off = rate - build.target_items_per_second;
    const no_windows = clock.ranking?.no_enable_windows === true;
    const checked = clock.as_built_output !== undefined;
    if (clock.stable_above_target === true) {
        const rate_part = no_windows && !checked ? ""
            : ` and moves ${figure(rate)} a second, ${figure(off)} (${Number((off / build.target_items_per_second * 100).toFixed(2))}%) over the target`;
        return `The recommended one, ${clock.label}, is stable${rate_part}: a stable clock over the target `
            + "is picked before a clock nearer to it that is unstable or runs under it.";
    }
    if (no_windows) {
        if (!checked) {
            return "No clock with enable windows was made, and the unclocked run was not checked.";
        }
        return clock.ranking !== undefined && distanceFromSetpointKey(clock.ranking) === 0
            ? `No clock with enable windows was made. The unclocked run moves ${figure(rate)} a second, at the target, but does not hold it.`
            : `No clock with enable windows was made. The unclocked run moves ${figure(rate)} a second, ${figure(Math.abs(off))} ${off < 0 ? "under" : "over"} the target.`;
    }
    const closest = nearer_without_windows ? "The closest clock with enable windows" : "The closest";
    return Math.abs(off) < MIN_OFF_TARGET
        ? `${closest}, ${clock.label}, moves ${figure(rate)} a second from the modeled start, and does not keep it up from every start.`
        : `${closest}, ${clock.label}, moves ${figure(rate)} a second, ${figure(Math.abs(off))} ${off < 0 ? "under" : "over"} the target.`;
}

/** " Not made: ...", the clocks of the list that could not be made with their reasons; empty when the list is */
function notMadeOf(not_made: readonly NotMadeClock[]): string {
    return not_made.length === 0 ? ""
        : ` Not made: ${not_made.map(it => `${it.label} (${it.reason.replace(/\.$/, "")})`).join("; ")}.`;
}

/** A count as a player reads it, with thousands separators: "9,600" */
const count = (value: number) => value.toLocaleString("en-US");

/** A full chest as the form names it, or by the game's name in a sentence where the build has one ("the infinity chest (chest 1)") */
function chestNameOf(chest: FullOutputChest, build: WhyNotStableBuild): string {
    const named = build.entity_names?.[`chest:${chest.chest_id}`];
    return named === undefined ? chest.name : theName(named);
}

/** "Chest 1 fills up. Nothing takes any electromagnetic science pack out of it, so it holds 9,600 of 9,600 and inserters 1 and 2 have nowhere to drop." */
function fullChestSentence(chest: FullOutputChest, build: WhyNotStableBuild): string {
    return `${capitalized(chestNameOf(chest, build))} fills up. Nothing takes any ${chest.item_label} out of it, so it holds ${count(chest.held)} of ${count(chest.capacity)} `
        + `and ${insertersNamed(chest.inserter_ids, build)} ${chest.inserter_ids.length === 1 ? "has" : "have"} nowhere to drop.`;
}

/**
 * The failing clock's run ended with a chest it puts its output into full, and nothing takes from it: the rate falls
 * short because of the chest, whatever else the clock does
 */
function outputChestFull(clock: WhyNotStableClock, build: WhyNotStableBuild, nearer_without_windows: boolean): WhyNotStable | null {
    if (clock.full_output_chests.length === 0) {
        return null;
    }
    // an infinity chest is advised for the full chests that are no infinity chest a belt pickup fills, named where some are
    const others = clock.full_output_chests.filter(chest => build.belt_buffer_chests?.includes(chest.chest_id) !== true);
    const advice = others.length === 0 ? "Add an inserter that takes the items out, and generate again."
        : others.length === clock.full_output_chests.length ? "Use an infinity chest, or add an inserter that takes the items out, and generate again."
            : `Use an infinity chest for ${listedNumbers(others.map(chest => chestNameOf(chest, build)))}, or add an inserter that takes the items out, and generate again.`;
    return {
        cause: "output chest full",
        message: `No clock holds the setpoint of ${build.target_rate_text ?? figure(build.target_items_per_second)} a second: ${clock.full_output_chests.map(chest => fullChestSentence(chest, build)).join(" ")} `
            + `${nearestOf(clock, build, nearer_without_windows)} ${advice}${notMadeOf(build.not_made.filter(it => it.only_where_nothing_holds !== true))}`,
    };
}

/**
 * "Belt 2 gets 73.4 a second of electronic circuit, and 80 a second is taken off it (inserters 16 and 17 fill it)." A product on
 * several belts: "Belts 2 and 3 get ... together, and 80 a second is taken off them (... fill them)." Where the build takes some
 * back: "This leaves out what the build takes back itself (inserter 6)." The game's names of items have no plural.
 */
function exportShortfallSentence(short: ExportShortfall, build: WhyNotStableBuild): string {
    const ids = short.belt_ids ?? [short.belt_id];
    const belts = ids.map(id => build.entity_names?.[`belt:${id}`]);
    const { got, taken } = exportRateTexts(short);
    const fill = `${insertersNamed(short.inserter_ids, build)} fill${short.inserter_ids.length === 1 ? "s" : ""}`;
    const back = short.taker_ids === undefined ? "" : ` This leaves out what the build takes back itself (${insertersNamed(short.taker_ids, build)}).`;
    if (ids.length === 1) {
        return `${belts[0] === undefined ? `Belt ${short.belt_id}` : theName(belts[0])} gets ${got} a second of ${short.item_label}, and ${taken} a second `
            + `is taken off it (${fill} it).${back}`;
    }
    const named = belts.every((name): name is string => name !== undefined) ? listedNumbers(belts.map(theName)) : `Belts ${listedNumbers(ids.map(String))}`;
    return `${capitalized(named)} get ${got} a second of ${short.item_label} together, and ${taken} a second is taken off them (${fill} them).${back}`;
}

/**
 * The failing clock moves the target or more (`reaches_target`) and a belt with a consumption rate receives less than that rate: the
 * line that takes the items off the belt runs dry, whatever the target says
 */
function exportBeltShort(clock: WhyNotStableClock, reaches_target: boolean, build: WhyNotStableBuild): WhyNotStable | null {
    if (clock.export_shortfalls.length === 0 || !reaches_target) {
        return null;
    }
    return {
        cause: "export belt short",
        message: `The recommended clock (${clock.label}) moves ${figure(clock.assessment.items_per_second)} a second, but ${clock.export_shortfalls.map((short, index) => index === 0 ? exportShortfallSentence(short, build) : capitalized(exportShortfallSentence(short, build))).join(" ")}`,
    };
}

/**
 * "The recycler that makes scrap recycling waited 240 ticks with a result its container had no room for." and "Inserter 10
 * took 52 of the 107 holmium ore the crafts gave." A result made before the machine's name was kept names it by its number.
 */
function resultsTakenSentences(taken: ResultsTaken, build: WhyNotStableBuild): string[] {
    const machine = taken.machine_name !== undefined ? capitalized(theMachine(taken.machine_name)) : taken.machine_id.replace(/^machine:/, "Machine ");
    return [
        ...(taken.waiting_ticks > 0 ? [`${machine} waited ${count(taken.waiting_ticks)} ticks with a result its container had no room for.`] : []),
        ...taken.takers.filter(it => it.short).map(it => capitalized(`${insertersNamed(it.inserter_ids, build)} took `
            + `${count(it.taken_items)} of the ${count(Math.round(it.expected_items))} ${(it.item_labels ?? it.items.map(item => itemLabel(item))).join(" and ")} the crafts gave.`)),
    ];
}

/**
 * The failing clock brings in the target (or makes it, where the build counts what it makes), and the results of a machine that places them into a container were not all
 * taken out as they came: the container fills up in the end, whatever the rate says now
 */
function resultsNotTaken(clock: WhyNotStableClock, at_target: boolean, build: WhyNotStableBuild): WhyNotStable | null {
    const sentences = (clock.results_taken ?? []).flatMap(taken => resultsTakenSentences(taken, build));
    if (sentences.length === 0 || !at_target) {
        return null;
    }
    return {
        cause: "results not taken out",
        message: `The recommended clock (${clock.label}) ${build.counts === "made" ? "makes" : "brings in"} ${figure(clock.assessment.items_per_second)} a second, but its results are not all `
            + `taken out as they come: ${sentences.join(" ")}`,
    };
}

/**
 * The clock holds the setpoint on one copy, and a copy loses swings on a lane the copies share: that copy gets too few
 * items, whatever the run of one copy says
 */
function sharedLaneShort(clock: WhyNotStableClock): WhyNotStable | null {
    const loss = clock.assessment.shared_lane_losses?.[0];
    if (clock.verdict !== "unstable" || loss === undefined) {
        return null;
    }
    // read here without the check's module, which the light entry does not load
    if ("kind" in loss && loss.kind === "not_checked") {
        return {
            cause: "shared lane short",
            message: `The recommended clock (${clock.label}) holds the setpoint on one copy, but it is not counted as stable: ${loss.text[0].toLowerCase()}${loss.text.slice(1)}`,
        };
    }
    if ("join_full" in loss && loss.join_full !== undefined) {
        return {
            cause: "join full",
            message: `The recommended clock (${clock.label}) holds the setpoint on one copy, but not on its output belt. ${loss.text} `
                + "A clock needs output swings that the side belt takes in time, or the side belt needs more room before its join.",
        };
    }
    if ("copies" in loss && loss.copies === 1) {
        // the inserters of the build itself take from the lane together
        return {
            cause: "shared lane short",
            message: `The recommended clock (${clock.label}) holds the setpoint when each inserter has the belt to itself, but not when the inserters take from it together. ${loss.text} `
                + "A clock needs enable windows that give the lane more time, or the inserters need more lanes.",
        };
    }
    return {
        cause: "shared lane short",
        message: `The recommended clock (${clock.label}) holds the setpoint on one copy, but not on a lane its copies share. ${loss.text} `
            + "A clock needs enable windows that give the lane more time, or each copy needs a lane of its own.",
    };
}

/**
 * Why the selected clock does not meet goal 1; null when it does. A stable clock off the target rate (one with a
 * rounded window cycle, or a build the plan cannot run at the target) is told as nothing holding the target.
 */
export function whyNotStable(clocks: readonly WhyNotStableClock[], selected_index: number, build: WhyNotStableBuild): WhyNotStable | null {
    const clock = clocks[selected_index];
    if (clock === undefined || clock.meets_target_rate) {
        return null;
    }
    // a clock that does not recover is told so when it holds the target itself, not another rate
    const off_target = clock.assessment.items_per_second - build.target_items_per_second;
    const at_target = Math.abs(off_target) < MIN_OFF_TARGET;
    // the selected clock is the nearest of the clocks with enable windows only, where one with none was nearer
    const rankings = clocks.map(it => it.ranking);
    const nearer_without_windows = rankings.every((it): it is ClockRanking => it !== undefined) && nearerWithoutWindows(rankings, selected_index);
    return outputChestFull(clock, build, nearer_without_windows)
        ?? exportBeltShort(clock, off_target > -MIN_OFF_TARGET, build)
        ?? resultsNotTaken(clock, at_target, build)
        ?? sharedLaneShort(clock)
        ?? movingLanePhases(clock, build)
        ?? (clock.container_deadlock_risk !== undefined && at_target ? { cause: "deadlock risk", message: clock.container_deadlock_risk } satisfies WhyNotStable : null)
        ?? (clock.verdict === "no recovery" && at_target ? noRecovery(clock) : nothingHolds(clock, build, nearer_without_windows));
}
