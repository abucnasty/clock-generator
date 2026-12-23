import type { ProofLedgerRow } from "./proof-ledger";

/** Items by name (`name@quality` above normal quality) */
type ItemCounts = Record<string, number>;

interface FailedInserter {
    id: string;
    phase: "idle" | "pickup" | "swing" | "drop" | "target_full" | "waiting_for_target" | "disabled";
    swing?: { to: "target" | "source"; ticks: number; of_ticks: number };
    window_open: boolean;
    hand: ItemCounts;
    /** The items that fill the hand */
    hand_size: number;
    /** What its source and target hold of the items it carries; a machine's ingredients and fuel together; absent for a belt it drops on */
    source: { id: string; holds?: ItemCounts };
    target: { id: string; holds?: ItemCounts };
    /** `target_output`: its machine takes no ingredient until some of what it made is taken away */
    waits_for?: "source_items" | "target_room" | "target_output" | "window";
    /** The last tick it picked up or dropped an item since the loss began */
    last_moved_tick: number | null;
}

interface FailedMachine {
    id: string;
    status: "working" | "ingredient_shortage" | "full_output" | "no_fuel";
    inputs: ItemCounts;
    outputs: ItemCounts;
    fuel?: ItemCounts;
    /** Shares of a craft and of a productivity bonus done */
    progress: number;
    productivity_progress: number;
    /** The ingredients the next craft lacks */
    lacks?: ItemCounts;
    /** The last tick it finished a craft since the loss began */
    last_finished_tick: number | null;
}

interface FailureSnapshot {
    tick: number;
    inserters: FailedInserter[];
    machines: FailedMachine[];
}

/** The build as a loss trial that did not recover left it, as the core saves it (execution/loss_failure.rs); ticks are of its run */
interface RecoveryFailureState {
    /** The tick the loss ended */
    restored_tick: number;
    /** The first copy that fell short, from 1; absent where every copy held its rate and the trial failed on another check */
    copy?: number;
    /** The last tick of the last bin with full output before `first_short`; null where no bin after the loss had it */
    last_full_tick: number | null;
    /** The inserter or machine of that copy that stopped for good first, during the loss or after it; null where the copy still puts out */
    stopped_first: string | null;
    /** The inserters and machines of that copy that did nothing at all since the loss began: they stopped before `stopped_first` */
    idle_since_cut?: string[];
    /** The start of the first short bin after the last with full output */
    first_short?: FailureSnapshot;
    /**
     * What each hand of that copy did in the bin before `first_short` and in the bin that fell short: `[tick, item, count]` for
     * each pickup (count above 0) and drop (below 0), and `[tick, items in the hand]` for each tick its window closed, with the
     * state of the hand (`last_moved_tick` tells when) where the window closed on it part-full
     */
    hands?: { id: string; moves: [number, string, number][]; window_closed: [number, number][]; closed_part_full?: FailedInserter[] }[];
    end: FailureSnapshot;
}

/** The saved state of one failing trial of a clock, with the loss and the place of the trial in its plan */
export interface RecoveryFailure extends RecoveryFailureState {
    loss: string;
    plan_index: number;
    /** The run of the copies it is of; absent for the run of one copy */
    copies_run?: number;
    /** Where in the window cycle the item went, and for how many ticks */
    cut_at: number;
    loss_ticks: number;
}

// Beside the trial and its row, as the return witnesses are, so that neither a verdict nor a recorded result holds it.
// The state is kept as its text: a copy that shares nothing with the answer it came in, read only for a clock that is listed.
const trial_states = new WeakMap<object, string>();
const row_failures = new WeakMap<ProofLedgerRow, { trial: Omit<RecoveryFailure, keyof RecoveryFailureState>; state: string }>();

/** Keeps the state the core saved with a failing trial (`raw`), where it saved one */
export function rememberFailureState(trial: object, raw: unknown): void {
    if (typeof raw === "object" && raw !== null) trial_states.set(trial, JSON.stringify(raw));
}

export function attachRecoveryFailure(row: Extract<ProofLedgerRow, { part: "recovery"; loss: string }>, trial: { cut_at: number; loss_ticks: number }): void {
    const state = trial_states.get(trial);
    if (state === undefined) return;
    const { loss, plan_index, copies_run } = row;
    row_failures.set(row, { trial: { loss, plan_index, ...(copies_run !== undefined && { copies_run }), cut_at: trial.cut_at, loss_ticks: trial.loss_ticks }, state });
}

/** The saved states of the failing trials of a ledger; undefined where every trial recovered */
export function recoveryFailuresOf(ledger: readonly ProofLedgerRow[]): RecoveryFailure[] | undefined {
    const failures = ledger.flatMap(row => {
        const kept = row_failures.get(row);
        return kept === undefined ? [] : [{ ...kept.trial, ...JSON.parse(kept.state) as RecoveryFailureState }];
    });
    return failures.length > 0 ? failures : undefined;
}
