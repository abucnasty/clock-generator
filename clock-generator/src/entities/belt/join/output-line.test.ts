import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import { copySpacingOf, OutputBelt, outputBeltGeometry } from "../../../config/output-belt";
import type { OutputLinesGraph } from "../../../config/output-lines";
import { outputBeltJoinOf } from "./output-belt-join";
import { outputInserterIdsOf, outputLineDropKey, outputLineFormOf, outputLineOf, type OutputLineConfig } from "./output-line";

const SAMPLES = path.join(__dirname, "../../../../resources/config-samples");
/** The samples that state `output_belt` */
const HAND_SECTION_SAMPLES = [
    "science/automation/automation-240.json",
    "science/logistic/logistic-240.json",
    "science/military/military-240.json",
    "science/utility/utility-120-processing-unit-and-lds-on-one-belt.json",
    "intermediates/flying-robot-frame/flying-robot-frame-80.json",
    "smelting/lithium-plate/lithium-plate-80-silo-chest.json",
    "smelting/iron-plate/iron-plate-80-car-chest.json",
] as const;
const sampleOf = (file: string) => JSON.parse(fs.readFileSync(path.join(SAMPLES, file), "utf-8")) as OutputLineConfig & { output_belt: OutputBelt };
/** Both front ends' projection of a sample's section: written once from this accessor, and read by the core's test of its own join */
const FORMS = path.join(__dirname, "fixtures", "hand-section-forms");
const formFile = (file: string) => path.join(FORMS, path.basename(file));

describe("the output line of a config that states output_belt", () => {
    it("is null where the config states neither section", () => {
        const { output_belt: _, ...config } = sampleOf(HAND_SECTION_SAMPLES[0]);
        expect(outputLineOf(config)).toBeNull();
    });

    it.each(HAND_SECTION_SAMPLES)("is today's layout, loader lines and drops of %s", file => {
        const sample = sampleOf(file);
        const join = outputBeltJoinOf(outputBeltGeometry(sample.output_belt, copySpacingOf(sample.setpoint.copy_offset) ?? 0));
        const line = outputLineOf(sample)!;
        expect(line.layout).toEqual(join.layout);
        // the join model cuts the lanes before a splitter by the drops
        expect(line.layout.drops).toEqual([...join.drops.values()]);
        expect(line.end_lines).toEqual(join.infinite_end_lines);
        expect(line.copies).toBe(sample.setpoint.copies);
        expect(line.terminal_lanes).toEqual([]);
        expect(line.fallbacks).toEqual([]);
        // number (c - 1) k + j is the j-th output inserter of copy c
        const outputs = outputInserterIdsOf(sample);
        const k = outputs.length;
        expect(line.drops.size).toBe(join.drops.size);
        for (const [number, drop] of join.drops) {
            const inserter = outputs[(number - 1) % k], copy = Math.ceil(number / k);
            expect(line.drops.get(outputLineDropKey(inserter, copy))).toEqual({ inserter, copy, entity: null, line: drop.line, spot: drop.spot });
        }
        // by inserter, then copy
        const keys = [...line.drops.values()].map(drop => [drop.inserter, drop.copy]);
        expect(keys).toEqual([...keys].sort((a, b) => a[0] - b[0] || a[1] - b[1]));
    });

    it.each(HAND_SECTION_SAMPLES)("projects %s as the core's join does (the form the core's test reads)", file => {
        const form = JSON.parse(fs.readFileSync(formFile(file), "utf-8"));
        expect(JSON.parse(JSON.stringify(outputLineFormOf(outputLineOf(sampleOf(file))!)))).toEqual(form);
    });

    it("has a form for each sample that states output_belt, and none for another", () => {
        expect(fs.readdirSync(FORMS).sort()).toEqual(HAND_SECTION_SAMPLES.map(file => path.basename(file)).sort());
    });
});

describe("the output line of a config that states output_lines", () => {
    const graph: OutputLinesGraph = {
        lines: [
            { id: "10/2", length: 256, feeds: "11/2", entity: 10, line: 2 },
            { id: "11/2", length: 128, entity: 11, line: 2 },
            { id: "20/1", length: 256, feeds: "drain/20/1", entity: 20, line: 1 },
            { id: "20/2", length: 256, end: "shut", entity: 20, line: 2 },
            { id: "drain/20/1", length: 128, end: "loader" },
        ],
        side_loads: [{ sender: "11/2", receiver: "20/1", side: "downstream", onto: "underground-exit" }],
        splitters: [],
        drops: [
            { inserter: 4, copy: 1, entity: 31, line: "10/2", spot: 128 },
            { inserter: 2, copy: 1, entity: 30, line: "10/2", spot: 0 },
        ],
        terminal_lanes: [{ line: "20/2", belt: 1, lane: 1, physical: 2 }, { line: "drain/20/1", belt: 1, lane: 1, physical: 1 }],
        copies: 1,
        fallbacks: [{ inserter: 6, copy: 1, entity: 32, rule: "drop-no-rule", reason: "No rule places this drop." }],
    };
    const config: OutputLineConfig = { setpoint: { item: { name: "x", quality: "normal" }, copies: 1 }, inserters: [], belts: [], output_lines: graph };

    it("is the section's layout in the join model's words, with its drops by inserter and copy", () => {
        const line = outputLineOf(config)!;
        expect(line.layout).toEqual({
            lines: [
                { id: "10/2", length: 256, feeds: "11/2" }, { id: "11/2", length: 128 }, { id: "20/1", length: 256, feeds: "drain/20/1" },
                { id: "20/2", length: 256, end: "shut" }, { id: "drain/20/1", length: 128, end: "loader" },
            ],
            side_loads: [{ sender: "11/2", receiver: "20/1", lane: "downstream", entity: "underground-exit" }],
            splitters: [],
            drops: [{ line: "10/2", spot: 128 }, { line: "10/2", spot: 0 }],
        });
        expect([...line.drops.keys()]).toEqual(["2/1", "4/1"]);
        expect(line.drops.get("4/1")).toEqual(graph.drops[0]);
        expect(line.end_lines).toEqual(["drain/20/1"]);
        expect(line.terminal_lanes).toEqual(graph.terminal_lanes);
        expect(line.fallbacks).toEqual(graph.fallbacks);
        expect(outputLineFormOf(line).side_loads).toEqual(graph.side_loads);
    });

    it("reads fallbacks alone as one copy with no line", () => {
        const line = outputLineOf({ ...config, output_lines: { fallbacks: graph.fallbacks } })!;
        expect(line).toEqual({ layout: { lines: [], side_loads: [], splitters: [], drops: [] }, drops: new Map(), end_lines: [], copies: 1, terminal_lanes: [], fallbacks: graph.fallbacks });
    });
});
