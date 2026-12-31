// Invariants and edge cases for stated lane items, empty lanes, burner fuels, and proven contradictions.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { arm, at, belts, blueprintOf, encode, importOf, type RawEntity } from "../../tests/import/layout-builds";
import { GEAR, IRON } from "../../tests/import/made-builds";
import { setBeltAdditions, setEntityAdditions } from "../build/edits/additions";
import type { StoredBuild } from "../build/build";
import { validateInserterCoverage } from "../config/inserter-coverage-validator";
import type { FactorioData } from "../data/factorio-data-types";
import { itemRef, type ItemRef } from "../data/item-ref";
import type { ImportInputs, ImportQuestion } from "../import/outcome";
import type { LayoutBuildRead } from "../layout-build/read";
import { editDataOf } from "../stored-build/edit-data";
import { storedBuildOfPaste } from "../stored-build/of-paste";
import { readStoredBuild } from "../stored-build/read";

const ENGINE = path.resolve(__dirname, "../..");
const SAMPLES = path.join(ENGINE, "resources/config-samples");
const json = <T>(rel: string): T => JSON.parse(fs.readFileSync(path.join(ENGINE, rel), "utf8")) as T;
const DATA = json<FactorioData>("resources/data-filtered.json");
const EDIT_DATA = editDataOf(DATA);
const ALL_RESEARCH = json<ImportInputs["research"]>("src/import/fixtures/parts/all-research.json");

const [NORTH, EAST, SOUTH, WEST] = [0, 4, 8, 12];
const COPPER = itemRef("copper-plate");
const STEEL = itemRef("steel-plate");
const ORE = itemRef("iron-ore");

const beltAt = (n: number, x: number, y = 0.5, direction = EAST): RawEntity => at(n, "turbo-transport-belt", x, y, { direction });
const beltRow = (from: number, to: number): RawEntity[] =>
    Array.from({ length: to - from + 1 }, (_, i) => beltAt(100 + from + i, from + i + 0.5));
const stock = (n: number, x: number, y: number, item: string): RawEntity => at(n, "infinity-chest", x, y, {
    infinity_settings: { filters: [{ index: 1, name: item, quality: "normal", comparator: "=", count: 100, mode: "at-least" }], remove_unfiltered_items: false },
});
const sideBelt = (n: number, x: number, side: -1 | 1): RawEntity[] =>
    [1, 2, 3].map(step => beltAt(n + step, x, 0.5 + side * step, side < 0 ? SOUTH : NORTH));
const sideLoad = (n: number, x: number, side: -1 | 1, item: string, from: -1 | 1 = 1): RawEntity[] => {
    const y = 0.5 + side * 3;
    return [...sideBelt(n, x, side), stock(n + 4, x + 2 * from, y, item), arm(n + 5, x + from, y, { direction: from > 0 ? EAST : WEST })];
};
const droppedOnto = (n: number, x: number, side: -1 | 1, item: string): RawEntity[] =>
    [stock(n, x, 0.5 + side * 2, item), arm(n + 1, x, 0.5 + side, { direction: side < 0 ? NORTH : SOUTH })];
const sideTaker = (n: number, x: number, side: -1 | 1): RawEntity[] =>
    [arm(n, x - 1, 0.5 + side * 2, { direction: EAST }), at(n + 1, "steel-chest", x - 2, 0.5 + side * 2)];
const AROUND: RawEntity[] = [at(1, "steel-chest", -20.5, -20.5), at(2, "steel-chest", 40.5, 20.5)];
const NORTH_IRON = sideLoad(20, 5.5, -1, "iron-plate");
const SOUTH_COPPER = sideLoad(40, 3.5, 1, "copper-plate");

function readOf(build: StoredBuild): LayoutBuildRead {
    const outcome = readStoredBuild(structuredClone(build), DATA);
    if (outcome.kind !== "read") throw new Error("reason" in outcome ? outcome.reason : outcome.problem);
    return outcome;
}

function edit(stored: StoredBuild, fn: ReturnType<typeof setBeltAdditions> | ReturnType<typeof setEntityAdditions>): StoredBuild {
    const outcome = fn(stored, EDIT_DATA);
    if (outcome.kind !== "edited") throw new Error(outcome.reason);
    return outcome.build;
}

function storedOf(entities: readonly RawEntity[], inputs: Partial<ImportInputs> = {}, items_per_second = 1): StoredBuild {
    const text = encode(blueprintOf(entities));
    const full_inputs: ImportInputs = { research: ALL_RESEARCH, answers: {}, setpoint: { copies: 1 }, ...inputs };
    const paste = importOf(text, full_inputs);
    const stored = storedBuildOfPaste(text, full_inputs, paste, DATA, { items_per_second });
    if ("kind" in stored) throw new Error(stored.problem);
    return stored;
}

const beltLanes = (read: LayoutBuildRead, entity: number): (ItemRef | null)[] | undefined =>
    read.build.belts.find(b => b.id === read.numbers.belts[entity])?.lanes.map(l => l.ingredient);

const laneQuestions = (read: LayoutBuildRead): ImportQuestion[] =>
    read.questions.filter((q): q is ImportQuestion => q.kind === "lane-item");

// Shared fixtures for the five cases and the invariant suite.
const SIDE_LOAD_INSIDE: RawEntity[] = [
    ...AROUND, ...beltRow(0, 9), ...NORTH_IRON, ...SOUTH_COPPER,
    // Add a gear assembler taking from the main belt so the build has a clock.
    arm(80, 7.5, 1.5, { direction: NORTH }),
    at(81, "assembling-machine-3", 7.5, 3.5, { recipe: "iron-gear-wheel" }),
    arm(82, 7.5, 5.5, { direction: NORTH }),
    at(83, "steel-chest", 7.5, 6.5),
];
const SIDE_LOAD_OUTSIDE: RawEntity[] = [...beltRow(0, 9), ...NORTH_IRON, ...SOUTH_COPPER];

const SPLIT_GEARS: RawEntity[] = [
    ...belts(10, 4, 0.5, 0.5),
    arm(21, 1.5, 1.5, { direction: NORTH }),
    at(20, "assembling-machine-3", 1.5, 3.5, { recipe: "iron-gear-wheel" }),
    arm(22, 1.5, 5.5, { direction: NORTH }),
    at(23, "steel-chest", 1.5, 6.5),
    at(30, "turbo-splitter", 4.5, 1, { direction: EAST }),
    ...belts(40, 4, 5.5, 0.5),
    arm(51, 6.5, 1.5, { direction: NORTH }),
    at(50, "assembling-machine-3", 6.5, 3.5, { recipe: "iron-gear-wheel" }),
    arm(52, 6.5, 5.5, { direction: NORTH }),
    at(53, "steel-chest", 6.5, 6.5),
];

const TWO_DROPS_ON_ONE_LANE: RawEntity[] = [
    ...AROUND, ...beltRow(0, 9),
    ...sideLoad(20, 5.5, -1, "iron-plate", -1), ...sideTaker(80, 5.5, -1),
    ...droppedOnto(60, 6.5, -1, "copper-plate"), ...droppedOnto(70, 8.5, -1, "steel-plate"),
];

const DROP_AFTER_PICKUP: RawEntity[] = [
    ...belts(10, 7, 0.5, 0.5),
    arm(21, 2.5, 1.5, { direction: NORTH }),
    at(20, "assembling-machine-3", 2.5, 3.5, { recipe: "iron-gear-wheel" }),
    arm(22, 3.5, 1.5, { direction: SOUTH }),
];

describe("stated lane items across side-loads, splitters, multi-drops and downstream drops", () => {
    it("stating the already-read item on a settled side-loaded belt changes nothing and causes no contradiction", () => {
        // Pure side-load-lanes fixture (no pickup): inside(NORTH_IRON, SOUTH_COPPER) reads [iron, copper].
        const pure = storedOf([...AROUND, ...beltRow(0, 9), ...NORTH_IRON, ...SOUTH_COPPER]);
        const pure_base = readOf(pure);
        expect(pure_base.questions).toEqual([]);
        expect(beltLanes(pure_base, 21)).toEqual([IRON, COPPER]);

        const pure_stated = readOf(edit(pure, setBeltAdditions(21, { lane_1: { item: IRON } })));
        expect(pure_stated.build.stated_contradictions).toBeUndefined();
        expect(pure_stated.questions).toEqual([]);
        expect(beltLanes(pure_stated, 21)).toEqual([IRON, COPPER]);

        // Contradicting the settled item still stops with a proven contradiction naming only what reaches the outlet.
        const pure_wrong = readOf(edit(pure, setBeltAdditions(21, { lane_1: { item: COPPER } })));
        expect(pure_wrong.build.stated_contradictions).toEqual([{
            entity_number: 21,
            lane: 1,
            field: "item",
            value: COPPER,
            reason: "Belt 1, lane 1 is stated as copper plate, but the build puts iron plate onto it.",
        }]);

        // With a gear assembler taking from the main belt, stating iron on lane 1 keeps the clock running.
        const with_clock = storedOf(SIDE_LOAD_INSIDE, { setpoint: { item: GEAR, copies: 1 } });
        const clock_base = readOf(with_clock);
        expect(clock_base.status).toBe("ready");
        expect(beltLanes(clock_base, 21)).toEqual([IRON, COPPER]);
        const clock_stated = readOf(edit(with_clock, setBeltAdditions(21, { lane_1: { item: IRON } })));
        expect(clock_stated.build.stated_contradictions).toBeUndefined();
        expect(clock_stated.status).toBe("ready");
        expect(clock_stated.build.belts).toEqual(clock_base.build.belts);
    });

    it("on the same side-loaded belt open to outside, either offered answer is accepted without contradiction", () => {
        const base = storedOf(SIDE_LOAD_OUTSIDE);
        const base_read = readOf(base);
        expect(laneQuestions(base_read).map(q => [q.key, q.candidates.map(c => typeof c === "string" ? c : c.name)])).toEqual([
            ["lane-item:21:1", ["copper-plate", "iron-plate"]],
            ["lane-item:21:2", ["copper-plate", "iron-plate"]],
        ]);
        for (const [lane, field] of [[1, "lane_1"], [2, "lane_2"]] as const) {
            for (const item of [COPPER, IRON]) {
                const stated = readOf(edit(base, setBeltAdditions(21, { [field]: { item } })));
                expect(stated.build.stated_contradictions, `lane ${lane} = ${item.name}`).toBeUndefined();
                expect(stated.questions.some(q => q.key === `lane-item:21:${lane}`), `question removed for lane ${lane}`).toBe(false);
            }
        }
    });

    it("stating one lane of an upstream belt does not empty the other lane downstream", () => {
        const base = storedOf(SPLIT_GEARS, { setpoint: { item: GEAR, copies: 1 } });
        const base_read = readOf(base);
        expect(base_read.questions).toEqual([]);
        expect(beltLanes(base_read, 10)).toEqual([IRON, IRON]);
        expect(beltLanes(base_read, 40)).toEqual([IRON, IRON]);

        const stated = readOf(edit(base, setBeltAdditions(10, { lane_1: { item: IRON } })));
        expect(stated.questions).toEqual([]);
        expect(stated.build.stated_contradictions).toBeUndefined();
        expect(beltLanes(stated, 10)).toEqual([IRON, IRON]);
        expect(beltLanes(stated, 40)).toEqual([IRON, IRON]);

        // When the downstream machine has two ingredients (asking both lanes), stating lane 1 upstream leaves lane 2 asked as before.
        const split_circuit = storedOf(SPLIT_GEARS.map(e => e.entity_number === 50 ? { ...e, recipe: "electronic-circuit" } : e));
        expect(readOf(split_circuit).questions.map(q => q.key)).toEqual(["lane-item:40:1", "lane-item:40:2"]);
        const circuit_stated = readOf(edit(split_circuit, setBeltAdditions(10, { lane_1: { item: IRON } })));
        expect(circuit_stated.build.stated_contradictions).toBeUndefined();
        expect(circuit_stated.questions.map(q => q.key)).toEqual(["lane-item:40:2"]);
    });

    it("a lane stated as empty propagates through a splitter or side-load when nothing else feeds it, and yields when something else does", () => {
        // 3a: splitter where nothing else feeds lane 1 -> downstream lane 1 becomes empty while lane 2 stays iron.
        const split_base = storedOf(SPLIT_GEARS, { setpoint: { item: GEAR, copies: 1 } });
        const split_empty_1 = readOf(edit(split_base, setBeltAdditions(10, { lane_1: { item: null } })));
        expect(split_empty_1.build.stated_contradictions).toBeUndefined();
        expect(beltLanes(split_empty_1, 10)).toEqual([null, IRON]);
        expect(beltLanes(split_empty_1, 40)).toEqual([null, IRON]);

        // Both lanes of upstream belt 10 stated empty -> downstream belt 40 has no iron either.
        const split_empty_both = readOf(edit(split_base, setBeltAdditions(10, { lane_1: { item: null }, lane_2: { item: null } })));
        expect(beltLanes(split_empty_both, 40)).toBeUndefined();

        // 3b: splitter with a second unstated outside input belt feeding its right half -> lane 1 still receives iron from that second belt.
        const two_input_splitter = storedOf([
            ...SPLIT_GEARS,
            ...belts(15, 4, 0.5, 1.5),
        ], { setpoint: { item: GEAR, copies: 1 } });
        const with_other_feed = readOf(edit(two_input_splitter, setBeltAdditions(10, { lane_1: { item: null } })));
        expect(beltLanes(with_other_feed, 40)).toEqual([IRON, IRON]);

        // 3c: T-merge side-load (north side belt after splitter -> lane 1, south side belt -> lane 2, no west belt).
        // Unstated both lanes read iron; stating only lane 1 of the north belt empty still lets lane 2 feed lane 1;
        // stating both lanes of the north belt empty leaves nothing feeding lane 1 downstream.
        const side_empty_layout: RawEntity[] = [
            // North upstream belt 10-12 (outside, with gear pickup) -> splitter 30 -> side belt 35-37 onto main belt 71 lane 1.
            ...belts(10, 3, -5.5, -2.5),
            arm(15, -4.5, -1.5, { direction: NORTH }),
            at(16, "assembling-machine-3", -4.5, 0.5, { recipe: "iron-gear-wheel" }),
            at(30, "turbo-splitter", -2.5, -2, { direction: EAST }),
            beltAt(35, -1.5, -2.5, EAST),
            beltAt(36, -0.5, -2.5, SOUTH),
            beltAt(37, -0.5, -1.5, SOUTH),
            // South side belt 50-52 running north onto main belt 71 lane 2.
            beltAt(50, -0.5, 2.5, NORTH),
            beltAt(51, -0.5, 1.5, NORTH),
            beltAt(52, -0.5, 0.5, NORTH),
            // Main belt 71-74 starting at the T-merge (no west belt) feeding gear assembler 91.
            ...belts(71, 4, -0.5, -0.5),
            arm(90, 2.5, 0.5, { direction: NORTH }),
            at(91, "assembling-machine-3", 2.5, 2.5, { recipe: "iron-gear-wheel" }),
        ];
        const side_base = storedOf(side_empty_layout, { setpoint: { item: GEAR, copies: 1 } });
        expect(beltLanes(readOf(side_base), 71)).toEqual([IRON, IRON]);
        // Only lane 1 of upstream belt 10 stated empty -> lane 2 of belt 10 still side-loads onto main belt lane 1.
        const side_one_empty = readOf(edit(side_base, setBeltAdditions(10, { lane_1: { item: null } })));
        expect(beltLanes(side_one_empty, 71)).toEqual([IRON, IRON]);
        // Both lanes of upstream belt 10 stated empty -> nothing feeds main belt 71 lane 1; south belt still feeds lane 2.
        const side_both_empty = readOf(edit(side_base, setBeltAdditions(10, { lane_1: { item: null }, lane_2: { item: null } })));
        expect(beltLanes(side_both_empty, 71)).toEqual([null, IRON]);
    });

    it("two items dropped on one lane offer both answers and neither is a stated contradiction", () => {
        const base = storedOf(TWO_DROPS_ON_ONE_LANE);
        const base_read = readOf(base);
        expect(laneQuestions(base_read).map(q => [q.key, q.candidates.map(c => typeof c === "string" ? c : c.name)])).toEqual([
            ["lane-item:21:2", ["copper-plate", "steel-plate"]],
        ]);
        for (const item of [COPPER, STEEL]) {
            const stated = readOf(edit(base, setBeltAdditions(21, { lane_2: { item } })));
            expect(stated.build.stated_contradictions, `lane 2 = ${item.name}`).toBeUndefined();
            expect(stated.questions).toEqual([]);
        }
        // Two items reaching the outlet on lane 1: both offered answers are accepted, while an unoffered item or empty contradicts.
        const both_at_outlet = storedOf([
            ...AROUND, ...beltRow(0, 9),
            ...sideLoad(20, 2.5, -1, "iron-plate"), ...sideLoad(40, 8.5, -1, "copper-plate"),
        ]);
        expect(laneQuestions(readOf(both_at_outlet)).map(q => [q.key, q.candidates.map(c => typeof c === "string" ? c : c.name)])).toEqual([
            ["lane-item:21:1", ["copper-plate", "iron-plate"]],
        ]);
        for (const item of [COPPER, IRON]) {
            const stated = readOf(edit(both_at_outlet, setBeltAdditions(21, { lane_1: { item } })));
            expect(stated.build.stated_contradictions, `outlet lane 1 = ${item.name}`).toBeUndefined();
            expect(stated.questions).toEqual([]);
        }
        const wrong_outlet = readOf(edit(both_at_outlet, setBeltAdditions(21, { lane_1: { item: ORE } })));
        expect(wrong_outlet.build.stated_contradictions).toHaveLength(1);
        const empty_outlet = readOf(edit(both_at_outlet, setBeltAdditions(21, { lane_1: { item: null } })));
        expect(empty_outlet.build.stated_contradictions).toHaveLength(1);
    });

    it("a drop after the last pickup does not contradict stating the pickup item on that lane", () => {
        const base = storedOf(DROP_AFTER_PICKUP, { setpoint: { item: GEAR, copies: 1 } });
        const stated = readOf(edit(base, setBeltAdditions(10, { lane_1: { item: IRON } })));
        expect(stated.build.stated_contradictions).toBeUndefined();
        expect(stated.status).toBe("ready");
        expect(beltLanes(stated, 10)?.[0]).toEqual(IRON);

        // Stating iron plate or empty upstream of a splitter into DROP_AFTER_PICKUP counts at the pickup before the post-pickup gear drop.
        const with_upstream = storedOf([
            ...DROP_AFTER_PICKUP,
            at(30, "turbo-splitter", -0.5, 1, { direction: EAST }),
            ...belts(40, 4, -4.5, 0.5),
        ], { setpoint: { item: GEAR, copies: 1 } });
        const upstream_iron = readOf(edit(with_upstream, setBeltAdditions(40, { lane_1: { item: IRON } })));
        expect(upstream_iron.build.stated_contradictions).toBeUndefined();
        expect(upstream_iron.status).toBe("ready");
        expect(beltLanes(upstream_iron, 10)?.[0]).toEqual(IRON);
        if (upstream_iron.status === "ready") expect(validateInserterCoverage(upstream_iron.config)).toEqual([]);

        const upstream_empty = readOf(edit(with_upstream, setBeltAdditions(40, { lane_1: { item: null } })));
        expect(upstream_empty.build.stated_contradictions).toBeUndefined();
        expect(beltLanes(upstream_empty, 10)).toBeUndefined();

        const upstream_empty_and_iron = readOf(edit(with_upstream, setBeltAdditions(40, { lane_1: { item: null }, lane_2: { item: IRON } })));
        expect(upstream_empty_and_iron.build.stated_contradictions).toBeUndefined();
        expect(beltLanes(upstream_empty_and_iron, 10)).toEqual([null, IRON]);
        expect(upstream_empty_and_iron.status).toBe("ready");
        if (upstream_empty_and_iron.status === "ready") expect(validateInserterCoverage(upstream_empty_and_iron.config)).toEqual([]);
    });

    it("an upstream stated-empty lane settles a downstream burner fuel lane without asking and preserves missing-fuel coverage", () => {
        const COAL = itemRef("coal");
        const layout: RawEntity[] = [
            at(1, "stone-furnace", 5, 3),
            ...belts(40, 4, -3.5, 0.5),
            at(30, "turbo-splitter", 0.5, 1, { direction: EAST }),
            ...belts(10, 5, 1.5, 0.5),
            arm(22, 4.5, 1.5, { direction: NORTH }),
            arm(23, 4.5, 4.5, { direction: NORTH }),
            at(24, "assembling-machine-3", 5.5, 6.5, { recipe: "iron-gear-wheel" }),
        ];
        const base = storedOf(layout, { setpoint: { item: GEAR, copies: 1 } });
        const stated = readOf(edit(
            edit(base, setEntityAdditions([1], { fuel: COAL })),
            setBeltAdditions(40, { lane_1: { item: null }, lane_2: { item: ORE } }),
        ));
        expect(stated.build.stated_contradictions).toBeUndefined();
        expect(stated.questions).toEqual([]);
        expect(stated.status).toBe("ready");
        expect(beltLanes(stated, 10)).toEqual([null, ORE]);
        if (stated.status === "ready") {
            expect(validateInserterCoverage(stated.config).filter(issue => issue.is_fuel))
                .toMatchObject([{ kind: "missing_input_inserter", item_name: COAL, is_fuel: true }]);
        }
    });
});

describe("sample and fixture invariants for questions and confirming already-read lanes", () => {
    function sampleInputs(file: string): ImportInputs & { items_per_second: number } {
        const answers_file = file.replace(/\.blueprint$/, ".answers");
        if (answers_file !== file && fs.existsSync(answers_file)) {
            const parsed = JSON.parse(fs.readFileSync(answers_file, "utf8")) as ImportInputs & { setpoint?: { items_per_second?: number } };
            return { ...parsed, answers: {}, items_per_second: parsed.setpoint?.items_per_second ?? 1 };
        }
        const dir = path.dirname(file);
        const beside = fs.readdirSync(dir).filter(name => name.endsWith(".json") && path.basename(file).startsWith(name.slice(0, -".json".length)));
        const sample = beside.sort((a, b) => b.length - a.length)[0];
        const setpoint = sample === undefined ? {} : (JSON.parse(fs.readFileSync(path.join(dir, sample), "utf8")) as { setpoint?: { item?: ItemRef | null; items_per_second?: number; copies?: number } }).setpoint ?? {};
        const copies = setpoint.copies ?? 1;
        const ips = typeof setpoint.items_per_second === "number" ? setpoint.items_per_second / copies : 1;
        return { research: ALL_RESEARCH, answers: {}, setpoint: { item: setpoint.item ?? null, copies: 1 }, items_per_second: ips };
    }

    function loadFixtures(): { name: string; build: StoredBuild }[] {
        const list: { name: string; build: StoredBuild }[] = [
            { name: "fixture:side-load-inside", build: storedOf(SIDE_LOAD_INSIDE, { setpoint: { item: GEAR, copies: 1 } }) },
            { name: "fixture:side-load-outside", build: storedOf(SIDE_LOAD_OUTSIDE) },
            { name: "fixture:split-gears", build: storedOf(SPLIT_GEARS, { setpoint: { item: GEAR, copies: 1 } }) },
            { name: "fixture:two-drops", build: storedOf(TWO_DROPS_ON_ONE_LANE) },
            { name: "fixture:drop-after-pickup", build: storedOf(DROP_AFTER_PICKUP, { setpoint: { item: GEAR, copies: 1 } }) },
        ];
        const files = (fs.readdirSync(SAMPLES, { recursive: true }) as string[])
            .filter(file => /\.(scaffold|blueprint)$/.test(file))
            .sort();
        for (const rel of files) {
            const full = path.join(SAMPLES, rel);
            const text = fs.readFileSync(full, "utf8").trim();
            const { items_per_second, ...inputs } = sampleInputs(full);
            const paste = importOf(text, inputs);
            const stored = storedBuildOfPaste(text, inputs, paste, DATA, { items_per_second });
            if ("kind" in stored) continue;
            list.push({ name: rel, build: stored });
        }
        return list;
    }

    const MAX_LANES_PER_SAMPLE = 4;
    const sampleLanes = <T>(items: readonly T[], limit: number): readonly T[] =>
        items.length <= limit ? items : Array.from({ length: limit }, (_, i) => items[Math.floor((i * (items.length - 1)) / (limit - 1))]);

    const readDirect = (build: StoredBuild): LayoutBuildRead => {
        const outcome = readStoredBuild(build, DATA);
        if (outcome.kind !== "read") throw new Error("reason" in outcome ? outcome.reason : outcome.problem);
        return outcome;
    };

    const fixtures = loadFixtures().map(({ name, build }) => {
        const base = readDirect(build);
        return { name, build, base };
    });

    it("every offered answer to a lane or fuel question, stored alone, gives no stated contradiction and removes that question", () => {
        const failures: string[] = [];
        const fuel_rejections = new Set<string>();
        let checked = 0;
        for (const { name, build, base } of fixtures) {
            for (const q of base.questions) {
                if (q.kind !== "lane-item") continue;
                const entity = q.subject.entity_number;
                const lane = q.subject.lane;
                if (lane !== 1 && lane !== 2) continue;
                const field = lane === 1 ? "lane_1" : "lane_2";
                const candidates = q.candidates.filter((c): c is ItemRef => typeof c !== "string");
                if (candidates.length === 0) continue;
                let accepted = 0;
                for (const candidate of candidates) {
                    checked += 1;
                    const edited = setBeltAdditions(entity, { [field]: { item: candidate } })(build, EDIT_DATA);
                    if (edited.kind !== "edited") {
                        failures.push(`${name} ${q.key}=${candidate.name}: edit refused: ${edited.reason}`);
                        continue;
                    }
                    const next = readDirect(edited.build);
                    if (next.build.stated_contradictions?.length) {
                        failures.push(`${name} ${q.key}=${candidate.name}: stated_contradictions=${JSON.stringify(next.build.stated_contradictions)}`);
                    }
                    const still = laneQuestions(next).find(nq => nq.key === q.key);
                    if (still === undefined) {
                        accepted += 1;
                    } else if (q.reason === "fuel" && still.feed_conflict !== undefined) {
                        fuel_rejections.add(`${name} ${q.key}`);
                    } else {
                        failures.push(`${name} ${q.key}=${candidate.name}: question still present without fuel feed_conflict`);
                    }
                }
                if (accepted === 0) failures.push(`${name} ${q.key}: no offered answer was accepted`);
            }
        }
        expect(checked).toBeGreaterThan(0);
        expect(failures).toEqual([]);
        expect([...fuel_rejections].sort()).toEqual([
            "gleba/rocket-fuel/rocket-fuel-60-build.blueprint lane-item:4:2",
            "gleba/rocket-fuel/rocket-fuel-60.scaffold lane-item:13:2",
        ]);
    });

    it("stating on a lane what the unstated read already gives for it changes no row and no other lane", () => {
        const failures: string[] = [];
        let checked = 0;
        for (const { name, build, base } of fixtures) {
            const asked_keys = new Set(base.questions.filter(q => q.kind === "lane-item").map(q => q.key));
            const belt_by_id = new Map(base.build.belts.map(b => [b.id, b]));
            const candidates: { first: number; lane: 1 | 2; current: ItemRef | null }[] = [];
            for (const line of base.build.layout.lines) {
                if (line.belt === null) continue;
                const belt = belt_by_id.get(line.belt);
                if (belt === undefined) continue;
                for (const lane of [1, 2] as const) {
                    if (asked_keys.has(`lane-item:${line.first}:${lane}`)) continue;
                    const idx = line.lane_lines?.indexOf(lane) ?? -1;
                    if (idx < 0) continue;
                    candidates.push({ first: line.first, lane, current: belt.lanes[idx].ingredient });
                }
            }
            if (candidates.length === 0) continue;
            const chosen = name.startsWith("fixture:") ? candidates : sampleLanes(candidates, MAX_LANES_PER_SAMPLE);
            const expected_rows = {
                belts: JSON.stringify(base.build.belts),
                machines: JSON.stringify(base.build.machines),
                inserters: JSON.stringify(base.build.inserters),
                drills: JSON.stringify(base.build.drills),
                chests: JSON.stringify(base.build.chests),
            };
            for (const { first, lane, current } of chosen) {
                checked += 1;
                const field = lane === 1 ? "lane_1" : "lane_2";
                const label = current === null ? "empty" : current.name;
                const edited = setBeltAdditions(first, { [field]: { item: current } })(build, EDIT_DATA);
                if (edited.kind !== "edited") continue;
                const next = readDirect(edited.build);
                if (next.build.stated_contradictions?.length) {
                    failures.push(`${name} ${first}:${lane}=${label}: stated_contradictions=${JSON.stringify(next.build.stated_contradictions)}`);
                }
                for (const list of ["belts", "machines", "inserters", "drills", "chests"] as const) {
                    if (JSON.stringify(next.build[list]) !== expected_rows[list]) {
                        failures.push(`${name} ${first}:${lane}=${label}: ${list} changed`);
                    }
                }
            }
        }
        expect(checked).toBeGreaterThan(0);
        expect(failures).toEqual([]);
    });
});
