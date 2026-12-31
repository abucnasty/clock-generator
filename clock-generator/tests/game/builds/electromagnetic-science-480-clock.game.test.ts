import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { encodeBlueprintFile } from "../../../src/blueprints/serde";
import { recordInFactorio } from "../../../src/harness/factorio-harness";
import { scheduledInserterIds } from "../../../src/harness/factorio-harness-blueprint";
import { generateClockAlternatives } from "../../../src/crafting/alternatives/alternatives";
import { composeProbeSource } from "../helpers/probe-source";
import { clockHash } from "../../../src/crafting/clock/clock-identity";
import { runHolds } from "./clock-controls";
import { EM480, em480Fixture } from "./electromagnetic-science-480-clock-fixtures";
import { writeEm480Replay } from "./electromagnetic-science-480-output-belt-replay";
import { runSummary } from "./pickup-clock-capture";
import { selectedBeforeLastStep } from "../../crafting/backward-scheduling-test-helpers";

const probe = path.join(__dirname, "electromagnetic-science-480-clock-probe.lua");
const values = <T>(value: T[] | Record<string, T> | undefined): T[] => Object.values(value ?? {});
const sum = (items: number[]) => items.reduce((total, count) => total + count, 0);
const quiet = { log() {}, info() {}, warn() {}, error() {}, debug() {} };
type Mode = "audit" | "warm" | "staged" | "unclocked";
type ProbeInfo = {
    mode: Mode; factorio: string; ticks: number; started_tick: number; finished_tick: number;
    belt_stack_size_bonus: number; research_unchanged: boolean; combinators: number; problems: string[];
    arms: {id: number; unit: number; role: string}[];
    pieces: {entity: number; lines: {id: string; index: number; length: number}[]}[];
    terminals: string[];
    terminal_cycles: {tick: number; lanes: number[]; hands: number[]; dropped: number[]}[];
    blocked_wait_hands: number; wait_ticks: number; chest_nonempty_ticks: number; full_output_ticks: number;
    put_ons?: [number, string, number, number, number][];
};

test("electromagnetic science 480 scaffold and output belts", async context => {
    const audit = process.env.EM480_AUDIT_ONLY === "1", unclocked = process.env.EM480_UNCLOCKED === "1";
    const factorio = process.env.FACTORIO_PATH, save = process.env.FACTORIO_HARNESS_SAVE;
    const capture = process.env.EM480_CAPTURE_DIR;
    context.skip(!capture && (!factorio || !save), "Factorio harness is not configured");
    if (!capture || !path.isAbsolute(capture) || !factorio || !save) throw new Error("An absolute EM480_CAPTURE_DIR and Factorio harness are required");
    if (audit && unclocked) throw new Error("Choose audit or unclocked mode");
    fs.mkdirSync(capture, {recursive: true});
    const {config, scaffold, mapping, graph} = await em480Fixture();
    const scheduled = mapping.inserters.filter(arm => arm.role !== "feeder").map(arm => arm.id);
    const generated = unclocked ? undefined : generateClockAlternatives(config, {logger: quiet});
    const selected = generated && selectedBeforeLastStep(generated);
    const native = selected?.result;
    const exported = native?.subtick ?? native;
    if (!unclocked && (!native || !exported)) throw new Error("The generator selected no clock");
    const clock = exported && {blueprint: encodeBlueprintFile({blueprint: exported.blueprint}), schedule: exported.schedule};
    if (selected && native && exported) {
        expect(selected.id).toBe("takt_batches");
        expect(selected.verdict).toBe("stable");
        expect(selected.assessment.items_per_second).toBe(EM480.rate);
        expect(native.subtick?.clock.window_cycle_ticks ?? native.simulation_duration.ticks).toBe(EM480.cycle);
        expect(clockHash(exported)).toBe(EM480.clockHash);
        expect(scheduledInserterIds(exported.schedule)).toEqual(scheduled);
    }

    async function record(mode: Mode, ticks: number) {
        const directory = path.join(capture!, mode);
        fs.mkdirSync(directory);
        const work = path.join(directory, "game");
        const staged = mode === "staged";
        const {build, start, recording} = await recordInFactorio({
            factorio: factorio!, save: save!, config, blueprint: scaffold, clock,
            out: path.join(directory, "recording.json"), work_dir: work,
            ticks, warmup_ticks: mode === "audit" ? 800 : staged ? 0 : 3600,
            ...(staged ? {staged_start: {trial_build_ticks: 600, saturation_cap_ticks: 2400}} : {record_at_once: true}),
            ...(mode === "warm" && {settle_ticks: 18001}),
            lua: composeProbeSource(probe, {mode, ticks, mapping, item: EM480.item, rate: EM480.rate, cycle: EM480.cycle}),
            unclocked: mode === "unclocked", seed: [], game_speed: 1000, watch: false, cache: false, timeout_seconds: 900, log() {},
        });
        fs.writeFileSync(path.join(directory, "harness.json"), JSON.stringify({build, start, sample_count: recording.sample_count}, null, 2) + "\n");
        const files = path.join(work, "script-output", "em480");
        for (const name of ["info.json", "output-belt.txt", "inserters.txt", "terminal-lanes.json", "steady.json"]) {
            const file = path.join(files, name);
            if (fs.existsSync(file)) fs.copyFileSync(file, path.join(directory, name));
        }
        const info = JSON.parse(fs.readFileSync(path.join(directory, "info.json"), "utf8")) as ProbeInfo;
        expect(values(build.failed as Record<string, unknown>)).toEqual([]);
        const added = staged ? values((start.staged as {placed: unknown[]}).placed).length : 0;
        expect(Number(build.built) + added).toBe(mapping.entities);
        expect(build.removed_clock_combinators).toBe(0);
        expect(build.clocked_inserters).toBe(0);
        expect(info.factorio).toBe("2.1.24");
        expect(info.belt_stack_size_bonus).toBe(3);
        expect(values(info.problems)).toEqual([]);
        expect(info.research_unchanged).toBe(true);
        expect(recording.sample_count).toBe(ticks);
        expect(info.finished_tick - info.started_tick).toBe(ticks);
        expect(info.chest_nonempty_ticks).toBe(0);
        expect(info.pieces).toHaveLength(90);
        expect(info.pieces.flatMap(piece => piece.lines.map(line => [line.id, line.length]))).toEqual(
            mapping.belts.flatMap(belt => belt.lines.map(line => [line.id, line.length])),
        );
        expect(info.terminals).toEqual(graph.terminal_lanes.map(lane => lane.line));
        if (mode !== "unclocked") {
            const attached = start.clock as {
                wired: {inserter: number; unit_number: number}[];
                not_clocked: {unit_number: number; red: number; green: number}[];
            };
            const wired = values(attached.wired);
            expect(wired.map(row => row.inserter).sort((a, b) => a - b)).toEqual(scheduled);
            const by_id = new Map(info.arms.map(row => [row.id, row.unit]));
            for (const row of wired) expect(row.unit_number, `wired inserter ${row.inserter}`).toBe(by_id.get(row.inserter));
            const feeders = info.arms.filter(row => row.role === "feeder").map(row => row.unit);
            expect(values(attached.not_clocked).map(row => [row.unit_number, row.red, row.green]).sort((a, b) => a[0] - b[0]))
                .toEqual(feeders.sort((a, b) => a - b).map(unit => [unit, 0, 0]));
        }
        return {directory, info};
    }

    if (audit) {
        const {info} = await record("audit", EM480.cycle);
        expect(info.terminal_cycles).toHaveLength(1);
        expect(info.terminal_cycles[0].lanes.every(count => count > 0)).toBe(true);
        return;
    }
    if (unclocked) {
        const {directory, info} = await record("unclocked", 7200);
        const items = sum(info.terminal_cycles.flatMap(row => row.lanes));
        fs.writeFileSync(path.join(directory, "rate.json"), JSON.stringify({items_per_second: items * 60 / info.ticks}) + "\n");
        return;
    }

    const warm = await record("warm", EM480.warmTicks);
    const items = sum(warm.info.terminal_cycles.flatMap(row => row.lanes));
    const items_per_second = items * 60 / warm.info.ticks;
    fs.writeFileSync(path.join(warm.directory, "rate.json"), JSON.stringify({items_per_second}) + "\n");

    const staged = await record("staged", EM480.stagedTicks);
    writeEm480Replay(staged.directory, config, staged.info.pieces, staged.info.put_ons ?? []);

    const summary = runSummary(JSON.parse(fs.readFileSync(path.join(warm.directory, "steady.json"), "utf8")).protocol,
        {generationVerdict: selected!.verdict, target: EM480.rate, period: EM480.cycle});
    fs.writeFileSync(path.join(warm.directory, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
    expect(items_per_second).toBe(EM480.rate);
    expect(runHolds(summary), JSON.stringify(summary)).toBe(true);
    for (const {info} of [warm, staged]) {
        expect(info.blocked_wait_hands, `${info.mode}: hands past free cadence`).toBe(0);
        expect(info.wait_ticks, `${info.mode}: ticks past free cadence`).toBe(0);
    }
    expect(warm.info.full_output_ticks).toBe(0);
    expect(warm.info.terminal_cycles).toHaveLength(11);
    for (const cycle of warm.info.terminal_cycles) {
        expect(cycle.lanes, `terminal counts at tick ${cycle.tick}`).toEqual([704, 704, 704, 704]);
        expect(cycle.hands, `output swings at tick ${cycle.tick}`).toEqual(Array(16).fill(11));
        expect(cycle.dropped, `inserter output at tick ${cycle.tick}`).toEqual(Array(16).fill(176));
    }
}, 2_700_000);
