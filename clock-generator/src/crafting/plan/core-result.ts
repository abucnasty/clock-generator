import { z } from "zod";
import { ItemMap, isItemRef, itemLabel, itemRefOf, itemRefOrNullOf, sameItem, type ItemRef } from "../../data/item-ref";
import { timetableRecordsOf } from "../timetable";
import { chestName } from "../../common/entity-types";
import { textWords } from "../entity-name";
/** Decode native simulator results into generator plans, recordings and typed errors. */
import type { AloneRun, CopyLaneTakes } from "../shared-lane-verdict";
import type { Config } from "../../config";
import { FactorioDataService } from "../../data/factorio-data-service";
import type { BuildRun, ClockOnlyRun, RawTransferRecord, RunOptions, TrialRun } from "./unclocked-run";
import { decodeCorpus } from "./run-corpus";
import { rememberWireWitness } from "../return-witness";
import { wire_cycle_plan, wire_fuel, wire_item, wire_loss_outcome, wire_number, wire_plan_marks, wire_run_fields, wire_stability, wire_transfer_plan, wire_transitions } from "./core-run-wire";
import { Duration, OpenRange } from "../../data-types";
import { fractionOf, ratioOf } from "../../entities/traits/ratio";
import { Entity, EntityId, EntityType, type EntityRegistry, type Inserter, type Machine } from "../../entities";
import { createEntityRegistryFromConfig, orderInsertersDownstreamFirst } from "../sequence/config-registry";
import Fraction from "../../data-types/fraction";
import { TargetProductionRate } from "../target-production-rate";
import { EntityTransferCountMap, type EntityTransferCount } from "../sequence/cycle/swing-counts";
import { FractionalSwingsRefusedError, type SwingDistributionMap } from "../sequence/cycle/swing-distribution";
import { fraction } from "../../data-types/fraction";
import { reasonOf } from "../maker-log";
import { markMachineOutputShares, markPlannedWithFractionalSwings, OutputCyclePlan, setPlannedTerminalSwingCount } from "../sequence/cycle/output-cycle";
import { composedPeriod } from "../../config/setpoint-rate";
import { describedEntity } from "../sequence/state-transition-history";
import type { CompactEntityStateTransitions, CompactStateTransitionHistory } from "../sequence/compact-history";
import { InventoryTransferHistory } from "../sequence/inventory-transfer-history";
import type { InventoryTransfer } from "../sequence/inventory-transfer";
import type { LossOutcome } from "../disturbance-trial";
import type { InserterClock } from "../sequence/unplanned-inserter-clock";
import { reasonId } from "../../state/reason-table";
import { beginShadow, beginTickLoop, countCutReasons, tickLedgerReadsShadows, type CutReasons, type TickLoop } from "../tick-ledger";
import { reportFill, type FillReport } from "../fill-report";
import { freeSpanOf, type OutputBeltRun, type OutputHand } from "../output-belt-run";
import type { InserterHandSeries, ItemStockSeries, MachineStockSeries, StockRecording } from "../machine-stock";
import { timelineOf } from "./core-timeline";
import { handOfItem, traitsOf } from "../../entities/traits/traits-of";
import { ClockWindowCycleLimitError } from "./clock-window-cycle-limit";
import { outputShareRefusal } from "../sequence/cycle/output-shares";
import { FluidModelError } from "../../config/fluid-topology";

/** What the builder takes from unclocked-run.ts, given by its caller (no import back into that module) */
export interface RunDerivations {
    alwaysEnabledByConfig(config: Config): Set<string>;
    /** unclocked-run.ts `setFractionalStart`: the mark `fractionalStartOf` reads of a plan rebuilt from a planning run's answer */
    setFractionalStart(output_cycle_plan: OutputCyclePlan, start: Fraction): void;
}

/** The core's refusal of a made target's run whose window cycle reaches the simulation budget (execution/run.rs `clock_run`): what the rejection holds */
const BUDGET_REFUSAL = /^a window cycle over the simulation budget \(threw\): window cycle (\S+) ticks, limit (\S+) ticks, terminal swing count (\S+), base cycle (\S+) ticks, lcm (\S+) computed, (\S+) used$/;

/** What the budget rejection reads of a run's config and options: the config's text only where the target is made whole */
export interface BudgetInputs {
    config_json?: string;
}

/** The budget rejection's inputs as the config and options are now (a later change in place does not reach them) */
export function budgetInputsOf(config: Config, options: RunOptions): BudgetInputs {
    const whole_made = config.setpoint.counts !== "destroyed" && options.fractional_swings !== true
        && options.window_cycle_ticks === undefined && options.timeline_recording?.window_cycle_ticks === undefined;
    return whole_made ? { config_json: JSON.stringify(config) } : {};
}

/** Restore the typed window budget rejection from the simulator response. */
export function mirroredBudgetErrorOf(refused: unknown, inputs: () => BudgetInputs): ClockWindowCycleLimitError | undefined {
    if (typeof refused !== "string") return undefined;
    const match = BUDGET_REFUSAL.exec(refused);
    if (match === null) return undefined;
    const [window_cycle_ticks, limit_ticks, terminal_swing_count, base_cycle_ticks, computed_lcm, effective_lcm] = match.slice(1).map(Number);
    if ([window_cycle_ticks, limit_ticks, terminal_swing_count, base_cycle_ticks, computed_lcm, effective_lcm].some(n => !Number.isFinite(n))) return undefined;
    const { config_json } = inputs();
    return new ClockWindowCycleLimitError({ terminal_swing_count, base_cycle_ticks, computed_lcm, effective_lcm, window_cycle_ticks, limit_ticks },
        config_json !== undefined ? { config_json, terminal_swing_count } : undefined);
}

/** The core's refusal of a plan's swings for the insertion limits: the entity, the largest sub-cycle's swings, the most allowed, the total, the multiplier and the plan's output swings a cycle */
const FRACTIONAL_REFUSAL = /^\S+: Cannot satisfy fractional swing constraint: a sub-cycle requires (\d+) swings, but maximum allowed is (\d+) due to insertion limits\. Total swings: (\d+), cycle multiplier: (\d+)\. Planned at (\d+)\/(\d+) output swings a cycle\.$/;

/** Restore the fractional swing error, including its earliest infeasible subcycle. */
export function mirroredErrorOf(refused: unknown): Error | undefined {
    if (typeof refused !== "string") return undefined;
    const typed = FluidModelError.fromRefusal(refused) ?? outputShareRefusal(refused);
    if (typed !== undefined) return typed;
    const no_repeat = /^threw: a clock of ([\d.e+-]+) ticks does not repeat in whole ticks$/.exec(refused);
    if (no_repeat) return new Error(`A clock of ${Number(Number(no_repeat[1]).toFixed(3))} ticks does not repeat in whole ticks, so its output cannot be counted by the window cycle`);
    const match = FRACTIONAL_REFUSAL.exec(refused);
    if (match === null) return undefined;
    const [most, swings_max, total_swings, cycle_multiplier, numerator, denominator] = match.slice(1).map(Number);
    if (cycle_multiplier < 1 || denominator < 1 || numerator < 1) return undefined;
    const tail = `but maximum allowed is ${swings_max} due to insertion limits. Total swings: ${total_swings}, cycle multiplier: ${cycle_multiplier}.`;
    const base_swings = Math.floor(total_swings / cycle_multiplier);
    const remainder = total_swings % cycle_multiplier;
    const refusal = (message: string, sub_cycle: number | null, swings_required: number) => new FractionalSwingsRefusedError(message,
        fraction(numerator, denominator), reasonOf("fractional_swings_over_limit", { sub_cycle, swings_required, swings_max, total_swings, cycle_multiplier }));
    if (remainder === 0) {
        if (base_swings !== most || base_swings <= swings_max) return undefined;
        return refusal(`Cannot satisfy fractional swing constraint: each sub-cycle requires ${base_swings} swings, ${tail}`, null, base_swings);
    }
    if (base_swings + 1 !== most) return undefined;
    let accumulator = 0;
    for (let i = 0; i < cycle_multiplier; i++) {
        accumulator += remainder;
        const extra = accumulator >= cycle_multiplier ? 1 : 0;
        if (extra) accumulator -= cycle_multiplier;
        const swings = base_swings + extra;
        if (swings > swings_max) return refusal(`Cannot satisfy fractional swing constraint: sub-cycle ${i} requires ${swings} swings, ${tail}`, i, swings);
    }
    return undefined;
}

/** Select recorder members required by this run. */
export function membersAsked(options: RunOptions, unread = false, periodic_stock = false): Record<string, boolean> {
    // a planning run's callers read its final history (`unclockedRun`'s tail) and its plan: asked whole, with the plan's members
    const planning = options.cold_start !== true;
    return { ...((!unread || planning) && { final_history: true, ...(options.without_transitions !== true && { transitions: true }) }), shadow: true, transfer_plan: true,
        output_cycle_plan: true, plan_marks: true,
        ...(options.machine_stock === true && { stock: true, ...(periodic_stock ? { stock_periods: true } : { stock_runs: true }) }),
        ...(options.fuel_levels === true && { fuel_levels: true }),
        ...(options.timeline_recording !== undefined && { timeline_recording: true }),
        ...(options.record_timetable === true && options.timetable_span_only === true && { timetable_runs: true }),
        ...(options.raw_transfers === true && { transfers: true }),
        ...(options.without_output_lines === true && { output_lines: false }) };
}

/** Why an answer cannot make the run's result (a member refused or missing); undefined where it can */
export function answerRefusalOf(value: unknown, options: RunOptions, unread = false): string | undefined {
    const answer = recordOf(value);
    const refusedOf = (member: unknown) => recordOf(member).refused;
    if (options.cold_start !== true) unread = false;
    {
        for (const member of ["output_cycle_plan", "plan_marks"]) {
            const refused = refusedOf(answer[member]);
            if (refused !== undefined) return `${member} refused: ${refused}`;
            if (answer?.[member] === undefined) return `${member} not given`;
        }
        const shares = refusedOf(recordOf(answer.transfer_plan).crafting_shares);
        if (shares !== undefined) return `crafting_shares refused: ${shares}`;
    }
    const histories = unread ? [] : options.without_transitions === true ? ["final_history"] : ["final_history", "transitions"];
    for (const member of [...histories, "stock"]) {
        const refused = refusedOf(answer[member]);
        if (refused !== undefined) return `${member} refused: ${refused}`;
    }
    for (const member of [...histories, "shadow", "transfer_plan"]) {
        if (answer?.[member] === undefined) return `${member} not given`;
    }
    if (options.machine_stock === true && answer.stock === undefined) return "stock not given";
    if (options.fuel_levels === true && !Array.isArray(answer.fuel_levels)) return "fuel_levels not given";
    if (options.timeline_recording !== undefined && !Array.isArray(recordOf(answer.timeline_recording).entities)) return "timeline_recording not given";
    return undefined;
}

/** Trial configurations that differ only in control windows share their static entity registry. */
const registries = new Map<string, EntityRegistry>();
let registry_revision = -1;
function registryOf(config: Config): EntityRegistry {
    if (registry_revision !== FactorioDataService.data_revision) {
        registries.clear();
        registry_revision = FactorioDataService.data_revision;
    }
    const key = JSON.stringify(config, (member, value) => member === "enable_control" ? undefined : value);
    const cached = registries.get(key);
    if (cached) return cached;
    const registry = createEntityRegistryFromConfig(config);
    if (registries.size >= 64) registries.clear();
    registries.set(key, registry);
    return registry;
}

/** A new EntityId for an id ("inserter:3"), as each TypeScript run makes its own */
function freshIdOf(registry: EntityRegistry, id: string): EntityId {
    const entity = registry.get(id);
    if (entity !== undefined) return entity.entity_id;
    const at = id.lastIndexOf(":");
    return EntityId.forEntity(Number(id.slice(at + 1)), id.slice(0, at) as EntityType);
}

/** A value of the answer in the codec, its markers read (-0, NaN, the infinities, undefined) */
const decoded = (value: unknown): unknown => value === undefined ? undefined : decodeCorpus(JSON.stringify(value));

/** One value of a compact stock series, its codec marker read (`{"~": "-0"}` and the like to its number, as `decoded` reads
 * it); a series holds numbers, strings and booleans only, so an object that is no number's marker is refused */
function stockValueOf(value: unknown): unknown {
    if (value === null || typeof value !== "object" || isItemRef(value)) return value;
    const made = decodeCorpus(JSON.stringify(value));
    if (made !== null && typeof made === "object") throw new Error(`the core's stock: a series value ${JSON.stringify(value)}`);
    return made;
}

/** A run list `[v0, n0, v1, n1, ...]` made the series it stands for: each value decoded once, then put in its n places */
function seriesOfRuns(runs: unknown, at: string): unknown[] {
    if (!Array.isArray(runs) || runs.length % 2 !== 0) throw new Error(`the core's stock: ${at} is not a run list`);
    let length = 0;
    for (let index = 1; index < runs.length; index += 2) {
        const count = runs[index];
        if (typeof count !== "number" || !Number.isInteger(count) || count < 1) throw new Error(`the core's stock: ${at} has a run count ${JSON.stringify(count)}`);
        length += count;
    }
    const out = new Array<unknown>(length);
    let filled = 0;
    for (let index = 0; index < runs.length; index += 2) {
        const end = filled + (runs[index + 1] as number);
        out.fill(stockValueOf(runs[index]), filled, end);
        filled = end;
    }
    return out;
}

function recordOf(value: unknown): Record<string, unknown> {
    return value === null || typeof value !== "object" || Array.isArray(value) ? {} : Object.fromEntries(Object.entries(value));
}

function stockRecordOf(value: unknown, at: string): Record<string, unknown> {
    if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error(`the core's stock: ${at} is not an object`);
    return Object.fromEntries(Object.entries(value));
}

function stockSeries<T>(value: unknown, at: string, valid: (entry: unknown) => entry is T): T[] {
    if (!Array.isArray(value) || !value.every(valid)) throw new Error(`the core's stock: ${at} is not a valid series`);
    return value;
}

const numberSeries = (value: unknown, at: string) => stockSeries(value, at, (entry): entry is number => typeof entry === "number");
const statusSeries = (value: unknown, at: string) => stockSeries(value, at, (entry): entry is string => typeof entry === "string");
const flagSeries = (value: unknown, at: string) => stockSeries(value, at, (entry): entry is boolean => typeof entry === "boolean");

function inventorySeriesOf(member: unknown, at: string, readSeries: (series: unknown, at: string) => () => unknown): ItemStockSeries[] {
    if (!Array.isArray(member)) throw new Error(`the core's stock: ${at} is not a list`);
    return member.map((value: unknown, index) => {
        const where = `${at}[${index}]`;
        const { item, series } = stockRecordOf(value, where);
        const read = readSeries(series, `${where}.series`);
        const row: ItemStockSeries = { item: itemRefOf(item, `${where}.item`), get series() { return numberSeries(read(), `${where}.series`); } };
        madeAtFirstRead(row, "series", () => numberSeries(read(), `${where}.series`));
        return row;
    });
}

/** An entity of the compact stock (a machine or an inserter), its members in their order: each array a run list, each object's
 * arrays (an item's series in `inputs`, `outputs`) run lists, any other member a value */
function stockEntityOf(entity: unknown, at: string): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [key, member] of Object.entries(stockRecordOf(entity, at))) {
        if (key === "inputs" || key === "outputs") {
            out[key] = inventorySeriesOf(member, `${at}.${key}`, (series, where) => () => seriesOfRuns(series, where));
        } else if (Array.isArray(member)) {
            const values = seriesOfRuns(member, `${at}.${key}`);
            out[key] = key === "held_item" ? values.map((value, index) => itemRefOrNullOf(value, `${at}.${key}[${index}]`)) : values;
        } else if (member === null) {
            // a member TypeScript holds undefined (the full detail's `fuel` of a machine with no fuel slot)
            out[key] = undefined;
        } else {
            out[key] = stockValueOf(member);
        }
    }
    return out;
}

/** A whole number of at least `least` */
const isCount = (value: unknown, least: number): value is number => typeof value === "number" && Number.isInteger(value) && value >= least;

/**
 * One series of the periodic form, `[]` or `[prelude, period, repeat, step, tail]` (three run lists, a repeat count, a step),
 * made the series it stands for: the prelude, the period `repeat` times, the tail. Copy j (from 0) of the period gives each
 * value as it is where `step` is 0, else as `v + j * step` (in doubles, every copy from its own j). `names`: a coded series
 * (an inserter's `held_item`, `factorio_state`), each value a code k for `names[k]`, never stepped. Each value is decoded
 * once a pair (a copy's stepped value once a copy), then put in its places. Checked and decoded at once; the places are
 * written by the function given back (`periodicEntityOf` calls it at the series' first read).
 */
function seriesOfPeriods(series: unknown, at: string, names: readonly unknown[] | null): () => unknown[] {
    if (!Array.isArray(series)) throw new Error(`the core's stock: ${at} is not a series`);
    if (series.length === 0) return () => [];
    if (series.length !== 5) throw new Error(`the core's stock: ${at} is a series of ${series.length} parts`);
    const [prelude, period, repeat, step, tail] = series as [unknown, unknown, unknown, unknown, unknown];
    if (!isCount(repeat, 0)) throw new Error(`the core's stock: ${at} has a repeat ${JSON.stringify(repeat)}`);
    if (typeof step !== "number" || !Number.isFinite(step)) throw new Error(`the core's stock: ${at} has a step ${JSON.stringify(step)}`);
    if (names !== null && step !== 0) throw new Error(`the core's stock: ${at} is coded and stepped`);
    const lengthOf = (runs: unknown, part: string): number => {
        if (!Array.isArray(runs) || runs.length % 2 !== 0) throw new Error(`the core's stock: ${at}.${part} is not a run list`);
        let length = 0;
        for (let index = 1; index < runs.length; index += 2) {
            if (!isCount(runs[index], 1)) throw new Error(`the core's stock: ${at}.${part} has a run count ${JSON.stringify(runs[index])}`);
            length += runs[index] as number;
        }
        return length;
    };
    const period_length = lengthOf(period, "period");
    if (repeat > 0 && period_length === 0) throw new Error(`the core's stock: ${at} repeats an empty period`);
    const length = lengthOf(prelude, "prelude") + repeat * period_length + lengthOf(tail, "tail");
    const valueOf = (raw: unknown): unknown => {
        if (names === null) return stockValueOf(raw);
        if (!isCount(raw, 0) || raw >= names.length) throw new Error(`the core's stock: ${at} has a code ${JSON.stringify(raw)} of ${names.length} names`);
        return names[raw];
    };
    const decodedOf = (runs: unknown[]): unknown[] => {
        const values = new Array<unknown>(runs.length / 2);
        for (let index = 0; index < runs.length; index += 2) values[index / 2] = valueOf(runs[index]);
        return values;
    };
    const prelude_values = decodedOf(prelude as unknown[]);
    const base = decodedOf(period as unknown[]);
    if (step !== 0 && base.some(value => typeof value !== "number")) throw new Error(`the core's stock: ${at} is stepped over a value that is no number`);
    const tail_values = decodedOf(tail as unknown[]);
    return () => {
        const out = new Array<unknown>(length);
        let filled = 0;
        // a run is a dozen places on the average: written in a loop, where a call of `Array.prototype.fill` a run cost more
        const fill = (runs: unknown[], values: unknown[]) => {
            for (let index = 0; index < runs.length; index += 2) {
                const value = values[index / 2];
                const end = filled + (runs[index + 1] as number);
                for (let place = filled; place < end; place++) out[place] = value;
                filled = end;
            }
        };
        fill(prelude as unknown[], prelude_values);
        if (step === 0 && repeat > 0) {
            // every copy the same values: the first filled from its runs, each later one the copy before it, place by place
            const first = filled;
            fill(period as unknown[], base);
            const end = first + repeat * period_length;
            for (let place = filled; place < end; place++) out[place] = out[place - period_length];
            filled = end;
        } else {
            for (let copy = 0; copy < repeat; copy++) {
                fill(period as unknown[], base.map(value => (value as number) + copy * step));
            }
        }
        fill(tail as unknown[], tail_values);
        return out;
    };
}

/**
 * A member of `target` whose value `make` gives at its first read and keeps (a series of the stock: most runs read only some
 * of them); enumerable, in its place among the members, and a plain value once read or written
 */
function madeAtFirstRead(target: object, key: string, make: () => unknown, enumerable = true): void {
    const settled = (value: unknown) => {
        Object.defineProperty(target, key, { value, writable: true, enumerable, configurable: true });
        return value;
    };
    Object.defineProperty(target, key, { enumerable, configurable: true, get: () => settled(make()), set: value => { settled(value); } });
}

/** The members whose values are codes of `names` in the periodic form: an inserter's, and the status of both */
const CODED_MEMBERS: Record<"machines" | "inserters", Set<string>> = {
    machines: new Set(["status"]),
    inserters: new Set(["factorio_state", "status"]),
};

/** An entity of the periodic stock (a machine or an inserter), its members in their order, as `stockEntityOf` reads the runs form */
function periodicEntityOf(entity: unknown, at: string, names: readonly string[], items: readonly (ItemRef | null)[], coded: Set<string>): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [key, member] of Object.entries(stockRecordOf(entity, at))) {
        if (key === "inputs" || key === "outputs") {
            out[key] = inventorySeriesOf(member, `${at}.${key}`, (series, where) => seriesOfPeriods(series, where, null));
        } else if (Array.isArray(member)) {
            const table = key === "held_item" ? items : coded.has(key) ? names : null;
            madeAtFirstRead(out, key, seriesOfPeriods(member, `${at}.${key}`, table));
        } else if (member === null) {
            // as `stockEntityOf`: a member TypeScript holds undefined
            out[key] = undefined;
        } else {
            out[key] = stockValueOf(member);
        }
    }
    return out;
}

/** The periodic form (`stock_periods`) read into the object `stockOf` gives for the runs form: `form` and `names` left out */
function stockOfPeriods(stock: Record<string, unknown>): unknown {
    const { names, items } = stock;
    if (!Array.isArray(names) || !names.every((name: unknown): name is string => typeof name === "string")) {
        throw new Error("the core's stock: names is not a list of texts");
    }
    if (!Array.isArray(items)) throw new Error("the core's stock: items is not a list");
    const item_table = items.map((item: unknown, index) => itemRefOrNullOf(item, `stock.items[${index}]`));
    const out: Record<string, unknown> = {};
    for (const [key, member] of Object.entries(stock)) {
        if (key === "form" || key === "names" || key === "items") continue;
        if (key === "machines" || key === "inserters") {
            if (!Array.isArray(member)) throw new Error(`the core's stock: ${key} is not a list`);
            out[key] = member.map((entity, index) => periodicEntityOf(entity, `${key}[${index}]`, names, item_table, CODED_MEMBERS[key]));
        } else {
            out[key] = decoded(member);
        }
    }
    return out;
}

/**
 * The run's `machine_stock` from the core's stock in a compact form: the run lists (the member `stock_runs`) or the periodic
 * form (`stock_periods`): the old form's object with
 * `form` (and `names`) left out, each series filled straight from its compact form (never expanded to the old text first)
 */
export function stockOf(value: unknown): unknown {
    const stock = stockRecordOf(value, "stock");
    if (stock.form === "periods") return stockOfPeriods(stock);
    if (stock.form !== "runs") throw new Error("the core's stock is not in the runs or the periods form");
    const out: Record<string, unknown> = {};
    for (const [key, member] of Object.entries(stock)) {
        if (key === "form") continue;
        if (key === "machines" || key === "inserters") {
            if (!Array.isArray(member)) throw new Error(`the core's stock: ${key} is not a list`);
            out[key] = member.map((entity, index) => stockEntityOf(entity, `${key}[${index}]`));
        } else {
            out[key] = decoded(member);
        }
    }
    return out;
}

function memoizeStockGetters<T extends object>(target: T, keys: readonly (keyof T & string)[], row: Record<string, unknown>): void {
    for (const key of keys) {
        const get = Object.getOwnPropertyDescriptor(target, key)!.get!;
        madeAtFirstRead(target, key, () => Reflect.apply(get, target, []), Object.prototype.hasOwnProperty.call(row, key));
    }
}

/** Read only each series the trial asks for, including for the narrower stock details. */
export function verifiedStockOf(value: unknown): StockRecording {
    const { ticks, detail, machines, inserters } = z.object({
        ticks: z.number(), detail: z.enum(["full", "loop-windows", "wake-ups", "hands", "hand-items", "hand-inputs"]).optional(),
        machines: z.array(z.unknown()), inserters: z.array(z.unknown()),
    }).parse(stockOf(value));
    const machineOf = (value: unknown): MachineStockSeries => {
        const row = stockRecordOf(value, "machine");
        const inventory = (value: unknown, at: string): ItemStockSeries[] => {
            if (!Array.isArray(value)) throw new Error(`the core's stock: ${at} is not an inventory`);
            return value.map((entry: unknown) => {
                if (entry === null || typeof entry !== "object" || !("item" in entry) || !("series" in entry)) {
                    throw new Error(`the core's stock: ${at} has no item series`);
                }
                const checked = { item: itemRefOf(entry.item, at), get series() { return numberSeries(entry.series, at); } };
                madeAtFirstRead(checked, "series", () => numberSeries(entry.series, at));
                return checked;
            });
        };
        const machine_id = z.string().parse(row.machine_id);
        const number = (key: string) => numberSeries(row[key], `${machine_id}.${key}`);
        const optional = (key: string) => Object.prototype.hasOwnProperty.call(row, key) ? { [key]: undefined } : {};
        const machine: MachineStockSeries = {
            machine_id, recipe: z.string().parse(row.recipe),
            inputs: inventory(row.inputs, `${machine_id}.inputs`), outputs: inventory(row.outputs, `${machine_id}.outputs`),
            ...optional("fuel"),
            get status() { return statusSeries(row.status, `${machine_id}.status`); },
            get products_finished() { return row.products_finished === undefined ? [] : number("products_finished"); },
            get crafts_started() { return row.crafts_started === undefined ? [] : number("crafts_started"); },
            ...optional("fluid_produced"), ...optional("results_placed"), ...optional("fuel_taken"), ...optional("fuel_put_in"),
            get crafting_progress() { return number("crafting_progress"); },
            get bonus_progress() { return number("bonus_progress"); },
        };
        for (const key of ["fuel", "fluid_produced", "results_placed", "fuel_taken", "fuel_put_in"] as const) {
            if (Object.prototype.hasOwnProperty.call(row, key)) madeAtFirstRead(machine, key, () => row[key] === undefined ? undefined : number(key));
        }
        memoizeStockGetters(machine, ["status", "products_finished", "crafts_started", "crafting_progress", "bonus_progress"], row);
        return machine;
    };
    const inserterOf = (value: unknown): InserterHandSeries => {
        const row = stockRecordOf(value, "inserter");
        const inserter_id = z.string().parse(row.inserter_id);
        const inserter: InserterHandSeries = {
            inserter_id,
            get held() { return numberSeries(row.held, `${inserter_id}.held`); },
            get held_item() { return stockSeries(row.held_item, `${inserter_id}.held_item`, (entry): entry is ItemRef | null => entry === null || isItemRef(entry)); },
            get status() { return statusSeries(row.status, `${inserter_id}.status`); },
            get factorio_state() { return statusSeries(row.factorio_state, `${inserter_id}.factorio_state`); },
        };
        for (const key of ["at_pickup", "drop_room"] as const) {
            if (Object.prototype.hasOwnProperty.call(row, key)) madeAtFirstRead(inserter, key, () => flagSeries(row[key], `${inserter_id}.${key}`));
        }
        memoizeStockGetters(inserter, ["held", "held_item", "status", "factorio_state"], row);
        return inserter;
    };
    return { ticks, ...(detail !== undefined && { detail }), machines: machines.map(machineOf), inserters: inserters.map(inserterOf) };
}

/** The text of a state change with each template slot replaced by its argument. */
function reasonTextOf(reason: z.infer<typeof wire_transitions>["reasons"][number]): string {
    const parts = reason.template.split("{}");
    let text = parts[0];
    for (let index = 1; index < parts.length; index++) {
        const arg = reason.args[index - 1];
        text += (isItemRef(arg) ? itemLabel(arg) : String(arg)) + parts[index];
    }
    return text;
}

export function transitionsOf(registry: EntityRegistry, transitions: unknown): CompactStateTransitionHistory {
    const t = wire_transitions.parse(decoded(transitions));
    const reason_ids: number[] = t.reasons.map(reason => reasonId(reasonTextOf(reason)));
    const entities: CompactEntityStateTransitions[] = t.entities.map(e => {
        const entity_id = freshIdOf(registry, e.entity_id);
        const entity = registry.getEntityById(entity_id);
        if (entity === null) throw new Error(`the core's transitions name ${e.entity_id}, which the config has not`);
        return {
            ...describedEntity(entity, entity_id, registry),
            entity_type: e.entity_type,
            initial_status: e.initial_status,
            initial_factorio_state: e.initial_factorio_state,
            columns: {
                tick: Int32Array.from(e.tick),
                from: Uint8Array.from(e.from),
                to: Uint8Array.from(e.to),
                reason: Uint32Array.from(e.reason, local => reason_ids[local]),
                state_tick: Int32Array.from(e.state_tick),
                state: Uint8Array.from(e.state),
            },
        };
    });
    return { total_duration_ticks: t.total_duration_ticks, entities };
}

/**
 * The final history from the core's rows: `[item, start, end, amount]` is a window with no
 * `pickup_tick_before_run` key (the run-free and trimmed windows TypeScript makes without it); `[item, start, end, amount,
 * before_run | null]` one with the key (`null` for undefined). Any other length is refused.
 */
function finalHistoryOf(registry: EntityRegistry, final_history: unknown): InventoryTransferHistory {
    const entries = z.array(z.tuple([z.string(), z.array(z.union([
        z.tuple([wire_item, z.number(), z.number(), z.number()]),
        z.tuple([wire_item, z.number(), z.number(), z.number(), z.number().nullable()]),
    ]))])).parse(decoded(final_history));
    return new InventoryTransferHistory(new Map(entries.map(([id, transfers]) => [freshIdOf(registry, id), transfers.map((row): InventoryTransfer => {
        const [item_name, start, end, amount] = row;
        return { item_name, tick_range: OpenRange.from(start, end), amount,
            ...(row.length === 5 && { pickup_tick_before_run: row[4] ?? undefined }) };
    })])));
}

/** The core's raw transfer records, each of which starts with the transferred item. */
function rawTransfersOf(transfers: unknown): Map<string, RawTransferRecord[]> {
    const { entities } = z.object({ entities: z.array(z.tuple([z.string(),
        z.array(z.tuple([wire_item, z.number(), z.number(), z.union([z.number(), z.string()])])
            .rest(z.unknown())),
    ])) }).parse(transfers);
    return new Map(entities.map(([id, rows]) => [id, rows.map(([item, start, end, amount]) => ({ item, start, end, amount: Number(amount) }))]));
}

function rememberLossWireWitnesses(raw: unknown, outcome: LossOutcome): void {
    if (typeof raw !== "object" || raw === null) return;
    const trials = (raw as Record<string, unknown>).trials;
    if (!Array.isArray(trials)) return;
    for (let i = 0; i < outcome.trials.length && i < trials.length; i++) {
        const raw_trial = trials[i];
        if (typeof raw_trial !== "object" || raw_trial === null) continue;
        const record = raw_trial as Record<string, unknown>;
        const parsed_trial = outcome.trials[i];
        rememberWireWitness(parsed_trial, record.return_witness);
        if (parsed_trial.priced_repeat !== undefined && typeof record.priced_repeat === "object" && record.priced_repeat !== null) {
            rememberWireWitness(parsed_trial.priced_repeat, (record.priced_repeat as Record<string, unknown>).return_witness);
        }
    }
}

/** Read the loss trials from the native answer, including each trial's per-copy results. */
export function lossOutcomeOf(answer: unknown): LossOutcome {
    const value = recordOf(recordOf(answer).fields).disturbance_trial;
    if (value === undefined) throw new Error("the core's answer has no disturbance_trial");
    const raw = decoded(value);
    const outcome = wire_loss_outcome.parse(raw);
    rememberLossWireWitnesses(raw, outcome);
    return outcome;
}

const wire_hand = z.object({
    tick: z.number(),
    item: wire_item.nullable(),
    items: z.number(),
});

const wire_drops = z.object({
    drops: z.array(z.object({
        id: z.string(),
        hands: z.array(wire_hand),
        pickups: z.array(wire_hand),
        hand_ends: z.array(z.number()),
        last_tick: z.number(),
        hand_sizes: z.array(z.tuple([wire_item, z.number()])),
    })),
});

/** The named inserters' hands and pickups in the reference run of one copy. */
export function aloneReadOf(answer: unknown, ids: readonly string[], taker_ids: readonly string[]): AloneRun {
    const { drops } = wire_drops.parse(answer);
    const named = drops.filter(entry => ids.includes(entry.id));
    const recorders = new Map(named.map(({ id, hands, pickups, hand_ends }) => [id, { hands, pickups, hand_ends }]));
    const sizes = new Map(named.filter(entry => taker_ids.includes(entry.id)).map(({ id, hand_sizes }) => [id, new ItemMap(hand_sizes)]));
    const last_tick = Math.max(0, ...named.map(entry => entry.last_tick));
    return { recorders, last_tick, handOf: (inserter_id, item) => {
        const hand = sizes.get(inserter_id)?.get(item);
        if (hand === undefined) {
            throw new Error(`missing simulator result: the hand of ${inserter_id} for ${FactorioDataService.itemErrorLabel(item)}`);
        }
        return hand;
    } };
}

/** What the copies made at an end of a ladder run (`copies_at_ends[i].made`, flat: `[tick, amount, ...]`), in the `copies` member's shape */
export function madeAtEndsOf(made: unknown): { copy: number; kind: "machine" | "output_inserter"; id: number; counts: { tick: number; amount: number }[] }[] {
    const rows = z.array(z.object({ copy: z.coerce.number(), kind: z.enum(["machine", "output_inserter"]), id: z.coerce.number(),
        counts: z.array(z.coerce.number()) })).parse(made);
    return rows.map(entry => {
        const flat = entry.counts;
        if (!Array.isArray(flat) || flat.length % 2 !== 0) throw new Error("the core's copies_at_ends: counts are no flat pairs");
        const counts: { tick: number; amount: number }[] = [];
        for (let index = 0; index < flat.length; index += 2) counts.push({ tick: Number(flat[index]), amount: Number(flat[index + 1]) });
        return { copy: Number(entry.copy), kind: entry.kind, id: Number(entry.id), counts };
    });
}

/**
 * The output belt of a run of the copies as its readers read it (shared-lane-verdict.ts `joinFullOf`, `joinWaitsOf`,
 * `outputSwingsOf`: `hands` and `held`), from the core's `copies.output_belt` (`{hands: [[copy, [{arrival,
 * last, stacks}, ...]], ...]}`, copies in the order each first had a hand done). `up_to`: only the hands done by that tick (the
 * belt as it stood at an end of a ladder run, which the core runs on past); a copy with none then is left out, as TypeScript's
 * Map has no copy before its first hand. `held` is `OutputBeltRun.held` on the hand's stacks (`freeSpanOf`).
 */
export function outputBeltOf(member: unknown, up_to?: number): OutputBeltRun {
    const hand = z.object({ arrival: z.coerce.number(), last: z.coerce.number(), stacks: z.coerce.number() });
    const rows = z.object({ hands: z.array(z.tuple([z.coerce.number(), z.array(hand)])) }).parse(member);
    const hands = new Map<number, OutputHand[]>();
    for (const [copy, list] of rows.hands) {
        const kept = list.filter(hand => up_to === undefined || hand.last <= up_to);
        if (kept.length > 0) hands.set(copy, kept);
    }
    const free_spans = new Map<number, number>();
    const held = (hand: OutputHand): boolean => {
        let free = free_spans.get(hand.stacks);
        if (free === undefined) {
            free = freeSpanOf(hand.stacks);
            free_spans.set(hand.stacks, free);
        }
        return hand.last - hand.arrival > free;
    };
    return { hands, held };
}

/** The join that held a hand: a side load (its sender and receiver lines), a splitter (its input and the output it gives onto), or a line's end */
export type OutputLinesJoin = { kind: "side_load"; sender: string; receiver: string } | { kind: "splitter"; input: string; output: string } | { kind: "end"; line: string };

/** The status of one drop, by the effective inserter id and the copy (from 1) */
export interface OutputLinesStatus {
    inserter: number;
    copy: number;
    /** `graph`: a drop of `output_lines` that installed; `hand`: a drop of `output_belt`; `fallback`: a drop off the lines, with its rule; `legacy`: a marked output drop with no section */
    status: "graph" | "hand" | "fallback" | "legacy";
    rule?: string;
    reason?: string;
    entity?: number | null;
}

/** A terminal `(belt, lane)` of the lines: the hands its drops' stacks reach it with */
export interface OutputLinesDelivery {
    belt?: number;
    lane?: number;
    /** The line with the end */
    line: string;
    /** The hands the plan puts down for it in the window (its drops' target transfers, routed by the lines), where the reader was given the rates */
    expected?: number;
    /**
     * The hands whose every stack made its merges in the window: a hand that met a queue by its crossing (the verdict's
     * count, `deliveredRunOf`), one that met no queue where it started in the window
     */
    crossed: number;
    /**
     * The hands started in the window, placed before its end and not crossed by then, that met no queue (no queue refusal, no
     * hold): on their way by free travel alone. The shortfall judgement does not count them short; they are not crossed.
     */
    free_travel: number;
}

/** A hand that waited in a queue: at a refused put that was not at free cadence, or with a placed stack held before a merge */
export interface OutputLinesWait {
    inserter: number;
    copy: number;
    /** The line the inserter drops on */
    line: string;
    belt?: number;
    lane?: number;
    /** The first queue refusal of a put, or the first tick a placed stack stood held, whichever came first: the queue delay's start */
    start: number;
    /** Its last stack down (where only a put was refused) or its last merge made; `open` where neither came before the window's end */
    recovery: number | "open";
    join: OutputLinesJoin | null;
}

/**
 * A merge-caused miss: the copy's inserter is behind its target by more than one hand beyond the run without the lines. The
 * join and tick are of that inserter's own first wait in the window; null where it has none there.
 */
export interface OutputLinesMiss {
    inserter: number;
    copy: number;
    belt?: number;
    lane?: number;
    join: OutputLinesJoin | null;
    tick: number | null;
}

/** The status and evidence of a run's output lines over a judged window `[from, to)` */
export interface OutputLinesEvidence {
    statuses: OutputLinesStatus[];
    window: [number, number];
    deliveries: OutputLinesDelivery[];
    waits: OutputLinesWait[];
    /** The merge-caused misses; null where the reading had no run without the lines to judge them by */
    misses: OutputLinesMiss[] | null;
}

/** The part of a config's `output_lines` the reader routes by */
export interface OutputLinesRouting {
    lines: readonly { id: string; feeds?: string; end?: string }[];
    side_loads: readonly { sender: string; receiver: string }[];
    splitters: readonly { inputs: { left: readonly string[]; right: readonly string[] }; outputs: { left: readonly string[]; right: readonly string[] }; output_priority: string }[];
    drops: readonly { inserter: number; copy: number; line: string }[];
    terminal_lanes?: readonly { line: string; belt: number; lane: number }[];
}

/**
 * The line with an end a stack dropped on `line` is planned to reach: on along `feeds`, onto the receiver of a side load, and
 * through a splitter onto the output of its output priority's side in the same lane (the left where it has none); null
 * where the way has no end or turns back on itself
 */
export function plannedTerminalOf(section: OutputLinesRouting, line: string): string | null {
    const seen = new Set<string>();
    let at = line;
    while (!seen.has(at)) {
        seen.add(at);
        const of = section.lines.find(it => it.id === at);
        if (of === undefined) return null;
        if (of.feeds !== undefined) {
            at = of.feeds;
            continue;
        }
        const load = section.side_loads.find(it => it.sender === at);
        if (load !== undefined) {
            at = load.receiver;
            continue;
        }
        const splitter = section.splitters.find(it => it.inputs.left.includes(at) || it.inputs.right.includes(at));
        if (splitter !== undefined) {
            const lane = splitter.inputs.left.includes(at) ? splitter.inputs.left.indexOf(at) : splitter.inputs.right.indexOf(at);
            at = splitter.outputs[splitter.output_priority === "right" ? "right" : "left"][lane];
            continue;
        }
        return of.end !== undefined ? at : null;
    }
    return null;
}

/**
 * The hands the plan puts down for each terminal line over `[from, to)`: for each drop with the status `graph`, its output
 * inserter's target rate over the window in hands (`rateOf`: the target items a second and the hand), routed to the terminal
 * line its way is planned to reach (`plannedTerminalOf`); a key with several drops shares its hands among them, and an inserter
 * with no target rate counts none. From the plan and the lines alone: no observed hand is read.
 */
export function expectedHandsOf(section: OutputLinesRouting, statuses: readonly OutputLinesStatus[], window: [number, number],
    rateOf: (inserter: number) => { items_per_second: number; hand: number } | undefined): Map<string, number> {
    const expected = new Map<string, number>();
    for (const status of statuses) {
        if (status.status !== "graph") continue;
        const rate = rateOf(status.inserter);
        if (rate === undefined) continue;
        const drops = section.drops.filter(it => it.inserter === status.inserter && it.copy === status.copy);
        const hands = rate.items_per_second * (window[1] - window[0]) / 60 / rate.hand;
        for (const drop of drops) {
            const terminal = plannedTerminalOf(section, drop.line);
            if (terminal === null) continue;
            expected.set(terminal, Math.round(((expected.get(terminal) ?? 0) + hands / drops.length) * 1e9) / 1e9);
        }
    }
    return expected;
}

/** One hand of the core's member as it stood before tick `to` (its events at or after `to` left out) */
interface HandAt {
    inserter: number;
    copy: number;
    line: string;
    arrival: number;
    /** Each stack put by then: its merge and the terminal it reached, where by then */
    stacks: { put: number; merged: number | null; terminal: { line: string; belt?: number; lane?: number } | null }[];
    last: number | null;
    /** The queue delay's start: the first queue refusal or hold */
    queued: number | null;
    held: number | null;
    join: OutputLinesJoin | null;
    crossed: number | null;
}

/** A hand of the core's member cut back to tick `to`: every event carries its tick, so the cut is exact */
const wire_join = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("side_load"), sender: z.string(), receiver: z.string() }),
    z.object({ kind: z.literal("splitter"), input: z.string(), output: z.string() }),
    z.object({ kind: z.literal("end"), line: z.string() }),
]);
const wire_line_hand = z.object({
    inserter: z.coerce.number(), copy: z.coerce.number(), line: z.string(), arrival: z.coerce.number(),
    stacks: z.array(z.object({ put: z.coerce.number(), merged: wire_number.nullish(),
        terminal: z.object({ line: z.string(), belt: wire_number.optional(), lane: wire_number.optional() }).nullish() })).default([]),
    last: wire_number.nullish(), queued: wire_number.nullish(), held: wire_number.nullish(), crossed: wire_number.nullish(),
    join: wire_join.nullish(),
});
const wire_line_status = z.object({
    inserter: wire_number, copy: wire_number, status: z.enum(["graph", "hand", "fallback", "legacy"]),
    rule: z.string().optional(), reason: z.string().optional(), entity: wire_number.nullish(),
});
function handAt(hand: z.infer<typeof wire_line_hand>, to: number): HandAt {
    const by = (tick: unknown): number | null => typeof tick === "number" && tick < to ? tick : null;
    const stacks = hand.stacks.filter(it => it.put < to).map(it => {
        const merged = by(it.merged);
        return { put: it.put, merged, terminal: merged === null ? null : (it.terminal ?? null) };
    });
    const [queued, held] = [by(hand.queued), by(hand.held)];
    return { inserter: hand.inserter, copy: hand.copy, line: hand.line, arrival: hand.arrival, stacks, last: by(hand.last),
        queued, held, join: queued === null && held === null ? null : hand.join ?? null, crossed: by(hand.crossed) };
}

/**
 * The hands of the core's member that met a queue before tick `to` (a queue refusal of a put, or a placed stack held before
 * a merge), as they stood then: each with the puts of its stacks and the tick it crossed (null where not before `to`). The
 * graph judge counts a hand of these as delivered at its crossing, not at its puts; a hand that met no queue is in free
 * travel after its placement and counts at its puts.
 */
export function queuedHandsOf(member: unknown, to: number): { inserter: number; copy: number; puts: number[]; crossed: number | null }[] {
    const { hands } = recordOf(member);
    if (!Array.isArray(hands)) return [];
    return z.array(wire_line_hand).parse(hands).filter(it => it.arrival < to).map(it => handAt(it, to)).filter(hand => hand.queued !== null || hand.held !== null)
        .map(hand => ({ inserter: hand.inserter, copy: hand.copy, puts: hand.stacks.map(it => it.put), crossed: hand.crossed }));
}

/** What the reader is given beside the member: the lines to route the planned hands by and the target rates; the keys judged missed */
export interface OutputLinesReading {
    /** The config's `output_lines`, for the planned routing and the terminal lanes */
    section?: OutputLinesRouting;
    /** The target rate of each output inserter: with `section`, each delivery's `expected` */
    rateOf?: (inserter: number) => { items_per_second: number; hand: number } | undefined;
    /** The keys behind their target by more than one hand beyond the run without the lines, where that run judged them; else misses are null */
    missed?: readonly { inserter: number; copy: number }[];
    /** On a failed one-copy run, infer misses only from unfinished hands that met a queue. */
    infer_misses_from_waits?: boolean;
}

/**
 * The core's `output_lines` member read over the window `[from, to)`: every hand cut back to `to` from the ticks of its
 * events, so a reading at an earlier end of a ladder run is the reading of a run stopped there.
 * - `waits`: queue delay only. A refusal at free cadence (the hand's own stacks moving off freely) is none.
 * - `deliveries`: by terminal line, at the terminal their stacks reached, the hands crossed in the window: a hand that met a
 *   queue at its crossing (one started before `from` included), as the verdict counts it; one that met no queue where it
 *   started in the window. The hands in free travel at `to` at their planned terminal, apart (`free_travel`).
 * - `misses`: each key of `reading.missed` with the join and tick of its own first wait in the window.
 */
export function outputLinesEvidenceOf(value: unknown, window: [number, number], reading: OutputLinesReading = {}): OutputLinesEvidence {
    const member = z.object({ statuses: z.array(wire_line_status), hands: z.array(wire_line_hand),
        window: z.tuple([wire_number, wire_number]).optional() }).parse(value);
    const [from, to] = window;
    // the core gives every event before its own window's end: a reading past it would miss what came after
    if (member.window !== undefined && member.window[1] < to) {
        throw new Error(`the core's output_lines go up to tick ${member.window[1]}, and the reading asks up to ${to}`);
    }
    const { section, rateOf, missed } = reading;
    const statuses = member.statuses;
    const lanes = new Map((section?.terminal_lanes ?? []).map(it => [it.line, { belt: it.belt, lane: it.lane }]));
    const deliveries = new Map<string, OutputLinesDelivery>();
    const deliveryOf = (terminal: { line: string; belt?: number; lane?: number }): OutputLinesDelivery => {
        let delivery = deliveries.get(terminal.line);
        if (delivery === undefined) {
            const where = terminal.belt !== undefined ? { belt: terminal.belt, lane: terminal.lane! } : lanes.get(terminal.line) ?? {};
            delivery = { ...where, line: terminal.line, crossed: 0, free_travel: 0 };
            deliveries.set(terminal.line, delivery);
        }
        return delivery;
    };
    if (section !== undefined && rateOf !== undefined) {
        for (const [line, hands] of expectedHandsOf(section, statuses, window, rateOf)) deliveryOf({ line }).expected = hands;
    }
    const waits: OutputLinesWait[] = [];
    const terminals_by_drop = new Map<string, { belt?: number; lane?: number }>();
    const hand_counts = new Map<string, { delivered: number; held: number }>();
    for (const raw of member.hands) {
        if (!(raw.arrival < to)) continue;
        const hand = handAt(raw, to);
        const reached = [...hand.stacks].filter(it => it.terminal !== null).sort((a, b) => a.merged! - b.merged!).pop()?.terminal ?? null;
        const planned = section === undefined ? null : plannedTerminalOf(section, hand.line);
        const terminal: { line: string; belt?: number; lane?: number } | null = reached ?? (planned === null ? null : { line: planned });
        const where: { belt?: number; lane?: number } = terminal === null ? {} : terminal.belt !== undefined ? { belt: terminal.belt, lane: terminal.lane! } : lanes.get(terminal.line) ?? {};
        const starts = [hand.queued, hand.held].filter((tick): tick is number => tick !== null);
        const key = `${hand.inserter}/${hand.copy}`;
        if (where.belt !== undefined && (reached !== null || !terminals_by_drop.has(key))) terminals_by_drop.set(key, where);
        if (reading.infer_misses_from_waits) {
            const count = hand_counts.get(key) ?? { delivered: 0, held: 0 };
            if (starts.length > 0) {
                if (hand.crossed !== null && hand.crossed >= from) count.delivered++;
                if (hand.crossed === null && hand.arrival >= from) count.held++;
            } else if (hand.arrival >= from && hand.last !== null) count.delivered++;
            hand_counts.set(key, count);
        }
        if (starts.length > 0) {
            // a hand held at a merge recovers at its last merge; one only refused a put, at its last stack down
            const recovery = hand.held !== null ? hand.crossed : hand.last;
            if (recovery === null || recovery >= from) {
                waits.push({ inserter: hand.inserter, copy: hand.copy, line: hand.line, ...where, start: Math.min(...starts), recovery: recovery ?? "open", join: hand.join });
            }
        }
        if (terminal === null) continue;
        // a hand that met a queue counts at its crossing, as the verdict counts it (`deliveredRunOf`): one started before the
        // window and crossed in it counts; one that met no queue counts by its start, as the verdict counts it at its puts
        if (starts.length > 0) {
            if (hand.crossed !== null && hand.crossed >= from) deliveryOf(terminal).crossed++;
            continue;
        }
        if (hand.arrival < from) continue;
        if (hand.crossed !== null) deliveryOf(terminal).crossed++;
        // placed by the end and met no queue: in free travel, not crossed and not short
        else if (hand.last !== null) deliveryOf(terminal).free_travel++;
    }
    waits.sort((a, b) => a.start - b.start);
    const inferred = reading.infer_misses_from_waits ? statuses.filter(row => {
        if (row.status !== "graph") return false;
        const count = hand_counts.get(`${row.inserter}/${row.copy}`);
        const rate = rateOf?.(row.inserter);
        if (count === undefined || rate === undefined) return false;
        const expected = rate.items_per_second * (to - from) / 60 / rate.hand;
        return Math.min(expected - count.delivered, count.held) > 1 + 1e-9;
    }) : undefined;
    const misses = (missed ?? inferred)?.map(key => {
        const own = waits.find(it => it.inserter === key.inserter && it.copy === key.copy);
        const drop = section?.drops.find(it => it.inserter === key.inserter && it.copy === key.copy);
        const planned = section === undefined || drop === undefined ? null : plannedTerminalOf(section, drop.line);
        const where = own?.belt !== undefined ? { belt: own.belt, lane: own.lane }
            : terminals_by_drop.get(`${key.inserter}/${key.copy}`) ?? (planned === null ? {} : lanes.get(planned) ?? {});
        return { inserter: key.inserter, copy: key.copy, ...where, join: own?.join ?? null, tick: own?.start ?? null };
    }).sort((a, b) => (a.tick ?? Infinity) - (b.tick ?? Infinity) || a.copy - b.copy || a.inserter - b.inserter) ?? null;
    return { statuses, window, deliveries: [...deliveries.values()], waits, misses };
}

/**
 * The output lines of a one-copy run read by `builtRunOf`, where the answer gave them: a property of the run that no
 * enumeration sees (the run's copies, `withOwnStabilityCheck`, keep it with its other descriptors)
 */
const BUILT_LINES = Symbol("output_lines");

export function withOutputLinesOfRun<T extends object>(run: T, lines: OutputLinesEvidence | undefined): T {
    if (lines !== undefined) Object.defineProperty(run, BUILT_LINES, { value: lines });
    return run;
}

/**
 * The output lines of a run of one copy (`builtRunOf`): the core's member read over its own window, with the config's lines
 * routing the hands; undefined where the answer gave none.
 */
export function outputLinesOfRun(run: BuildRun | TrialRun | ClockOnlyRun): OutputLinesEvidence | undefined {
    return (run as unknown as { [BUILT_LINES]?: OutputLinesEvidence })[BUILT_LINES];
}

/**
 * What `copyLaneTakes` reads of a run of the copies over (`recorded.read`, shared-lane-verdict.ts), from the core's `copies`
 * member: its lists as they are; a stop record's `pickups` and the `taker_hands`, given as
 * `[key, value]` pairs, as the Maps TypeScript keeps them in; the `output_belt` where the run has one (`outputBeltOf`, every
 * hand: the run's end). No `conditions` and no `timetable` (the maker log's: such a run is not asked).
 */
const wire_copies = z.object({
    takes: z.array(z.object({
        belt_id: z.number(), lane: z.union([z.literal(1), z.literal(2)]), item: wire_item, copy: z.number(), inserter_id: z.string(), hands: z.array(wire_hand),
    })),
    made: z.array(z.object({
        copy: z.number(), kind: z.enum(["machine", "output_inserter"]), id: z.number(),
        counts: z.array(z.object({ tick: z.number(), amount: z.number() })),
    })),
    last_tick: z.number(),
    stops: z.array(z.object({
        copy: z.number(), inserter_id: z.string(),
        stopped: z.array(z.object({ tick: z.number(), item: wire_item, stop: z.enum(["lane_empty", "machine_full", "other"]) })),
        pickups: z.array(z.tuple([wire_item, z.array(z.number())])),
    })),
    taker_hands: z.array(z.tuple([z.string(), z.array(wire_hand)])),
    output_belt: z.unknown().optional(),
});

export function copiesTakesOf(value: unknown): CopyLaneTakes {
    if (value !== null && typeof value === "object" && "refused" in value) {
        throw new Error(`the core's copies refused: ${String(value.refused)}`);
    }
    const copies = wire_copies.parse(value);
    return {
        takes: copies.takes,
        made: copies.made,
        last_tick: copies.last_tick,
        ...(copies.output_belt !== undefined && { output_belt: outputBeltOf(copies.output_belt) }),
        stops: copies.stops.map(({ pickups, ...stop }) => ({ ...stop, pickups: new ItemMap(pickups) })),
        taker_hands: new Map(copies.taker_hands),
    };
}

/**
 * The run's window cycle as `runWindowCyclesOf` makes it (unclocked-run.ts): its ticks, and under the option `exact_window_cycle`
 * its `exact_ticks` the option's ratio (the composed case, a pair with neither option nor `window_cycle_ticks`, never reaches the
 * core: `exactFallbackOf`)
 */
function durationOf(window_cycle_ticks: number, options: RunOptions): Duration {
    const duration = Duration.ofTicks(window_cycle_ticks);
    if (options.exact_window_cycle) duration.exact_ticks = ratioOf(fractionOf(options.exact_window_cycle));
    return duration;
}

/** A pair `[numerator, denominator]` of the answer as a Fraction */
const pairOf = ([n, d]: [number, number]): Fraction => new Fraction(n, d);

function stabilityOf(registry: EntityRegistry, value: z.infer<typeof wire_stability>): BuildRun["stability_check"] {
    const { full_output_chests, ...stability } = value;
    if (full_output_chests === undefined) return stability;
    return {
        ...stability,
        full_output_chests: full_output_chests.map(row => {
            const chest = registry.get(row.chest);
            if (!chest || !Entity.isChest(chest)) throw new Error(`Unknown output chest ${row.chest}`);
            return { chest_id: chest.entity_id.number, chest_type: chest.chest_type, name: chestName(chest.chest_type, chest.entity_id.number),
                item: row.item, item_label: textWords().item(row.item), held: row.held, capacity: chest.getCapacity(row.item),
                inserter_ids: row.inserters.map(id => freshIdOf(registry, id).number) };
        }),
    };
}

function parseRunFields(value: unknown) {
    const raw = decoded(value);
    const fields = wire_run_fields.parse(raw);
    if (typeof raw === "object" && raw !== null) {
        const record = raw as Record<string, unknown>;
        if (fields.repeat_proof?.status === "proved") {
            rememberWireWitness(fields.repeat_proof, record.return_witness);
        } else if (fields.state_repeat?.certification !== undefined) {
            rememberWireWitness(fields.state_repeat, record.return_witness);
        }
        if (fields.disturbance_trial !== undefined) {
            rememberLossWireWitnesses(record.disturbance_trial, fields.disturbance_trial);
        }
    }
    return fields;
}

/** Rebuild the plan with registry-owned entity IDs and retain the native start and duration of this run. */
export function builtRunOf(config: Config, options: RunOptions, value: unknown, derive: RunDerivations, historyAnswer: () => unknown): BuildRun {
    const answer = recordOf(value);
    const drops = answer.final_hand_drops;
    if (options.final_hand_drops && (typeof drops !== "number" || !Number.isSafeInteger(drops) || drops < 0)) {
        throw new Error(`The simulator returned no valid drop count for ${options.final_hand_drops}.`);
    }
    const planning = options.cold_start !== true;
    if (planning && options.exact_window_cycle !== undefined) throw new Error("a planning run with a window cycle of its own");
    const registry = planning ? createEntityRegistryFromConfig(config) : registryOf(config);
    const entityOf = (id: string): Entity => {
        const entity = registry.get(id);
        if (entity === undefined) throw new Error(`planning: ${id} is not in the config's registry`);
        return entity;
    };
    const idOf = (id: string): EntityId => entityOf(id).entity_id;
    const fields = parseRunFields(answer.fields);
    const plan_member = wire_cycle_plan.parse(decoded(answer.output_cycle_plan));
    const marks = wire_plan_marks.parse(decoded(answer.plan_marks));
    const transfer_plan = wire_transfer_plan.parse(decoded(answer.transfer_plan));

    // the target: one object for the run and its plan (I8)
    const target_production_rate = TargetProductionRate.fromConfig(config.setpoint);
    // the transfer map in the plan's order: `serializable_transfer_plan`'s entities with `plan_marks.transfer_counts`
    const counts = new Map<string, { total: [number, number]; needed?: [number, number] }>(
        marks.transfer_counts.map(([id, total, needed]) => [id, { total, needed }]));
    const entries: [EntityId, EntityTransferCount][] = transfer_plan.serializable_transfer_plan.entities.map(e => {
        const c = counts.get(e.entity_id);
        if (c === undefined) throw new Error(`planning: plan_marks has no counts of ${e.entity_id}`);
        const entity = entityOf(e.entity_id);
        if (!Entity.isInserter(entity) && !Entity.isDrill(entity)) throw new Error(`planning: ${e.entity_id} cannot transfer items`);
        const value: EntityTransferCount = {
            entity,
            item_transfers: e.item_transfers.map(t => ({ item_name: t.item_name, transfer_count: new Fraction(t.numerator, t.denominator) })),
            total_transfer_count: pairOf(c.total),
            ...(c.needed !== undefined && { needed_transfer_count: pairOf(c.needed) }),
            stack_size: e.stack_size,
        };
        return [idOf(e.entity_id), value];
    });
    if (entries.length !== marks.transfer_counts.length) throw new Error("planning: plan_marks and the transfer plan hold other entities");
    const entity_transfer_map = new EntityTransferCountMap(entries);
    // the swing distribution in the transfer map's order (the member sends it sorted by id), each entity's id the map's key (I5)
    let swing_distribution: SwingDistributionMap | undefined;
    if (plan_member.swing_distribution !== undefined) {
        const by_id = new Map(plan_member.swing_distribution);
        swing_distribution = new Map();
        for (const [key, value] of entries) {
            const swings = by_id.get(key.id);
            if (swings === undefined) throw new Error(`planning: swing_distribution has no ${key.id}`);
            swing_distribution.set(key.id, { entity_id: key, swings_per_subcycle: swings,
                total_swings: Math.round(value.total_transfer_count.multiply(plan_member.cycle_multiplier).toDecimal()),
                cycle_multiplier: plan_member.cycle_multiplier });
        }
        if (swing_distribution.size !== by_id.size) throw new Error("planning: swing_distribution holds an entity the plan does not");
    }
    const total_duration_ticks = pairOf(plan_member.total_duration_ticks);
    const exact = target_production_rate.exact_setpoint;
    const output_cycle_plan: OutputCyclePlan = {
        total_duration: Duration.ofTicks(total_duration_ticks.toDecimal(), exact && ratioOf(total_duration_ticks)),
        total_duration_ticks,
        ...(plan_member.fluid_per_cycle !== undefined && { fluid_per_cycle: pairOf(plan_member.fluid_per_cycle) }),
        entity_transfer_map,
        production_rate: target_production_rate,
        fractional_swings_enabled: plan_member.fractional_swings_enabled,
        ...(swing_distribution !== undefined && { swing_distribution, cycle_multiplier: plan_member.cycle_multiplier }),
        terminal_swing_count_overridden: plan_member.terminal_swing_count_overridden,
        ...(marks.output_swing_pruning !== undefined && { output_swing_pruning: marks.output_swing_pruning }),
    };
    if (marks.fractional_start !== undefined) derive.setFractionalStart(output_cycle_plan, pairOf(marks.fractional_start));
    if (marks.planned_terminal_swing_count !== undefined) setPlannedTerminalSwingCount(output_cycle_plan, marks.planned_terminal_swing_count);
    if (marks.planned_with_fractional_swings === true) markPlannedWithFractionalSwings(output_cycle_plan);
    if (marks.has_output_shares === true) markMachineOutputShares(output_cycle_plan, options.equal_output_shares === true);

    // the plan's window cycle as `runWindowCyclesOf` makes it for a run with no window cycle of its own; the run's is the one
    // stated where it states one (`window_cycle_ticks`, else the timeline's: unclocked-run.ts, `window_cycle_ticks ?? timeline's`)
    const recipe_lcm: number = transfer_plan.recipe_lcm;
    const period = exact ? composedPeriod(total_duration_ticks, recipe_lcm, exact) : undefined;
    const planned = Duration.ofTicks(period?.toDecimal() ?? OutputCyclePlan.ticksOfCycles(output_cycle_plan, recipe_lcm));
    if (period) planned.exact_ticks = ratioOf(period);
    if (planned.ticks !== plan_member.window_cycle_ticks) throw new Error(`planning: window cycle ${planned.ticks} against the core's ${plan_member.window_cycle_ticks}`);
    const stated = options.window_cycle_ticks ?? options.timeline_recording?.window_cycle_ticks;
    const duration = stated === undefined ? (planning ? planned : durationOf(wire_number.parse(recordOf(decoded(answer.shadow)).window_cycle_ticks), options)) : durationOf(stated, options);

    // the outputs by id, the fresh registry's entities (static facts only: unclocked-run.ts `RunOutputCycle`)
    const inserterOf = (id: string): Inserter => {
        const entity = entityOf(id);
        if (!Entity.isInserter(entity)) throw new Error(`planning: ${id} is no inserter`);
        return entity;
    };
    const machineOf = (id: string): Machine => {
        const entity = entityOf(id);
        if (!Entity.isMachine(entity)) throw new Error(`planning: ${id} is no machine`);
        return entity;
    };
    const all_output_inserters: Inserter[] = plan_member.all_output_inserters.map(inserterOf);
    const output_inserters: Inserter[] = plan_member.output_inserters.map(inserterOf);
    const output_machine_state_machines: Machine[] = plan_member.output_machines.map(machineOf);

    let history: InventoryTransferHistory | undefined;
    let transitions: CompactStateTransitionHistory | undefined;
    const clocks = fields.inserter_clocks ?? {};
    const inserter_clocks = new Map<string, InserterClock>(Object.entries(clocks).map(([id, c]) => [id, {
        inserter_id: idOf(id), kind: c.kind, modulus: c.modulus, own_clock: c.own_clock, window: OpenRange.from(c.window.start, c.window.end),
    }]));
    // the late output hands in the order the controls were made, the context's inserters' (`orderInsertersDownstreamFirst` of the
    // registry's; the member sends them sorted as text)
    const inserter_order = new Map(orderInsertersDownstreamFirst(registry.getAll().filter(Entity.isInserter), inserter => inserter)
        .map((it, at) => [it.entity_id.id, at]));
    const late_ids = transfer_plan.late_output_hands;
    for (const id of late_ids) if (!inserter_order.has(id)) throw new Error(`planning: late_output_hands: ${id} is no inserter of the context`);
    // the crafting shares in the registry's machine order, as `plannedCraftingShares` makes them (the member sends them sorted as text)
    const registry_order = new Map(registry.getAll().map((e, at) => [e.entity_id.id, at]));
    const shares = transfer_plan.crafting_shares;
    for (const [id] of shares) if (!registry_order.has(id)) throw new Error(`planning: crafting_shares: ${id} is not in the registry`);
    const late = transfer_plan.late_output_hands_check;
    const run: BuildRun = {
        ...(options.record_timetable && { timetable: timetableRecordsOf(answer.timetable) }),
        clock_tick_at_start: fields.clock_tick_at_start,
        every_clock_runs_through: fields.every_clock_runs_through,
        ...(answer.first_cycle_stability !== undefined && { first_cycle_stability: stabilityOf(registry, wire_stability.parse(decoded(answer.first_cycle_stability))) }),
        ...(options.final_hand_drops && typeof drops === "number" && { final_hand_drops: drops }),
        entity_registry: registry,
        target_production_rate,
        output_machine_state_machines,
        output_inserters,
        all_output_inserters,
        output_inserter_ids: new Set(plan_member.all_output_inserters),
        output_cycle_plan,
        swing_counts: entity_transfer_map,
        recipe_lcm,
        computed_lcm: transfer_plan.computed_lcm,
        serializable_transfer_plan: transfer_plan.serializable_transfer_plan,
        crafting_shares: new Map([...shares].sort((a, b) => registry_order.get(a[0])! - registry_order.get(b[0])!)),
        always_enabled_by_config: derive.alwaysEnabledByConfig(config),
        inserter_clocks,
        duration,
        recorded_duration: Duration.ofTicks(fields["recorded_duration.ticks"]),
        ticks_simulated: fields.ticks_simulated,
        state_repeat: fields.state_repeat,
        ...(fields.repeat_proof !== undefined && { repeat_proof: fields.repeat_proof }),
        get final_history() { return history ??= finalHistoryOf(registry, recordOf(historyAnswer()).final_history); },
        get state_transition_history() { return transitions ??= transitionsOf(registry, recordOf(historyAnswer()).transitions); },
        fuel_levels: options.fuel_levels === true ? wire_fuel.parse(decoded(answer.fuel_levels)) : undefined,
        // `simulateClockOnly`'s run from a named start records its stock, as `builtRunOf` takes it
        machine_stock: options.machine_stock === true ? verifiedStockOf(answer.stock) : undefined,
        ...(fields.output_dropped_at_first_tick !== undefined && { output_dropped_at_first_tick: fields.output_dropped_at_first_tick }),
        ...(options.raw_transfers === true && { raw_transfers: rawTransfersOf(answer.transfers) }),
        timeline_recording: options.timeline_recording === undefined ? undefined
            : timelineOf(registry, options.timeline_recording, target_production_rate.copies, decoded(answer.timeline_recording)),
        stability_check: stabilityOf(registry, fields.stability_check),
        total_expected_output: fields.total_expected_output,
        used_terminal_swing_count: fields.used_terminal_swing_count,
        disturbance_trial: fields.disturbance_trial,
        pickups_from_the_take: fields.pickups_from_the_take,
        late_output_hands: new Set([...late_ids].sort((a, b) => inserter_order.get(a)! - inserter_order.get(b)!)),
        ...(late !== undefined && { late_output_hands_check: late }),
    };
    const built = run;
    if (answer.output_lines !== undefined && answer.output_lines !== null) {
        const member = recordOf(answer.output_lines);
        const window = z.tuple([wire_number, wire_number]).parse(member.window);
        const section = (config as { output_lines?: OutputLinesRouting }).output_lines;
        const rateOf = plannedRatesOf(config, entries, total_duration_ticks, new Set(plan_member.all_output_inserters));
        const clocked = options.cold_start === true || config.inserters.some(row => row.overrides?.enable_control?.mode === "CLOCKED");
        withOutputLinesOfRun(built, outputLinesEvidenceOf(member, window,
            section !== undefined && Array.isArray(section.lines) ? { section, rateOf, infer_misses_from_waits: clocked && !built.stability_check.holds } : {}));
    }
    return built;
}

/**
 * The target rate of each output inserter of a run of one copy, by its number, from the plan's transfers: the setpoint item's
 * transfers of the output cycle in hands of the inserter's hand, over the cycle's ticks (the rate judge's `targetRatesOf`
 * from the plan the run was given)
 */
function plannedRatesOf(config: Config, entries: readonly [EntityId, EntityTransferCount][], total_duration_ticks: Fraction, output_ids: ReadonlySet<string>):
    (inserter: number) => { items_per_second: number; hand: number } | undefined {
    const traits = traitsOf(config);
    const seconds = total_duration_ticks.divide(60);
    const item = config.setpoint.item;
    const rates = new Map<number, { items_per_second: number; hand: number }>();
    for (const [key, transfer] of entries) {
        if (!output_ids.has(key.id)) continue;
        const of_target = transfer.item_transfers.find(it => sameItem(it.item_name, item));
        if (of_target === undefined) continue;
        const hand = handOfItem(traits, key.id, item);
        rates.set(key.number, { items_per_second: of_target.transfer_count.multiply(hand).divide(seconds).toDecimal(), hand });
    }
    return inserter => rates.get(inserter);
}

/** The core's loops of a run, through the ledger's own bookkeeping (`beginTickLoop`), one loop each as TypeScript's steps begin them */
const LOOP_ORDER = [
    ["prepare_step", "prepare"], ["prepare_step", "backpressure_prepare"], ["prepare_step", "fill"],
    ["warmup_step", "warm_up"], ["simulate_step", "span"], ["simulate_step", "extra_span"], ["loss_trials", "loss"],
] as const satisfies readonly [TickLoop, string][];

type WireLoopLedger = Partial<Record<typeof LOOP_ORDER[number][1], { stepped: number; left_out: number; continuation_credited?: number } | null>>
    & { cut_reasons?: CutReasons };

export function feedTheLoops(loops: Record<string, number | null | undefined>, ledger?: WireLoopLedger, credited_loss = 0): void {
    for (const [loop, name] of LOOP_ORDER) {
        const work = ledger?.[name];
        const ticks = ledger === undefined ? loops[name] : work?.stepped;
        if (ticks === null || ticks === undefined) continue;
        beginTickLoop(loop, () => ticks, work?.left_out, name === "loss" ? credited_loss : 0)?.close();
    }
    countCutReasons(ledger?.cut_reasons);
}

/** The core's warm-up shadow, through the ledger's own `beginShadow`, where a ledger is open (as `shadowOfOutputs` begins it) */
export function feedTheShadow(shadow: unknown): void {
    if (!tickLedgerReadsShadows() || shadow === undefined) return;
    const s = decoded(shadow) as { window_cycle_ticks: number; asked: number; warm_up: number[][]; judged: number[] | null; row: { outcome: string } };
    const queue: number[][] = [...s.warm_up];
    const outputs = s.row.outcome === "no_output" ? 0 : Math.max(1, s.warm_up[0]?.length ?? 1);
    const watch = beginShadow(s.window_cycle_ticks, s.asked, outputs, () => queue.shift()!);
    if (watch === undefined) return;
    if (watch.warm_up !== undefined) {
        for (let cycle = 1; cycle < s.warm_up.length; cycle++) watch.warm_up.cycleEnded();
        const judged = s.judged;
        queue.push(new Array<number>(judged?.length ?? outputs).fill(0));
        if (judged !== null) queue.push(judged);
        const recorder = watch.judged(() => judged === null ? 0 : s.window_cycle_ticks);
        if (judged !== null) recorder?.record();
    }
    watch.finish();
}

/** The core's fill reports, to whoever watches the fills (`reportFill`) */
export function feedTheFills(fills: unknown[] | undefined): void {
    for (const fill of fills ?? []) reportFill(decoded(fill) as FillReport);
}
