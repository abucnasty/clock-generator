import { describe, expect, test } from "vitest";
import { CollectingLogger } from "../../src/common/logger";
import { ConfigSchema, type Config } from "../../src/config/schema";
import { loadConfigFromFile } from "../../src/config/loader";
import { config_paths } from "../../src/config/config-paths";
import { OpenRange } from "../../src/data-types";
import { ClockWindowCycleLimitError } from "../../src/crafting/plan/clock-window-cycle-limit";
import { SimulatorExecutionError } from "../../src/crafting/plan/core-check";
import { currentRunBackend, historiesAskedAtOnce, installRunBackend, replaceOwnedRunBackend, withMembersUnread, type RunBackend }
    from "../../src/crafting/plan/run-backend";
import { withRunMemo } from "../../src/crafting/plan/run-memo";
import { withMakerLog, type MakerLogEvent } from "../../src/crafting/maker-log";
import { runBuild } from "../../src/crafting/plan/unclocked-run";
import { createEntityRegistryFromConfig } from "../../src/crafting/sequence/config-registry";
import { alwaysEnabledInserters } from "../../src/crafting/sequence/unplanned-inserter-clock";
import { clockSeamInputs, firstClockSpan, runClockOnBuild } from "../../src/crafting/trial";

/**
 * A run asked with its histories left unread (run-backend.ts `withMembersUnread`) asks the core once. A history is asked only
 * where a caller reads it, with the whole request of the first ask and from the job that made the run. Where the core refuses
 * a whole request whose unread form it answers (a build with an inserter left always enabled, a destroyed target), the
 * histories are asked at once, as before (`historiesAskedAtOnce`).
 */

/** A window cycle of 640/3 ticks: its whole counter (640 ticks, 3 window cycles) fits one run (`wholeCounterOf`) */
const SUBTICK = 640 / 3;
const logger = () => new CollectingLogger();

/** Every inserter of the config open from tick 0 to `end` */
const openWindows = (config: Config, end: number) =>
    new Map(config.inserters.map((inserter, index) => [`inserter:${inserter.id ?? index + 1}`, [OpenRange.from(0, end)]]));

interface Asked { members?: Record<string, boolean>; config: string; options: string }

/** The installed job, its requests recorded; `refuse` answers a request in its place, `alter` changes the job's answer */
function recording(refuse?: (asked: Asked) => string | undefined, alter?: (asked: Asked, answer: Record<string, unknown>) => void):
    { asked: Asked[]; texts: string[]; backend: RunBackend } {
    const job = currentRunBackend();
    if (job === undefined) throw new Error("no core job is open");
    const original = job.core;
    const asked: Asked[] = [];
    const texts: string[] = [];
    const backend: RunBackend = { core: { run(request) {
        const parsed = JSON.parse(request) as Asked;
        asked.push(parsed);
        texts.push(request);
        const refused = refuse?.(parsed);
        if (refused !== undefined) return JSON.stringify({ ok: false, refused, panic: false });
        if (alter === undefined) return original.run(request);
        const answer = JSON.parse(original.run(request)) as Record<string, unknown>;
        alter(parsed, answer);
        return JSON.stringify(answer);
    } } };
    installRunBackend(backend);
    return { asked, texts, backend };
}

const whole = (asked: Asked) => asked.members?.final_history === true && asked.members?.transitions === true;

const metallurgic = () => loadConfigFromFile(config_paths.METALLURGIC_SCIENCE_45) as Promise<Config>;
const bacteria = () => loadConfigFromFile(config_paths.IRON_BACTERIA_380_CULTIVATION) as Promise<Config>;

describe("a run whose histories nothing reads", () => {
    test("a whole-counter first span asks once where only its stability check is read", async () => {
        const config = await metallurgic();
        expect(historiesAskedAtOnce(config)).toBe(false);
        const { asked } = recording();
        const span = withMembersUnread(() => firstClockSpan(config, openWindows(config, 212), SUBTICK, logger(), { factorio_states: false }));
        expect(span.stability_check.expected_output_items).toBeGreaterThan(0);
        expect(asked).toHaveLength(1);
        expect(whole(asked[0])).toBe(false);
    });

    test("a history read asks the whole request once, and its value is the one a whole run gives", async () => {
        const config = await metallurgic();
        const windows = openWindows(config, 212);
        const eager = firstClockSpan(config, windows, SUBTICK, logger(), { factorio_states: false });
        const { asked } = recording();
        const span = withMembersUnread(() => firstClockSpan(config, windows, SUBTICK, logger(), { factorio_states: false }));
        expect(asked).toHaveLength(1);
        expect(span.transfer_history).toEqual(eager.transfer_history);
        expect(asked).toHaveLength(2);
        expect(whole(asked[1])).toBe(true);
        expect([asked[1].config, asked[1].options]).toEqual([asked[0].config, asked[0].options]);
        expect(span.serializable_state_transition_history).toEqual(eager.serializable_state_transition_history);
        expect(span.serializable_transfer_history).toEqual(eager.serializable_transfer_history);
        expect(asked).toHaveLength(2);
    });

    test("a run the memo keeps stays unread: one request at the run, one more only when a history is read", async () => {
        const config = await metallurgic();
        const windows = openWindows(config, 212);
        const eager = runClockOnBuild(config, windows, 213, logger(), { factorio_states: false });
        const { asked } = recording();
        withRunMemo(() => {
            const first = withMembersUnread(() => runClockOnBuild(config, windows, 213, logger(), { factorio_states: false }));
            expect(asked).toHaveLength(1);
            const again = withMembersUnread(() => runClockOnBuild(config, windows, 213, logger(), { factorio_states: false }));
            expect(asked).toHaveLength(1);
            expect(again.stability_check).toEqual(first.stability_check);
            expect(again.transfer_history).toEqual(eager.transfer_history);
            expect(asked).toHaveLength(2);
            expect(whole(asked[1])).toBe(true);
            // the copies share what was read: the second read asks nothing
            expect(first.transfer_history).toEqual(eager.transfer_history);
            expect(again.transfer_history).toEqual(eager.transfer_history);
            expect(asked).toHaveLength(2);
        }, 0, Number.MAX_SAFE_INTEGER);
    });

    test("a config changed in place: the history read sends the first ask's texts and maps a refusal as at that ask", async () => {
        const config = await metallurgic();
        const [seam, options] = clockSeamInputs(config, openWindows(config, 212), SUBTICK, logger(), { factorio_states: false });
        const budget = "a window cycle over the simulation budget (threw): window cycle 2000000 ticks, limit 1000000 ticks, "
            + "terminal swing count 1, base cycle 10 ticks, lcm 1 computed, 1 used";
        const { asked, texts } = recording(request => whole(request) ? budget : undefined);
        const run = withMembersUnread(() => runBuild(seam, options));
        const asked_then = JSON.stringify(seam);
        seam.setpoint.items_per_second = seam.setpoint.items_per_second as number + 1;
        let thrown: unknown;
        try {
            void run.final_history;
        } catch (error) {
            thrown = error;
        }
        expect(asked).toHaveLength(2);
        expect(texts[1]).toBe(JSON.stringify({ config: asked[0].config, options: asked[0].options, members: asked[1].members }));
        expect(whole(asked[1])).toBe(true);
        expect(thrown).toBeInstanceOf(ClockWindowCycleLimitError);
        expect((thrown as ClockWindowCycleLimitError).arithmetic?.config_json).toBe(asked_then);
    });
});

describe("where the histories are asked at once", () => {
    test("the loop rule is the one alwaysEnabledInserters applies, on every sample", async () => {
        for (const file of Object.values(config_paths)) {
            const config = await loadConfigFromFile(file) as Config;
            const loop = alwaysEnabledInserters(createEntityRegistryFromConfig(config)).length > 0;
            expect(historiesAskedAtOnce(config), file).toBe(loop || config.setpoint.counts === "destroyed");
        }
    });

    test("a loop config asks the whole request at once, a config without a loop leaves it unread", async () => {
        const loop = await bacteria();
        expect(historiesAskedAtOnce(loop)).toBe(true);
        const { asked } = recording();
        withMembersUnread(() => firstClockSpan(loop, openWindows(loop, 212), SUBTICK, logger(), { factorio_states: false }));
        expect(asked.map(whole)).toEqual([false, true]);
        const plain = await metallurgic();
        asked.length = 0;
        withMembersUnread(() => firstClockSpan(plain, openWindows(plain, 212), SUBTICK, logger(), { factorio_states: false }));
        expect(asked.map(whole)).toEqual([false]);
    });

    test("a whole request the core refuses throws where it threw before (a destroyed target)", async () => {
        const config = await loadConfigFromFile(config_paths.IRON_ORE_VOIDER_400_EXACT_SPEED) as Config;
        expect(config.setpoint.counts).toBe("destroyed");
        const refused = "final_history: windowsOfThePlanWhereInsertersRunFree: inserter:1 is left always enabled under a destroyed target";
        const { asked } = recording(request => whole(request) ? refused : undefined);
        let thrown: unknown;
        try {
            withMembersUnread(() => firstClockSpan(config, openWindows(config, 212), SUBTICK, logger(), { factorio_states: false }));
        } catch (error) {
            thrown = error;
        }
        // as before: the unread ask answered, then the whole ask refused while the span is copied
        expect(asked.map(whole)).toEqual([false, true]);
        expect(thrown).toBeInstanceOf(Error);
        expect((thrown as Error).message).toBe(refused);
    });

    test("a final history the core refuses on a loop config throws where it threw before (`answerRefusalOf`)", async () => {
        const config = await bacteria();
        const refused = "a planned transfer of no item";
        const { asked } = recording(undefined, (request, answer) => {
            if (whole(request)) answer.final_history = { refused };
        });
        let thrown: unknown;
        try {
            withMembersUnread(() => firstClockSpan(config, openWindows(config, 212), SUBTICK, logger(), { factorio_states: false }));
        } catch (error) {
            thrown = error;
        }
        expect(asked.map(whole)).toEqual([false, true]);
        expect(thrown).toBeInstanceOf(SimulatorExecutionError);
        expect((thrown as Error).message).toBe(`final_history refused: ${refused}`);
    });

    test("a run the memo keeps on a loop config is asked whole at the run, as before", async () => {
        const config = await bacteria();
        const windows = openWindows(config, 212);
        const { asked } = recording();
        withRunMemo(() => {
            withMembersUnread(() => runClockOnBuild(config, windows, 213, logger(), { factorio_states: false }));
            expect(asked.map(whole)).toEqual([false, true]);
            withMembersUnread(() => runClockOnBuild(config, windows, 213, logger(), { factorio_states: false }));
            expect(asked).toHaveLength(2);
        }, 0, Number.MAX_SAFE_INTEGER);
    });
});

describe("a history read after the job that made the run is gone", () => {
    test("a backend installed since: refused, and nothing reaches the new job", async () => {
        const config = await metallurgic();
        const { asked } = recording();
        const span = withMembersUnread(() => firstClockSpan(config, openWindows(config, 212), SUBTICK, logger(), { factorio_states: false }));
        const later: string[] = [];
        installRunBackend({ core: { run(request) { later.push(request); return JSON.stringify({ ok: false, refused: "test: another job", panic: false }); } } });
        expect(() => span.transfer_history).toThrow(SimulatorExecutionError);
        expect(() => span.transfer_history).toThrow("The simulator job that made this run is gone.");
        expect(later).toHaveLength(0);
        expect(asked).toHaveLength(1);
    });

    test("the same owner closed and opened again (core-node.ts `invalidate`): refused, and nothing reaches it", async () => {
        const config = await metallurgic();
        const { asked, backend } = recording();
        const span = withMembersUnread(() => firstClockSpan(config, openWindows(config, 212), SUBTICK, logger(), { factorio_states: false }));
        replaceOwnedRunBackend(backend, backend);
        expect(() => span.transfer_history).toThrow("The simulator job that made this run is gone.");
        expect(asked).toHaveLength(1);
    });
});

/** A generation's work and its log: under the maker log a run is asked as it is without it, and the shadow reads every warm-up it steps */
describe("under the maker log", () => {
    const logged = <T>(work: () => T) => {
        const events: MakerLogEvent[] = [];
        const result = withMakerLog(event => { events.push(event); }, work);
        return { result, events };
    };
    const shadowRows = (events: readonly MakerLogEvent[]) => events.find(event => event.event === "shadow")?.rows;
    type Runs = { maker: string | null; purpose: string; runs: number; loop?: string };
    const warmUps = (events: readonly MakerLogEvent[]) =>
        (events.find(event => event.event === "ticks")!.rows as Runs[]).filter(row => row.loop === "warmup_step");
    /** The runs by maker and purpose: the shadow's rows of one maker and purpose add up to the runs of its `warmup_step` rows */
    const runsOf = (rows: unknown) => {
        const by = new Map<string, number>();
        for (const row of rows as Runs[]) by.set(`${row.maker}/${row.purpose}`, (by.get(`${row.maker}/${row.purpose}`) ?? 0) + row.runs);
        return [...by].sort(([a], [b]) => (a < b ? -1 : 1));
    };
    const span = (config: Config) => firstClockSpan(config, openWindows(config, 212), SUBTICK, logger(), { factorio_states: false });

    test("a run whose histories nothing reads sends the request it sends without the log, unread", async () => {
        const config = await metallurgic();
        const quiet = recording();
        withMembersUnread(() => span(config));
        const quiet_texts = [...quiet.texts];
        const log = recording();
        logged(() => withMembersUnread(() => span(config)));
        expect(log.texts).toEqual(quiet_texts);
        expect(log.asked).toHaveLength(1);
        expect(whole(log.asked[0])).toBe(false);
    });

    test("a history read asks the whole request once, as without the log, and the shadow counts both warm-ups", async () => {
        const config = await metallurgic();
        const eager = logged(() => span(config));
        const quiet = recording();
        void withMembersUnread(() => span(config)).transfer_history;
        const quiet_texts = [...quiet.texts];
        const log = recording();
        const read = logged(() => withMembersUnread(() => span(config)).transfer_history);
        expect(log.texts).toEqual(quiet_texts);
        expect(log.asked.map(whole)).toEqual([false, true]);
        expect(shadowRows(read.events)).toBeDefined();
        // the whole request steps its warm-up again: two warm-ups, and the shadow reads each (MAKER-LOG.md `shadow`)
        expect(runsOf(shadowRows(read.events)!)).toEqual(runsOf(warmUps(read.events)));
        expect(runsOf(warmUps(read.events))).toEqual(runsOf(warmUps(eager.events)).map(([key, runs]) => [key, 2 * runs]));
    });

    test("the shadow counts every warm-up the ticks count, a history read on a one-machine gear build", () => {
        const config = gearConfig();
        const windows = new Map([["inserter:1", [OpenRange.from(0, 383)]], ["inserter:2", [OpenRange.from(0, 383)]]]);
        const log = recording();
        const read = logged(() => void withMembersUnread(() => firstClockSpan(config, windows, 384, logger(), { factorio_states: false })).transfer_history);
        expect(log.asked.map(whole)).toEqual([false, true]);
        expect(runsOf(warmUps(read.events))).not.toEqual([]);
        expect(runsOf(shadowRows(read.events)!)).toEqual(runsOf(warmUps(read.events)));
    });
});

/** One copy of a gear build: an iron plate lane into an assembler, its gears into a chest */
function gearConfig(): Config {
    return ConfigSchema.parse({
        setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 2.5, copies: 1, copy_offset: { x: 4, y: 0 } },
        machines: [{ id: 1, recipe: { name: "iron-gear-wheel", quality: "normal" }, productivity: 0, crafting_speed: 1.25, position: { x: 0.5, y: -2 } }],
        inserters: [
            { id: 1, source: { type: "belt", id: 1 }, sink: { type: "machine", id: 1 }, stack_size: 16, position: { x: 0.5, y: 0.5 } },
            { id: 2, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 1 }, stack_size: 16, position: { x: 1.5, y: -4 } },
        ],
        belts: [{ id: 1, type: "turbo-transport-belt", lanes: [{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 4, lane_end: { kind: "infinite" } }, { ingredient: null, stack_size: 4 }] }],
        chests: [{ type: "buffer-chest", id: 1, storage_size: 4800, item_filter: { name: "iron-gear-wheel", quality: "normal" } }],
        overrides: { derive_clock_windows: false },
    }) as Config;
}
