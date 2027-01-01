import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import { ConfigSchema } from "./schema";
import { decodeOutputLines, outputLineComponents, OutputLines, OutputLinesGraph, outputLinesProblems } from "./output-lines";

/**
 * A buffer belt of a drop tile (entity 10) and a curve (11) that side-loads onto a straight belt (20), which ends in a loader
 * (21). Both lanes of the buffer land on lane 1 of the straight belt; its upstream lane is listed first.
 */
const graph = (): OutputLinesGraph => ({
    lines: [
        { id: "10/1", length: 256, feeds: "11/1", entity: 10, line: 1 },
        { id: "10/2", length: 256, feeds: "11/2", entity: 10, line: 2 },
        { id: "11/2", length: 106, entity: 11, line: 2 },
        { id: "11/1", length: 295, entity: 11, line: 1 },
        { id: "20/1", length: 256, feeds: "21/1", entity: 20, line: 1 },
        { id: "20/2", length: 256, feeds: "21/2", entity: 20, line: 2 },
        { id: "21/1", length: 128, end: "loader", entity: 21, line: 1 },
        { id: "21/2", length: 128, end: "loader", entity: 21, line: 2 },
    ],
    side_loads: [
        { sender: "11/2", receiver: "20/1", side: "upstream", onto: "belt" },
        { sender: "11/1", receiver: "20/1", side: "downstream", onto: "belt" },
    ],
    splitters: [],
    drops: [{ inserter: 2, copy: 1, entity: 5, line: "10/1", spot: 128 }],
    terminal_lanes: [
        { line: "21/1", belt: 2, lane: 1, physical: 1 },
        { line: "21/2", belt: 2, lane: 2, physical: 2 },
    ],
    copies: 1,
    fallbacks: [],
});

const context = {
    inserters: [{ sink: { type: "machine", id: 1 } }, { sink: { type: "belt", id: 2 } }, { id: 7, sink: { type: "chest", id: 1 } }],
    belts: [{ id: 1, lanes: [{}] }, { id: 2, lanes: [{}, {}] }],
};

/** The messages of the section's problems */
const problems = (section: OutputLines) => outputLinesProblems(section, context).map(problem => problem.message);
const changed = (change: (graph: OutputLinesGraph) => void) => {
    const section = graph();
    change(section);
    return problems(section);
};
const line = (section: OutputLinesGraph, id: string) => section.lines.find(it => it.id === id)!;

describe("the checks of output lines", () => {
    it("accept a buffer belt that side-loads onto a belt with a loader at its end", () => {
        expect(problems(graph())).toEqual([]);
    });

    it("refuse a line id that is in the lines twice", () => {
        expect(changed(it => it.lines.push({ id: "20/2", length: 256, end: "shut" }))).toContain(
            "Output line \"20/2\" is in the lines twice: give each line an id of its own.");
    });

    it("refuse every reference to a line that is not in the lines", () => {
        expect(changed(it => { line(it, "10/1").feeds = "99/1"; })).toContain("Output line \"10/1\" feeds \"99/1\", which is not in the lines.");
        expect(changed(it => { it.side_loads[0].sender = "99/1"; })).toContain("A side load names the sender \"99/1\", which is not in the lines.");
        expect(changed(it => { it.side_loads[1].receiver = "99/2"; })).toContain("A side load names the receiver \"99/2\", which is not in the lines.");
        expect(changed(it => { it.drops[0].line = "99/3"; })).toContain("The drop of inserter 2, copy 1, is on \"99/3\", which is not in the lines.");
        expect(changed(it => it.splitters.push({ inputs: { left: ["20/1", "99/4"], right: ["x", "y"] }, outputs: { left: ["a", "b"], right: ["c", "d"] },
            input_priority: "left", output_priority: "left" }))).toContain("Splitter 1 names the line \"99/4\" in its left input, which is not in the lines.");
    });

    it("refuse a line with an end that feeds a line", () => {
        expect(changed(it => { line(it, "21/1").feeds = "21/2"; })).toContain(
            "Output line \"21/1\" has an end (loader) and feeds \"21/2\": a line with an end feeds no line.");
    });

    it("refuse a line that goes on in two ways", () => {
        expect(changed(it => { line(it, "11/1").feeds = "20/1"; })).toContain(
            "Output line \"11/1\" goes on in 2 ways: it feeds a line and is the sender of a side load. A line goes on in one way.");
        expect(changed(it => { line(it, "11/2").end = "shut"; })).toContain(
            "Output line \"11/2\" goes on in 2 ways: it has an end and is the sender of a side load. A line goes on in one way.");
    });

    it("refuse a sender of two side loads", () => {
        expect(changed(it => it.side_loads.push({ sender: "11/1", receiver: "20/2", side: "upstream", onto: "belt" }))).toContain(
            "Output line \"11/1\" is the sender of two side loads: a sender lane goes onto one receiving lane.");
    });

    it("refuse the senders of a receiver listed in another order than the lines'", () => {
        expect(changed(it => it.side_loads.reverse())).toEqual(["The side loads onto \"20/1\" list their senders \"11/1\", \"11/2\", "
            + "and the lines hold them as \"11/2\", \"11/1\": list the senders of each receiving line in the order of the lines."]);
        expect(changed(it => it.lines.reverse())).toHaveLength(1);
        // the check is of the order of the two lists, not of the order the import writes
        expect(changed(it => { it.lines.reverse(); it.side_loads.reverse(); })).toEqual([]);
    });

    it("refuse a line with no way on", () => {
        expect(changed(it => { delete line(it, "20/2").feeds; })).toContain(
            "Output line \"20/2\" has no way on: it feeds no line, has no end, is no sender of a side load and no splitter's input.");
    });

    it("refuse a line that no end reaches", () => {
        // a sender stopped by the hood of an exit stands at its line's end: the lines before it are reached
        expect(changed(it => { it.side_loads[0].onto = "underground-exit"; it.side_loads[1].onto = "underground-exit"; })).toEqual([]);
        expect(changed(it => {
            it.lines.push({ id: "30/1", length: 256, feeds: "31/1" }, { id: "31/1", length: 256, feeds: "30/1" }, { id: "32/1", length: 256, feeds: "30/1" });
        })).toEqual([
            "Output lines \"30/1\", \"31/1\" go round in a loop with no end: no end reaches them.",
            "Output line \"30/1\" is reached from no end: follow it downstream to a line with an end.",
            "Output line \"31/1\" is reached from no end: follow it downstream to a line with an end.",
            "Output line \"32/1\" is reached from no end: follow it downstream to a line with an end.",
        ]);
    });

    it("walks a splitter's inputs once all its outputs are reached, whatever its priority, and refuses an input named twice", () => {
        const split = (inputs: [string, string]) => (it: OutputLinesGraph) => {
            line(it, "20/1").feeds = "40/1";
            line(it, "20/2").feeds = "40/2";
            it.lines.push(
                { id: "40/1", length: 179 }, { id: "40/2", length: 179 }, { id: "40/3", length: 179 }, { id: "40/4", length: 179 },
                { id: "40/5", length: 128, feeds: "21/1" }, { id: "40/6", length: 128, feeds: "21/2" },
                { id: "40/7", length: 128, end: "shut" }, { id: "40/8", length: 128, end: "shut" });
            it.terminal_lanes.push({ line: "40/7", belt: 2, lane: 1, physical: 1 }, { line: "40/8", belt: 2, lane: 2, physical: 2 });
            it.splitters.push({ inputs: { left: inputs, right: ["40/3", "40/4"] }, outputs: { left: ["40/5", "40/6"], right: ["40/7", "40/8"] },
                input_priority: "none", output_priority: "none" });
        };
        expect(changed(split(["40/1", "40/2"]))).toEqual([]);
        expect(changed(split(["40/1", "40/1"]))).toEqual([
            "Output line \"40/1\" goes on in 2 ways: it is a splitter's input and is a splitter's input. A line goes on in one way.",
            "Output line \"40/2\" has no way on: it feeds no line, has no end, is no sender of a side load and no splitter's input.",
            "Output line \"40/1\" is reached twice from the ends: the lines have a loop without a splitter, or a line is named twice.",
            "Output line \"20/2\" is reached from no end: follow it downstream to a line with an end.",
            "Output line \"40/2\" is reached from no end: follow it downstream to a line with an end.",
        ]);
    });

    it("refuse a drop of an inserter that is not in the config, or that drops into no belt", () => {
        expect(changed(it => { it.drops[0].inserter = 9; })).toContain("The drop of inserter 9, copy 1, names inserter 9, which is not in the config.");
        expect(changed(it => { it.drops[0].inserter = 7; })).toContain("The drop of inserter 7, copy 1, names inserter 7, which drops into a chest, not onto a belt.");
        expect(changed(it => { it.drops[0].inserter = 1; })).toContain("The drop of inserter 1, copy 1, names inserter 1, which drops into a machine, not onto a belt.");
    });

    it("refuse two drops of one inserter and copy", () => {
        expect(changed(it => it.drops.push({ inserter: 2, copy: 1, entity: 5, line: "10/2", spot: 0 }))).toContain(
            "Inserter 2, copy 1, has two drops on the output lines: state one.");
    });

    it("refuse a copy outside the copies, and copies that are not a whole number from 1", () => {
        expect(changed(it => { it.drops[0].copy = 2; })).toContain("The drop of inserter 2, copy 2, is in copy 2: the lines hold copies 1 to 1.");
        expect(changed(it => { it.drops[0].copy = 0; })).toContain("The drop of inserter 2, copy 0, is in copy 0: the lines hold copies 1 to 1.");
        expect(changed(it => { it.copies = 2; it.drops.push({ inserter: 2, copy: 2, entity: null, line: "10/1", spot: 128 }); })).toEqual([]);
        expect(changed(it => { it.copies = 0; })).toContain("Output lines hold 0 copies: state the copies the lines hold as a whole number from 1.");
        expect(changed(it => { it.copies = 1.5; })).toContain("Output lines hold 1.5 copies: state the copies the lines hold as a whole number from 1.");
    });

    it("refuse a drop entity that is not a whole number from 1 or null", () => {
        expect(changed(it => { it.drops[0].entity = null; })).toEqual([]);
        for (const entity of [0, -3, 2.5]) {
            expect(changed(it => { it.drops[0].entity = entity; })).toContain(
                `The drop of inserter 2, copy 1, names the entity ${entity}: an entity number is a whole number from 1, or null.`);
        }
    });

    it("refuse a spot that is not whole or not on its line, and accept both ends of the line", () => {
        expect(changed(it => { it.drops[0].spot = 0; })).toEqual([]);
        expect(changed(it => { it.drops[0].spot = 256; })).toEqual([]);
        for (const spot of [-1, 257, 127.5]) {
            expect(changed(it => { it.drops[0].spot = spot; })).toContain(
                `The drop of inserter 2, copy 1, is at ${spot} on "10/1": a spot is a whole number from 0 to the line's length, 256.`);
        }
    });

    it("refuse a line with an end and no terminal lane, a terminal lane of a line with no end, and a lane its belt has not", () => {
        expect(changed(it => it.terminal_lanes.pop())).toEqual([
            "Output line \"21/2\" has an end and no terminal lane: state the config belt and lane it stands for."]);
        expect(changed(it => it.terminal_lanes.push({ line: "20/1", belt: 2, lane: 1, physical: 1 }))).toEqual([
            "A terminal lane names \"20/1\", which is a line with no end: only a line with an end has a terminal lane."]);
        expect(changed(it => it.terminal_lanes.push({ line: "21/1", belt: 2, lane: 1, physical: 1 }))).toEqual([
            "Output line \"21/1\" has two terminal lanes: state one."]);
        expect(changed(it => { it.terminal_lanes[1].lane = 3; })).toEqual([
            "The terminal lane of \"21/2\" is lane 3 of belt 2, which has 2 lanes."]);
        expect(changed(it => { it.terminal_lanes[1].belt = 1; })).toEqual([
            "The terminal lane of \"21/2\" is lane 2 of belt 1, which has 1 lane."]);
        expect(changed(it => { it.terminal_lanes[1].belt = 5; })).toEqual([
            "The terminal lane of \"21/2\" is on belt 5, which is not in the config."]);
    });

    it("refuse an invalid fallback record, two fallbacks of one inserter and copy, and one with a drop", () => {
        const fallback = { inserter: 3, copy: 1, entity: 8, rule: "drop-no-rule" as const, reason: "No rule places this drop." };
        expect(changed(it => it.fallbacks.push(fallback))).toEqual([]);
        expect(changed(it => it.fallbacks.push({ ...fallback, rule: "no-such-rule" as "drop-no-rule" }))[0]).toMatch(
            /^The fallback of inserter 3, copy 1, names the rule "no-such-rule", which is not one of drop-no-rule, /);
        expect(changed(it => it.fallbacks.push({ ...fallback, copy: 0, entity: 0 }))).toEqual([
            "The fallback of inserter 3, copy 0, names the copy 0: a copy is a whole number from 1.",
            "The fallback of inserter 3, copy 0, names the entity 0: an entity number is a whole number from 1, or null."]);
        expect(changed(it => it.fallbacks.push({ ...fallback, inserter: 1.5 }))).toEqual([
            "The fallback of inserter 1.5, copy 1, names the inserter 1.5: an inserter id is a whole number from 1."]);
        expect(changed(it => it.fallbacks.push({ ...fallback, reason: undefined as unknown as string }))).toEqual([
            "The fallback of inserter 3, copy 1, has no words: its reason is the words of the note."]);
        expect(changed(it => it.fallbacks.push(fallback, { ...fallback, entity: null }))).toEqual(["Inserter 3, copy 1, has two fallbacks: state one."]);
        expect(changed(it => it.fallbacks.push({ ...fallback, inserter: 2 }))).toEqual([
            "Inserter 2, copy 1, has a drop on the output lines and a fallback: state one of them."]);
    });

    it("accept fallbacks alone, read as one copy with no line, and refuse an empty list of them", () => {
        const fallbacks = [{ inserter: 2, copy: 1, entity: 5, rule: "splitter-priority-none" as const, reason: "The splitter has no priority." }];
        expect(problems({ fallbacks })).toEqual([]);
        expect(decodeOutputLines({ fallbacks })).toEqual({ lines: [], side_loads: [], splitters: [], drops: [], terminal_lanes: [], copies: 1, fallbacks });
        expect(decodeOutputLines(graph())).toEqual(graph());
        expect(problems({ fallbacks: [] })).toEqual([
            "Output lines of fallbacks alone list no fallback. Write the fallbacks of the inserters whose drops are not on the lines, or leave output_lines out."]);
        expect(problems({ fallbacks: [...fallbacks, fallbacks[0]] })).toEqual(["Inserter 2, copy 1, has two fallbacks: state one."]);
    });
});

describe("a config with output lines", () => {
    const sample = JSON.parse(fs.readFileSync(path.join(__dirname, "../../resources/config-samples/science/automation/automation-240.json"), "utf-8"));
    // the sample's output inserter (2) drops onto belt 2, whose one lane is the item of both transport lines
    const output_lines = { ...graph(), terminal_lanes: [{ line: "21/1", belt: 2, lane: 1, physical: 1 }, { line: "21/2", belt: 2, lane: 1, physical: 2 }] };
    const { output_belt, ...without } = sample;

    it("keeps the section and the side-load mark of the inserter through the schema", () => {
        // the mark stays on the inserter row whatever the section holds
        const mark = { status: "side-loaded", tiles: 2 };
        const inserters = without.inserters.map((inserter: { sink: object }, at: number) => at === 1 ? { ...inserter, sink: { ...inserter.sink, drop_capture: mark } } : inserter);
        const parsed = ConfigSchema.safeParse({ ...without, inserters, output_lines });
        expect(parsed.error?.issues ?? []).toEqual([]);
        expect(parsed.data!.output_lines).toEqual(output_lines);
        expect(parsed.data!.inserters[1].sink).toMatchObject({ drop_capture: mark });
        const fallbacks = { fallbacks: [{ inserter: 2, copy: 1, entity: null, rule: "graph-refused", reason: "The lines are refused." }] };
        expect(ConfigSchema.safeParse({ ...without, output_lines: fallbacks }).data!.output_lines).toStrictEqual(fallbacks);
    });

    it("is refused where it also states output_belt", () => {
        const parsed = ConfigSchema.safeParse({ ...without, output_belt, output_lines });
        expect(parsed.error?.issues.map(issue => [issue.path, issue.message])).toEqual([[["output_lines"], "The config states output_belt and output_lines. "
            + "A config states one of them: output_lines is what the import reads from the blueprint, output_belt is written by hand. Remove one."]]);
    });

    it("is refused with the problems of its lines, below output_lines", () => {
        const parsed = ConfigSchema.safeParse({ ...without, output_lines: { ...output_lines, drops: [{ ...output_lines.drops[0], inserter: 1 }] } });
        expect(parsed.error?.issues.map(issue => [issue.path, issue.message])).toEqual([[["output_lines", "drops", 0, "inserter"],
            "The drop of inserter 1, copy 1, names inserter 1, which drops into a machine, not onto a belt."]]);
    });

    it("is refused with a field the section does not know, or a part of the full form with fallbacks", () => {
        expect(ConfigSchema.safeParse({ ...without, output_lines: { ...output_lines, extra: 1 } }).success).toBe(false);
        expect(ConfigSchema.safeParse({ ...without, output_lines: { fallbacks: output_lines.fallbacks, copies: 1 } }).success).toBe(false);
    });

    it("is refused with a terminal lane that states no lane", () => {
        // a line with an end on a transport line that the belt's lanes have no entry for is not written: its drops fall back
        const { lane: _, ...laneless } = output_lines.terminal_lanes[0];
        const parsed = ConfigSchema.safeParse({ ...without, output_lines: { ...output_lines, terminal_lanes: [laneless, output_lines.terminal_lanes[1]] } });
        expect(parsed.error?.issues.map(issue => issue.path)).toEqual([["output_lines"]]);
        expect(ConfigSchema.safeParse({ ...without, output_lines }).success).toBe(true);
    });
});

describe("outputLineComponents", () => {
    it("ignores joins with unknown lines and returns an unknown id unchanged", () => {
        const section = graph();
        section.lines.push(
            { id: "30/1", length: 256, feeds: "99/1" },
            { id: "drain/99/2", length: 128, end: "loader" },
        );
        section.side_loads.push({ sender: "30/1", receiver: "99/3", side: "upstream", onto: "belt" });
        const componentOf = outputLineComponents(section);
        expect(componentOf("10/1")).toBe(componentOf("21/1"));
        expect(componentOf("10/2")).toBe(componentOf("21/1"));
        expect(componentOf("20/2")).toBe(componentOf("21/2"));
        expect(componentOf("10/1")).not.toBe(componentOf("20/2"));
        expect(componentOf("30/1")).not.toBe(componentOf("99/1"));
        expect(componentOf("30/1")).not.toBe(componentOf("99/3"));
        expect(componentOf("drain/99/2")).not.toBe(componentOf("99/2"));
        expect(componentOf("99/1")).toBe("99/1");
        expect(componentOf("99/2")).toBe("99/2");
        expect(componentOf("missing")).toBe("missing");
    });
});
