/**
 * The fill of the backpressure start (ruling 60): the build runs with every inserter and drill that a clock will hold
 * (the Clock lock on) off and every other one on, until the part no clock controls has reached its steady state. Then
 * the clock starts, as it does on a staged scaffold in the game once its belts and unclocked inserters have settled.
 *
 * The stop is exact. Under fixed controls (always or never) the next tick is a function of the build's whole state
 * (belts, containers, machines, inserters, drills and the update list), so a state that comes again proves that the
 * build repeats from there on, whether it stands still (period 1) or goes on flowing (period P). The repeat is found by
 * Brent's cycle detection on the state at every tick: the fill keeps one state, compares it exactly with each later one,
 * and stops within about 2 max(mu, P) + P ticks. Nothing is rounded. One part of the state is left out because it
 * grows for as long as a hand waits at a full container and nothing reads it (`InserterArchetype.fillKey`).
 *
 * The fill then goes on to the tick at which the clock may start: one at which every independent moving lane
 * (`BeltPickupLane`) stands where it stands at tick 0 of the cold start, and, for a run that readers record from tick 0
 * (`aligned_to`), a whole number of window cycles. Under the repeat every later tick is in the orbit, so this takes
 * fewer than that many ticks more.
 *
 * A build whose state does not repeat within `BACKPRESSURE_FILL_MAX_TICKS` starts its clock from where it is
 * (`end: "cap"`), and the fill names the entities whose lines still change.
 */
export const BACKPRESSURE_FILL_MAX_TICKS = 100_000;

export type BackpressureFillEnd = "repeat" | "cap";

export interface BackpressureFill {
    /** Ticks the fill ran, the ticks to the start phase included */
    ticks: number;
    end: BackpressureFillEnd;
    /** The period of the repeat found (1: nothing moves); null at the cap */
    period: number | null;
    /** The ticks run after the repeat to stand at the start phase (0 at the cap) */
    phase_ticks: number;
    /** At the cap: the entities whose lines differ between the last two states Brent compared */
    changing?: string[];
}

/** What a run that asked for the fill did, for whoever watches (the blast writes it to a log; a test reads it) */
export interface FillReport {
    /** The window cycle of the run, in ticks */
    window_cycle_ticks: number;
    /** The inserters and drills held off, of the config's own (a later copy's are held off with its twin) */
    held_off: number;
    /** The fill, where the run made one */
    fill?: BackpressureFill;
    /** Why the run kept the cold start instead, where it did */
    kept_cold?: "nothing_clocked" | "fractional_window_cycle";
}

type FillObserver = (report: FillReport) => void;
const observers = new Set<FillObserver>();

/** Tells `observer` of every run's fill (or its cold start, with the reason) until the returned function is called */
export function observeFills(observer: FillObserver): () => void {
    observers.add(observer);
    return () => { observers.delete(observer); };
}

export function fillsAreObserved(): boolean {
    return observers.size > 0;
}

/** The run backend's tap of the fill reports (plan/run-backend.ts): no observer, so `fillsAreObserved` does not count it */
let fill_tap: FillObserver | undefined;

/** Sets the tap; returns the one it replaces, for the caller to set back */
export function tapFills(next: FillObserver | undefined): FillObserver | undefined {
    const before = fill_tap;
    fill_tap = next;
    return before;
}

export function reportFill(report: FillReport): void {
    for (const observer of observers) observer(report);
    fill_tap?.(report);
}
