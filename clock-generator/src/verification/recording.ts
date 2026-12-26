import { ItemRefSchema } from "../config";
import { BELT_PICKUP_LAYOUTS } from "../common/belt-pickup-layout";
import { BeltPickupCaptureSchema, currentPickupSource } from "../config/pickup-capture";
import { z } from "zod";
import { sideLoadedPickupRefusal } from "../config/errors";

// Lua's table_to_json writes empty tables as {} even when they are arrays.
const luaArray = <T extends z.ZodTypeAny>(item: T) => z.preprocess(
    value => (value !== null && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 0) ? [] : value,
    z.array(item)
);

/** [sample_index, value] entries, written only when the value changes */
const changeList = <T extends z.ZodTypeAny>(value: T) => luaArray(z.tuple([z.number().int(), value]));

const luaRecord = <T extends z.ZodTypeAny>(value: T) => z.preprocess(
    v => (Array.isArray(v) && v.length === 0) ? {} : v,
    z.record(z.string(), value)
);

/** A recording names a bend pickup as the recorder writes it, which can be the form without physical lines */
const TargetRefSchema = z.preprocess(value => value !== null && typeof value === "object" && !Array.isArray(value)
    ? currentPickupSource(value as Record<string, unknown>, undefined) : value, z.object({
    type: z.enum(["machine", "belt", "chest"]),
    id: z.number().int(),
    /** Preferred belt pickup lane, 1 or 2. Absent in older or unclassified recordings. */
    near_lane: z.union([z.literal(1), z.literal(2)]).optional(),
    pickup_length: z.union([z.literal(0.5), z.literal(1)]).optional(),
    pickup_layout: z.enum(BELT_PICKUP_LAYOUTS).optional(),
    pickup_lane_lines: z.array(z.union([z.literal(1), z.literal(2)])).optional(),
    // a recording of a side-loaded pickup is refused rather than compared as a plain belt
    pickup_supply: z.custom<never>(() => false, { error: sideLoadedPickupRefusal("pickup_supply") }).optional(),
    pickup_merge: z.custom<never>(() => false, { error: sideLoadedPickupRefusal("pickup_merge") }).optional(),
    pickup_capture: BeltPickupCaptureSchema.optional(),
}));

const RecordedInserterSchema = z.object({
    id: z.number().int(),
    unit_number: z.number().optional(),
    name: z.string(),
    source: TargetRefSchema,
    sink: TargetRefSchema,
    stack_size: z.number(),
    /** Of an inserter that drops on a belt: the transport line it drops on and the length of that line. Absent in older recordings */
    drop_lane: z.object({ index: z.number().int(), length: z.number() }).optional(),
    samples: z.object({
        held_count: luaArray(z.number()),
        held_item: changeList(z.string()),
        status: changeList(z.string()),
        /** Of an inserter that drops on a belt: items on the lane it drops on, in the belt piece it drops on, per sample. Absent in older recordings */
        drop_lane_items: luaArray(z.number().int().nonnegative()).optional(),
        /** The same lane's stacks per sample (a stack is up to 4 items on a belt) */
        drop_lane_stacks: luaArray(z.number().int().nonnegative()).optional(),
        /** Whether an item fits at the drop position of that lane per sample, 1 or 0 */
        drop_lane_room: luaArray(z.union([z.literal(0), z.literal(1)])).optional(),
        /** Of an inserter that picks up from a belt: items on each lane of the belt piece it picks up from per sample, by lane number */
        pickup_lane_items: luaRecord(luaArray(z.number().int().nonnegative())).optional(),
    }),
});

const RecordedMachineSchema = z.object({
    id: z.number().int(),
    unit_number: z.number().optional(),
    name: z.string(),
    recipe: z.string(),
    samples: z.object({
        status: changeList(z.string()),
        crafting_progress: luaArray(z.number()),
        bonus_progress: luaArray(z.number()),
        products_finished: luaArray(z.number()),
        /** Simulated recordings only: crafts started so far, the simulator's own count, per sample */
        crafts_started: luaArray(z.number()).optional(),
        inputs: luaRecord(luaArray(z.number())),
        outputs: luaRecord(luaArray(z.number())),
        /** Burner machines only: items in the fuel slot per sample, by fuel item */
        fuel: luaRecord(luaArray(z.number())).optional(),
        /** Burner machines only: MJ left in the fuel item being burned per sample */
        burning_remaining: luaArray(z.number()).optional(),
        /** Burner machines only: the fuel item being burned, "" when none */
        currently_burning: changeList(z.string()).optional(),
    }),
});

/** A mining drill that drops into a machine */
const RecordedDrillSchema = z.object({
    id: z.number().int(),
    unit_number: z.number().optional(),
    name: z.string(),
    mined_item_name: z.string(),
    target: TargetRefSchema.optional(),
    samples: z.object({
        status: changeList(z.string()),
        /** How far along the ore being mined is, 0 to 1, per sample */
        mining_progress: luaArray(z.number()),
        /** How full the mining productivity bar is, 0 to 1, per sample */
        bonus_mining_progress: luaArray(z.number()),
    }),
});

const recorded_item_name = z.union([z.string(), ItemRefSchema.transform(item => item.name)]);

const RecordedConfigSchema = z.object({
    inserters: luaArray(z.object({
        source: TargetRefSchema,
        sink: TargetRefSchema,
        filters: luaArray(recorded_item_name).optional(),
    }).passthrough()),
    belts: luaArray(z.object({
        id: z.number().int(),
        lanes: luaArray(z.object({ ingredient: recorded_item_name.default("") }).passthrough()),
    }).passthrough()),
}).passthrough();

/**
 * Ticks between the clock counting a value and the combinators that enable the inserters seeing it: they read the
 * clock through the lock filter (see lockFilter in blueprints/entity/decider-combinator.ts), a combinator of its own,
 * which takes a tick. The generator leaves the windows where they are, so every window opens this many ticks after
 * the position the recorder sampled, and a recorded swing is compared with the windows this many ticks earlier.
 */
export const CLOCK_TO_WINDOW_TICKS = 1;

/**
 * The clock counts 1 to its window cycle, never 0 (see the clock in crafting/installation/blueprint.ts), and the recorder samples it as
 * it is, where it counts. A clock the build came with may count from 0, which the harness says in the recording
 * (first_value, window cycle). Here the values become 0-based positions in the window cycle, as the windows of the generator are: the window cycle
 * starts where the clock is 1, and the window cycle is the largest position plus one. A recorded 0 is not a position: the
 * clock signal was absent, or the clock counted from 0, as clocks made before the count started at 1 did.
 * The windows are CLOCK_TO_WINDOW_TICKS later than these positions (see windowPositions in recording-history.ts);
 * the window cycles stay where the recorder cut them, which is where the clock wraps.
 */
const RecordedClockSchema = z.object({
    values: luaArray(z.number()),
    /**
     * Only in the recording of a clock the build came with (see HarnessOptions.built_clock), which the harness stamps:
     * the value the clock shows at the start of its window cycle, 0 or 1. Absent, 1: the clock is a generated one.
     */
    first_value: z.union([z.literal(0), z.literal(1)]).optional(),
    /** Likewise: the ticks the clock counts before it starts over (its window cycle) */
    window_cycle_ticks: z.number().int().positive().optional(),
}).superRefine((clock, context) => {
    const first = clock.first_value ?? 1;
    if (clock.window_cycle_ticks === undefined) {
        if (clock.first_value === 0) {
            context.addIssue({ code: "custom", path: ["window_cycle_ticks"], message: "A clock that counts from 0 needs its window cycle: without it a missing clock signal cannot be told from the clock" });
            return;
        }
        const index = clock.values.indexOf(0);
        if (index >= 0) {
            context.addIssue({
                code: "custom",
                path: ["values", index],
                message: "Recorded clock value 0: a clock counts 1 to its window cycle, so the clock signal was absent, "
                    + "or the clock was made before clocks counted from 1 and has to be generated again",
            });
        }
        return;
    }
    // a clock with a known window cycle: every sample is the one before plus 1, starting over after the last value, and the
    // recording holds whole window cycles, so an absent signal (always 0) or a skipped tick is refused
    const last = first + clock.window_cycle_ticks - 1;
    let previous: number | undefined;
    for (const [index, value] of clock.values.entries()) {
        const expected = previous === undefined || previous === last ? first : previous + 1;
        if (value !== expected) {
            context.addIssue({
                code: "custom",
                path: ["values", index],
                message: `Recorded clock value ${value}, where a clock that counts ${first} to ${last} shows ${expected}: `
                    + "the clock signal was absent, or this is not the clock that was named",
            });
            return;
        }
        previous = value;
    }
    if (clock.values.length % clock.window_cycle_ticks !== 0) {
        context.addIssue({ code: "custom", path: ["values"], message: `${clock.values.length} clock values are not whole window cycles of ${clock.window_cycle_ticks}` });
    }
}).transform(clock => ({ values: clock.values.map(value => value - (clock.first_value ?? 1)) }));

export const RecordingSchema = z.object({
    format: z.literal("clock-generator-recording"),
    version: z.literal(1),
    factorio_version: z.string().optional(),
    start_game_tick: z.number(),
    sample_count: z.number().int(),
    stop_reason: z.string().optional(),
    clock: RecordedClockSchema.optional(),
    config: RecordedConfigSchema,
    inserters: luaArray(RecordedInserterSchema),
    machines: luaArray(RecordedMachineSchema),
    /** Absent in recordings made before the recorder sampled drills */
    drills: luaArray(RecordedDrillSchema).optional(),
});

export type Recording = z.infer<typeof RecordingSchema>;
export type RecordedInserter = z.infer<typeof RecordedInserterSchema>;
export type RecordedMachine = z.infer<typeof RecordedMachineSchema>;

export function parseRecording(json: unknown): Recording {
    return RecordingSchema.parse(json);
}

/** Expands a change-list into one value per sample */
export function expandChangeList<T>(changes: [number, T][], sample_count: number, fallback: T): T[] {
    const values: T[] = new Array(sample_count);
    let current = fallback;
    let next = 0;
    for (let i = 0; i < sample_count; i++) {
        while (next < changes.length && changes[next][0] <= i) {
            current = changes[next][1];
            next++;
        }
        values[i] = current;
    }
    return values;
}

/** Clock window cycle inferred from the recorded clock values (max value + 1) */
export function recordedClockWindowCycle(recording: Recording): number | null {
    const values = recording.clock?.values;
    if (!values || values.length === 0) {
        return null;
    }
    // not Math.max(...values): a long recording has more samples than a call takes arguments
    return values.reduce((most, value) => Math.max(most, value), -Infinity) + 1;
}
