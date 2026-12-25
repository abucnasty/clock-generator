import type {Config} from "../../../../src/config/schema";

const normal = (name: string) => ({name, quality: "normal" as const});
const stack_inserter = {prototype: "stack-inserter" as const, quality: "legendary" as const, stack_size: 16};

/**
 * One assembling machine that makes iron gears, chest to chest, with hands of 16. A craft takes 2 plates, so two hands of
 * plates make the 16 gears of one output hand. At speed 2.85 the machine takes no more plates from 8 gears on
 */
export const GEARS: Config = {
    setpoint: {item: normal("iron-gear-wheel"), items_per_second: 5, copies: 1},
    machines: [{id: 1, recipe: normal("iron-gear-wheel"), productivity: 0, crafting_speed: 2.85, prototype: "assembling-machine-3"}],
    inserters: [
        {...stack_inserter, id: 1, source: {type: "chest", id: 1}, sink: {type: "machine", id: 1}, filters: [normal("iron-plate")]},
        {...stack_inserter, id: 2, source: {type: "machine", id: 1}, sink: {type: "chest", id: 2}, filters: [normal("iron-gear-wheel")]},
    ],
    belts: [],
    chests: [
        {type: "infinity-chest", id: 1, item_filter: [{item_name: normal("iron-plate"), request_count: 200}], remove_unfiltered_items: false},
        {type: "infinity-chest", id: 2, item_filter: [], remove_unfiltered_items: true},
    ],
};

/** The recorded clock: 16 gears in a window cycle of 192 ticks */
export const WINDOW_CYCLE = 192;
export const WINDOWS = {"inserter:1": [{start: 12, end: 25}], "inserter:2": [{start: 1, end: 8}]};
export const GEARS_A_CYCLE = 16;

/** The plate chest is emptied at a tick of the clock and filled again at a later one; window cycles are counted from 0 */
export interface Stop {name: string; from_cycle: number; from_clock: number; to_cycle: number; to_clock: number}
export const CYCLES = 130;
export const STOPS: Stop[] = [
    {name: "both hands of plates are missed", from_cycle: 20, from_clock: 60, to_cycle: 21, to_clock: 60},
    {name: "the first hand of plates comes in, the second is missed", from_cycle: 45, from_clock: 17, to_cycle: 45, to_clock: 60},
    {name: "the same stop again", from_cycle: 100, from_clock: 17, to_cycle: 100, to_clock: 60},
];

/** Gears that leave in each window cycle, by the simulator, written down before the first game run */
const full = (count: number) => Array<number>(count).fill(GEARS_A_CYCLE);
export const PREDICTION: number[] = [0, ...full(21), 0, ...full(23), ...Array.from({length: 55}, (_, k) => k % 2 === 0 ? 0 : GEARS_A_CYCLE), ...full(29)];
