/**
 * The state transitions one entity records over a run, column by column: a tick, the status it left and the one it
 * entered (codes of state/status-codes.ts), and the reason's number (state/reason-table.ts); and each
 * change of the state the game would show, a tick and the state's code. No object is made per transition: a long run
 * records millions of them.
 */
export interface SealedEntityColumns {
    /** Ticks of the transitions, counted from the start of the recorded run */
    readonly tick: Int32Array;
    readonly from: Uint8Array;
    readonly to: Uint8Array;
    readonly reason: Uint32Array;
    /** Ticks of the changes of the state the game would show */
    readonly state_tick: Int32Array;
    readonly state: Uint8Array;
}
