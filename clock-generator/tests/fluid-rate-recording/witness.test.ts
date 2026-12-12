import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const requireScript = createRequire(__filename);
const { witnessLaunch, rotateClock, WITNESS_RELEASE_COUNTER, WITNESS_CIRCUIT_TICKS } = requireScript("../../scripts/fluid-rate-recording/protocol.cjs");
const { validateWitnessCapture } = requireScript("../../scripts/fluid-rate-recording/validate-witness.cjs");

describe("iron output-limit witness plan", () => {
    it("pins the cold phases and recording budgets for the first three launches", () => {
        expect(WITNESS_RELEASE_COUNTER).toBe(8);
        expect(WITNESS_CIRCUIT_TICKS).toBe(12);
        const sweep = witnessLaunch("sweep-67");
        expect(sweep).toMatchObject({ observation_ticks: 135_000, total_ticks: 135_134, settle_ticks: 134_534, recorder_ticks: 600 });
        expect(sweep.cells).toMatchObject([
            { id: "sweep-67", period: 22500, offset: 1875, ticks: 135_000, target: 24, hand: 3,
                prototype: "fast-inserter", arm_research: { inserter_stack_size_bonus: 2 } },
        ]);
        const over = witnessLaunch("over-limit");
        expect(over).toMatchObject({ observation_ticks: 50_400, total_ticks: 50_534, settle_ticks: 0, recorder_ticks: 50_534 });
        expect(over.cells).toMatchObject([
            { id: "over-limit", period: 7200, offset: 0, ticks: 50400, target: 25, hand: 5,
                prototype: "bulk-inserter", arm_research: {} },
        ]);
        const bulk = witnessLaunch("hand-6");
        expect(bulk).toMatchObject({ observation_ticks: 129_600, total_ticks: 129_734, settle_ticks: 129_134, recorder_ticks: 600 });
        expect(bulk.cells).toMatchObject([
            { id: "hand-6", period: 21600, offset: 1800, ticks: 129_600, target: 25, hand: 6,
                prototype: "bulk-inserter", arm_research: { bulk_inserter_capacity_bonus: 5 } },
        ]);
        expect(() => witnessLaunch("toString")).toThrow(/Unknown witness launch/);
    });

    it("rotates the native signal predicates while keeping zero dark", () => {
        const signal = { type: "virtual", name: "signal-clock" };
        const clock = { entities: [
            { entity_number: 1, control_behavior: { decider_conditions: { conditions: [{ first_signal: signal, comparator: "<", constant: 10 }] } } },
            { entity_number: 2, tags: { clock_generator_inserters: [1] }, control_behavior: { decider_conditions: { conditions: [
                { first_signal: signal, comparator: "≥", constant: 7 },
                { first_signal: signal, comparator: "≤", compare_type: "and", constant: 9 },
            ] } } },
        ] };
        const rotated: typeof clock = rotateClock(clock, 10, 3);
        expect(rotated.entities[0]).toEqual(clock.entities[0]);
        expect(rotated.entities[1].control_behavior.decider_conditions.conditions.map(({ constant }) => constant)).toEqual([10, 10, 1, 2]);
        expect(clock.entities[1].control_behavior.decider_conditions.conditions.map(({ constant }) => constant)).toEqual([7, 9]);
    });

    it("pins the case 208 recording budget and calcite hand", () => {
        expect(witnessLaunch("sweep-208")).toMatchObject({
            clock_head: "e10b9125cd025742ece95c14b35f31ee6e567c9a",
            observation_ticks: 144_000, total_ticks: 144_134, settle_ticks: 143_534, recorder_ticks: 600,
            cells: [{
                id: "sweep-208", export: "iron-sweep-208-master", period: 36_000, offset: 6000,
                ticks: 144_000, target: 15, prototype: "bulk-inserter", hand: 5, calcite_hand: 3,
                judge_confirming_repeat: true,
            }],
        });
    });
});

const plan = {
    setup_ticks: 120, circuit_ticks: 12, release_counter: 8, observation_ticks: 5,
    cells: [{ id: "short", ticks: 2, period: 2 }, { id: "long", ticks: 5, period: 4 }],
};
const manifest = { game_version: "2.1.24", game_build: 87808 };

type TraceRow = {
    kind: string;
    copy?: string;
    tick?: number;
    mods?: { base: string };
    data?: { tick?: number; phase?: number; counter?: number; clock?: { installed_tick: number } };
};

function wired(copy: string, tick: number, installedTick = 1120) {
    return { kind: "wired", copy, tick, data: { clock: { installed_tick: installedTick } } };
}

function sample(copy: string, tick: number, phase: number, counter = 8) {
    return { kind: "sample", copy, data: { tick, phase, counter } };
}

function captureRows(release = 1121): TraceRow[] {
    return [
        { kind: "header", tick: 1000, mods: { base: "2.1.24" } },
        { kind: "calibration", data: {} },
        { kind: "layout", copy: "short", data: {} },
        wired("short", release),
        sample("short", release, 0),
        { kind: "layout", copy: "long", data: {} },
        wired("long", release),
        sample("long", release, 0),
        sample("short", release + 1, 1),
        sample("long", release + 1, 1),
        sample("short", release + 2, 0),
        sample("long", release + 2, 2),
        sample("long", release + 3, 3),
        sample("long", release + 4, 0),
        sample("long", release + 5, 1),
        { kind: "end", tick: release + 5 },
    ];
}

function ndjson(rows: object[]) {
    return rows.map(row => JSON.stringify(row)).join("\n") + "\n";
}

function validate(raw: string | undefined, transport: typeof manifest & { harness_error?: string } = manifest) {
    return validateWitnessCapture(plan, transport, raw);
}

describe("raw witness capture", () => {
    it.each([1121, 1132])("accepts unequal observation lengths with shared release at tick %i", release => {
        expect(validate(ndjson(captureRows(release)))).toEqual({
            capture_valid: true, opening_tick: 1000, release_tick: release, closing_tick: release + 5,
            sample_counts: { short: 3, long: 6 },
        });
    });

    it("rejects a missing trace, wrong game identity and a harness error", () => {
        expect(validate(undefined)).toMatchObject({ capture_valid: false, reason: "missing-trace" });
        const raw = ndjson(captureRows());
        expect(validate(raw, { ...manifest, game_build: 87809 })).toMatchObject({ capture_valid: false, reason: "game-build" });
        expect(validate(raw, { ...manifest, game_version: "2.1.23" })).toMatchObject({ capture_valid: false, reason: "game-build" });
        const failedManifest = { ...manifest, harness_error: "anchor recorder did not finish" };
        expect(validate(raw, failedManifest)).toMatchObject({ capture_valid: false, reason: "harness" });
    });

    it("rejects a missing or wrong-version header and a missing calibration", () => {
        const [header, calibration, ...rest] = captureRows();
        expect(validate(ndjson([calibration, ...rest]))).toMatchObject({ capture_valid: false, reason: "missing-header" });
        const wrongHeader = { ...header, mods: { base: "2.1.23" } };
        expect(validate(ndjson([wrongHeader, calibration, ...rest]))).toMatchObject({ capture_valid: false, reason: "game-version" });
        expect(validate(ndjson([header, ...rest]))).toMatchObject({ capture_valid: false, reason: "missing-calibration" });
    });

    it("rejects a stopped, malformed or truncated trace", () => {
        const rows = captureRows().slice(0, -1);
        expect(validate(ndjson([...rows, { kind: "stop", reason: "probe failed" }]))).toMatchObject({ capture_valid: false, reason: "probe-stop" });
        expect(validate(ndjson(rows) + '{"kind":"end"')).toMatchObject({ capture_valid: false, reason: "invalid-trace" });
        expect(validate(ndjson(rows))).toMatchObject({ capture_valid: false, reason: "trace-bounds" });
    });

    it.each([1120, 1133])("rejects a release outside the circuit bound at tick %i", release => {
        expect(validate(ndjson(captureRows(release)))).toMatchObject({ capture_valid: false, reason: "trace-bounds" });
    });

    it("requires all cells to be wired together after the scheduled installation", () => {
        const rows = captureRows();
        const longWired = rows.findIndex(row => row.kind === "wired" && row.copy === "long");
        for (const replacement of [wired("long", 1121, 1119), wired("long", 1121, 1121), wired("long", 1122)]) {
            const altered = rows.map((row, index) => index === longWired ? replacement : row);
            expect(validate(ndjson(altered))).toMatchObject({ capture_valid: false, reason: "trace-bounds" });
        }
        expect(validate(ndjson(rows.filter(row => row.copy !== "long")))).toMatchObject({ capture_valid: false });
    });

    it("requires the scheduled end and the release counter at phase zero", () => {
        const rows = captureRows();
        expect(validate(ndjson([...rows.slice(0, -1), { kind: "end", tick: 1125 }]))).toMatchObject({ capture_valid: false, reason: "trace-bounds" });
        for (const firstSample of [sample("short", 1121, 0, 7), sample("short", 1121, 1)]) {
            const start = rows.findIndex(row => row.kind === "sample");
            const altered = rows.map((row, index) => index === start ? firstSample : row);
            expect(validate(ndjson(altered))).toMatchObject({ capture_valid: false });
        }
    });

    it("rejects an interior gap with the scheduled end, even when a duplicate preserves the row count", () => {
        const rows = captureRows();
        const interior = rows.findIndex(row => row.kind === "sample" && row.copy === "long" && row.data?.tick === 1123);
        expect(interior).toBeGreaterThan(0);
        expect(validate(ndjson(rows.filter((_, index) => index !== interior)))).toMatchObject({ capture_valid: false, reason: "sample-ticks" });
        const duplicate = rows.map((row, index) => index === interior ? sample("long", 1122, 1) : row);
        expect(duplicate).toHaveLength(rows.length);
        expect(validate(ndjson(duplicate))).toMatchObject({ capture_valid: false, reason: "sample-ticks" });
    });
});
