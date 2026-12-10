import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import { outputLinesProblems, type OutputLinesGraph, type OutputLinesTerminalLane } from "../../../config/output-lines";
import type { OutputLineForm } from "./output-line";

/**
 * Each sample that states `output_belt`, with its section written as `output_lines`: the hand section's form (its lines,
 * side loads, splitters, drops and copies) without `end_lines`, with a terminal lane for each line with an end and no
 * fallback. The sections are hand-written files; the run of each against its hand section is in the core's tests.
 */
const SAMPLES = path.join(__dirname, "../../../../resources/config-samples");
const FORMS = path.join(__dirname, "fixtures", "hand-section-forms");
const CONVERTED = path.join(__dirname, "fixtures", "converted-output-lines");

const loader = (lane: "left" | "right", stretch?: number) => stretch === undefined ? `the infinite end's loader, ${lane} lane`
    : `the infinite end's loader of stretch ${stretch}, ${lane} lane`;
const terminal = (line: string, belt: number, lane: number, physical: 1 | 2): OutputLinesTerminalLane => ({ line, belt, lane, physical });

/**
 * The terminal lanes of each sample, by hand: the output belt the line's drops are on, the entry of its `lanes` that
 * carries the setpoint's item on that transport line (the first that carries it where the line's own entry does not),
 * and the transport line (the left lane is 1). Both lanes of a loader have one, the lane no drop reaches included.
 */
const TERMINAL_LANES: Record<string, { sample: string; terminal_lanes: OutputLinesTerminalLane[] }> = {
    "automation-240.json": { sample: "science/automation/automation-240.json", terminal_lanes: [
        // one config lane, two loader ends: both name lane 1
        terminal(loader("left"), 2, 1, 1), terminal(loader("right"), 2, 1, 2)] },
    "logistic-240.json": { sample: "science/logistic/logistic-240.json", terminal_lanes: [
        terminal(loader("left"), 1, 1, 1), terminal(loader("right"), 1, 2, 2)] },
    "military-240.json": { sample: "science/military/military-240.json", terminal_lanes: [
        // stretch 1 carries inserter 1's drops (belt 1), stretch 2 inserter 2's (belt 2)
        terminal(loader("left", 1), 1, 1, 1), terminal(loader("right", 1), 1, 1, 2),
        terminal(loader("left", 2), 2, 1, 1), terminal(loader("right", 2), 2, 1, 2)] },
    "utility-120-processing-unit-and-lds-on-one-belt.json": { sample: "science/utility/utility-120-processing-unit-and-lds-on-one-belt.json", terminal_lanes: [
        terminal(loader("left"), 2, 1, 1), terminal(loader("right"), 2, 1, 2)] },
    "flying-robot-frame-80.json": { sample: "intermediates/flying-robot-frame/flying-robot-frame-80.json", terminal_lanes: [
        // the belt's second entry carries nothing: both transport lines name the first
        terminal(loader("left", 1), 1, 1, 1), terminal(loader("right", 1), 1, 1, 2),
        terminal(loader("left", 3), 1, 1, 1), terminal(loader("right", 3), 1, 1, 2)] },
    "lithium-plate-80-silo-chest.json": { sample: "smelting/lithium-plate/lithium-plate-80-silo-chest.json", terminal_lanes: [
        terminal(loader("left", 3), 1, 1, 1), terminal(loader("right", 3), 1, 2, 2),
        terminal(loader("left", 4), 1, 1, 1), terminal(loader("right", 4), 1, 2, 2)] },
    "iron-plate-80-car-chest.json": { sample: "smelting/iron-plate/iron-plate-80-car-chest.json", terminal_lanes: [
        terminal(loader("left"), 1, 1, 1), terminal(loader("right"), 1, 2, 2)] },
};

const read = <T>(file: string): T => JSON.parse(fs.readFileSync(file, "utf-8")) as T;

describe("the samples' hand sections written as output_lines", () => {
    it("has one converted section for each hand-section form", () => {
        expect(fs.readdirSync(CONVERTED).sort()).toEqual(fs.readdirSync(FORMS).sort());
        expect(Object.keys(TERMINAL_LANES).sort()).toEqual(fs.readdirSync(FORMS).sort());
    });

    it.each(Object.entries(TERMINAL_LANES))("%s: keeps the form, drops end_lines, names a terminal lane for every end line and passes the checks", (file, { sample, terminal_lanes }) => {
        const form = read<OutputLineForm>(path.join(FORMS, file));
        const converted = read<OutputLinesGraph & { end_lines?: unknown }>(path.join(CONVERTED, file));
        expect(converted.terminal_lanes).toEqual(terminal_lanes);
        expect(converted.fallbacks).toEqual([]);
        expect("end_lines" in converted).toBe(false);
        const { end_lines, ...kept } = form;
        expect({ lines: converted.lines, side_loads: converted.side_loads, splitters: converted.splitters, drops: converted.drops, copies: converted.copies }).toEqual(kept);
        // no end line is dropped: every line with an end has its terminal lane, the loader lines of the form among them
        const ends = converted.lines.filter(line => line.end !== undefined).map(line => line.id);
        expect(ends).toEqual(end_lines);
        expect(converted.terminal_lanes.map(entry => entry.line)).toEqual(ends);
        const config = read<{ inserters: { id?: number; sink: { type: string; id: number } }[]; belts: { id: number; lanes: unknown[] }[] }>(path.join(SAMPLES, sample));
        expect(outputLinesProblems(converted, config)).toEqual([]);
    });
});
