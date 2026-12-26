import { type ItemRef } from "../../data/item-ref";
export type TimelineValue = number | string | ItemRef | null;
/** Step changes, including the initial value at tick 0. Values hold until the next change. */
export interface TimelineSeries {
    id: string;
    label: string;
    group: "inventory" | "progress" | "hand" | "state" | "fuel" | "production";
    unit: "items" | "items/s" | "%" | "MJ" | "count" | "state" | "enabled";
    item?: ItemRef;
    /** Insertion/block threshold, rather than necessarily the physical capacity of the inventory. */
    limit?: number;
    ticks: number[];
    values: TimelineValue[];
}
export interface TimelineEntity {
    id: string;
    type: "machine" | "inserter" | "drill" | "belt" | "chest";
    recipe?: string;
    items: ItemRef[];
    source?: string;
    sink?: string;
    signals: TimelineSeries[];
    note?: string;
}
export interface TimelineEvent {
    tick: number;
    entity_id: string;
    kind: "pickup" | "drop" | "craft-start" | "craft-complete" | "productivity-payout" | "produce";
    amount: number;
    item?: ItemRef;
    source?: string;
    sink?: string;
}
export interface TimelineRecording {
    version: 1;
    mode: "clock" | "plan";
    /** Tick 0 is the baseline immediately after preparation/warm-up (and the settling asked for); tick n is after simulated tick n. */
    start_tick: 0;
    end_tick: number;
    window_cycle_ticks: number;
    requested_ticks: number;
    ticks_before_recording: number;
    ticks_per_second: 60;
    copies: number;
    truncated: boolean;
    entities: TimelineEntity[];
    events: TimelineEvent[];
}
export interface TimelineRecordingOptions {
    window_cycle_ticks: number;
    max_ticks?: number;
    max_points?: number;
    /**
     * Window cycles the build runs from its judged start before the recorded window cycle, where more than its warm-up: the recording
     * then shows a settled window cycle (the long run of the clock judges the build from one), not the first after warm-up.
     */
    settle_window_cycles?: number;
    /** Ticks the clock runs from the judged start before the recorded window cycle, the warm-up included; takes precedence over `settle_window_cycles` */
    settle_ticks?: number;
}
