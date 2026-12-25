import type { Config } from "../../../config";
import type { ClockAlternative } from "../../alternatives/alternatives-types";
import type { EntityRoute, EntityRoutes } from "../../clock/enable-control-router";
import { wholeCounterOf } from "../../plan/clock-window-cycle-limit";
import { fractionalSwingsOf } from "../../plan/unclocked-run-types";
import { verificationPlanningConfigOf } from "../../candidates/round-robin-polling-primitive-policy";

type Listing = Omit<ClockAlternative, "ranking">;

// The result is a fresh object for each listing, even when two listings share a trial.
// Selected proof pricing can replace the assessment, but keeps this exact result.
const producers = new WeakMap<Listing["result"], {
    routes: [string, EntityRoute][];
    clocked: string[];
    overrides: Config["overrides"];
    inserters: unknown[];
    drills: unknown[];
}>();

export function bindOutputControls(clock: Listing, planned: Config, routes: EntityRoutes, clocked: ReadonlySet<string>) {
    producers.set(clock.result, { routes: [...routes], clocked: [...clocked], overrides: planned.overrides,
        inserters: planned.inserters.map(it => it.overrides ?? null),
        drills: planned.drills?.configs.map(it => it.overrides ?? null) ?? [] });
}

// Serialize only projections. Never encode a trial, callback, stock or the producer itself.
export function snapshot<T>(value: T): T {
    return JSON.parse(JSON.stringify(value, (_key, item) => {
        if ((typeof item === "number" && !Number.isFinite(item)) || typeof item === "function"
            || item instanceof Map || item instanceof Set) throw Error("Invalid verification value");
        return item;
    }));
}

interface JsonArray extends ReadonlyArray<Json> { readonly [index: number]: Json }
export type Json = null | boolean | string | number | JsonArray | { readonly [key: string]: Json };
export interface OutputControls { timed: Json; routes: readonly Json[]; period: Json; counter: Json }

export function ordinaryOutputControls(clock: Listing, config: Config): OutputControls {
    const { result, rounded } = clock;
    const source = producers.get(result);
    if (!source) throw Error("Missing output producer");
    const planned = verificationPlanningConfigOf({ ...config, overrides: source.overrides }, result);
    const { search_for_fewer_wake_ups: _search, ...overrides } = planned.overrides ?? {};
    const ticks = rounded?.window_cycle_ticks ?? result.simulation_duration.ticks;
    const exact = rounded ? undefined : result.simulation_duration.exact_ticks;
    return snapshot({
        timed: {
            overrides, controls: [source.inserters, source.drills], clocked: source.clocked, windows: result.clock_windows,
            inserters: result.unplanned_inserter_clocks ?? {}, drills: result.chest_drills ?? [],
            fuel: result.fuel_hand_room_ticks, swings: fractionalSwingsOf(result.output_cycle_plan, exact),
            schedule: result.schedule, modulo: result.modulo_schedule, subtick: result.subtick?.clock,
            beside_sources: clock.beside_sources, terminal: result.used_terminal_swing_count,
        },
        routes: source.routes, period: exact ?? ticks, counter: wholeCounterOf(ticks, exact),
    }) as unknown as OutputControls;
}
