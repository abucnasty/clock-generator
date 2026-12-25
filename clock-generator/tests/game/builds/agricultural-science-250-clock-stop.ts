/** One clock stop of a run: the lock goes on in the tick the clock reads `count` in its `cycle`-th window cycle, and off `off` ticks later */
interface ClockStop { cycle: number; count: number; off: number }

/** Ticks of the trial build that tells which inserter is which (the harness's default) */
export const TRIAL_TICKS = 900;
/** The most ticks the belts may take to fill (1,057 in an earlier run of this build); the harness stops the run there */
export const BELT_CAP_TICKS = 1_580;
export const PERIOD = 960;
export const CLOCK_ALTERNATIVE = "takt_batches_observed_swings_2";
/** The clock the runs were predicted for (clockHash) */
export const CLOCK_SHA256 = "bfc2e963406e42958b67fa652f31a396bc763a455748d60a30e819a33331f887";
/** Ticks from the switch of the lock to the first tick the inserters show it, both ways: lock, filter, enable window combinator, inserter */
export const SWITCH_TICKS = 4;

/** The tick the lock goes on in: the clock reads 1 in tick 2 */
const lockOn = ({cycle, count}: ClockStop) => 1 + (cycle - 1) * PERIOD + count;
/** The last tick of `cycles` whole window cycles after the lock went off in tick `off` */
const endAfter = (off: number, cycles: number) => off + SWITCH_TICKS - 1 + cycles * PERIOD;

/** Rows after the last window cycle, for a lock or a start that takes another number of ticks than SWITCH_TICKS and the start of the clock count on */
const SPARE_TICKS = 6;

/** Each egg machine gets `eggs` while the clock stands still a second time, `after` ticks after the first restart */
const cure = {after: 9_600, eggs_after: 63, eggs: 18, dark: PERIOD};
const kills: ClockStop = {cycle: 6, count: 455, off: 300}, harmless: ClockStop = {cycle: 6, count: 230, off: 300};

export const CLOCK_STOP_RUNS = [
    {name: "setup check", stop: {cycle: 1, count: 230, off: 60}, last_tick: 1_020},
    {name: "stop that kills", stop: kills, cure, last_tick: endAfter(lockOn(kills) + kills.off + cure.after + cure.dark, 6) + SPARE_TICKS},
    {name: "stop that does not", stop: harmless, last_tick: endAfter(lockOn(harmless) + harmless.off, 10) + SPARE_TICKS},
] as const;

export const folderOf = (name: string) => name.replaceAll(" ", "-");

/** The machine an inserter takes from (none for a belt) and puts into (none for a chest) */
interface Work { source: {type: string; id: number}; sink: {type: string; id: number} }
export function workOf({source, sink}: Work) {
    return {...(source.type === "machine" && {from: source.id}), ...(sink.type === "machine" && {into: sink.id})};
}

/** Where the parts of one copy stand from its science machine */
export function placesOf<T extends {id?: number; position?: {x: number; y: number}}>(list: readonly T[], anchor: {x: number; y: number}) {
    return list.map(({id, position}) => ({id: id!, dx: position!.x - anchor.x, dy: position!.y - anchor.y}));
}
