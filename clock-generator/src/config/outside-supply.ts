import { EnableControlMode } from '../common/enable-control-types';
import { chestName } from '../common/entity-types';
import { countedWindowCycleTicks } from '../common/subtick-window-cycle';
import type { Duration } from '../data-types';
import { filterRowsOf } from './belt-buffer';
import { formatRate } from './feasibility-errors';
import { withByProductLanes, withDemandsKept } from './by-product-lanes';
import { filtersExclude } from './inserter-filters';
import type { Config } from './schema';
import type { EnableControlOverrideConfig, EnableControlRange } from './schema-entities';

/**
 * Outside supply: what puts items onto a belt from outside the build. It is an inserter that takes from a chest nothing
 * drops into (no inserter, no machine that places its results into it, no drill) and drops onto a belt, in no machine's
 * subsystem. Every such inserter from a chest that is not a buffer chest (an infinity chest, a car, a tank, a cargo wagon,
 * a rocket silo) is outside supply. A buffer chest is part of a subsystem: it is outside the build only when every inserter
 * that takes from it drops onto a belt. A chest something drops into is part of the build's flow, and
 * an inserter from it is a member of the build.
 *
 * An inserter that the user gives enable windows of its own (`enable_control` CLOCKED) is no outside supply, whatever chest
 * it takes from: it belongs to the build and keeps its windows. Such an inserter needs an infinity chest that supplies its
 * items: any other chest that nothing fills runs empty, and the build is refused (`assertOwnWindowsSupplied`). Its belt
 * still counts as supplied, as its lanes state: its drops add nothing to them (`feedersFromOutside`).
 *
 * The conversion to one copy leaves outside supply out of the one copy (repeated-unit-conversion.ts), and a run of the
 * build as given clocks none of it (`withoutOutsideSupply`): in both, the belt counts as supplied, as its lanes state.
 */
export interface OutsideSupply {
    /** The inserters of outside supply, by their place in `config.inserters` */
    readonly inserters: ReadonlySet<number>;
    /** The chests nothing drops into whose every inserter is outside supply, by id; a chest nothing takes from is one */
    readonly chests: ReadonlySet<number>;
}

type OwnWindows = Extract<EnableControlOverrideConfig, { mode: 'CLOCKED' }>;
type SupplyConfig = Pick<Config, 'inserters' | 'machines' | 'chests' | 'drills'>;

/** The chests something drops into: an inserter, a machine that places its results, a drill */
function filledChests(config: SupplyConfig): Set<number> {
    return new Set([
        ...config.inserters.flatMap(inserter => inserter.sink.type === 'chest' ? [inserter.sink.id] : []),
        ...config.machines.flatMap(machine => machine.result_target?.type === 'chest' ? [machine.result_target.id] : []),
        ...(config.drills?.configs ?? []).flatMap(drill => drill.target.type === 'chest' ? [drill.target.id] : []),
    ]);
}

/** Whether the user gives the inserter enable windows of its own. ALWAYS and AUTO give none, and CONDITIONAL gives a rule, not windows */
const hasOwnWindows = (inserter: Config['inserters'][number]): boolean => inserter.overrides?.enable_control?.mode === EnableControlMode.CLOCKED;

/** The outside supply of a configuration (see `OutsideSupply`) */
export function outsideSupplyOf(config: SupplyConfig): OutsideSupply {
    const { inserters, chests } = feedersFromOutside(config);
    const kept = [...inserters].filter(index => hasOwnWindows(config.inserters[index]));
    if (kept.length === 0) return { inserters, chests };
    const kept_chests = new Set(kept.map(index => config.inserters[index].source.id));
    return { inserters: new Set([...inserters].filter(index => !kept.includes(index))), chests: new Set([...chests].filter(id => !kept_chests.has(id))) };
}

/**
 * What puts items onto a belt from a chest nothing drops into, with or without enable windows of its own. No such inserter
 * makes its belt one that the build drops onto: the lanes of the belt state its supply, and the copies share them.
 */
export function feedersFromOutside(config: SupplyConfig): OutsideSupply {
    const filled = filledChests(config);
    const fillsBelt = (inserter: Config['inserters'][number]): boolean =>
        inserter.source.type === 'chest' && inserter.sink.type === 'belt' && !filled.has(inserter.source.id);
    // nothing drops into it and every inserter that takes from it drops onto a belt
    const apart = (chest_id: number): boolean => !filled.has(chest_id)
        && config.inserters.every(inserter => inserter.source.type !== 'chest' || inserter.source.id !== chest_id || fillsBelt(inserter));
    const isBufferChest = (chest_id: number): boolean => config.chests?.some(chest => chest.id === chest_id && chest.type === 'buffer-chest') ?? false;
    const inserters = new Set(config.inserters.flatMap((inserter, index) =>
        fillsBelt(inserter) && (!isBufferChest(inserter.source.id) || apart(inserter.source.id)) ? [index] : []));
    const chests = new Set((config.chests ?? []).flatMap(chest => apart(chest.id) ? [chest.id] : []));
    return { inserters, chests };
}

/** The inserters with enable windows of their own that take from a chest nothing drops into and drop onto a belt, by their place */
export function ownWindowFeeders(config: SupplyConfig): number[] {
    const filled = filledChests(config);
    return config.inserters.flatMap((inserter, index) => hasOwnWindows(inserter) && inserter.source.type === 'chest'
        && inserter.sink.type === 'belt' && !filled.has(inserter.source.id) ? [index] : []);
}

/** Refuses a build with an inserter that has enable windows of its own and takes from a chest that never gets its items */
export function assertOwnWindowsSupplied(config: SupplyConfig): void {
    for (const index of ownWindowFeeders(config)) {
        const inserter = config.inserters[index];
        const chest = config.chests?.find(it => it.id === inserter.source.id);
        if (chest?.type === 'infinity-chest' && filterRowsOf(chest).some(row => row.request_count > 0 && !filtersExclude(inserter, row.item_name))) continue;
        const name = chestName(chest?.type, inserter.source.id);
        throw new Error(`Inserter ${inserter.id ?? index + 1} has its own enable windows, but nothing puts its items into ${name.charAt(0).toLowerCase()}${name.slice(1)}: `
            + "remove the enable windows, or take the items from an infinity chest that supplies them.");
    }
}

/** The windows that open in a window cycle, less what is past its end: the parts of a tick that a subtick clock comes by are 1/1000 or more apart */
export function windowsThatOpen(ranges: readonly EnableControlRange[], window_cycle_ticks: number): EnableControlRange[] {
    const last = Number.isInteger(window_cycle_ticks) ? window_cycle_ticks - 1 : Math.max(Math.ceil(window_cycle_ticks) - 1, window_cycle_ticks - 1e-4);
    return ranges.filter(({ start, end }) => start <= end && start < window_cycle_ticks)
        .map(({ start, end }) => ({ start, end: Math.min(end, last) }));
}

/** Whether an entity has enable windows of its own on a window cycle in which none of them opens; false where the cycle is not known */
export function windowsNeverOpen(control: EnableControlOverrideConfig | undefined, clock_cycle_ticks?: number): boolean {
    if (control?.mode !== EnableControlMode.CLOCKED) return false;
    const window_cycle_ticks = control.window_cycle_ticks ?? clock_cycle_ticks;
    return window_cycle_ticks !== undefined && windowsThatOpen(control.ranges, window_cycle_ticks).length === 0;
}

/** The inserters, then the drills, with the enable windows that the user gives them, in the order and by the names of the configuration */
export function ownWindowsOf(config: Pick<Config, 'inserters' | 'drills'>): { type: 'inserter' | 'drill'; number: number; control: OwnWindows }[] {
    return [
        ...config.inserters.map(({ id, overrides }, index) => ({ type: 'inserter' as const, number: id ?? index + 1, control: overrides?.enable_control })),
        ...(config.drills?.configs ?? []).map(({ id, overrides }) => ({ type: 'drill' as const, number: id, control: overrides?.enable_control })),
    ].flatMap(({ control, ...entity }) => control?.mode === EnableControlMode.CLOCKED && !isClockOffControl(control) ? [{ ...entity, control }] : []);
}

const closedWindowsText = ({ type, number }: { type: 'inserter' | 'drill'; number: number }, window_cycle_ticks: number): string =>
    `${type === 'drill' ? 'Drill' : 'Inserter'} ${number} has its own enable windows, but none of them can open in the window cycle of ${formatRate(window_cycle_ticks)} ticks: `
    + `set a window within ticks 0 to ${Math.ceil(window_cycle_ticks) - 1}, or remove the enable windows.`;

/** Marks the off form of a control that a clock makes for an inserter or drill of an unused machine: the clock keeps it off, the user did not give it */
export const clock_off_control = Symbol("clockOffControl");

/** A control of the clock's off form (`clock_off_control`) */
export type ClockOffControl = EnableControlOverrideConfig & { readonly [clock_off_control]?: true };

/** Whether a control is the clock's own off form, which no user's control can be */
export function isClockOffControl(control: EnableControlOverrideConfig | undefined): boolean {
    return (control as ClockOffControl | undefined)?.[clock_off_control] === true;
}

/** Refuses a build with an inserter or drill whose own enable windows never open in the window cycle that the user gives with them */
export function assertOwnWindowsOpen(config: Pick<Config, 'inserters' | 'drills'>): void {
    const closed = ownWindowsOf(config).find(({ control }) => windowsNeverOpen(control));
    if (closed !== undefined) throw new Error(closedWindowsText(closed, closed.control.window_cycle_ticks!));
}

/**
 * Why a clock does not keep a build's own enable windows, with the window cycle that its blueprint counts, or null where it
 * does: an inserter or drill counts that cycle where the user gives none with its windows, and none of them opens in it.
 */
export function closedWindowsOfClock(config: Pick<Config, 'inserters' | 'drills'>, { ticks, exact_ticks }: Pick<Duration, 'ticks' | 'exact_ticks'>): { reason: string; window_cycle_ticks: number } | null {
    const window_cycle_ticks = countedWindowCycleTicks(ticks, exact_ticks);
    const closed = ownWindowsOf(config).find(({ control }) => windowsNeverOpen(control, window_cycle_ticks));
    return closed === undefined ? null : { reason: closedWindowsText(closed, window_cycle_ticks), window_cycle_ticks };
}

/**
 * The build that is clocked: the configuration without its outside supply (`outsideSupplyOf`). Each inserter it keeps keeps its
 * number (an inserter without an id is given the one its place gave it), so the clock's windows and texts name the
 * inserters as the configuration does; a chest that only the inserters left out took from is left out with them. The inserters
 * left out get no enable window and no combinator: in the game they stay as built, always enabled. The configuration itself, as
 * the same object, where it has no outside supply. What is left out can decide that a lane's rate is a demand, so the lanes are
 * read before (by-product-lanes.ts).
 */
export function withoutOutsideSupply<C extends Config>(given: C): C {
    const supply = outsideSupplyOf(given);
    if (supply.inserters.size === 0) return given;
    const config = withByProductLanes(given);
    const inserters = config.inserters.flatMap((inserter, index) => supply.inserters.has(index) ? [] : [{ ...inserter, id: inserter.id ?? index + 1 }]);
    const referenced = new Set(inserters.flatMap(inserter => [inserter.source, inserter.sink].flatMap(end => end.type === 'chest' ? [end.id] : [])));
    const left = new Set(config.inserters.flatMap((inserter, index) => supply.inserters.has(index) && inserter.source.type === 'chest' ? [inserter.source.id] : []));
    const chests = config.chests?.filter(chest => !(left.has(chest.id) && supply.chests.has(chest.id) && !referenced.has(chest.id)));
    return withDemandsKept({ ...config, inserters, ...(chests !== undefined && { chests }) });
}
