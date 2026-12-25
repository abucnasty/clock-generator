import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { gearsOfThree } from "../../../tests/configs/gears-of-three";
import { isolatedPair } from "../../../tests/configs/isolated-output-swing-pair";
import type { Config } from "../../config";
import { parseConfigFromObject } from "../../config/config-browser";
import { openNativeSession } from "../../node";
import { automationRow } from "../../test-data/automation-row";
import { generateClockAlternatives } from "../alternatives/alternatives";
import { active_smaller_time_study_allowance } from "../alternatives/alternatives-types";
import { generateStaged } from "../alternatives/staged";
import { stagedCaptureOn } from "../alternatives/staged-capture";
import { currentRegionScope, withRegionScope, type RegionScope } from "../candidates/region-lift";
import { currentLaneFeeders } from "../shared-lanes/copies-verdict";
import { quiet } from "../generate-blueprint-test-helpers";
import { generateClockForConfig } from "../generate/generate-clock";
import { activeOutputSwingPass, withOutputSwingPass } from "../generate/output-swing-pass";
import { currentBuildRegions } from "../graph/build-regions";
import { toPortable } from "../sequence/compact-history";
import { disturbanceTrialVerdictOf } from "../trial/trial";
import { outputSwingLimitOf } from "./output-swing-limit";
import { backendTaskActive, currentRunBackend, currentRunMemo, freshRunBackend, installRunBackend, withMembersUnread, withRunBackend, type RunBackend } from "./run-backend";
import { withRunMemo } from "./run-memo";
import { runBuild } from "./unclocked-run-build";

/**
 * Whether a run of the engine leaves state behind for another. Each piece of work is compared with the same work made alone in a
 * process of its own, where nothing ran before: the same result, from the same requests in the same order.
 */

const engine = { createHash, generateClockAlternatives, generateStaged, openNativeSession, parseConfigFromObject, currentRunBackend, toPortable, withRegionScope };
type Engine = typeof engine;

interface Work { config: unknown; kind: "ordinary" | "staged"; deeper?: boolean; in_region?: boolean }
/** A native session whose requests are kept. The `other` one says of each loss trial that the build got back from it a bin later */
interface Session { backend: RunBackend; asked: string[]; fault?: (asked: number) => string | undefined; close: () => void }

// The next two functions run in the other process too, from their text: they read nothing but what they are given.
function openSession(engine: Engine, other: boolean): Session {
    const close = engine.openNativeSession();
    const backend = engine.currentRunBackend()!;
    const { core } = backend;
    const session: Session = { backend, asked: [], close };
    backend.core = { run(request) {
        session.asked.push(request);
        const answer = session.fault?.(session.asked.length) ?? core.run(request);
        return other ? answer.replace(/(?<="recovered_after_bins":)\d+/g, bins => String(Number(bins) + 1)) : answer;
    } };
    return session;
}

function perform(engine: Engine, session: Session, work: Work, onProgress: (progress: { completed: number; detail?: string }) => void = () => {}) {
    const hash = (text: string) => engine.createHash("sha256").update(text).digest("hex");
    const logger = { log() {}, warn() {}, error() {}, debug() {} };
    // a new object for each work, as the other process reads it
    const config = engine.parseConfigFromObject(JSON.parse(JSON.stringify(work.config)));
    const before = session.asked;
    session.asked = [];
    try {
        const generate = () => work.kind === "staged"
            ? engine.generateStaged(config, { logger, onProgress, stages: "find", policy: { version: "fio-1" } })
            : engine.generateClockAlternatives(config, { logger, onProgress, ...(work.deeper && { search_stage: "improve" as const }) });
        // a group's generation reads of the scope that it is open, and more only in a stagger step, which these builds have none of
        const result = work.in_region ? engine.withRegionScope({} as RegionScope, generate) : generate();
        const listed = "legacy" in result ? result.legacy : result;
        // the numbers of the reasons are the process's own, in the order it first met them (state/reason-table.ts): read as their texts
        const text = JSON.stringify(result, (key, value) => key.endsWith("state_transition_history") ? engine.toPortable(value)
            : ArrayBuffer.isView(value) ? (value as Uint32Array).join() : value);
        return { clocks: listed.alternatives.map(clock => `${clock.id}: ${clock.verdict}`), pool: "pool" in result ? result.pool.length : null,
            result: hash(text), requests: session.asked.length, asked: hash(session.asked.join("\n")) };
    } finally {
        session.asked = before;
    }
}
type Outcome = ReturnType<typeof perform>;

const dist = path.resolve(__dirname, "../../../dist");
const alone_script = `
    require("./data/factorio-data-file");
    const engine = Object.assign({}, ...["node:crypto", "./crafting/alternatives/alternatives", "./crafting/alternatives/staged", "./node",
        "./config/config-browser", "./crafting/plan/run-backend", "./crafting/candidates/region-lift", "./crafting/sequence/compact-history"].map(name => require(name)));
    const openSession = ${openSession.toString()};
    const perform = ${perform.toString()};
    const { work, other } = JSON.parse(process.env.WORK);
    process.stdout.write(JSON.stringify(perform(engine, openSession(engine, other), work)));`;

const made_alone = new Map<string, Promise<Outcome>>();
/** What the work gives in a process that made nothing before it */
function alone(work: Work, other = false): Promise<Outcome> {
    const key = JSON.stringify({ work, other });
    if (!made_alone.has(key)) {
        made_alone.set(key, promisify(execFile)(process.execPath, ["-e", alone_script], { cwd: dist, env: { ...process.env, WORK: key } })
            .then(({ stdout }) => JSON.parse(stdout) as Outcome));
        // an error is the test's that asks for it
        made_alone.get(key)!.catch(() => {});
    }
    return made_alone.get(key)!;
}

/** Everything of the running generation that a module lets a caller read */
const state = () => {
    const allowance = active_smaller_time_study_allowance;
    return { backend: currentRunBackend(), task: backendTaskActive(), memo: currentRunMemo(),
        feeders: currentLaneFeeders(), regions: currentBuildRegions(), region: currentRegionScope(), staged: stagedCaptureOn(),
        allowance, spent: allowance && JSON.stringify([allowance.decided, [...allowance.tried], allowance.active_maker, allowance.pending !== undefined]) };
};

/** Makes the work, then finds the state as it was before it, however it ended */
function leavingNothing<T>(work: () => T): T {
    const before = state();
    try {
        return work();
    } finally {
        const after = state();
        for (const key of Object.keys(before) as (keyof typeof before)[]) expect(after[key], key).toBe(before[key]);
    }
}

const sessions: Session[] = [];
const open = (other = false) => {
    const session = openSession(engine, other);
    sessions.push(session);
    return session;
};
const make = (session: Session, work: Work, onProgress?: Parameters<typeof perform>[3]) => leavingNothing(() => perform(engine, session, work, onProgress));

afterEach(() => {
    try {
        for (const session of sessions.splice(0).reverse()) session.close();
    } finally {
        installRunBackend(undefined);
    }
    expect([currentRunMemo(), currentLaneFeeders(), active_smaller_time_study_allowance, stagedCaptureOn(), currentRegionScope()])
        .toEqual([undefined, undefined, undefined, false, undefined]);
});

const works = {} as Record<"gears" | "row" | "deep_gears" | "slow_gears" | "staged_gears" | "staged_row", Work>;
const inRegion = (work: Work): Work => ({ ...work, in_region: true });
let gears: Config;

beforeAll(async () => {
    gears = await gearsOfThree();
    // two copies on one lane, which chests outside the build fill: the generation has feeders of its lanes
    const row = automationRow({ machines: 1, pitch: 9, copies: 2, copy_offset: { x: 9, y: 0 }, items_per_second: 40, feeders: true });
    row.inserters.slice(0, 4).forEach((feeder, index) => { Object.assign(feeder.sink, { drop: { lane: index < 2 ? 1 : 2, position: index % 2 } }); });
    works.gears = { config: gears, kind: "ordinary" };
    works.row = { config: row, kind: "ordinary" };
    works.deep_gears = { config: gears, kind: "ordinary", deeper: true };
    works.slow_gears = { config: { ...gears, setpoint: { ...gears.setpoint, items_per_second: 1.2 } }, kind: "ordinary", deeper: true };
    works.staged_gears = { ...works.gears, kind: "staged" };
    works.staged_row = { ...works.row, kind: "staged" };
    // started side by side here, so that the tests wait little for them
    for (const work of [...Object.values(works), ...[works.gears, works.row, works.deep_gears, works.slow_gears].map(inRegion)]) void alone(work);
});

type Name = keyof typeof works;
const both = (pairs: [Name, Name][]) => pairs.flatMap(([one, two]) => [[one, two], [two, one]] as [Name, Name][]);

describe("one run after another in one session", () => {
    it.each(([
        ["gears", "row", "gears"], ["row", "gears", "row"],
        ["row", "staged_gears", "row"], ["staged_gears", "row", "staged_gears"],
        ["staged_row", "staged_gears"], ["staged_gears", "staged_row"],
    ] as Name[][]).map(names => [names.join(", then "), names] as const))("%s", async (_, names) => {
        const session = open();
        for (const name of names) expect(make(session, works[name]), name).toEqual(await alone(works[name]));
    });
});

/** Calls `work` once: before the first clock of a generation (`after` 0), or between two clocks after it */
function onceAfter(after: number, work: () => void) {
    let done = false;
    return { hook: ({ completed, detail }: { completed: number; detail?: string }) => {
        if (done || completed < after || detail !== undefined) return;
        done = true;
        work();
    }, done: () => done };
}

describe("a run inside another one", () => {
    it.each<[Name, Name, number]>([
        ["gears", "row", 2], ["row", "gears", 2],
        ["deep_gears", "slow_gears", 2], ["slow_gears", "deep_gears", 2],
        ["staged_gears", "row", 0], ["staged_row", "gears", 0],
    ])("%s, with %s inside as a cut region runs it, after %i clocks", async (outer, inner, after) => {
        const session = open();
        const inside_alone = await alone(inRegion(works[inner]));
        const { hook, done } = onceAfter(after, () => {
            const inside = make(session, inRegion(works[inner]));
            // a staged generation keeps a log, and so the runs in it record a timetable: other requests, the same answers
            expect(inside).toEqual(outer.startsWith("staged") ? { ...inside_alone, asked: inside.asked } : inside_alone);
        });
        const made = make(session, works[outer], hook);
        expect(done()).toBe(true);
        const expected = await alone(works[outer]);
        // the ledger of a staged result counts the ticks of all work inside it
        expect(made).toEqual(outer.startsWith("staged") ? { ...expected, result: made.result } : expected);
    });

    it.each(both([["gears", "row"]]))("%s, with %s inside and no region, in a memo that keeps every run: each has its own answers", async (outer, inner) => {
        const session = open();
        const made: [Name, Outcome][] = [];
        const { hook } = onceAfter(2, () => { made.push([inner, make(session, works[inner])]); });
        withRunMemo(() => {
            made.push([outer, make(session, works[outer], hook)]);
            // both builds are in the memo now
            for (const name of [inner, outer]) made.push([name, make(session, works[name])]);
        }, 0);
        for (const [at, [name, outcome]] of made.entries()) {
            const { clocks, result, requests } = await alone(works[name]);
            expect(outcome, name).toMatchObject({ clocks, result });
            if (at >= 2) expect(outcome.requests, name).toBeLessThan(requests / 2);
        }
    });
});

const answers = {
    "is refused": undefined,
    "meets an error of the simulator": () => '{"ok":false,"refused":"the simulator broke","panic":true}',
    "gets no answer": () => { throw new Error("the simulator is gone"); },
};
const ways = Object.keys(answers) as (keyof typeof answers)[];

/** Makes the work fail: by its setpoint, or by what the simulator does from a request on, the first or one among the checks of a clock */
function fail(session: Session, work: Work, way: keyof typeof answers, from: number) {
    const config = work.config as Config;
    const answer = answers[way];
    const failing = answer ? work : { ...work, config: { ...config, setpoint: { ...config.setpoint, items_per_second: 5000 } } };
    let failed = 0;
    session.fault = answer && (asked => { if (asked < from) return undefined; failed++; return answer(); });
    try {
        const attempt = () => make(session, failing);
        // a maker can take a later error for a clock that it cannot make, and the generation goes on without it
        if (from > 1) { try { attempt(); } catch (error) { expect(String(error)).toMatch(/the simulator (broke|is gone)|Incomplete/); } }
        else expect(attempt).toThrow(answer ? /the simulator (broke|is gone)/ : /No clock can hold/);
        if (answer) expect(failed).toBeGreaterThan(0);
    } finally {
        session.fault = undefined;
    }
}

describe.each(ways)("work that %s", way => {
    const starts = way === "is refused" ? [1] : [1, 21];

    it.each<Name>(["gears", "row", "staged_gears"])("at the top (%s) leaves nothing for the work after it", async failing => {
        const session = open();
        for (const from of starts) {
            for (const name of ["row", "gears"] as const) {
                fail(session, works[failing], way, from);
                expect(make(session, works[name]), name).toEqual(await alone(works[name]));
            }
        }
    });

    it.each(both([["gears", "row"]]))("inside %s (%s) leaves nothing for the rest of it or the work after it", async (outer, failing) => {
        const session = open();
        for (const from of starts) {
            const { hook, done } = onceAfter(2, () => fail(session, inRegion(works[failing]), way, from));
            const attempt = () => make(session, works[outer], hook);
            // a request without an answer fails the whole generation, also where the work that asked it is given up
            if (way === "gets no answer") expect(attempt).toThrow("Incomplete simulator report");
            else expect(attempt()).toEqual(await alone(works[outer]));
            expect(done()).toBe(true);
            for (const name of [failing, outer]) expect(make(session, works[name])).toEqual(await alone(works[name]));
        }
    });
});

/** One run of the gears with every inserter always on */
const runAlwaysOn = () => runBuild({ ...gears, inserters: gears.inserters.map(it => ({ ...it, overrides: { ...it.overrides, enable_control: { mode: "ALWAYS" as const } } })) },
    { cold_start: true, window_cycle_ticks: 600, logger: quiet });

it("a scope of unread histories that fails leaves the next run to ask for its histories", () => {
    const { asked } = open();
    runAlwaysOn();
    withMembersUnread(runAlwaysOn);
    expect(() => leavingNothing(() => withMembersUnread(() => { throw new Error("no run"); }))).toThrow("no run");
    runAlwaysOn();
    expect(asked).toHaveLength(3);
    expect(asked[1]).not.toBe(asked[0]);
    expect(asked[2]).toBe(asked[0]);
});

describe("work on another job or backend", () => {
    it.each(both([["gears", "row"]]))("%s, then a fresh job, then %s", async (first, second) => {
        const session = open();
        for (const name of [first, second, second, first]) {
            expect(make(session, works[name])).toEqual(await alone(works[name]));
            expect(freshRunBackend()).toBe(true);
        }
    });

    it.each([[false, true], [true, false]])("backends installed in turn, or lent for a task: each answers its own work (the first is the other one: %s)", async (first, second) => {
        const [installed, lent] = [open(first), open(second)];
        const [one, two] = [await alone(works.gears, first), await alone(works.gears, second)];
        expect(one.result).not.toBe(two.result);
        for (const [owner, expected] of [[installed, one], [lent, two], [installed, one]] as const) {
            installRunBackend(owner.backend);
            expect(make(owner, works.gears)).toEqual(expected);
        }
        // the first is installed, and the second makes one task: the first is back after it, also where the task fails
        expect(leavingNothing(() => withRunBackend(lent.backend, () => make(lent, works.gears)))).toEqual(two);
        expect(() => leavingNothing(() => withRunBackend(lent.backend, () => withRunMemo(() => { throw new Error("stopped"); })))).toThrow("stopped");
        expect(make(installed, works.gears)).toEqual(one);
    });

    it("a backend cannot be installed while a generation runs", async () => {
        const [first, second] = [open(), open(true)];
        installRunBackend(first.backend);
        const { hook, done } = onceAfter(1, () => expect(() => leavingNothing(() => installRunBackend(second.backend))).toThrow(/already active/));
        expect(make(first, works.gears, hook)).toEqual(await alone(works.gears));
        expect(done()).toBe(true);
    });

    it("a backend never answers for the history that a run on the one before left unread", () => {
        const [first, second] = [open(), open(true)];
        installRunBackend(first.backend);
        const [read_in_time, read_late] = [withMembersUnread(runAlwaysOn), withMembersUnread(runAlwaysOn)];
        expect(read_in_time.final_history).toBeDefined();
        installRunBackend(second.backend);
        const asked = second.asked.length;
        expect(() => read_late.final_history).toThrow("The simulator job that made this run is gone.");
        expect(second.asked).toHaveLength(asked);
    });
});

/** What stays today, written down: each name says what leaks */
describe("leaks", () => {
    it.each([[false, true], [true, false]])("an open memo gives an answer of the backend before to work on one installed since (the first is the other one: %s)", (first, second) => {
        const owners = [open(first), open(second)];
        const clock = generateClockForConfig(gears, { logger: quiet, verify_as_built: false, fuel_consumption_view: false, modulo_blueprint: false, factorio_states: false });
        const recovers = () => disturbanceTrialVerdictOf(gears, clock, quiet).disturbance_trial!.recovered_after_window_cycles;
        const on = (owner: Session) => { installRunBackend(owner.backend); return recovers(); };
        const own = [first, second].map(other => other ? 3 : 2);
        expect(owners.map(on)).toEqual(own);
        expect(withRunMemo(() => owners.map(on))).toEqual([own[0], own[0]]);
        expect(owners.map(on)).toEqual(own);
    });

    // A generation inside another one that is no cut region's: only a callback of the caller can make one
    it("a generation inside another one spends its allowance for the smaller Time Study, and the outer one makes none", async () => {
        const session = open();
        const smaller = "time_study_windows_lcm_2: stable";
        const { hook } = onceAfter(0, () => { perform(engine, session, works.slow_gears); });
        const { clocks } = await alone(works.deep_gears);
        expect(clocks).toContain(smaller);
        expect(perform(engine, session, works.deep_gears, hook).clocks).toEqual(clocks.filter(clock => clock !== smaller));
    });

    it("a generation that has spent its allowance for the smaller Time Study leaves none to one inside it", async () => {
        const session = open();
        const smaller = "time_study_windows_lcm_2: unstable";
        let inside: Outcome | undefined;
        const { hook } = onceAfter(5, () => { inside = perform(engine, session, works.slow_gears); });
        expect(perform(engine, session, works.deep_gears, hook)).toEqual(await alone(works.deep_gears));
        const { clocks } = await alone(works.slow_gears);
        expect(clocks).toContain(smaller);
        expect(inside!.clocks).toEqual(clocks.filter(clock => clock !== smaller));
    });

    it("a generation inside a staged one puts its clocks into the pool of the staged one", async () => {
        const session = open();
        let inside: Outcome | undefined;
        const { hook } = onceAfter(0, () => { inside = make(session, works.row); });
        const { pool, clocks } = await alone(works.staged_gears);
        const made = make(session, works.staged_gears, hook);
        expect(made.clocks).toEqual(clocks);
        expect(made.pool).toBeGreaterThanOrEqual(pool! + inside!.clocks.length);
    });

    it("the memo gives a run of one output wait pass to the next pass, which plans by another wait", async () => {
        open();
        const build = await isolatedPair();
        const limit = outputSwingLimitOf(build)!;
        const waitsOf = () => [limit.wait, limit.swing_ticks].map(wait => withOutputSwingPass(build, { limit, wait }, () => {
            expect(activeOutputSwingPass(build)!.wait).toBe(wait);
            return runBuild(build, { logger: quiet }).output_cycle_plan.output_swing_pruning!.wait;
        }));
        expect(waitsOf()).toEqual([limit.wait, limit.swing_ticks]);
        expect(withRunMemo(waitsOf, 0)).toEqual([limit.wait, limit.wait]);
    });
});
