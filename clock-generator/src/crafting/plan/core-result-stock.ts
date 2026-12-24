import { z } from 'zod';
import { isItemRef, itemLabel, itemRefOf, itemRefOrNullOf, type ItemRef } from '../../data/item-ref';
import type { Config } from '../../config';
import { FactorioDataService } from '../../data/factorio-data-service';
import type { RawTransferRecord } from './unclocked-run-build';
import type { BuildRun, RunOptions } from './unclocked-run-types';
import { decodeCorpusValue } from './run-corpus';
import { rememberFailureState, rememberWireWitness } from '../assessment';
import { wire_item, wire_loss_outcome } from './core-run-wire';
import { OpenRange } from '../../data-types';
import { EntityId, EntityType, type EntityRegistry } from '../../entities';
import { createEntityRegistryFromConfig } from '../sequence/config-registry';
import Fraction from '../../data-types/fraction';
import { FractionalSwingsRefusedError } from '../sequence/cycle/swing-distribution';
import { fraction } from '../../data-types/fraction';
import { reasonOf } from '../maker-log';
import type { OutputCyclePlan } from '../sequence/cycle/output-cycle';
import { describedEntity } from '../sequence/state-transition-history';
import type { CompactEntityStateTransitions, CompactStateTransitionHistory } from '../sequence/compact-history';
import { InventoryTransferHistory } from '../sequence/inventory-transfer-history';
import type { InventoryTransfer } from '../sequence/inventory-transfer';
import type { LossOutcome } from '../disturbance-trial';
import { reasonId } from '../../state/reason-table';
import type { InserterHandSeries, ItemStockSeries, MachineStockSeries, StockRecording } from '../machine-stock';
import { ClockWindowCycleLimitError } from './clock-window-cycle-limit';
import { outputShareRefusal } from '../sequence/cycle/output-shares';
import { FluidModelError } from '../../config/fluid-topology';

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
export function membersAsked(options: RunOptions, unread = false, periodic_stock = false, held = true): Record<string, boolean> {
    // a planning run's callers read its final history (`unclockedRun`'s tail) and its plan: asked whole, with the plan's members
    const planning = options.cold_start !== true;
    return { ...((!unread || planning) && { final_history: true, ...(options.without_transitions !== true && { transitions: true }) }), shadow: true, transfer_plan: true,
        output_cycle_plan: true, plan_marks: true,
        ...(options.machine_stock === true && { stock: true, ...(periodic_stock ? { stock_periods: true, ...(held ? { stock_held: true } : { stock_texts: true }) } : { stock_runs: true }) }),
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

export function registryOf(config: Config): EntityRegistry {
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
export function freshIdOf(registry: EntityRegistry, id: string): EntityId {
    const entity = registry.get(id);
    if (entity !== undefined) return entity.entity_id;
    const at = id.lastIndexOf(":");
    return EntityId.forEntity(Number(id.slice(at + 1)), id.slice(0, at) as EntityType);
}


/**
 * A value of the answer in the codec, its markers read (-0, NaN, the infinities, undefined). A part without a marker is the
 * answer's own object, which every other reader gets too: only read it, never write to it (`decodeCorpusValue`)
 */
export const decoded = (value: unknown): unknown => decodeCorpusValue(value);


/** One value of a compact stock series, its codec marker read (`{"~": "-0"}` and the like to its number, as `decoded` reads
 * it); a series holds numbers, strings and booleans only, so an object that is no number's marker is refused */
function stockValueOf(value: unknown): unknown {
    if (value === null || typeof value !== "object" || isItemRef(value)) return value;
    const made = decodeCorpusValue(value);
    if (made !== null && typeof made === "object") throw new Error(`the core's stock: a series value ${JSON.stringify(value)}`);
    return made;
}


/** A run list `[v0, n0, v1, n1, ...]` made the series it stands for: each value decoded once, then put in its n places */
function seriesOfRuns(runs: unknown, at: string, through?: number): unknown[] {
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
    return through === undefined ? out : out.slice(0, through);
}


/** The members of an object of the answer, itself and not a copy: read only. No object has none */
export function recordOf(value: unknown): Readonly<Record<string, unknown>> {
    return value === null || typeof value !== "object" || Array.isArray(value) ? {} : value as Record<string, unknown>;
}


/** An object of the stock, itself and not a copy: a copy would make every series that is made at its first read (`madeWhenRead`) */
function stockRecordOf(value: unknown, at: string): Readonly<Record<string, unknown>> {
    if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error(`the core's stock: ${at} is not an object`);
    return value as Record<string, unknown>;
}


/** A series of the core's own stock, its values made from a few decoded ones: the first tells what all are */
function stockSeries<T>(value: unknown, at: string, valid: (entry: unknown) => entry is T): T[] {
    if (!Array.isArray(value) || (value.length > 0 && !valid(value[0]))) throw new Error(`the core's stock: ${at} is not a valid series`);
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
        madeWhenRead(row, "series", expandedWhileRead(() => numberSeries(read(), `${where}.series`)));
        return row;
    });
}


/** An entity of the compact stock (a machine or an inserter), its members in their order: each array a run list, each object's
 * arrays (an item's series in `inputs`, `outputs`) run lists, any other member a value */
function stockEntityOf(entity: unknown, at: string, through?: number): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [key, member] of Object.entries(stockRecordOf(entity, at))) {
        if (key === "inputs" || key === "outputs") {
            out[key] = inventorySeriesOf(member, `${at}.${key}`, (series, where) => () => seriesOfRuns(series, where, through));
        } else if (Array.isArray(member)) {
            const values = seriesOfRuns(member, `${at}.${key}`, through);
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
function seriesOfPeriods(series: unknown, at: string, names: readonly unknown[] | null, through?: number): () => unknown[] {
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
        // a copy: an array shortened in place can keep the room of its full length
        return through === undefined ? out : out.slice(0, through);
    };
}


/** The values of the expanded series kept at once: a series has one for each tick of its run, its compact form a few in all */
const KEPT_SERIES_VALUES = 3_000_000;
const kept_series: { drop: () => void; values: number }[] = [];
let kept_values = 0;

/** The value `make` gives, kept until series expanded after it need the room */
function expandedWhileRead(make: () => unknown): () => unknown {
    let kept: unknown;
    return () => {
        if (kept !== undefined) return kept;
        const value = make();
        if (!Array.isArray(value)) return value;
        kept = value;
        kept_series.push({ drop: () => { kept = undefined; }, values: value.length });
        kept_values += value.length;
        while (kept_values > KEPT_SERIES_VALUES && kept_series.length > 1) {
            const oldest = kept_series.shift()!;
            oldest.drop();
            kept_values -= oldest.values;
        }
        return value;
    };
}


/**
 * A member of `target` whose value `make` gives when it is read (a series of the stock: most runs read only some of them, and
 * a stock is kept long after it is read); enumerable, in its place among the members, and a plain value once written
 */
function madeWhenRead(target: object, key: string, get: () => unknown, enumerable = true): void {
    Object.defineProperty(target, key, { enumerable, configurable: true, get,
        set: value => { Object.defineProperty(target, key, { value, writable: true, enumerable, configurable: true }); } });
}


/** The members whose values are codes of `names` in the periodic form: an inserter's, and the status of both */
const CODED_MEMBERS: Record<"machines" | "inserters", Set<string>> = {
    machines: new Set(["status"]),
    inserters: new Set(["factorio_state", "status"]),
};


const isSeriesText = (member: unknown): member is string => typeof member === "string" && member.startsWith("[");


/** Gives a series the core kept (`stock_held`) by its place in the recording */
export type HeldSeriesReader = (place: number) => unknown;
const held_series_readers = new WeakMap<object, HeldSeriesReader>();

/** Names the reader of a held stock's series: most are never read, so they are asked of the core one by one */
export function readHeldSeriesBy(stock: object, read: HeldSeriesReader): void {
    held_series_readers.set(stock, read);
}


const isSeriesPlace = (member: unknown): member is string => typeof member === "string" && /^@\d+$/.test(member);


/** A series of the periodic form, its JSON text (`stock_texts`) or its place (`stock_held`), which is read with it: most series are not read */
function periodicSeriesOf(series: unknown, at: string, names: readonly unknown[] | null, held: HeldSeriesReader | undefined, through?: number): () => unknown[] {
    if (held !== undefined && isSeriesPlace(series)) return () => seriesOfPeriods(held(Number(series.slice(1))), at, names, through)();
    return isSeriesText(series) ? () => seriesOfPeriods(JSON.parse(series), at, names, through)() : seriesOfPeriods(series, at, names, through);
}


/** An entity of the periodic stock (a machine or an inserter), its members in their order, as `stockEntityOf` reads the runs form */
function periodicEntityOf(entity: unknown, at: string, names: readonly string[], items: readonly (ItemRef | null)[], coded: Set<string>, held: HeldSeriesReader | undefined, through?: number): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [key, member] of Object.entries(stockRecordOf(entity, at))) {
        if (key === "inputs" || key === "outputs") {
            out[key] = inventorySeriesOf(member, `${at}.${key}`, (series, where) => periodicSeriesOf(series, where, null, held, through));
        } else if (key !== "recipe" && key !== "machine_id" && key !== "inserter_id" && (isSeriesText(member) || held !== undefined && isSeriesPlace(member)) || Array.isArray(member)) {
            const table = key === "held_item" ? items : coded.has(key) ? names : null;
            madeWhenRead(out, key, expandedWhileRead(periodicSeriesOf(member, `${at}.${key}`, table, held, through)));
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
function stockOfPeriods(stock: Record<string, unknown>, through?: number): unknown {
    const { names, items } = stock;
    if (!Array.isArray(names) || !names.every((name: unknown): name is string => typeof name === "string")) {
        throw new Error("the core's stock: names is not a list of texts");
    }
    if (!Array.isArray(items)) throw new Error("the core's stock: items is not a list");
    const item_table = items.map((item: unknown, index) => itemRefOrNullOf(item, `stock.items[${index}]`));
    const held = held_series_readers.get(stock);
    const out: Record<string, unknown> = {};
    for (const [key, member] of Object.entries(stock)) {
        if (key === "form" || key === "names" || key === "items" || key === "held") continue;
        if (key === "machines" || key === "inserters") {
            if (!Array.isArray(member)) throw new Error(`the core's stock: ${key} is not a list`);
            out[key] = member.map((entity, index) => periodicEntityOf(entity, `${key}[${index}]`, names, item_table, CODED_MEMBERS[key], held, through));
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
export function stockOf(value: unknown, through?: number): unknown {
    const stock = stockRecordOf(value, "stock");
    if (stock.form === "periods") return stockOfPeriods(stock, through);
    if (stock.form !== "runs") throw new Error("the core's stock is not in the runs or the periods form");
    const out: Record<string, unknown> = {};
    for (const [key, member] of Object.entries(stock)) {
        if (key === "form") continue;
        if (key === "machines" || key === "inserters") {
            if (!Array.isArray(member)) throw new Error(`the core's stock: ${key} is not a list`);
            out[key] = member.map((entity, index) => stockEntityOf(entity, `${key}[${index}]`, through));
        } else {
            out[key] = decoded(member);
        }
    }
    return out;
}


function markRecordedGetters<T extends object>(target: T, keys: readonly (keyof T & string)[], row: Record<string, unknown>): void {
    for (const key of keys) {
        const get = Object.getOwnPropertyDescriptor(target, key)!.get!;
        madeWhenRead(target, key, get, Object.prototype.hasOwnProperty.call(row, key));
    }
}


const wire_stock = z.object({
    ticks: z.number(), detail: z.enum(["full", "loop-windows", "wake-ups", "hands", "hand-items", "hand-inputs"]).optional(),
    machines: z.array(z.unknown()), inserters: z.array(z.unknown()),
});


/** A text of the core's answer: read by hand, as the rows are many and a schema costs more than what is made of them */
function textOf(value: unknown, at: string): string {
    if (typeof value !== "string") throw new Error(`the core's answer: ${at} is not a text`);
    return value;
}


function listOf(value: unknown, at: string): readonly unknown[] {
    if (!Array.isArray(value)) throw new Error(`the core's answer: ${at} is not a list`);
    return value;
}


/** Numbers of the core's answer: the first tells what all are, as in `stockSeries` */
function numbersOf(value: unknown, at: string): readonly number[] {
    const list = listOf(value, at);
    if (list.length > 0 && typeof list[0] !== "number") throw new Error(`the core's answer: ${at} holds no numbers`);
    return list as readonly number[];
}


/** Read only each series the trial asks for, including for the narrower stock details. `through`: only the first ticks, as a run that ended there gives them. */
export function verifiedStockOf(value: unknown, through?: number): StockRecording {
    const { ticks, detail, machines, inserters } = wire_stock.parse(stockOf(value, through));
    const machineOf = (value: unknown): MachineStockSeries => {
        const row = stockRecordOf(value, "machine");
        const inventory = (value: unknown, at: string): ItemStockSeries[] => {
            if (!Array.isArray(value)) throw new Error(`the core's stock: ${at} is not an inventory`);
            return value.map((entry: unknown) => {
                if (entry === null || typeof entry !== "object" || !("item" in entry) || !("series" in entry)) {
                    throw new Error(`the core's stock: ${at} has no item series`);
                }
                const checked = { item: itemRefOf(entry.item, at), get series() { return numberSeries(entry.series, at); } };
                madeWhenRead(checked, "series", () => numberSeries(entry.series, at));
                return checked;
            });
        };
        const machine_id = textOf(row.machine_id, "a machine's id");
        const number = (key: string) => numberSeries(row[key], `${machine_id}.${key}`);
        const optional = (key: string) => Object.prototype.hasOwnProperty.call(row, key) ? { [key]: undefined } : {};
        const machine: MachineStockSeries = {
            machine_id, recipe: textOf(row.recipe, `${machine_id}.recipe`),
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
            if (Object.prototype.hasOwnProperty.call(row, key)) madeWhenRead(machine, key, () => row[key] === undefined ? undefined : number(key));
        }
        markRecordedGetters(machine, ["status", "products_finished", "crafts_started", "crafting_progress", "bonus_progress"], row);
        return machine;
    };
    const inserterOf = (value: unknown): InserterHandSeries => {
        const row = stockRecordOf(value, "inserter");
        const inserter_id = textOf(row.inserter_id, "an inserter's id");
        const inserter: InserterHandSeries = {
            inserter_id,
            get held() { return numberSeries(row.held, `${inserter_id}.held`); },
            get held_item() { return stockSeries(row.held_item, `${inserter_id}.held_item`, (entry): entry is ItemRef | null => entry === null || isItemRef(entry)); },
            get status() { return statusSeries(row.status, `${inserter_id}.status`); },
            get factorio_state() { return statusSeries(row.factorio_state, `${inserter_id}.factorio_state`); },
        };
        for (const key of ["at_pickup", "drop_room"] as const) {
            if (Object.prototype.hasOwnProperty.call(row, key)) madeWhenRead(inserter, key, () => flagSeries(row[key], `${inserter_id}.${key}`));
        }
        markRecordedGetters(inserter, ["held", "held_item", "status", "factorio_state"], row);
        // Not left empty or undefined: a reader of a series this detail leaves out asked its run for too little, and must not
        // take that for a hand that never waited. The error is of the reader, not of the core's answer.
        if (detail === "hand-items") for (const key of ["status", "factorio_state", "at_pickup", "drop_room"]) {
            madeWhenRead(inserter, key, () => { throw new Error(`the core's stock: ${inserter_id}.${key} is not recorded in "hand-items" (ask for a wider stock_detail)`); }, false);
        }
        return inserter;
    };
    return { ticks: through ?? ticks, ...(detail !== undefined && { detail }), machines: machines.map(machineOf), inserters: inserters.map(inserterOf) };
}


/**
 * The stock of the run's span, and with `record_next_repeat` the recording that goes on past it. The span ends where the repeat
 * closes, a whole tick: the recorded duration can be just under it, a fractional window cycle times a count.
 */
export function stocksOf(options: RunOptions, stock: unknown, repeat: BuildRun["state_repeat"]): Pick<BuildRun, "machine_stock" | "next_repeat_stock"> {
    if (options.machine_stock !== true) return { machine_stock: undefined };
    const recorded = verifiedStockOf(stock);
    if (options.record_next_repeat !== true || repeat === undefined) return { machine_stock: recorded };
    const closing_tick = (repeat.from_bin + repeat.cycle_bins) * repeat.bin_ticks;
    // a run that prices its repeat records its span alone
    // each has series of its own, so the kept stock of a clock does not hold those of the longer one
    return recorded.ticks > closing_tick ? { machine_stock: verifiedStockOf(stock, closing_tick), next_repeat_stock: recorded } : { machine_stock: recorded };
}


/** The text of a state change with each template slot replaced by its argument. */
function reasonTextOf(value: unknown): string {
    const reason = recordOf(value);
    const parts = textOf(reason.template, "a reason").split("{}");
    const args = listOf(reason.args, "a reason's arguments");
    let text = parts[0];
    for (let index = 1; index < parts.length; index++) {
        const arg = args[index - 1];
        text += (isItemRef(arg) ? itemLabel(arg) : String(arg)) + parts[index];
    }
    return text;
}


export function transitionsOf(registry: EntityRegistry, transitions: unknown): CompactStateTransitionHistory {
    const t = recordOf(decoded(transitions));
    if (typeof t.total_duration_ticks !== "number") throw new Error("the core's transitions have no duration");
    const reason_ids: number[] = listOf(t.reasons, "the reasons").map(reason => reasonId(reasonTextOf(reason)));
    const entities: CompactEntityStateTransitions[] = listOf(t.entities, "the transitions").map(row => {
        const e = recordOf(row);
        const id = textOf(e.entity_id, "an entity's id");
        const column = (name: string) => numbersOf(e[name], `${id}.${name}`);
        const entity_id = freshIdOf(registry, id);
        const entity = registry.getEntityById(entity_id);
        if (entity === null) throw new Error(`the core's transitions name ${id}, which the config has not`);
        return {
            ...describedEntity(entity, entity_id, registry),
            entity_type: textOf(e.entity_type, `${id}.entity_type`) as CompactEntityStateTransitions["entity_type"],
            initial_status: textOf(e.initial_status, `${id}.initial_status`),
            initial_factorio_state: textOf(e.initial_factorio_state, `${id}.initial_factorio_state`),
            columns: {
                tick: new Int32Array(column("tick")),
                from: new Uint8Array(column("from")),
                to: new Uint8Array(column("to")),
                reason: new Uint32Array(column("reason").map(local => reason_ids[local])),
                state_tick: new Int32Array(column("state_tick")),
                state: new Uint8Array(column("state")),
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
export function finalHistoryOf(registry: EntityRegistry, final_history: unknown): InventoryTransferHistory {
    const at = "the final history";
    return new InventoryTransferHistory(new Map(listOf(decoded(final_history), at).map(entry => {
        const [id, transfers] = listOf(entry, at);
        return [freshIdOf(registry, textOf(id, "an entity's id")), listOf(transfers, at).map((value): InventoryTransfer => {
            const row = listOf(value, at);
            const [item_name, start, end, amount, before] = row;
            if ((row.length !== 4 && row.length !== 5) || !isItemRef(item_name) || typeof start !== "number" || typeof end !== "number"
                || typeof amount !== "number" || (row.length === 5 && before !== null && typeof before !== "number")) {
                throw new Error(`the core's final history has a row ${JSON.stringify(row)}`);
            }
            return { item_name, tick_range: OpenRange.from(start, end), amount,
                ...(row.length === 5 && { pickup_tick_before_run: before as number | null ?? undefined }) };
        })];
    })));
}


/** The core's raw transfer records, each of which starts with the transferred item. */
export function rawTransfersOf(transfers: unknown): Map<string, RawTransferRecord[]> {
    const { entities } = z.object({ entities: z.array(z.tuple([z.string(),
        z.array(z.tuple([wire_item, z.number(), z.number(), z.union([z.number(), z.string()])])
            .rest(z.unknown())),
    ])) }).parse(transfers);
    return new Map(entities.map(([id, rows]) => [id, rows.map(([item, start, end, amount]) => ({ item, start, end, amount: Number(amount) }))]));
}


export function rememberLossWireWitnesses(raw: unknown, outcome: LossOutcome): void {
    if (typeof raw !== "object" || raw === null) return;
    const trials = (raw as Record<string, unknown>).trials;
    if (!Array.isArray(trials)) return;
    for (let i = 0; i < outcome.trials.length && i < trials.length; i++) {
        const raw_trial = trials[i];
        if (typeof raw_trial !== "object" || raw_trial === null) continue;
        const record = raw_trial as Record<string, unknown>;
        const parsed_trial = outcome.trials[i];
        rememberWireWitness(parsed_trial, record.return_witness);
        rememberFailureState(parsed_trial, record.failure);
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
