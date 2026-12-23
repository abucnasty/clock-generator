import { beforeAll, describe, expect, it } from "vitest";
import { config_paths } from "../config/config-paths";
import { loadConfigFromFile } from "../config/loader";
import type { Config } from "../config";
import { quiet } from "./generate-blueprint-test-helpers";
import { generateStaged, type StagedResult } from "./staged";
import { openNativeSession } from "../node";
import { gearsOfThree } from "../../tests/configs/gears-of-three";
import { isolatedPair, isolatedTrio } from "../../tests/configs/isolated-output-swing-pair";
import { generatedWithMakerLog, type JobLoopLedger } from "../../tests/game/builds/blast-log";

const POLICY = { version: "fio-1" } as const;

/** One staged generation in a native session of its own, as the blast runs each job */
function staged(config: Config, coverage: "deeper-as-today" | "exhaustive"): StagedResult {
    const close = openNativeSession();
    try {
        return generateStaged(config, { stages: "full", coverage, policy: POLICY, logger: quiet });
    } finally {
        close();
    }
}

const ticksOf = (result: StagedResult, layer: 1 | 2, pass?: string) => result.ledger.by_pass
    .filter(row => row.layer === layer && (pass === undefined || row.pass === pass)).reduce((sum, row) => sum + row.ticks, 0);
const provenanceText = (it: { kind: string; slot: string; maker: string; layer: number; pass: string }) => `${it.kind}/${it.slot}/${it.maker}/${it.layer}/${it.pass}`;

// two copies whose full hands can meet at one phase: the core gives an output swing limit, and layer 1 runs passes at 0, 6 and 12 ticks
describe("the exhaustive coverage on a build with output wait passes", () => {
    let deeper: StagedResult;
    let exhaustive: StagedResult;

    beforeAll(async () => {
        const config = await isolatedPair();
        deeper = staged(config, "deeper-as-today");
        exhaustive = staged(config, "exhaustive");
    }, 600_000);

    it("runs layer 1 as the deeper run, unchanged: its result and its ticks", () => {
        expect(exhaustive.legacy).toStrictEqual(deeper.legacy);
        expect(ticksOf(exhaustive, 1)).toBe(deeper.ledger.total);
        expect(exhaustive.coverage).toBe("exhaustive");
    });

    it("runs the pass with no wait once, first, then each wait layer 1 reached in ascending order", () => {
        expect(exhaustive.exhaustive!.waits.layer1).toEqual([0, 6, 12]);
        expect(exhaustive.exhaustive!.waits.passes).toEqual(["unrestricted", "wait:0", "wait:6", "wait:12"]);
        expect(exhaustive.exhaustive!.waits.unrun).toEqual([]);
    });

    it("starts every layer 2 pass from nothing an earlier one kept", () => {
        // the pass at 0 ticks of layer 2 runs after three others, and simulates every tick that of layer 1, the first of its run, did
        const find = exhaustive.find_ledger.by_pass.find(row => row.pass === "wait:0")?.ticks ?? 0;
        expect(ticksOf(exhaustive, 2, "wait:0")).toBe(ticksOf(exhaustive, 1, "wait:0") - find);
        expect(ticksOf(exhaustive, 2, "unrestricted")).toBeGreaterThan(0);
    });

    it("does no tightening in layer 2", () => {
        const rows = exhaustive.manifest.filter(row => row.layer === 2 && row.slot === "tighten-selected");
        expect(rows.length).toBe(4);
        for (const row of rows) expect(row.status).toBe("excluded");
        expect(exhaustive.pool.flatMap(entry => entry.provenance).filter(it => it.kind === "tightened" && it.layer === 2)).toEqual([]);
    });

    it("judges the wait of the clocks of the pass with no wait", () => {
        const made = exhaustive.pool.filter(entry => entry.assessed && entry.provenance.some(it => it.layer === 2 && it.pass === "unrestricted"));
        expect(made.length).toBeGreaterThan(0);
        for (const entry of made) expect(entry.judged_output_wait).not.toBeNull();
    });

    it("sums both views of the ticks, by layer and pass and by maker, to the maker log's total", () => {
        const sum = (rows: { ticks: number }[]) => rows.reduce((total, row) => total + row.ticks, 0);
        expect(exhaustive.ledger.reconciled).toBe(true);
        expect(sum(exhaustive.ledger.by_pass)).toBe(exhaustive.ledger.total);
        expect(sum(exhaustive.ledger.by_maker)).toBe(exhaustive.ledger.total);
        expect(exhaustive.ledger.by_pass.every(row => row.layer !== null)).toBe(true);
    });

    it("keeps both clocks where layer 2 makes a different clock in a slot layer 1 ran", () => {
        const keysOf = (layer: 1 | 2) => {
            const slots = new Map<string, Set<string>>();
            for (const entry of exhaustive.pool) {
                for (const it of entry.provenance) if (it.layer === layer && it.kind === "made") (slots.get(it.slot) ?? slots.set(it.slot, new Set()).get(it.slot)!).add(entry.key);
            }
            return slots;
        };
        const one = keysOf(1);
        const added = [...keysOf(2)].flatMap(([slot, keys]) => one.has(slot) ? [...keys].filter(key => !one.get(slot)!.has(key)).map(key => [slot, key] as const) : []);
        expect(added.length).toBeGreaterThan(0);
        const pool = new Set(exhaustive.pool.map(entry => entry.key));
        for (const [slot] of added) for (const key of one.get(slot)!) expect(pool.has(key)).toBe(true);
    });

    it("holds every entry of the deeper run's pool, by value and windows, with its provenance", () => {
        const union = new Map(exhaustive.pool.map(entry => [entry.key, entry]));
        for (const entry of deeper.pool) {
            const kept = union.get(entry.key);
            expect(kept, `${entry.id} in the union`).toBeDefined();
            expect(kept!.windows).toBe(entry.windows);
            const provenance = new Set(kept!.provenance.map(provenanceText));
            for (const it of entry.provenance) expect(provenance.has(provenanceText(it)), provenanceText(it)).toBe(true);
        }
    });

    it("compares the picks at the wait of layer 1's selection, and the union's ranks at least as well", () => {
        const comparison = exhaustive.exhaustive!.comparison;
        // layer 1 ended on its pass at 12 ticks, as the selected clock's insight says
        expect(comparison.stated_wait).toBe(12);
        expect(comparison.layer1_pick).toMatchObject({ layer: 1, pass: "wait:12" });
        expect(comparison.passes).toBe(true);
        expect(["better", "tie"]).toContain(comparison.verdict);
        expect(comparison.other_waits.map(it => it.wait)).toEqual([0, 6]);
        expect(comparison.per_pass.map(it => `${it.layer}:${it.pass}`)).toEqual(["1:wait:0", "1:wait:6", "1:wait:12", "2:unrestricted", "2:wait:0", "2:wait:6", "2:wait:12"]);
    });
});

// three copies: the output lines are judged and give a wait, but the core gives a swing limit to two copies only
it("runs no pass at a wait on a build with no swing limit, and lists its wait with the reason", async () => {
    const trio = await isolatedTrio();
    // at a set output swing count, one clock family instead of every count's
    const result = staged({ ...trio, overrides: { ...trio.overrides, terminal_swing_count: 4 } }, "exhaustive");
    expect(result.exhaustive!.waits.passes).toEqual(["unrestricted"]);
    expect(result.exhaustive!.waits.unrun).toEqual([{ wait: 0, reason: "no_swing_limit" }]);
    expect(result.manifest.filter(row => row.layer === 2 && row.pass !== "unrestricted")).toEqual([]);
    expect(result.pool.some(entry => entry.judged_output_wait === 0)).toBe(true);
    expect(result.exhaustive!.comparison.passes).toBe(true);
}, 600_000);

describe("the exhaustive coverage where the smaller Time Study runs", () => {
    let result: StagedResult;
    const lanes: string[] = [];
    const find_lanes: string[] = [];

    beforeAll(async () => {
        const config = await gearsOfThree();
        const close = openNativeSession();
        try {
            generateStaged(config, { stages: "find", policy: POLICY, logger: quiet,
                onLaneCheck: event => { find_lanes.push(event.clock_id); } });
            result = generateStaged(config, {
                stages: "full", coverage: "exhaustive", policy: POLICY, logger: quiet,
                onLaneCheck: event => { lanes.push(event.clock_id); },
            });
        } finally {
            close();
        }
    }, 600_000);

    it("gives layer 2 a fresh smaller Time Study trial", () => {
        const trials = result.ledger.rows.filter(row => row.maker === "time_study_smaller");
        expect(trials[0].ticks).toBeGreaterThan(0);
        // nothing of layer 1's trial is kept: layer 2's simulates every tick again
        expect(trials).toEqual([1, 2].map(layer => ({ layer, pass: "unrestricted", maker: "time_study_smaller", ticks: trials[0].ticks })));
    });

    it("reports lane checks in both layers", () => {
        expect(lanes.slice(0, find_lanes.length)).toEqual(find_lanes);
        const following = lanes.slice(find_lanes.length);
        // each layer checks the lanes of every clock it made, once and in the order it made them
        const madeIn = (layer: 1 | 2) => result.pool.filter(entry => entry.provenance.some(it => it.layer === layer && it.kind === "made")).map(entry => entry.id);
        expect(madeIn(1)).toContain("time_study_windows_lcm_2");
        expect(madeIn(2)).toEqual(expect.arrayContaining(madeIn(1)));
        expect(following).toEqual([...madeIn(1), ...madeIn(2)]);
    });
});

describe("the exhaustive coverage run again", () => {
    let first: StagedResult;

    beforeAll(async () => { first = staged(await loadConfigFromFile(config_paths.IRON_GEAR_WHEEL_BULK), "exhaustive"); }, 600_000);

    it("gives the same result twice", async () => {
        expect(staged(await loadConfigFromFile(config_paths.IRON_GEAR_WHEEL_BULK), "exhaustive")).toStrictEqual(first);
    }, 600_000);

    it("gives the same result and ledger inside the blast's job ledger, which counts every tick of both layers", async () => {
        const config = await loadConfigFromFile(config_paths.IRON_GEAR_WHEEL_BULK);
        let work: JobLoopLedger | undefined;
        const in_job = generatedWithMakerLog({}, "/nonexistent", { key: "gears", group: "test", name: "gears" },
            () => staged(config, "exhaustive"), it => { work = it; });
        expect(in_job).toStrictEqual(first);
        expect(ticksOf(first, 1)).toBeGreaterThan(0);
        expect(ticksOf(first, 2)).toBeGreaterThan(0);
        expect(work!.stepped).toBe(first.ledger.total);
    }, 600_000);
});
