import { describe, expect, it } from "vitest";
import { didParseJsonConfiguration } from "../../config/json-configuration";
import { ConfigSchema, type Config } from "../../config/schema";
import { CollectingLogger } from "../../common/logger";
import { OpenRange } from "../../data-types";
import { openNativeSession } from "../../node";
import { generateQuietClockAlternatives } from "../alternatives/alternatives";
import { withMakerLog, type MakerLogEvent } from "../run-log/maker-log";
import { withTickLedger } from "../run-log/tick-ledger";
import { clockSeamInputs } from "../trial/trial-core";
import { currentRunBackend, currentRunMemo } from "./run-backend";
import { currentReusableShortStarts, withQuietSampledStarts } from "./run-memo";
import { ShortStartMemo } from "./short-start-memo";
import { measureSampledStart, measureShortStart, trialRunOf } from "./unclocked-run-build";

/**
 * The maker log reads a generation and changes none of it: the start-phase checks a quiet generation keeps and hands out
 * again (`measureShortStart`, `measureSampledStart`, and the memos `generateQuietClockAlternatives` opens) are kept and
 * handed out the same with the log on. Each side asks a fresh native session, so the core's own cache answers neither.
 */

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

const CYCLE = 384;
const windows = () => new Map([["inserter:1", [OpenRange.from(0, CYCLE - 1)]], ["inserter:2", [OpenRange.from(0, CYCLE - 1)]]]);

/** The start-phase run of the gear build at a main counter offset: the seam inputs of `trial.ts`'s short start check */
const startOf = (offset: number) => clockSeamInputs(gearConfig(), windows(), CYCLE, new CollectingLogger(),
    { factorio_states: false, main_clock_shift: offset, without_output_lines: true });

/**
 * The sampled main-counter start of the gear build, with whole lines. `trial.ts` passes the inputs before the seam
 * (`clockBuildInputs`); `measureSampledStart` applies the seam's start rule to these again, which changes nothing
 */
const sampledStartOf = (offset: number) => clockSeamInputs(gearConfig(), windows(), CYCLE, new CollectingLogger(),
    { factorio_states: false, main_clock_shift: offset });

/** The start memos open where a request is asked: the sampled main-counter starts and the short start checks a quiet generation keeps */
interface Asked<T> { result: T; requests: string[]; stepped: number; reused: number; memos: Set<string> }

const memosOpen = () => `sampled starts ${currentRunMemo()?.sampled_starts !== undefined}, short starts ${currentReusableShortStarts() !== undefined}`;

/** The work at the core's boundary: every request asked of a fresh native session, and the loop ticks its answers stepped or took from a kept warm-up */
function asked<T>(work: () => T): Asked<T> {
    const close = openNativeSession();
    const backend = currentRunBackend()!;
    const original = backend.core;
    const requests: string[] = [];
    const memos = new Set<string>();
    let stepped = 0;
    let reused = 0;
    const read = (text: string) => {
        const answer = JSON.parse(text) as { ok?: boolean; loop_ledger?: Record<string, { stepped?: number; warmup_reused?: number } | null> };
        if (answer.ok) for (const loop of Object.values(answer.loop_ledger ?? {})) {
            stepped += loop?.stepped ?? 0;
            reused += loop?.warmup_reused ?? 0;
        }
        return text;
    };
    backend.core = {
        run: request => { requests.push(request); memos.add(memosOpen()); return read(original.run(request)); },
    };
    try {
        return { result: work(), requests, stepped, reused, memos };
    } finally {
        backend.core = original;
        close();
    }
}

/** The same work with the maker log on: its sink, and the ledger the log opens (which reads shadows) */
function logged<T>(work: () => T): Asked<T> & { events: MakerLogEvent[] } {
    const events: MakerLogEvent[] = [];
    return { ...asked(() => withMakerLog(event => { events.push(event); }, work)), events };
}

/** The quiet side as a quiet blast job runs it: its ledger does not read shadows */
const quietly = <T>(work: () => T) => asked(() => withTickLedger(() => {}, work, { read_shadows: false }));

/**
 * A request as a quiet generation asks it: the maker log's one-copy run also records its timetable, marked as the log's
 * (`log_timetable`), and the core counts it as the same run without it
 */
function quietForm(request: string): string {
    const asked = JSON.parse(request) as { options: string };
    const options = JSON.parse(asked.options) as Record<string, unknown>;
    if (options.log_timetable === true) {
        delete options.record_timetable;
        delete options.log_timetable;
    }
    return JSON.stringify({ ...asked, options: JSON.stringify(options) });
}

/** The same result from the same requests, with the same start memos open */
function expectSameRuns<T>(quiet: Asked<T>, log: Asked<T>) {
    expect(log.result).toEqual(quiet.result);
    expect([...log.memos], "the start memos open").toEqual([...quiet.memos]);
    expect(log.requests.length, "requests asked").toBe(quiet.requests.length);
    const first = log.requests.findIndex((request, index) => quietForm(request) !== quiet.requests[index]);
    expect(first === -1 ? null : { first, quiet: JSON.parse(quiet.requests[first] ?? "{}").options, log: JSON.parse(log.requests[first]).options },
        "the first request asked otherwise").toBeNull();
}

function expectSameWork<T>(quiet: Asked<T>, log: Asked<T>) {
    expectSameRuns(quiet, log);
    expect(log.stepped).toBe(quiet.stepped);
}

describe("the maker log keeps the start-phase checks a quiet generation keeps", () => {
    it("hands out a short start check again, as with the log off (`measureShortStart`)", () => {
        const twice = () => {
            const memo = new ShortStartMemo<ReturnType<typeof trialRunOf>["stability_check"]>();
            return [0, 0].map(offset => measureShortStart(memo, ...startOf(offset), offset, run => trialRunOf(run()).stability_check));
        };
        const quiet = quietly(twice);
        // the second check is the first one handed out again: one run asked
        expect(quiet.requests).toHaveLength(1);
        expect(quiet.stepped).toBeGreaterThan(0);
        expectSameWork(quiet, logged(twice));
    });

    it("hands out a sampled main-counter start again, as with the log off (`measureSampledStart`)", () => {
        const twice = () => withQuietSampledStarts(() => {
            const owner = {};
            return [true, false].map(save => measureSampledStart(...sampledStartOf(30), { owner, save, enable_windows: windows(), offset: 30 }));
        });
        const quiet = quietly(twice);
        expect(quiet.requests).toHaveLength(1);
        expect(quiet.stepped).toBeGreaterThan(0);
        expectSameWork(quiet, logged(twice));
    });

    it("lists the same clocks with the same runs, as with the log off (`generateQuietClockAlternatives`)", () => {
        // as the command's JSON loader returns it: the command keeps its start checks only for a configuration it parsed
        const generate = () => {
            const configuration = gearConfig();
            didParseJsonConfiguration(configuration);
            return generateQuietClockAlternatives(configuration);
        };
        const quiet = quietly(generate);
        const log = logged(generate);
        expect(quiet.result.alternatives.length).toBeGreaterThan(0);
        // the command's own generation keeps its start checks: both memos are open for every request
        expect([...quiet.memos]).toEqual(["sampled starts true, short starts true"]);
        expect(log.events.length).toBeGreaterThan(0);
        // at which tick a clock came depends on the warm-ups taken over, which the log's side does not do (below)
        const { ticks: _arrival, ...note } = quiet.result.find_note!, { ticks: _logged_arrival, ...logged_note } = log.result.find_note!;
        expectSameRuns({ ...quiet, result: { ...quiet.result, find_note: note } }, { ...log, result: { ...log.result, find_note: logged_note } });
        // The two sides may simulate different ticks. The log's one-copy run records its timetable from its start, so it cannot
        // go on from a warm-up that an earlier run made without one, where the quiet run does. It then simulates that warm-up
        // again: what it steps more is what the quiet side took over.
        expect(log.stepped + log.reused).toBe(quiet.stepped + quiet.reused);
        expect(quiet.reused).toBeGreaterThan(0);
        expect(log.reused).toBeLessThanOrEqual(quiet.reused);
    }, 600_000);
});
