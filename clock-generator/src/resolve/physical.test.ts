// Stated lane stack sizes and drill overrides count from the first step that reads them, and a proven contradiction stops the clock.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { arm, at, belts, blueprintOf, encode, importOf } from "../../tests/import/layout-builds";
import { outputAt } from "../../tests/import/made-builds";
import { decodeBlueprintFileBrowser } from "../blueprints/serde-browser";
import { drillBeltProblems } from "../config/drill-belt";
import { editDataOf } from "../stored-build/edit-data";
import { editInOneStep } from "../build/edits/one-step";
import { setBeltAdditions, setEntityAdditions } from "../build/edits/additions";
import { setModules } from "../build/edits/modules";
import type { StoredBuild } from "../build/build";
import type { FactorioData } from "../data/factorio-data-types";
import { itemRef } from "../data/item-ref";
import { storedBuildOfPaste } from "../stored-build/of-paste";
import { readStoredBuild } from "../stored-build/read";
import type { LayoutBuildRead } from "../layout-build/read";
import type { ImportInputs } from "../import/outcome";
const unusedOf = (read: { stated: readonly { entity_number: number; field: string; state: string; lane?: 1 | 2 }[] }) => read.stated.filter(e => e.state === "unused" && e.field !== "override_stack_size").map(e => ({ entity_number: e.entity_number, field: e.field, ...("lane" in e && e.lane !== undefined && { lane: e.lane }) }));

const ENGINE = path.resolve(__dirname, "../..");
const json = <T>(rel: string): T => JSON.parse(fs.readFileSync(path.join(ENGINE, rel), "utf8")) as T;
const textOf = (rel: string) => fs.readFileSync(path.join(ENGINE, rel), "utf8").trim();
const DATA = json<FactorioData>("resources/data-filtered.json");
const EDIT_DATA = editDataOf(DATA);
const ALL_RESEARCH = json<ImportInputs["research"]>("src/import/fixtures/parts/all-research.json");

const researchWith = (bonuses: Partial<ImportInputs["research"]["bonuses"]>, base = ALL_RESEARCH): ImportInputs["research"] => ({
    profile: "Test",
    template: null,
    bonuses: { ...base.bonuses, ...bonuses },
});

function readOf(build: StoredBuild): LayoutBuildRead {
    const outcome = readStoredBuild(structuredClone(build), DATA);
    if (outcome.kind !== "read") throw new Error("reason" in outcome ? outcome.reason : outcome.problem);
    return outcome;
}

function savedSample(rel: string, answers_rel: string | null, research = ALL_RESEARCH, item?: ReturnType<typeof itemRef>): { stored: StoredBuild; read: LayoutBuildRead; inputs: ImportInputs } {
    const text = textOf(`resources/config-samples/${rel}`);
    const saved_answers = answers_rel === null ? { research, answers: {}, setpoint: { item: item ?? null, copies: 1, items_per_second: 1 } }
        : json<ImportInputs & { setpoint: { item: ReturnType<typeof itemRef> | null; copies: number; items_per_second: number } }>(`resources/config-samples/${answers_rel}`);
    const inputs: ImportInputs = { ...saved_answers, research, ...(item !== undefined && { setpoint: { ...saved_answers.setpoint, item } }) };
    const paste = importOf(text, inputs);
    const stored = storedBuildOfPaste(text, inputs, paste, DATA, { items_per_second: saved_answers.setpoint.items_per_second });
    if ("kind" in stored) throw new Error(stored.problem);
    return { stored, read: readOf(stored), inputs };
}

function setOutputStacks(stored: StoredBuild, read: LayoutBuildRead, stack_size: number | undefined): StoredBuild {
    const pieces = new Set(read.build.layout.output_lines.flatMap(line => line.pieces));
    const lines = read.build.layout.lines.filter(({ first, belt }) => belt !== null && pieces.has(first));
    const outcome = editInOneStep(lines.map(({ first }) => setBeltAdditions(first, { lane_1: { stack_size }, lane_2: { stack_size } })))(stored, EDIT_DATA);
    if (outcome.kind !== "edited") throw new Error(outcome.reason);
    return outcome.build;
}

function edit(stored: StoredBuild, fn: ReturnType<typeof setBeltAdditions> | ReturnType<typeof setEntityAdditions> | ReturnType<typeof setModules>): StoredBuild {
    const outcome = fn(stored, EDIT_DATA);
    if (outcome.kind !== "edited") throw new Error(outcome.reason);
    return outcome.build;
}

describe("stated lane stack sizes count for output lines", () => {
    it.each([
        ["gleba/rocket-fuel/rocket-fuel-60-build.blueprint", "gleba/rocket-fuel/rocket-fuel-60-build.answers"],
        ["intermediates/accumulator/accumulator-320-build.blueprint", "intermediates/accumulator/accumulator-320-build.answers"],
    ])("matches research stacks of 3 on %s, and restores when cleared", (blueprint, answers) => {
        const base = savedSample(blueprint, answers, researchWith({ belt_stack_size_bonus: 3 }));
        const control = savedSample(blueprint, answers, researchWith({ belt_stack_size_bonus: 2 }));
        const stated = readOf(setOutputStacks(base.stored, base.read, 3));
        expect(stated.build.output_lines).toEqual(control.read.build.output_lines);
        expect(unusedOf(stated)).toEqual([]);
        const cleared = readOf(setOutputStacks(setOutputStacks(base.stored, base.read, 3), stated, undefined));
        expect(cleared.build.output_lines).toEqual(base.read.build.output_lines);
    });

    it("matches research stacks of 4 on rocket-fuel-60 when research gives 3, and restores when cleared", () => {
        const base = savedSample("gleba/rocket-fuel/rocket-fuel-60-build.blueprint", "gleba/rocket-fuel/rocket-fuel-60-build.answers", researchWith({ belt_stack_size_bonus: 2 }));
        const control = savedSample("gleba/rocket-fuel/rocket-fuel-60-build.blueprint", "gleba/rocket-fuel/rocket-fuel-60-build.answers", researchWith({ belt_stack_size_bonus: 3 }));
        const stated = readOf(setOutputStacks(base.stored, base.read, 4));
        expect(stated.build.output_lines).toEqual(control.read.build.output_lines);
        expect(unusedOf(stated)).toEqual([]);
        const cleared = readOf(setOutputStacks(setOutputStacks(base.stored, base.read, 4), stated, undefined));
        expect(cleared.build.output_lines).toEqual(base.read.build.output_lines);
    });
});

describe("stated stack sizes and drill overrides count for drills on a belt", () => {
    const withBrick = (research: ImportInputs["research"]) => {
        const text = textOf("resources/config-samples/smelting/stone-brick/stone-brick-half-drill-belt.scaffold");
        const inputs: ImportInputs = { research, answers: {}, setpoint: { item: itemRef("stone-brick"), copies: 1 } };
        const paste = importOf(text, inputs);
        const stored = storedBuildOfPaste(text, inputs, paste, DATA, { items_per_second: 0.5 });
        if ("kind" in stored) throw new Error(stored.problem);
        return stored;
    };
    const leftOut = (read: LayoutBuildRead) => read.build.layout.left_out_drills.map(({ entity_number, code }) => ({ entity_number, code }));

    it("checks lane stack size in both directions", () => {
        const four = withBrick(researchWith({ mining_drill_productivity_bonus: 0, belt_stack_size_bonus: 3 }));
        expect(leftOut(readOf(edit(four, setBeltAdditions(1, { lane_2: { stack_size: 3 } }))))).toEqual([{ entity_number: 7, code: "drill:belt-stack" }]);

        const three = withBrick(researchWith({ mining_drill_productivity_bonus: 0, belt_stack_size_bonus: 2 }));
        expect(leftOut(readOf(three))).toEqual([{ entity_number: 7, code: "drill:belt-stack" }]);
        const raised = readOf(edit(three, setBeltAdditions(1, { lane_2: { stack_size: 4 } })));
        expect(leftOut(raised)).toEqual([]);
        expect(raised.build.drills).toHaveLength(1);
        expect(raised.build.belts[0].lanes[1].stack_size).toBe(4);
    });

    it("checks drill speed bonus, productivity and enable control before refusing a belt drill", () => {
        const base = withBrick(researchWith({ mining_drill_productivity_bonus: 0, belt_stack_size_bonus: 3 }));
        expect(leftOut(readOf(edit(base, setEntityAdditions([7], { speed_bonus: 1 }))))).toEqual([{ entity_number: 7, code: "drill:belt-bonus" }]);
        expect(leftOut(readOf(edit(base, setEntityAdditions([7], { productivity: 10 }))))).toEqual([{ entity_number: 7, code: "drill:belt-bonus" }]);
        expect(leftOut(readOf(edit(base, setEntityAdditions([7], { enable_control: { mode: "CLOCKED", ranges: [{ start: 1, end: 10 }] } }))))).toEqual([{ entity_number: 7, code: "drill:onto-belt" }]);

        const moduled = edit(base, setModules([7], [{ name: "speed-module", quality: "normal" }]));
        expect(leftOut(readOf(moduled))).toEqual([{ entity_number: 7, code: "drill:belt-bonus" }]);
        expect(leftOut(readOf(edit(moduled, setEntityAdditions([7], { speed_bonus: 0 }))))).toEqual([]);

        const researched = withBrick(researchWith({ mining_drill_productivity_bonus: 10, belt_stack_size_bonus: 3 }));
        expect(leftOut(readOf(researched))).toEqual([{ entity_number: 7, code: "drill:belt-bonus" }]);
        expect(leftOut(readOf(edit(researched, setEntityAdditions([7], { productivity: 0 }))))).toEqual([]);
    });

    it("refuses invalid drill enable control even when an output-end question is at its default", () => {
        const text = textOf("resources/config-samples/smelting/stone-brick/stone-brick-half-drill-belt.scaffold");
        const decoded = decodeBlueprintFileBrowser(text) as unknown as { blueprint: { entities: { entity_number: number; name: string }[] } };
        const with_defaulted_output = encode(blueprintOf([
            ...decoded.blueprint.entities.filter(entity => entity.entity_number !== 10 && entity.entity_number !== 11),
            ...outputAt(1, 8),
        ]));
        const research = researchWith({ mining_drill_productivity_bonus: 0, belt_stack_size_bonus: 3 });
        const inputs: ImportInputs = { research, answers: {}, setpoint: { item: itemRef("stone-brick"), copies: 1 } };
        const paste = importOf(with_defaulted_output, inputs);
        const stored = storedBuildOfPaste(with_defaulted_output, inputs, paste, DATA, { items_per_second: 0.5 });
        if ("kind" in stored) throw new Error(stored.problem);

        expect(readOf(stored).build.questions.some(q => q.kind === "output-end")).toBe(true);
        for (const enable_control of [
            { mode: "CLOCKED" as const, ranges: [{ start: 1, end: 10 }] },
            { mode: "AUTO" as const },
        ]) {
            const read = readOf(edit(stored, setEntityAdditions([7], { enable_control })));
            expect(leftOut(read)).toEqual([{ entity_number: 7, code: "drill:onto-belt" }]);
            expect(read.build.drills).toEqual([]);
            if (read.status === "ready") expect(drillBeltProblems(read.config)).toEqual([]);
        }
        const always = readOf(edit(stored, setEntityAdditions([7], { enable_control: { mode: "ALWAYS" } })));
        expect(always.build.questions.some(q => q.kind === "output-end")).toBe(true);
        expect(leftOut(always)).toEqual([]);
        expect(always.build.drills).toHaveLength(1);
        expect(always.status).toBe("ready");
        if (always.status === "ready") expect(drillBeltProblems(always.config)).toEqual([]);
    });

    it("does not let stated zero bonuses bypass unread speed problems", () => {
        const text = textOf("resources/config-samples/smelting/stone-brick/stone-brick-half-drill-belt.scaffold");
        const decoded = decodeBlueprintFileBrowser(text) as unknown as { blueprint: { entities: { entity_number: number; name: string }[] } };
        const unknown_quality = encode(blueprintOf(decoded.blueprint.entities.map(entity =>
            entity.entity_number === 7 ? { ...entity, quality: "mythic" } : entity)));
        const research = researchWith({ mining_drill_productivity_bonus: 0, belt_stack_size_bonus: 3 });
        const inputs: ImportInputs = { research, answers: {}, setpoint: { item: itemRef("stone-brick"), copies: 1 } };
        const paste = importOf(unknown_quality, inputs);
        const stored = storedBuildOfPaste(unknown_quality, inputs, paste, DATA, { items_per_second: 0.5 });
        if ("kind" in stored) throw new Error(stored.problem);
        const read = readOf(edit(stored, setEntityAdditions([7], { speed_bonus: 0, productivity: 0 })));
        expect(read.build.notes.some(note => note.code === "speeds-problem:unknown-quality" && note.entity_number === 7)).toBe(true);
        expect(leftOut(read)).toEqual([{ entity_number: 7, code: "drill:belt-bonus" }]);
        expect(read.build.drills).toEqual([]);
    });

    it("uses stated drill productivity as the total, leaving the research base unresearched", () => {
        const { stored } = savedSample("smelting/stone-brick/stone-brick-120-drill-direct-insert-build.blueprint", "smelting/stone-brick/stone-brick-120-drill-direct-insert-build.answers");
        const drill_number = readOf(stored).build.entities.find(entity => entity.row?.list === "drills")!.entity_number;
        const read = readOf(edit(stored, setEntityAdditions([drill_number], { productivity: 100 })));
        expect(read.build.drills[0].productivity).toBe(100);
        expect(read.build.research.base.drills[0].productivity).toBe(0);
        expect(unusedOf(read)).toEqual([]);
    });
});

describe("stated stack size counts for section capacity in both directions", () => {
    const blueprint = blueprintOf([
        ...belts(1, 8, 0.5, -1.5),
        arm(10, 1.5, -0.5),
        at(11, "assembling-machine-3", 1.5, 1.5, { recipe: "iron-gear-wheel" }),
        arm(12, 5.5, -0.5),
        at(13, "assembling-machine-3", 5.5, 1.5, { recipe: "iron-stick" }),
    ]);

    const capacityOf = (belt_stack_size_bonus: number, stack_size?: number) => {
        const text = encode(blueprint);
        const inputs: ImportInputs = {
            research: researchWith({ belt_stack_size_bonus }),
            answers: { "lane-item:1:1": itemRef("iron-plate"), "lane-item:1:2": itemRef("iron-plate") },
            selection: [11],
            setpoint: { item: itemRef("iron-gear-wheel"), copies: 1 },
        };
        const paste = importOf(text, inputs);
        const stored = storedBuildOfPaste(text, inputs, paste, DATA, { items_per_second: 1 });
        if ("kind" in stored) throw new Error(stored.problem);
        const line = readOf(stored).build.selection!.lanes[0];
        const lane_key = line.lane === 1 ? "lane_1" : "lane_2";
        const next = stack_size === undefined ? stored : edit(stored, setBeltAdditions(line.line, { [lane_key]: { stack_size } }));
        return readOf(next).build.selection!.lanes.find(entry => entry.line === line.line && entry.lane === line.lane)!.capacity;
    };

    it("lowers and raises a cut lane's capacity", () => {
        const base_four = capacityOf(3);
        const base_one = capacityOf(0);
        expect(capacityOf(3, 1)).toBe(base_one);
        expect(capacityOf(0, 4)).toBe(base_four);
        expect(base_four).toBe(base_one * 4);
    });
});

describe("proven stack size contradictions stop the clock with a reason", () => {
    const cable = () => savedSample("intermediates/copper-cable/copper-cable-fast-build.blueprint", null, ALL_RESEARCH, itemRef("copper-cable"));

    it("stops on a lane fed only by fast-inserter while keeping the stated stack visible", () => {
        const { stored } = cable();
        const read = readOf(edit(stored, setBeltAdditions(18, { lane_2: { stack_size: 4 } })));
        expect(read.status).toBe("partial");
        expect(unusedOf(read)).toEqual([]);
        expect(read.build.belts.find(belt => belt.id === read.numbers.belts[18])!.lanes[1].stack_size).toBe(4);
        expect(read.build.stated_contradictions).toEqual([{
            entity_number: 18,
            lane: 2,
            field: "stack_size",
            value: 4,
            reason: "Belt 2, lane 2 is stated with stacks of 4, but only fast-inserter feeds it, which lays single items.",
        }]);

        const ok = readOf(edit(stored, setBeltAdditions(18, { lane_2: { stack_size: 1 } })));
        expect(ok.build.stated_contradictions).toBeUndefined();
        expect(ok.status).toBe("ready");

        const cleared = readOf(edit(edit(stored, setBeltAdditions(18, { lane_2: { stack_size: 4 } })), setBeltAdditions(18, { lane_2: { stack_size: undefined } })));
        expect(cleared.build.stated_contradictions).toBeUndefined();
        expect(cleared.status).toBe("ready");
    });

    it("does not flag a lane inside a section when a stack-inserter feeds it from outside", () => {
        const text = encode(blueprintOf([
            at(1, "assembling-machine-3", 1.5, 1.5, { recipe: "iron-gear-wheel" }),
            at(2, "fast-inserter", 1.5, -0.5, { direction: 0 }),
            ...belts(31, 6, 0.5, -1.5),
            at(3, "assembling-machine-3", 4.5, 1.5, { recipe: "iron-gear-wheel" }),
            at(4, "stack-inserter", 4.5, -0.5, { direction: 0 }),
            at(5, "fast-inserter", 5.5, -0.5, { direction: 8 }),
            at(6, "assembling-machine-3", 5.5, 1.5, { recipe: "iron-stick" }),
        ]));
        const inputs: ImportInputs = { research: ALL_RESEARCH, answers: {}, selection: [1], setpoint: { item: itemRef("iron-gear-wheel"), copies: 1 } };
        const paste = importOf(text, inputs);
        const stored = storedBuildOfPaste(text, inputs, paste, DATA, { items_per_second: 1 });
        if ("kind" in stored) throw new Error(stored.problem);
        const read = readOf(edit(stored, setBeltAdditions(31, { lane_2: { stack_size: 4 } })));
        expect(read.build.stated_contradictions).toBeUndefined();
    });

    it("keeps a contradicted stack visible on a held-back belt while a question is open", () => {
        // A closed 4x2 loop with a straight top run fed only by a fast-inserter (no outside feed), plus a machine taking from it.
        const loop = blueprintOf([
            at(1, "turbo-transport-belt", 0.5, 0.5, { direction: 4 }),
            at(2, "turbo-transport-belt", 1.5, 0.5, { direction: 4 }),
            at(3, "turbo-transport-belt", 2.5, 0.5, { direction: 4 }),
            at(4, "turbo-transport-belt", 3.5, 0.5, { direction: 8 }),
            at(5, "turbo-transport-belt", 3.5, 1.5, { direction: 12 }),
            at(6, "turbo-transport-belt", 2.5, 1.5, { direction: 12 }),
            at(7, "turbo-transport-belt", 1.5, 1.5, { direction: 12 }),
            at(8, "turbo-transport-belt", 0.5, 1.5, { direction: 0 }),
            at(10, "fast-inserter", 1.5, -0.5, { direction: 0 }),
            at(11, "assembling-machine-3", 1.5, -2.5, { recipe: "iron-gear-wheel" }),
            at(12, "fast-inserter", 4.5, 1.5, { direction: 4 }),
            at(13, "assembling-machine-3", 6.5, 1.5, { recipe: "inserter" }),
            at(14, "turbo-transport-belt", 2.5, -0.5, { direction: 8 }),
        ]);
        const text = encode(loop);
        const inputs: ImportInputs = { research: ALL_RESEARCH, answers: {}, setpoint: { item: itemRef("inserter"), copies: 1 } };
        const paste = importOf(text, inputs);
        const stored = storedBuildOfPaste(text, inputs, paste, DATA, { items_per_second: 1 });
        if ("kind" in stored) throw new Error(stored.problem);
        const base = readOf(stored);
        const line = base.build.layout.lines[0];
        const read = readOf(edit(stored, setBeltAdditions(line.first, { lane_2: { stack_size: 4 } })));
        expect(read.status).toBe("partial");
        expect(read.build.layout.held_back.belts).toHaveLength(1);
        expect(read.build.layout.held_back.belts[0].lanes[1].stack_size).toBe(4);
        expect(read.build.stated_contradictions).toEqual([expect.objectContaining({ entity_number: line.first, lane: 2, field: "stack_size", value: 4 })]);
        expect(unusedOf(read)).toEqual([]);
    });

    it("refuses stack sizes above 4 in edits and stops the clock without raising section capacity in saved builds", () => {
        const text = encode(blueprintOf([
            ...belts(1, 8, 0.5, -1.5),
            arm(10, 1.5, -0.5),
            at(11, "assembling-machine-3", 1.5, 1.5, { recipe: "iron-gear-wheel" }),
            arm(12, 5.5, -0.5),
            at(13, "assembling-machine-3", 5.5, 1.5, { recipe: "iron-stick" }),
        ]));
        const inputs: ImportInputs = {
            research: researchWith({ belt_stack_size_bonus: 3 }),
            answers: { "lane-item:1:1": itemRef("iron-plate"), "lane-item:1:2": itemRef("iron-plate") },
            selection: [11],
            setpoint: { item: itemRef("iron-gear-wheel"), copies: 1 },
        };
        const paste = importOf(text, inputs);
        const stored = storedBuildOfPaste(text, inputs, paste, DATA, { items_per_second: 1 });
        if ("kind" in stored) throw new Error(stored.problem);

        const target_lane = readOf(stored).build.selection!.lanes[0];
        const lane_key = target_lane.lane === 1 ? "lane_1" : "lane_2";
        const refused = setBeltAdditions(target_lane.line, { [lane_key]: { stack_size: 5 } })(stored, EDIT_DATA);
        expect(refused).toMatchObject({ kind: "refused", code: "wrong-value", reason: "Enter a whole number from one to four." });
        expect(setBeltAdditions(target_lane.line, { [lane_key]: { stack_size: 4 } })(stored, EDIT_DATA).kind).toBe("edited");

        const saved_eight: StoredBuild = {
            ...stored,
            entities: stored.entities.map(entity => entity.entity_number === target_lane.line
                ? { ...entity, lanes: { ...("lanes" in entity ? entity.lanes : {}), [target_lane.lane]: { ...("lanes" in entity ? entity.lanes?.[target_lane.lane] : {}), stack_size: 8 } } } as typeof entity
                : entity),
        };
        const read = readOf(saved_eight);
        expect(read.status).toBe("partial");
        expect(unusedOf(read)).toEqual([]);
        expect(read.build.belts[0].lanes[target_lane.lane - 1].stack_size).toBe(8);
        expect(read.build.selection!.lanes.find(entry => entry.line === target_lane.line && entry.lane === target_lane.lane)!.capacity).toBe(120);
        expect(read.build.stated_contradictions).toEqual([{
            entity_number: target_lane.line,
            lane: target_lane.lane,
            field: "stack_size",
            value: 8,
            reason: `Belt 1, lane ${target_lane.lane} is stated with stacks of 8, which is more than the game's largest belt stack of 4.`,
        }]);
    });
});

describe("stated stack sizes on splitters agree across walk, row and unused", () => {
    it("counts stack 4 stated on every belt and on a priority splitter in an output line, with none marked unused", () => {
        // Two machines drop gears onto turbo belts going east into a priority turbo splitter, then onto a drain belt.
        const text = encode(blueprintOf([
            at(1, "assembling-machine-3", 1.5, -1.5, { recipe: "iron-gear-wheel" }),
            at(2, "stack-inserter", 1.5, 0.5, { direction: 0 }),
            at(3, "assembling-machine-3", 1.5, 5.5, { recipe: "iron-gear-wheel" }),
            at(4, "stack-inserter", 1.5, 3.5, { direction: 8 }),
            at(10, "turbo-transport-belt", 1.5, 1.5, { direction: 4 }),
            at(11, "turbo-transport-belt", 2.5, 1.5, { direction: 4 }),
            at(12, "turbo-transport-belt", 1.5, 2.5, { direction: 4 }),
            at(13, "turbo-transport-belt", 2.5, 2.5, { direction: 4 }),
            at(20, "turbo-splitter", 3.5, 2, { direction: 4, input_priority: "left", output_priority: "left" }),
            at(21, "turbo-transport-belt", 4.5, 1.5, { direction: 4 }),
            at(22, "turbo-transport-belt", 4.5, 2.5, { direction: 4 }),
        ]));
        const research = researchWith({ belt_stack_size_bonus: 2 });
        const inputs: ImportInputs = { research, answers: {}, setpoint: { item: itemRef("iron-gear-wheel"), copies: 1 } };
        const paste = importOf(text, inputs);
        const stored = storedBuildOfPaste(text, inputs, paste, DATA, { items_per_second: 1 });
        if ("kind" in stored) throw new Error(stored.problem);

        const base = readOf(stored);
        const all_lines = base.build.layout.lines.map(({ first }) => first);
        const outcome = editInOneStep(all_lines.map(first => setBeltAdditions(first, { lane_1: { stack_size: 4 }, lane_2: { stack_size: 4 } })))(stored, EDIT_DATA);
        if (outcome.kind !== "edited") throw new Error(outcome.reason);
        const stated = readOf(outcome.build);
        expect(stated.build.output_lines).toMatchObject({ drops: expect.any(Array), splitters: expect.any(Array) });
        expect(stated.build.belts.every(belt => belt.lanes.every(lane => lane.stack_size === 4))).toBe(true);
        expect(unusedOf(stated)).toEqual([]);

        // Stating empty on lane 1 and iron-ore on lane 2 of walked priority splitter 20 (both receive gears) stops the clock.
        const contradicted_build = edit(stored, setBeltAdditions(20, { lane_1: { item: null }, lane_2: { item: itemRef("iron-ore") } }));
        const contradicted = readOf(contradicted_build);
        expect(contradicted.status).toBe("partial");
        expect(unusedOf(contradicted)).toEqual([]);
        expect(contradicted.build.stated_contradictions).toEqual([
            {
                entity_number: 20,
                lane: 1,
                field: "item",
                value: null,
                reason: `Belt ${contradicted.numbers.belts[20]}, lane 1 is stated as empty, but the build puts iron gear wheel onto it.`,
            },
            {
                entity_number: 20,
                lane: 2,
                field: "item",
                value: itemRef("iron-ore"),
                reason: `Belt ${contradicted.numbers.belts[20]}, lane 2 is stated as iron ore, but the build puts iron gear wheel onto it.`,
            },
        ]);
        const cleared_splitter = readOf(edit(contradicted_build, setBeltAdditions(20, { lane_1: { item: undefined }, lane_2: { item: undefined } })));
        expect(cleared_splitter.status).toBe("ready");
        expect(cleared_splitter.build.stated_contradictions).toBeUndefined();
    });

    it("applies stated stack sizes on a splitter row with lane_lines: null and checks contradictions on it", () => {
        // Belt 9 (fed by stack-inserter 2) feeds priority splitter 10; inserter 12 picks up from splitter 10 into chest 13.
        const buildWith = (feeder: "stack-inserter" | "fast-inserter") => {
            const text = encode(blueprintOf([
                at(1, "assembling-machine-3", 0.5, -1.5, { recipe: "iron-gear-wheel" }),
                at(2, feeder, 0.5, 0.5, { direction: 0 }),
                at(8, "steel-chest", -0.5, 1.5),
                at(9, "turbo-transport-belt", 0.5, 1.5, { direction: 4 }),
                at(10, "turbo-splitter", 1.5, 2, { direction: 4, input_priority: "left", output_priority: "left" }),
                at(12, "fast-inserter", 1.5, 3.5, { direction: 0 }),
                at(13, "steel-chest", 1.5, 4.5),
            ]));
            const research = researchWith({ belt_stack_size_bonus: 2 });
            const inputs: ImportInputs = { research, answers: {}, setpoint: { item: itemRef("iron-gear-wheel"), copies: 1 } };
            const paste = importOf(text, inputs);
            const stored = storedBuildOfPaste(text, inputs, paste, DATA, { items_per_second: 1 });
            if ("kind" in stored) throw new Error(stored.problem);
            return stored;
        };

        // Stack-inserter feeder: research gives 3, stating 4 on both lanes of splitter 10 puts 4 on both row lanes with none unused.
        const stack_stored = buildWith("stack-inserter");
        const read = readOf(edit(stack_stored, setBeltAdditions(10, { lane_1: { stack_size: 4 }, lane_2: { stack_size: 4 } })));
        const splitter_line = read.build.layout.lines.find(line => line.first === 10)!;
        expect(splitter_line.belt).not.toBeNull();
        expect(splitter_line.lane_lines).toBeNull();
        const splitter_belt = read.build.belts.find(belt => belt.id === splitter_line.belt)!;
        expect(splitter_belt.lanes.every(lane => lane.stack_size === 4)).toBe(true);
        expect(read.status).toBe("ready");
        expect(read.build.stated_contradictions).toBeUndefined();
        expect(unusedOf(read)).toEqual([]);

        // Saving stack_size 8 on splitter 10 keeps 8 visible on the row and stops the clock with a contradiction.
        const saved_eight: StoredBuild = {
            ...stack_stored,
            entities: stack_stored.entities.map(entity => entity.entity_number === 10
                ? { ...entity, lanes: { 1: { stack_size: 8 }, 2: { stack_size: 8 } } } as typeof entity
                : entity),
        };
        const eight_read = readOf(saved_eight);
        expect(eight_read.status).toBe("partial");
        expect(unusedOf(eight_read)).toEqual([]);
        expect(eight_read.build.belts.find(belt => belt.id === splitter_line.belt)!.lanes.every(lane => lane.stack_size === 8)).toBe(true);
        expect(eight_read.build.stated_contradictions).toEqual([
            {
                entity_number: 10,
                lane: 1,
                field: "stack_size",
                value: 8,
                reason: `Belt ${eight_read.numbers.belts[10]}, lane 1 is stated with stacks of 8, which is more than the game's largest belt stack of 4.`,
            },
            {
                entity_number: 10,
                lane: 2,
                field: "stack_size",
                value: 8,
                reason: `Belt ${eight_read.numbers.belts[10]}, lane 2 is stated with stacks of 8, which is more than the game's largest belt stack of 4.`,
            },
        ]);

        // Fast-inserter feeder: stating 4 on splitter 10 keeps 4 visible on the row and blocks with single-item contradiction.
        const fast_read = readOf(edit(buildWith("fast-inserter"), setBeltAdditions(10, { lane_1: { stack_size: 4 }, lane_2: { stack_size: 4 } })));
        expect(fast_read.status).toBe("partial");
        expect(unusedOf(fast_read)).toEqual([]);
        expect(fast_read.build.stated_contradictions).toEqual(expect.arrayContaining([
            expect.objectContaining({ entity_number: 10, lane: 2, field: "stack_size", value: 4 }),
        ]));
    });
});
