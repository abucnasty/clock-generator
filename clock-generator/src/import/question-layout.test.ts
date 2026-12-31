/**
 * The numbers of the questions and what the layout view draws of them: each belt line and each drill has the place its
 * question names it by, each inserter has the lines at its belt ends, and the rows that an open question holds back come
 * in the same numbers. Held over every build of the import's fixtures, pasted with two copies so that the sharing
 * questions come too.
 */
import fs from "fs";
import * as pako from "pako";
import path from "path";
import { describe, expect, it } from "vitest";
import { byKind } from "../../tests/import/by-kind";
import { itemRef, type ItemRef } from "../data/item-ref";
import type { FactorioData } from "../data/factorio-data-types";
import { geometryDataOf, worldDataOf } from "./assemble-data";
import { decodeBlueprint } from "./decode";
import { geometryOf } from "./geometry";
import { importBlueprint, type ImportBuild, type ImportInputs, type ImportOutcome } from "./index";
import { placesOf, questionLayoutOf } from "./question-layout";
import { worldOf } from "./world";

const ENGINE = path.resolve(__dirname, "../..");
const FIXTURES = path.join(__dirname, "fixtures", "assemble");
const read = (file: string) => fs.readFileSync(file, "utf8");
const DATA = JSON.parse(read(path.join(ENGINE, "resources", "data-filtered.json"))) as FactorioData;

type Point = { x: number; y: number };
type Tier1Build = {
    name: string;
    blueprint: string;
    read: string;
    read_kind: "export" | "config" | "capture";
    frame: { transform: "identity"; translation: Point };
    research: ImportInputs["research"];
    setpoint: { item: ItemRef; copies: number };
};
const TIER1 = (JSON.parse(read(path.join(FIXTURES, "tier1.json"))) as { builds: Tier1Build[] }).builds;

type Raw = Record<string, unknown>;
type End = { type: string; id: number };
type ReadLane = { ingredient?: ItemRef | string | null; sharing?: string };
type ReadBelt = { id: number; lanes?: ReadLane[] };
type ReadFile = {
    drills?: { configs?: (Raw & { position?: Point; mined_item_name?: ItemRef | string })[] };
    inserters?: (Raw & { position?: Point; source: End; sink: End })[];
    belts?: ReadBelt[];
};

type Answer = ImportInputs["answers"][string];
type Answers = Record<string, Answer>;
const readItem = (value: ItemRef | string | null | undefined) =>
    typeof value === "string" ? (value ? itemRef(value) : null) : value;

const COPIES = 2;
const inputsOf = (build: Tier1Build, answers: Answers): ImportInputs => ({
    research: build.research,
    answers,
    setpoint: { ...build.setpoint, copies: COPIES },
});

function buildOf(outcome: ImportOutcome, what: string): ImportBuild {
    if (outcome.kind !== "build") throw new Error(`${what}: the problem ${outcome.problem}`);
    return outcome;
}

const samePoint = (a: Point | undefined, b: Point | undefined, translation: Point) =>
    a !== undefined && b !== undefined && a.x - translation.x === b.x && a.y - translation.y === b.y;

/** Every outcome of a build as its questions are answered with the values of its read (the rule of the import's own test), and the keys left unanswered */
type Asked = { build: { name: string }; text: string; rounds: ImportBuild[]; settled: ImportBuild; unanswered: string[] };

/** Asks a text again with the answers so far, until no question is left that the rule can answer */
function settleText(build: { name: string }, text: string, inputsOf: (answers: Answers) => ImportInputs, answerOf: (q: ImportBuild["questions"][number]) => Answers[string] | undefined): Asked {
    const answers: Answers = {};
    const unanswered = new Set<string>();
    let outcome = buildOf(importBlueprint(text, inputsOf({}), DATA), build.name);
    const rounds = [outcome];
    for (let round = 0; round < 12; round += 1) {
        const fresh = outcome.questions.filter((q) => answers[q.key] === undefined && !unanswered.has(q.key));
        if (fresh.length === 0) return { build, text, rounds, settled: outcome, unanswered: [...unanswered] };
        for (const q of fresh) {
            const answer = answerOf(q);
            if (answer === undefined) unanswered.add(q.key);
            else answers[q.key] = answer;
        }
        outcome = buildOf(importBlueprint(text, inputsOf(answers), DATA), build.name);
        rounds.push(outcome);
    }
    throw new Error(`${build.name}: the answers did not settle`);
}

function askedOf(build: Tier1Build): Asked {
    const text = read(path.join(ENGINE, build.blueprint)).trim();
    const decoded = decodeBlueprint(text);
    if (decoded.kind !== "blueprint") throw new Error(`${build.name}: not a blueprint`);
    const entities = decoded.entities;
    const world = worldOf(entities, worldDataOf(DATA));
    const geometry = geometryOf(world, byKind(entities), geometryDataOf(DATA));
    const source = JSON.parse(read(build.read_kind === "config" ? path.join(ENGINE, build.blueprint.replace(/\.scaffold$/, ".json")) : path.join(FIXTURES, build.read))) as ReadFile;
    const t = build.frame.translation;
    const at = (n: number) => entities.find((e) => e.entity_number === n)?.position;
    const beltAtLine = (first: number): ReadBelt | undefined => {
        const line = geometry.lines.find((l) => l.first === first);
        for (const end of [...geometry.ends].sort((a, b) => a.inserter - b.inserter)) {
            for (const side of ["source", "sink"] as const) {
                const e = end[side];
                if (!e || e.target !== "belt" || !line?.pieces.includes(e.entity_number)) continue;
                const arm = source.inserters?.find((r) => samePoint(r.position, at(end.inserter), t));
                const read_end = arm?.[side];
                if (read_end?.type === "belt") return source.belts?.find((b) => b.id === read_end.id);
            }
        }
        return undefined;
    };
    const answerOf = (q: ImportBuild["questions"][number]): Answers[string] | undefined => {
        if (q.kind === "drill-ore") return readItem((source.drills?.configs ?? []).find((d) => samePoint(d.position, at(q.subject.entity_number), t))?.mined_item_name);
        const belt = beltAtLine(q.subject.entity_number);
        if (q.kind === "lane-item") {
            const lanes = belt?.lanes ?? [];
            if (lanes.length === 2) return readItem(lanes[(q.subject.lane as number) - 1].ingredient);
            return lanes.length === 1 && q.subject.lane === 2 ? readItem(lanes[0].ingredient) : undefined;
        }
        return (belt?.lanes ?? []).find((l) => l.sharing !== undefined)?.sharing ?? "shared";
    };

    return settleText(build, text, (answers) => inputsOf(build, answers), answerOf);
}

/** A blueprint string for a JSON text, as the game writes them: a zero, then base64 of the deflated text */
const pack = (json: unknown): string => "0" + Buffer.from(pako.deflate(new TextEncoder().encode(JSON.stringify(json)))).toString("base64");
const VERSION_2 = 2 * 2 ** 48 + 1 * 2 ** 32 + 25 * 2 ** 16 + 10;

/**
 * A belt of four pieces that nothing puts items on, with a taker into a machine that makes logistic science packs and a
 * taker into a chest: both lanes are asked, and an answer to one lane fills the other. No public build asks a lane question.
 */
function twoLanesAsked(): string {
    const belt = (entity_number: number, y: number) => ({ entity_number, name: "transport-belt", position: { x: 0.5, y }, direction: 8 });
    const entities = [
        belt(1, 0.5), belt(2, 1.5), belt(3, 2.5), belt(4, 3.5),
        { entity_number: 5, name: "stack-inserter", position: { x: 1.5, y: 0.5 }, direction: 12 },
        { entity_number: 6, name: "assembling-machine-3", position: { x: 3.5, y: 0.5 }, recipe: "logistic-science-pack" },
        { entity_number: 7, name: "stack-inserter", position: { x: 1.5, y: 3.5 }, direction: 12 },
        { entity_number: 8, name: "steel-chest", position: { x: 2.5, y: 3.5 } },
    ];
    return pack({ blueprint: { item: "blueprint", version: VERSION_2, entities } });
}
const HAND_LANES: Answers = { "lane-item:1:1": { name: "inserter", quality: "normal" }, "lane-item:1:2": { name: "transport-belt", quality: "normal" } };
const byHand = (answers: Answers): ImportInputs => ({ research: TIER1[0].research, answers, setpoint: { copies: COPIES } });

const ASKED = [
    ...TIER1.map(askedOf),
    settleText({ name: "two lanes asked" }, twoLanesAsked(), byHand, (q) => HAND_LANES[q.key] ?? (q.kind === "lane-sharing" ? "shared" : undefined)),
];
const ROUNDS = ASKED.flatMap((a) => a.rounds.map((outcome, round) => ({ name: `${a.build.name} round ${round}`, build: a.build, outcome, asked: a })));

const decodedOf = (asked: Asked) => {
    const decoded = decodeBlueprint(asked.text);
    if (decoded.kind !== "blueprint") throw new Error("not a blueprint");
    return decoded.entities;
};

describe("the numbers of the questions", () => {
    it("each question's label number is the place of its line or of its drill, and some belt question is seen", () => {
        let belt_questions = 0;
        for (const { name, outcome } of ROUNDS) {
            const { lines, drills } = outcome.layout;
            for (const q of outcome.questions) {
                const number = Number(/^(?:Belt|Drill) (\d+)$/.exec(q.subject.label)?.[1]);
                const place = q.kind === "drill-ore"
                    ? drills.find((d) => d.entity_number === q.subject.entity_number)?.place
                    : lines.find((l) => l.first === q.subject.entity_number)?.place;
                expect(number, `${name} ${q.key}`).toBe(place);
                if (q.kind !== "drill-ore") belt_questions += 1;
            }
        }
        expect(belt_questions).toBeGreaterThan(0);
    });

    it("no two lines share a place and no two drills share one", () => {
        for (const { name, outcome } of ROUNDS) {
            const line_places = outcome.layout.lines.map((l) => l.place);
            const drill_places = outcome.layout.drills.map((d) => d.place);
            expect(new Set(line_places).size, name).toBe(line_places.length);
            expect(new Set(drill_places).size, name).toBe(drill_places.length);
            expect(line_places.every((p) => Number.isInteger(p) && p >= 1), name).toBe(true);
        }
        expect(ROUNDS.some(({ outcome }) => outcome.layout.lines.length > 0)).toBe(true);
        expect(ROUNDS.some(({ outcome }) => outcome.layout.drills.length > 0)).toBe(true);
    });

    it("a line's belt id is a belt of the list, with one lane line for each of its lanes", () => {
        for (const { name, outcome } of ROUNDS) {
            for (const line of outcome.layout.lines) {
                if (line.belt === null) {
                    expect(line.lane_lines, `${name} line ${line.first}`).toEqual([1, 2]);
                    continue;
                }
                const belt = outcome.belts.find((b) => b.id === line.belt);
                expect(belt, `${name} line ${line.first}`).toBeDefined();
                if (line.lane_lines !== null) expect(line.lane_lines.length, `${name} line ${line.first}`).toBe(belt!.lanes.length);
            }
        }
    });
});

describe("the inserters of the layout", () => {
    it("each inserter whose two ends are a listed or held-back entity is in exactly one of the lists and the held-back rows, and its belt ends name lines", () => {
        let held = 0;
        for (const asked of ASKED) {
            const decoded = decodeBlueprint(asked.text);
            if (decoded.kind !== "blueprint") throw new Error("not a blueprint");
            const world = worldOf(decoded.entities, worldDataOf(DATA));
            const geometry = geometryOf(world, byKind(decoded.entities), geometryDataOf(DATA));
            for (const [round, outcome] of asked.rounds.entries()) {
                const name = `${asked.build.name} round ${round}`;
                const row_of = new Map(outcome.entities.flatMap((e) => (e.row ? [[e.entity_number, e.row] as const] : [])));
                const line_of_piece = new Map(outcome.layout.lines.flatMap((l) => geometry.lines.find((g) => g.first === l.first)!.pieces.map((p) => [p, l] as const)));
                const held_belt_ids = new Set(outcome.layout.held_back.belts.map((b) => b.id));
                const drawn = (end: (typeof geometry.ends)[number]["source"]): boolean => {
                    if (end === null || end === undefined) return false;
                    if (end.target === "belt") {
                        const line = line_of_piece.get(end.entity_number);
                        return line !== undefined && (line.belt !== null || held_belt_ids.has(line.place));
                    }
                    return row_of.get(end.entity_number)?.list === (end.target === "chest" ? "chests" : "machines");
                };
                const held_back = outcome.layout.inserter_lines.filter((i) => i.held_back).map((i) => i.entity_number);
                held += held_back.length;
                for (const end of geometry.ends) {
                    if (!drawn(end.source) || !drawn(end.sink)) continue;
                    const in_list = row_of.get(end.inserter)?.list === "inserters" ? 1 : 0;
                    const in_held = held_back.filter((n) => n === end.inserter).length;
                    expect(in_list + in_held, `${name} inserter ${end.inserter}`).toBe(1);
                }
                const line_firsts = new Set(outcome.layout.lines.map((l) => l.first));
                for (const row of outcome.layout.inserter_lines) {
                    for (const first of [row.source_line, row.sink_line]) if (first !== null) expect(line_firsts.has(first), `${name} inserter ${row.entity_number}`).toBe(true);
                }
                expect(outcome.layout.held_back.inserters.length, name).toBe(held_back.length);
            }
        }
        expect(held).toBeGreaterThan(0);
    });

    it("each belt end of a kept inserter is on the line whose belt id the inserter's end holds", () => {
        for (const { name, outcome } of ROUNDS) {
            const by_id = new Map(outcome.layout.inserter_lines.filter((i) => !i.held_back).map((i) => [i.id, i]));
            const line_of = new Map(outcome.layout.lines.map((l) => [l.first, l]));
            for (const inserter of outcome.inserters) {
                const row = by_id.get(inserter.id as number);
                expect(row, `${name} inserter ${inserter.id}`).toBeDefined();
                for (const [end, first] of [[inserter.source, row!.source_line], [inserter.sink, row!.sink_line]] as const) {
                    if (end.type !== "belt") expect(first, `${name} inserter ${inserter.id}`).toBeNull();
                    else expect(line_of.get(first as number)?.belt, `${name} inserter ${inserter.id}`).toBe(end.id);
                }
            }
        }
    });
});

describe("the pieces of the layout", () => {
    it("each piece an inserter end reaches is listed with the blueprint's own position and direction, north where it leaves the direction out", () => {
        let pieces = 0;
        for (const asked of ASKED) {
            const entities = decodedOf(asked);
            const world = worldOf(entities, worldDataOf(DATA));
            const geometry = geometryOf(world, byKind(entities), geometryDataOf(DATA));
            const reached = new Set(geometry.ends.flatMap((e) => [e.source, e.sink]).flatMap((end) => (end && end.target === "belt" ? [end.entity_number] : [])));
            const listed = new Set<number>();
            for (const line of asked.settled.layout.lines) {
                for (const piece of line.pieces) {
                    const entity = entities.find((e) => e.entity_number === piece.entity_number)!;
                    expect(piece.x, `${asked.build.name} piece ${piece.entity_number}`).toBe(entity.position.x);
                    expect(piece.y, `${asked.build.name} piece ${piece.entity_number}`).toBe(entity.position.y);
                    expect(piece.direction, `${asked.build.name} piece ${piece.entity_number}`).toBe(entity.direction ?? 0);
                    const placed = world.piece(piece.entity_number)!;
                    expect(piece.shape, `${asked.build.name} piece ${piece.entity_number}`).toBe(placed.shape);
                    listed.add(piece.entity_number);
                    pieces += 1;
                }
            }
            expect([...listed].sort((a, b) => a - b), asked.build.name).toEqual([...reached].sort((a, b) => a - b));
        }
        expect(pieces).toBeGreaterThan(0);
    });
});

describe("the suggestions of a belt's two lanes", () => {
    /** A belt running north that nothing puts items on, with a taker into a machine that makes rails and the machine's own output belt */
    const railBelt = (): string => {
        const column = (first: number, x: number) => [0.5, 1.5, 2.5, 3.5].map((y, i) => ({ entity_number: first + i, name: "turbo-transport-belt", position: { x, y } }));
        return pack({ blueprint: { item: "blueprint", version: VERSION_2, entities: [
            ...column(1, 0.5), ...column(8, 6.5),
            { entity_number: 5, name: "stack-inserter", position: { x: 1.5, y: 1.5 }, direction: 12 },
            { entity_number: 6, name: "assembling-machine-3", position: { x: 3.5, y: 1.5 }, recipe: "rail" },
            { entity_number: 7, name: "stack-inserter", position: { x: 5.5, y: 1.5 }, direction: 12 },
        ] } });
    };

    it("suggests an item on lane 2 after it is answered on lane 1, and takes it on both", () => {
        const [stick, steel, stone] = ["iron-stick", "steel-plate", "stone"].map((name): ItemRef => ({ name, quality: "normal" }));
        const at = (answers: Answers) => buildOf(importBlueprint(railBelt(), byHand(answers), DATA), "a rail belt");
        const laneQuestions = (build: ImportBuild) => build.questions.filter((q) => q.kind === "lane-item").map((q) => [q.subject.lane, q.candidates]);
        const none = at({});
        expect(laneQuestions(none)).toEqual([[1, [stick, steel, stone]], [2, [stick, steel, stone]]]);
        const [lane1, lane2] = none.questions.filter((q) => q.kind === "lane-item").map((q) => q.key);
        expect(laneQuestions(at({ [lane1]: stone }))).toEqual([[2, [stick, steel, stone]]]);
        const both = at({ [lane1]: stone, [lane2]: stone });
        expect(laneQuestions(both)).toEqual([]);
        expect(both.belts.map((b) => b.lanes.map((l) => l.ingredient))).toContainEqual([stone, stone]);
    });
});

describe("the rows the questions hold back", () => {
    it("a line whose other lane the import fills is a belt of the lists after one answer, with no row held back", () => {
        const text = twoLanesAsked();
        const asked = buildOf(importBlueprint(text, byHand({}), DATA), "two lanes asked");
        expect(asked.questions.map((q) => q.key)).toEqual(["lane-item:1:1", "lane-item:1:2", "lane-sharing:1"]);
        expect(asked.layout.held_back.belts.map((b) => b.id)).toEqual([1]);
        // the taker into the steel chest has no chest row to draw, so only the taker into the machine is held back
        expect(asked.layout.held_back.inserters.map((i) => i.id)).toEqual([1]);
        const filled = buildOf(importBlueprint(text, byHand({ "lane-item:1:1": { name: "inserter", quality: "normal" } }), DATA), "two lanes asked");
        expect(filled.questions.map((q) => q.key)).toEqual(["lane-sharing:1"]);
        expect(filled.layout.held_back).toEqual({ belts: [], inserters: [], drills: [] });
        expect(filled.layout.lines.map((l) => [l.place, l.belt, l.lane_lines])).toEqual([[1, 1, [1, 2]]]);
        expect(filled.belts.map((b) => b.lanes.map((l) => l.ingredient))).toEqual([[{ name: "inserter", quality: "normal" }, { name: "transport-belt", quality: "normal" }]]);
    });

    it("a lane the import fills from its sibling's answer is listed as filled, and not as drop-fed", () => {
        const filled = buildOf(importBlueprint(twoLanesAsked(), byHand({ "lane-item:1:1": { name: "inserter", quality: "normal" } }), DATA), "two lanes asked");
        expect(filled.layout.lines.map((l) => [l.filled_lanes, l.drop_fed_lanes])).toEqual([[[2], undefined]]);
    });

    it("a lane filled from its sibling's answer stays listed as filled in a selected section, until it is answered itself", () => {
        const { blueprint } = JSON.parse(pako.inflate(Buffer.from(twoLanesAsked().slice(1), "base64"), { toText: true })) as { blueprint: { entities: { entity_number: number; position: Point }[] } };
        // with an output, and the same build again apart from it, so that a section is less than the paste
        const row = [...blueprint.entities,
            { entity_number: 9, name: "stack-inserter", position: { x: 5.5, y: 0.5 }, direction: 12 },
            { entity_number: 10, name: "transport-belt", position: { x: 6.5, y: 0.5 }, direction: 8 }];
        const again = row.map((e) => ({ ...e, entity_number: e.entity_number + 20, position: { x: e.position.x + 20, y: e.position.y } }));
        const text = pack({ blueprint: { ...blueprint, entities: [...row, ...again] } });
        const inserter: ItemRef = { name: "inserter", quality: "normal" };
        const cutOf = (answers: Answers) => buildOf(importBlueprint(text, { ...byHand(answers), selection: [6] }, DATA), "a section");
        const first = (build: ImportBuild) => build.layout.lines.find((l) => l.first === 1)!;

        const asked = cutOf({});
        expect(asked.selection!.units.length).toBeLessThan(asked.units!.length);
        expect(asked.questions.map((q) => q.key)).toEqual(expect.arrayContaining(["lane-item:1:1", "lane-item:1:2"]));
        expect(first(asked).filled_lanes).toBeUndefined();

        const one = cutOf({ "lane-item:1:1": inserter });
        expect(one.questions.map((q) => q.key)).not.toContain("lane-item:1:2");
        expect(first(one).filled_lanes).toEqual([2]);

        // the user's own answer wins over the filled item, the same item on both lanes included
        const both = cutOf({ "lane-item:1:1": inserter, "lane-item:1:2": inserter });
        expect(first(both).filled_lanes).toBeUndefined();
        expect(both.belts.find((b) => b.id === first(both).belt)!.lanes.map((l) => l.ingredient)).toEqual([inserter, inserter]);
    });

    it("a lane that a drop feeds is listed as drop-fed, and not as filled", () => {
        const lines = ROUNDS.flatMap(({ outcome }) => outcome.layout.lines).filter((l) => (l.drop_fed_lanes ?? []).length > 0);
        expect(lines.length).toBeGreaterThan(0);
        for (const line of lines) for (const lane of line.drop_fed_lanes!) expect(line.filled_lanes ?? []).not.toContain(lane);
    });

    it("a line with an open lane question is a belt row with its place as id, its asked lane without an item", () => {
        let checked = 0;
        for (const { name, outcome } of ROUNDS) {
            for (const q of outcome.questions.filter((it) => it.kind === "lane-item")) {
                const line = outcome.layout.lines.find((l) => l.first === q.subject.entity_number)!;
                const row = outcome.layout.held_back.belts.find((b) => b.id === line.place);
                expect(row, `${name} ${q.key}`).toBeDefined();
                expect(row!.lanes[(q.subject.lane as number) - 1].ingredient, `${name} ${q.key}`).toBe(null);
                expect(line.belt, `${name} ${q.key}`).toBeNull();
                checked += 1;
            }
        }
        expect(checked).toBeGreaterThan(0);
    });

    it("the held-back ids stay apart from the kept ones in their lists", () => {
        for (const { name, outcome } of ROUNDS) {
            const kept = new Set(outcome.inserters.map((i) => i.id));
            for (const row of outcome.layout.held_back.inserters) expect(kept.has(row.id), `${name} inserter ${row.id}`).toBe(false);
            const held = outcome.layout.held_back.inserters.map((i) => i.id);
            expect(new Set(held).size, name).toBe(held.length);
        }
    });

    it("with every question answered with the build's values, no row is held back", () => {
        for (const asked of ASKED) {
            // a build whose rule leaves a key unanswered is named in the report and left out here
            if (asked.unanswered.length > 0) continue;
            const { held_back } = asked.settled.layout;
            expect(held_back, asked.build.name).toEqual({ belts: [], inserters: [], drills: [] });
            expect(asked.settled.layout.inserter_lines.some((i) => i.held_back), asked.build.name).toBe(false);
        }
    });

    it("a drill whose ore is asked is a drill row with its place as id and no ore", () => {
        let checked = 0;
        for (const { name, outcome } of ROUNDS) {
            for (const q of outcome.questions.filter((it) => it.kind === "drill-ore")) {
                const drill = outcome.layout.drills.find((d) => d.entity_number === q.subject.entity_number)!;
                const row = outcome.layout.held_back.drills.find((d) => d.id === drill.place);
                expect(row, `${name} ${q.key}`).toBeDefined();
                expect(row!.mined_item_name, `${name} ${q.key}`).toBe(null);
                expect(drill.drill, `${name} ${q.key}`).toBeNull();
                checked += 1;
            }
        }
        expect(checked).toBeGreaterThan(0);
    });
});

describe("route_pieces and omitRouteGeometry", () => {
    function stripRouteFields(outcome: ImportBuild) {
        const stripLayout = (layout: ImportBuild["layout"]) => {
            const { route_pieces: _rp, unpaired_output_entrances: _ue, ...rest } = layout;
            void _rp;
            void _ue;
            return rest;
        };
        return {
            ...outcome,
            layout: stripLayout(outcome.layout),
            whole: outcome.whole === null ? null : { ...outcome.whole, layout: stripLayout(outcome.whole.layout) },
        };
    }

    it("emits straight runs, left/right curves, paired undergrounds, splitters (2x1 and 1x2, own line), loaders and reached flags", () => {
        const entities = [
            // Straight east run -> right curve south -> left curve east -> paired underground -> east splitter (1x2) -> belt -> east input loader (2x1) -> chest
            { entity_number: 1, name: "transport-belt", position: { x: 0.5, y: 0.5 }, direction: 4 },
            { entity_number: 2, name: "transport-belt", position: { x: 1.5, y: 0.5 }, direction: 4 },
            { entity_number: 3, name: "transport-belt", position: { x: 2.5, y: 0.5 }, direction: 8 },
            { entity_number: 4, name: "transport-belt", position: { x: 2.5, y: 1.5 }, direction: 4 },
            { entity_number: 5, name: "underground-belt", position: { x: 3.5, y: 1.5 }, direction: 4, type: "input" },
            { entity_number: 6, name: "underground-belt", position: { x: 6.5, y: 1.5 }, direction: 4, type: "output" },
            { entity_number: 7, name: "fast-splitter", position: { x: 7.5, y: 2 }, direction: 4 },
            { entity_number: 8, name: "transport-belt", position: { x: 8.5, y: 1.5 }, direction: 4 },
            { entity_number: 9, name: "loader", position: { x: 10, y: 1.5 }, direction: 4, type: "input" },
            { entity_number: 10, name: "infinity-chest", position: { x: 11.5, y: 1.5 }, infinity_settings: { remove_unfiltered_items: true } },
            // North splitter (2x1) and north output loader (1x2)
            { entity_number: 11, name: "splitter", position: { x: 2, y: 6.5 }, direction: 0 },
            { entity_number: 12, name: "loader", position: { x: 5.5, y: 6 }, direction: 0, type: "output" },
            // Inserter reaching only belt 1 into a gear machine
            { entity_number: 13, name: "stack-inserter", position: { x: 0.5, y: -0.5 }, direction: 0 },
            { entity_number: 14, name: "assembling-machine-3", position: { x: 0.5, y: -2.5 }, recipe: "iron-gear-wheel" },
        ];
        const text = pack({ blueprint: { item: "blueprint", version: VERSION_2, entities } });
        const outcome = buildOf(importBlueprint(text, { research: TIER1[0].research, answers: {} }, DATA), "route geometry shapes");
        const pieces = outcome.layout.route_pieces;
        expect(pieces).toBeDefined();
        expect(pieces).toEqual([
            { entity_number: 1, name: "transport-belt", line: 1, kind: "belt", x: 0.5, y: 0.5, width: 1, height: 1, direction: 4, shape: "straight", outputs: [2], reached: true },
            { entity_number: 2, name: "transport-belt", line: 1, kind: "belt", x: 1.5, y: 0.5, width: 1, height: 1, direction: 4, shape: "straight", inputs: [1], outputs: [3] },
            { entity_number: 3, name: "transport-belt", line: 1, kind: "belt", x: 2.5, y: 0.5, width: 1, height: 1, direction: 8, shape: "right", inputs: [2], outputs: [4] },
            { entity_number: 4, name: "transport-belt", line: 1, kind: "belt", x: 2.5, y: 1.5, width: 1, height: 1, direction: 4, shape: "left", inputs: [3], outputs: [5] },
            { entity_number: 5, name: "underground-belt", line: 1, kind: "underground", x: 3.5, y: 1.5, width: 1, height: 1, direction: 4, end: "input", partner: 6, inputs: [4] },
            { entity_number: 6, name: "underground-belt", line: 1, kind: "underground", x: 6.5, y: 1.5, width: 1, height: 1, direction: 4, end: "output", partner: 5, outputs: [7] },
            { entity_number: 7, name: "fast-splitter", line: 7, kind: "splitter", x: 7.5, y: 2, width: 1, height: 2, direction: 4, inputs: [6], outputs: [8] },
            { entity_number: 8, name: "transport-belt", line: 8, kind: "belt", x: 8.5, y: 1.5, width: 1, height: 1, direction: 4, shape: "straight", inputs: [7], outputs: [9] },
            { entity_number: 9, name: "loader", line: 8, kind: "loader", x: 10, y: 1.5, width: 2, height: 1, direction: 4, end: "input", inputs: [8] },
            { entity_number: 11, name: "splitter", line: 11, kind: "splitter", x: 2, y: 6.5, width: 2, height: 1, direction: 0 },
            { entity_number: 12, name: "loader", line: 12, kind: "loader", x: 5.5, y: 6, width: 1, height: 2, direction: 0, end: "output" },
        ]);
        // LayoutLine.pieces remains strictly inserter-reached pieces
        expect(outcome.layout.lines.find((l) => l.first === 1)?.pieces.map((p) => p.entity_number)).toEqual([1]);
        expect(outcome.layout.lines.find((l) => l.first === 7)?.pieces).toEqual([]);
        expect(outcome.layout.lines.find((l) => l.first === 8)?.pieces).toEqual([]);
    });

    it("keeps whole route_pieces on whole.layout in cuts, omits them on cut.layout and with omitRouteGeometry, and preserves all other fields", () => {
        const unit = (dy: number, first: number) => [
            { entity_number: first, name: "turbo-transport-belt", position: { x: 0.5, y: dy + 0.5 }, direction: 4 },
            { entity_number: first + 1, name: "turbo-transport-belt", position: { x: 1.5, y: dy + 0.5 }, direction: 4 },
            { entity_number: first + 2, name: "turbo-transport-belt", position: { x: 2.5, y: dy + 0.5 }, direction: 4 },
            { entity_number: first + 3, name: "turbo-underground-belt", position: { x: 3.5, y: dy + 0.5 }, direction: 4, type: "input" },
            { entity_number: first + 4, name: "turbo-transport-belt", position: { x: 1.5, y: dy + 1.5 }, direction: 0 },
            { entity_number: first + 5, name: "stack-inserter", position: { x: 0.5, y: dy + 1.5 }, direction: 12 },
            { entity_number: first + 6, name: "assembling-machine-3", position: { x: -1.5, y: dy + 1.5 }, recipe: "iron-gear-wheel" },
            { entity_number: first + 7, name: "fast-inserter", position: { x: -3.5, y: dy + 1.5 }, direction: 12 },
            {
                entity_number: first + 8,
                name: "infinity-chest",
                position: { x: -4.5, y: dy + 1.5 },
                infinity_settings: { remove_unfiltered_items: false, filters: [{ index: 1, name: "iron-plate", count: 50, mode: "exactly" }] },
            },
        ];
        const text = pack({ blueprint: { item: "blueprint", version: VERSION_2, entities: [...unit(0, 1), ...unit(10, 20)] } });
        const research: ImportInputs["research"] = {
            ...TIER1[0].research,
            bonuses: { ...TIER1[0].research.bonuses, belt_stack_size_bonus: 3 },
        };

        const whole = buildOf(importBlueprint(text, { research, answers: {} }, DATA), "whole");
        const whole_omitted = buildOf(importBlueprint(text, { research, answers: {}, omitRouteGeometry: true }, DATA), "whole omitted");
        expect(whole.layout.route_pieces?.map((p) => p.entity_number)).toEqual([1, 2, 3, 4, 5, 20, 21, 22, 23, 24]);
        expect(whole_omitted.layout.route_pieces).toBeUndefined();
        expect(whole.layout.unpaired_output_entrances).toEqual([4, 23]);
        expect(whole_omitted.layout.unpaired_output_entrances).toEqual([4, 23]);
        expect(stripRouteFields(whole)).toEqual(stripRouteFields(whole_omitted));

        const cut = buildOf(importBlueprint(text, { research, answers: {}, selection: [7] }, DATA), "cut");
        const cut_omitted = buildOf(importBlueprint(text, { research, answers: {}, selection: [7], omitRouteGeometry: true }, DATA), "cut omitted");
        expect(cut.selection?.units).toEqual([7]);
        expect(cut.layout.route_pieces).toBeUndefined();
        expect(cut.whole?.layout.route_pieces).toEqual(whole.layout.route_pieces);
        expect(cut.layout.unpaired_output_entrances).toEqual([4]);
        expect(cut.whole?.layout.unpaired_output_entrances).toEqual([4, 23]);
        expect(cut_omitted.layout.route_pieces).toBeUndefined();
        expect(cut_omitted.whole?.layout.route_pieces).toBeUndefined();
        expect(cut_omitted.layout.unpaired_output_entrances).toEqual([4]);
        expect(cut_omitted.whole?.layout.unpaired_output_entrances).toEqual([4, 23]);
        expect(stripRouteFields(cut)).toEqual(stripRouteFields(cut_omitted));

        // LayoutLine.pieces matches reached route_pieces across all settled fixture builds
        for (const asked of ASKED) {
            const settled = asked.settled;
            const omitted = buildOf(importBlueprint(asked.text, { research: settled.research, answers: {}, omitRouteGeometry: true }, DATA), asked.build.name);
            expect(settled.layout.route_pieces).toBeDefined();
            expect(omitted.layout.route_pieces).toBeUndefined();
            const reached_from_route = settled.layout.route_pieces!.filter((p) => p.reached).map((p) => p.entity_number);
            const reached_from_lines = settled.layout.lines.flatMap((l) => l.pieces.map((p) => p.entity_number)).sort((a, b) => a - b);
            expect(reached_from_route, asked.build.name).toEqual(reached_from_lines);
        }
    });

    it("omits unplaced, off-grid, non-cardinal and duplicate entities from route_pieces without throwing", () => {
        const entities = [
            { entity_number: 1, name: "transport-belt", position: { x: 0.5, y: 0.5 }, direction: 4 },
            { entity_number: 1, name: "transport-belt", position: { x: 5.5, y: 0.5 }, direction: 8 }, // duplicate number
            { entity_number: 2, name: "not-a-known-belt", position: { x: 1.5, y: 0.5 }, direction: 4 }, // unknown prototype
            { entity_number: 3, name: "transport-belt", position: { x: 2.5, y: 0.5 }, direction: 2 }, // non-cardinal direction
            { entity_number: 5, name: "car", position: { x: 4.5, y: 0.5 }, direction: 0 }, // off-grid unplaced vehicle
        ];
        const text = pack({ blueprint: { item: "blueprint", version: VERSION_2, entities } });
        const outcome = buildOf(importBlueprint(text, { research: TIER1[0].research, answers: {} }, DATA), "malformed entities");
        expect(outcome.layout.route_pieces).toEqual([
            { entity_number: 1, name: "transport-belt", line: 1, kind: "belt", x: 0.5, y: 0.5, width: 1, height: 1, direction: 4, shape: "straight" },
        ]);

        // Direct guard: questionLayoutOf skips a piece whose world entity is unplaced or missing tiles
        const base_world = worldOf([
            { entity_number: 1, name: "transport-belt", position: { x: 0.5, y: 0.5 }, direction: 4 },
            { entity_number: 2, name: "transport-belt", position: { x: 1.5, y: 0.5 }, direction: 4 },
        ], worldDataOf(DATA));
        const synthetic_world = {
            ...base_world,
            entity: (n: number) => n === 2 ? { ...base_world.entity(2)!, placed: false, tiles: [] } : base_world.entity(n),
        };
        const geometry = geometryOf(base_world, byKind([
            { entity_number: 1, name: "transport-belt", position: { x: 0.5, y: 0.5 }, direction: 4, mirror: false, quality: "normal", filters: [], use_filters: false, requests: [] },
            { entity_number: 2, name: "transport-belt", position: { x: 1.5, y: 0.5 }, direction: 4, mirror: false, quality: "normal", filters: [], use_filters: false, requests: [] },
        ]), geometryDataOf(DATA));
        const places = placesOf(synthetic_world, geometry, ["mining-drill"]);
        const layout = questionLayoutOf({
            world: synthetic_world,
            geometry,
            flows: { lanes: [], pieces: [], machines: [], chests: [], drills: [], left_out_drills: [], recyclers: [], circuit_set: [], unread: [], questions: [], no_product: [], drop_hands: [] },
            ids: { machines: [], belts: [], chests: [], drills: [], inserters: [], left_out_inserters: [], left_out_drills: [], lines: [], differences: [], problems: [], final: true },
            places,
            entity_of: new Map([[1, { position: { x: 0.5, y: 0.5 }, direction: 4 }], [2, { position: { x: 1.5, y: 0.5 }, direction: 4 }]]),
            kept_inserters: [],
            kept_chests: [],
            include_route_geometry: true,
        });
        expect(layout.route_pieces?.map((p) => p.entity_number)).toEqual([1]);
    });
});
