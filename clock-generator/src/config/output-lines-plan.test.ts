// Planning reads the output lines: each gate reads the graph only for the drops the core's preflight
// finds eligible, and plans every other drop as before. The preflight here is a stand-in that answers a list; the add-on's
// own answer is read in tests/core/output-lines-install.test.ts.
import fs from "fs";
import path from "path";
import * as O from "fp-ts/Option";
import { beforeEach, describe, expect, it } from "vitest";
import { loadConfigFromFile, parseConfig } from "./loader";
import { config_paths } from "./config-paths";
import type { Config } from "./schema";
import type { OutputLines, OutputLinesGraph } from "./output-lines";
import { plannedOutputLinesOf, registerOutputLinesPreflight, type DropEligibility } from "./output-lines-plan";
import { laneCapacityIssues, lanesExactlyFull, laneLoadsWithSides, laneSharedByCopiesWarning, lanesSharedByCopies, oneSideOverfilledWarning, outputLinesLoads, sidesOverfilledByOneCopy } from "./lane-capacity-validator";
import { dropLines, uncheckedDrops } from "./drop-spacing-lines";
import { suggestedTargetOf } from "./suggested-target";
import { cutRegionConfig } from "../crafting/graph/region-config";
import { buildRegionsOf, firstOrbitOf } from "../crafting/graph/build-regions";
import { checkedLanesOf } from "../crafting/shared-lanes/checked-lanes";
import type { OutputLinesEvidence } from "../crafting/plan/core-result";
import { lanesExactlyFullInsights, outputLineNotJudgedInsights, sideLoadedDropInsights } from "../crafting/explain/insights";

const ROOT = path.resolve(__dirname, "../..");
const CONVERTED = path.join(ROOT, "src/entities/belt/join/fixtures/converted-output-lines");
const sectionOf = (file: string): OutputLinesGraph => JSON.parse(fs.readFileSync(path.join(CONVERTED, file), "utf8"));

/** A config of a sample with its hand section written as `output_lines` */
async function withLines(sample: string, section: OutputLines): Promise<Config> {
    const { output_belt: _hand, ...without } = JSON.parse(fs.readFileSync(path.join(ROOT, "resources/config-samples", sample), "utf8"));
    return await parseConfig(JSON.stringify({ ...without, output_lines: section })) as Config;
}
const IRON = "smelting/iron-plate/iron-plate-80-car-chest.json";
const MILITARY = "science/military/military-240.json";

/** A preflight that answers each drop of the section with `eligible`, and asks of no core */
function preflightOf(eligible: (drop: { inserter: number; copy: number }) => DropEligibility["eligible"]): string[] {
    const asked: string[] = [];
    registerOutputLinesPreflight(text => {
        asked.push(text);
        const section = JSON.parse(text).output_lines as OutputLinesGraph;
        return JSON.stringify({ ok: true, preflight: section.drops.map(drop => ({ inserter: drop.inserter, copy: drop.copy, eligible: eligible(drop) })) });
    });
    return asked;
}
const allGraph = () => preflightOf(() => "graph");
// the setup registers the add-on's preflight: each test starts with none, and registers its own stand-in
beforeEach(() => registerOutputLinesPreflight(undefined));

/** The iron plate section with both drops on the left lane: both stacks leave by one end lane */
const ironOnOneLane = (): OutputLinesGraph => {
    const section = sectionOf("iron-plate-80-car-chest.json");
    return { ...section, drops: section.drops.map(drop => ({ ...drop, line: section.drops[0].line, spot: drop.inserter === 3 ? 77 : 33 })) };
};

describe("the gate: the graph is read only for drops the preflight finds eligible", () => {
    it("plans no lines with no core to ask, for a section of fallbacks only, for a refusal, and where no drop is eligible", async () => {
        const config = await withLines(IRON, sectionOf("iron-plate-80-car-chest.json"));
        expect(plannedOutputLinesOf(config)).toBeNull();
        const fallbacks = await withLines(IRON, { fallbacks: [{ inserter: 3, copy: 1, entity: null, rule: "drop-no-rule", reason: "r" }] });
        const asked = allGraph();
        expect(plannedOutputLinesOf(fallbacks)).toBeNull();
        expect(asked).toEqual([]);
        registerOutputLinesPreflight(() => JSON.stringify({ ok: false, refused: "copies", panic: false }));
        expect(plannedOutputLinesOf(config)).toBeNull();
        preflightOf(() => "fallback");
        expect(plannedOutputLinesOf(config)).toBeNull();
    });

    it("names its evidence, the preflight, and leaves an inserter to legacy planning unless every drop of it is eligible", async () => {
        const config = await withLines(MILITARY, sectionOf("military-240.json"));
        preflightOf(drop => drop.inserter === 1 && drop.copy === 2 ? "fallback" : "graph");
        const planned = plannedOutputLinesOf(config)!;
        expect(planned.evidence).toBe("preflight");
        expect(planned.drops).toHaveLength(9);
        expect([...planned.inserters]).toEqual([2]);
    });
});

describe("lane capacity on the lines", () => {
    it("holds each drop to the end lanes it reaches, every copy together, and plans the other drops by their belt as before", async () => {
        const config = await withLines(IRON, sectionOf("iron-plate-80-car-chest.json"));
        const at = { ...config, setpoint: { ...config.setpoint, items_per_second: 250 } };
        // by the belt the drops are put on: both lanes, 250 of 240
        expect(laneCapacityIssues(at).map(issue => [issue.belt_id, issue.lanes, issue.inserter_ids, issue.capacity_per_second])).toEqual([[1, [1, 2], [3, 4], 240]]);
        allGraph();
        // by the end lanes each drop leaves by: 125 of 120 on each
        expect(laneCapacityIssues(at).map(issue => [issue.belt_id, issue.lanes, issue.inserter_ids, issue.capacity_per_second])).toEqual([[1, [1], [3], 120], [1, [2], [4], 120]]);
        // the checked lanes keep the sum of the drops onto the belt, as for a hand section
        expect(laneLoadsWithSides(config).loads.filter(load => load.kind === "drop").map(load => load.inserter_ids)).toEqual([[3, 4]]);
        expect(outputLinesLoads(config).map(load => [load.belt_id, load.lanes, load.inserter_ids, load.items_per_second.toDecimal(), load.capacity_per_second.toDecimal()]))
            .toEqual([[1, [1], [3], 40, 120], [1, [2], [4], 40, 120]]);
    });

    it("reads no side on a belt that lists two lanes, for a warning, where a drop onto that belt is planned on the lines", async () => {
        const military = await withLines(MILITARY, sectionOf("military-240.json"));
        // each inserter drops on one side of its belt: 28 a second a copy (140 of 120 for the five), or 130 a copy on lanes that are per copy
        const built = (items_per_second: number, sharing: "shared" | "per_copy"): Config => ({
            ...military, setpoint: { ...military.setpoint, items_per_second },
            belts: military.belts.map(belt => ({ ...belt, lanes: belt.lanes.map(lane => ({ ...lane, sharing })) as typeof belt.lanes })),
            inserters: military.inserters.map(inserter => inserter.sink.type !== "belt" ? inserter
                : { ...inserter, direction: 4, sink: { type: "belt", id: inserter.sink.id, belt_direction: 0 } }),
        });
        const warnings = () => [laneSharedByCopiesWarning(built(280, "shared")), oneSideOverfilledWarning(built(1300, "per_copy"))];
        expect(warnings()).toEqual([expect.stringContaining("140 a second, of 120"), expect.stringContaining("130 a second, of 120")]);
        // copy 2 of each inserter falls back, so that legacy planning keeps both inserters
        preflightOf(drop => drop.copy === 2 ? "fallback" : "graph");
        expect(plannedOutputLinesOf(military)!.inserters.size).toBe(0);
        expect(warnings()).toEqual([null, null]);
        // each inserter has a belt of its own: with only the drops of inserter 1 on the lines, the belt of inserter 2 is still read by its side
        const [, onto] = [1, 2].map(id => military.inserters.find((it, index) => (it.id ?? index + 1) === id)!.sink.id);
        preflightOf(drop => drop.inserter === 1 ? "graph" : "fallback");
        expect([...plannedOutputLinesOf(military)!.inserters]).toEqual([1]);
        expect(lanesSharedByCopies(built(280, "shared")).map(issue => [issue.belt_id, issue.inserter_ids])).toEqual([[onto, [2]]]);
        expect(sidesOverfilledByOneCopy(built(1300, "per_copy")).map(issue => [issue.belt_id, issue.inserter_ids])).toEqual([[onto, [2]]]);
    });

    it("refuses a target the end lane cannot carry where the belt's two lanes could", async () => {
        const config = await withLines(IRON, ironOnOneLane());
        const at = { ...config, setpoint: { ...config.setpoint, items_per_second: 200 } };
        expect(laneCapacityIssues(at)).toEqual([]);
        allGraph();
        expect(laneCapacityIssues(at)).toEqual([{ kind: "drop", belt_id: 1, lanes: [1], inserter_ids: [3, 4], items_per_second: 200, capacity_per_second: 120, copies: 1 }]);
    });

    it("counts once the drain lane that a priority splitter's two outputs join again", async () => {
        const iron = await withLines(IRON, sectionOf("iron-plate-80-car-chest.json"));
        const section: OutputLinesGraph = {
            lines: [{ id: "drop", length: 256, feeds: "in-left-1" }, { id: "in-left-1", length: 179 }, { id: "in-left-2", length: 179 },
                { id: "in-right-1", length: 179 }, { id: "in-right-2", length: 179 },
                { id: "out-left-1", length: 128, feeds: "joined" }, { id: "out-left-2", length: 128 },
                { id: "out-right-1", length: 128 }, { id: "out-right-2", length: 128 },
                { id: "joined", length: 256, feeds: "drain" }, { id: "drain", length: 128, end: "loader" }],
            side_loads: [{ sender: "out-right-1", receiver: "joined", side: "downstream", onto: "belt" }],
            splitters: [{ inputs: { left: ["in-left-1", "in-left-2"], right: ["in-right-1", "in-right-2"] },
                outputs: { left: ["out-left-1", "out-left-2"], right: ["out-right-1", "out-right-2"] }, input_priority: "left", output_priority: "left" }],
            drops: [{ inserter: 3, copy: 1, entity: null, line: "drop", spot: 128 }],
            terminal_lanes: [{ line: "drain", belt: 1, lane: 1, physical: 1 }],
            copies: 1, fallbacks: [],
        };
        allGraph();
        const loads = outputLinesLoads({ ...iron, output_lines: section });
        // inserter 4 stays a drop onto both lanes of the belt (legacy): it shares the drain lane, and both lanes carry the two
        expect(loads.map(load => [load.lanes, load.inserter_ids, load.capacity_per_second.toDecimal()])).toEqual([[[1], [3], 120], [[1, 2], [3, 4], 240]]);
    });

    it("weighs a fallback drop onto an end lane with the graph's drops there, and lets one on both lanes spread", async () => {
        const iron = await withLines(IRON, sectionOf("iron-plate-80-car-chest.json"));
        const config = (sink: Record<string, unknown>): Config => ({
            ...iron,
            setpoint: { ...iron.setpoint, items_per_second: 160 },
            inserters: iron.inserters.map((inserter, index) => index === 3 ? { ...inserter, sink: { ...inserter.sink, ...sink } } as typeof inserter : inserter),
            output_lines: {
                lines: [{ id: "drop", length: 256, feeds: "drain" }, { id: "drain", length: 128, end: "loader" }], side_loads: [], splitters: [],
                drops: [{ inserter: 3, copy: 1, entity: null, line: "drop", spot: 128 }], terminal_lanes: [{ line: "drain", belt: 1, lane: 1, physical: 1 }],
                copies: 1, fallbacks: [{ inserter: 4, copy: 1, entity: null, rule: "drop-no-rule", reason: "r" }],
            },
        });
        preflightOf(drop => drop.inserter === 3 ? "graph" : "fallback");
        const shown = (c: Config) => laneCapacityIssues(c).map(issue => [issue.belt_id, issue.lanes, issue.inserter_ids, issue.items_per_second, issue.capacity_per_second]);
        // the fallback on the left lane: 80 and 80 of the left lane's 120
        expect(shown(config({ drop: { lane: 1, position: 1 } }))).toEqual([[1, [1], [3, 4], 160, 120]]);
        // the fallback on both lanes: its 80 can go by the right lane, so the 240 of both lanes carry the 160
        expect(shown(config({}))).toEqual([]);
    });

    it("carries nothing away at a shut end", async () => {
        const section = sectionOf("iron-plate-80-car-chest.json");
        const shut = { ...section, lines: section.lines.map(line => line.end === "loader" ? { ...line, end: "shut" as const } : line) };
        const config = await withLines(IRON, shut);
        allGraph();
        expect(laneCapacityIssues(config).map(issue => [issue.lanes, issue.inserter_ids, issue.capacity_per_second])).toEqual([[[1], [3], 0], [[2], [4], 0]]);
    });
});

describe("the suggested target's lane limit", () => {
    it("holds the suggestion to the end lane the lines' drops leave by, in place of the belt they drop on", async () => {
        // furnaces four times as fast: they make more than both lanes of the belt carry
        const lines = await withLines(IRON, ironOnOneLane());
        const config = { ...lines, machines: lines.machines.map(machine => ({ ...machine, crafting_speed: machine.crafting_speed * 4 })) };
        const outputs = { inserters: config.inserters, belts: config.belts };
        const rest = { chests: config.chests ?? [], drills: [] };
        const by_belt = O.toNullable(suggestedTargetOf(undefined, config.machines, outputs, rest))!;
        expect(by_belt.target.items_per_second).toBe(240);
        expect(O.toNullable(suggestedTargetOf(undefined, config.machines, { ...outputs, output_lines: config.output_lines }, rest))!.target.items_per_second).toBe(240);
        allGraph();
        const by_lines = O.toNullable(suggestedTargetOf(undefined, config.machines, { ...outputs, output_lines: config.output_lines }, rest))!;
        expect(by_lines.target.items_per_second).toBe(120);
        expect(by_lines.belt_limit).toMatchObject({ belt_id: 1, lanes: [{ belt: 1, lane: 1, capacity: 120 }] });
    });
});

describe("the region cut", () => {
    it("is refused where a drop is eligible for the lines, and cuts a paste of fallbacks only as before", async () => {
        const military = await loadConfigFromFile(config_paths.MILITARY_SCIENCE_240);
        const { output_belt: _hand, ...without } = military;
        const orbit = firstOrbitOf(buildRegionsOf(without as Config))!;
        const before = cutRegionConfig(without as Config, orbit, 0);
        expect(before.kind).toBe("cut");
        const lines = await withLines(MILITARY, sectionOf("military-240.json"));
        expect(cutRegionConfig(lines, orbit, 0).kind).toBe("cut");
        allGraph();
        expect(cutRegionConfig(lines, orbit, 0)).toMatchObject({ kind: "not_cut", reason: "output_lines" });
        const fallbacks = await withLines(MILITARY, { fallbacks: sectionOf("military-240.json").drops.map(drop => ({ inserter: drop.inserter, copy: drop.copy, entity: null, rule: "drop-no-rule" as const, reason: "r" })) });
        const cut = cutRegionConfig(fallbacks, orbit, 0);
        expect(cut.kind).toBe("cut");
        if (cut.kind !== "cut" || before.kind !== "cut") return;
        expect([cut.region, cut.kept_inserters, cut.config.inserters]).toEqual([before.region, before.kept_inserters, before.config.inserters]);
    });
});

describe("drop spacing, the drops it does not cover, and the line not judged", () => {
    it("drop spacing: leaves a drop on the lines to the run of the lines, and spaces the others as before", async () => {
        const config = await withLines(MILITARY, sectionOf("military-240.json"));
        const before = dropLines(config).flatMap(line => line.inserters.map(it => it.id));
        expect(before.length).toBeGreaterThan(0);
        allGraph();
        const planned = plannedOutputLinesOf(config)!.inserters;
        expect(planned.size).toBeGreaterThan(0);
        expect(dropLines(config).flatMap(line => line.inserters.map(it => it.id)).filter(id => planned.has(id))).toEqual([]);
    });

    it("the drops the spacing check does not cover: a side-loaded drop on the lines is the run's, not left uncovered", async () => {
        const iron = await withLines(IRON, sectionOf("iron-plate-80-car-chest.json"));
        const config: Config = { ...iron, inserters: iron.inserters.map((inserter, index) => index === 2 && inserter.sink.type === "belt"
            ? { ...inserter, sink: { ...inserter.sink, drop_capture: { status: "side-loaded" as const, tiles: 2 } } } : inserter) };
        expect(uncheckedDrops(config)).toEqual([3]);
        allGraph();
        expect(uncheckedDrops(config)).toEqual([]);
        // a drop the preflight leaves to legacy planning is left out of the check as before
        preflightOf(drop => drop.inserter === 3 ? "fallback" : "graph");
        expect(uncheckedDrops(config)).toEqual([3]);
    });

    it("the line not judged: even eligible lines must be judged", async () => {
        const config = await withLines(MILITARY, sectionOf("military-240.json"));
        expect(outputLineNotJudgedInsights(config).length).toBeGreaterThan(0);
        allGraph();
        expect(outputLineNotJudgedInsights(config).length).toBeGreaterThan(0);
    });
});

const mark = { status: "side-loaded" as const, tiles: 2 };

describe("a drop rate equal to its terminal lane's capacity", () => {
    async function oneLane() {
        const config = await withLines(IRON, ironOnOneLane());
        const inserters = config.inserters.map(row => row.sink.type === "belt"
            ? { ...row, sink: { ...row.sink, drop: { lane: 1 as const, position: row.id ?? 1 }, drop_capture: mark } } : row);
        return { ...config, inserters, setpoint: { ...config.setpoint, items_per_second: 120 } };
    }
    const evidence = (section: OutputLinesGraph, crossed: number, free_travel = 0): OutputLinesEvidence => ({
        statuses: section.drops.map(({ inserter, copy }) => ({ inserter, copy, status: "graph" })),
        window: [0, 120], deliveries: [{ ...section.terminal_lanes[0], expected: 15, crossed, free_travel }], waits: [], misses: [],
    });

    it("withdraws the build advisory with full preflight eligibility and keeps it without a section or a judged run", async () => {
        const build = await oneLane();
        const no_section = { ...build, output_lines: undefined };
        expect(lanesExactlyFull(no_section)).toHaveLength(1);
        allGraph();
        expect(lanesExactlyFull(build)).toEqual([]);
        expect(lanesExactlyFullInsights(build)).toHaveLength(1);
    });

    it("counts end-of-window free travel, with a crossing, toward the expected terminal delivery", async () => {
        const build = await oneLane();
        const section = build.output_lines as OutputLinesGraph;
        allGraph();
        expect(lanesExactlyFullInsights(build, evidence(section, 13, 2))).toEqual([]);
        expect(lanesExactlyFullInsights(build, evidence(section, 13, 1))).toHaveLength(1);
        expect(lanesExactlyFullInsights(build, evidence(section, 0, 15))).toHaveLength(1);
        expect(sideLoadedDropInsights(build)).toEqual([]);
    });

    it("keeps a lane exactly full where a fallback shares it with a graph drop", async () => {
        const build = await oneLane();
        const section = build.output_lines as OutputLinesGraph;
        const [drop, fallback] = section.drops;
        const mixed = { ...section, drops: [drop], fallbacks: [{ ...fallback, rule: "drop-no-rule" as const, reason: "No route to read." }] };
        const config = { ...build, output_lines: mixed };
        allGraph();
        expect(lanesExactlyFull(config)).toMatchObject([{ belt_id: 1, lanes: [1], inserter_ids: [3, 4] }]);
        const judged = evidence(mixed, 15);
        judged.statuses.push({ inserter: fallback.inserter, copy: 1, status: "fallback", rule: "drop-no-rule" });
        expect(lanesExactlyFullInsights(config, judged)).toHaveLength(1);
    });

    it("keeps exactly full and the marked-drop warning with a hand section", async () => {
        const hand = await loadConfigFromFile(config_paths.IRON_PLATE_80_CAR_CHEST);
        const full = { ...hand, setpoint: { ...hand.setpoint, items_per_second: 240 },
            inserters: hand.inserters.map(row => row.sink.type === "belt" ? { ...row, sink: { ...row.sink, drop_capture: mark } } : row) };
        expect(full.output_belt).toBeDefined();
        expect(lanesExactlyFull(full)).toHaveLength(1);
        expect(sideLoadedDropInsights(full)).toHaveLength(1);
    });
});

describe("the two-belt fixture's four terminal lanes", () => {
    const section: OutputLinesGraph = JSON.parse(fs.readFileSync(path.join(CONVERTED, "../two-belts-of-fixture-i.json"), "utf8"));
    async function fixture(): Promise<Config> {
        const { output_belt: _hand, ...iron } = await loadConfigFromFile(config_paths.IRON_PLATE_80_CAR_CHEST);
        const belts = [1, 2].map(id => ({ ...iron.belts[0], id }));
        const drops = section.drops.map(({ inserter, line }, index) => ({
            ...iron.inserters[index < 8 ? 2 : 3], id: inserter, sink: { type: "belt" as const, id: index < 8 ? 1 : 2,
                drop: { lane: (line.endsWith("/1") ? 1 : 2) as 1 | 2, position: index }, drop_capture: mark },
        }));
        const ins = iron.inserters.slice(0, 2).map((row, index) => ({ ...row, id: 17 + index }));
        return { ...iron, belts, inserters: [...ins, ...drops], setpoint: { ...iron.setpoint, items_per_second: 480 }, output_lines: section };
    }

    const evidence = (status: (id: number) => "graph" | "fallback" = () => "graph"): OutputLinesEvidence => ({
        statuses: section.drops.map(({ inserter, copy }) => ({ inserter, copy, status: status(inserter) })),
        window: [0, 120], deliveries: section.terminal_lanes.map(lane => ({ ...lane, expected: 15, crossed: 15, free_travel: 0 })), waits: [], misses: [],
    });

    it("withdraws both advisories with the graph and shows modelled rows on both belts at the same target", async () => {
        const config = await fixture();
        const control = { ...config, output_lines: undefined };
        expect(lanesExactlyFull(control)).toHaveLength(4);
        expect(sideLoadedDropInsights(control)).toHaveLength(1);
        allGraph();
        expect(lanesExactlyFull(config)).toEqual([]);
        expect(sideLoadedDropInsights(config)).toEqual([]);
        const output_lines = evidence();
        expect(lanesExactlyFullInsights(config, output_lines)).toEqual([]);
        const checked = checkedLanesOf({ config, holds: true, judged_config: { judged_config_sha256: "0".repeat(64) }, window_cycle_ticks: 60, copies_trial: null,
            judged: { losses: [], fast_check_passes: true, simulated: true, longer_run: false, lanes: [], output_lines } });
        expect(checked?.line).toMatchObject({ output_belt: "none_waits", plain_output_belts: 0 });
        expect(checked?.rows.map(row => [row.belt_id, row.lane, row.state.kind])).toEqual([
            [1, 1, "holds"], [1, 2, "holds"], [2, 1, "holds"], [2, 2, "holds"],
        ]);
    });

    it("reports an unjudged belt even if all its drop spots are stated and its drops were eligible", async () => {
        const config = await fixture();
        allGraph();
        expect(outputLineNotJudgedInsights(config, evidence(id => id <= 8 ? "graph" : "fallback"))).toMatchObject([{
            id: "output-line-not-judged-2",
            title: expect.stringMatching(/^Output lines of .+ were not judged$/),
            explanation: "See the notes for drops outside the output lines. Check the clock in the game.",
        }]);
    });
});
