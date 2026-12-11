/**
 * The output-lines fixtures (fixtures/output-lines/<shape>/): each is a readable mock blueprint (`blueprint.json`), what the
 * import gives of it (`lists.json`: belts, inserters, notes, the inserters' entity numbers and the config lane each end
 * line stands for) and the `output_lines` section that its output lines are (`output_lines.json`). This file checks that
 * each section is the blueprint's, that the checks and the join model take it, and that the writer gives it.
 */
import fs from "fs";
import path from "path";
import pako from "pako";
import { describe, expect, it } from "vitest";
import type { BeltConfig, InserterConfig } from "../config/schema";
import { outputLinesProblems, type OutputLinesGraph } from "../config/output-lines";
import type { FactorioData } from "../data/factorio-data-types";
import { JoinModel } from "../entities/belt/join/join-model";
import { outputLineOf } from "../entities/belt/join/output-line";
import { writeOutputLines, type OutputLineSource, type OutputLinesWalk } from "./assemble";
import { importBlueprint, type ImportInputs } from "./index";
import type { ImportNote } from "./outcome";

const FIXTURES = path.join(__dirname, "fixtures", "output-lines");
const DATA = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../..", "resources", "data-filtered.json"), "utf8")) as FactorioData;
const VERSION_2 = 2 * 2 ** 48 + 1 * 2 ** 32 + 25 * 2 ** 16 + 10;
/** Belt stacks of 4, as the join model takes them */
const STACKS_OF_4: ImportInputs = {
    research: { profile: "Belt stacks of 4", template: "no-research", bonuses: { mining_drill_productivity_bonus: 0, inserter_stack_size_bonus: 0, bulk_inserter_capacity_bonus: 0, belt_stack_size_bonus: 3, recipes: {} } },
    answers: {},
};
const pack = (json: unknown): string => "0" + Buffer.from(pako.deflate(new TextEncoder().encode(JSON.stringify(json)))).toString("base64");

interface Entity { entity_number: number; name: string; position: { x: number; y: number }; direction?: number; type?: "input" | "output" }
interface Lists {
    belts: BeltConfig[];
    inserters: InserterConfig[];
    notes: ImportNote[];
    inserter_entities: Record<string, number>;
    terminal_sources: Record<string, OutputLineSource>;
}
const read = <T>(shape: string, file: string): T => JSON.parse(fs.readFileSync(path.join(FIXTURES, shape, file), "utf8")) as T;
const SHAPES = fs.readdirSync(FIXTURES).sort();
// Close the unused inlets for the paste comparison. The line model still reads the original fixtures.
const CLOSED_INLETS: Readonly<Record<string, Entity["position"]>> = {
    d: { x: 1.5, y: 2.5 },
    j: { x: -0.5, y: 0.5 },
};
/**
 * The shapes the join model runs: all but the splitter with no priority (j). j has a drop onto each splitter output for the
 * round trip: an output that no inserter touches has no belt row in the import, so its lines would be written as fallbacks
 */
const RUNNABLE = SHAPES.filter(shape => shape !== "j");

const RUN: Record<number, [number, number]> = { 0: [0, -1], 4: [1, 0], 8: [0, 1], 12: [-1, 0] };
const tile = (e: Entity) => [Math.floor(e.position.x), Math.floor(e.position.y)];

/** The length a transport line of the entity has in the game (join-rules.ts), or the lengths a belt's line can have */
function lengthsOf(e: Entity, index: number, entities: Entity[]): number[] {
    switch (e.name) {
        case "turbo-transport-belt": return index <= 2 ? [256, 295, 106] : [];
        case "turbo-loader": return index <= 2 ? [128] : [];
        case "turbo-splitter": return index <= 4 ? [179] : index <= 8 ? [128] : [];
        case "turbo-underground-belt": {
            if (index <= 2) return [128];
            if (index > 4 || e.type !== "input") return [];
            // the tunnel of an entrance: 256 a tile from the entrance to its exit, the next exit ahead that faces the same way
            const [x, y] = tile(e), [dx, dy] = RUN[e.direction!];
            for (let k = 1; k <= 10; k++) {
                const exit = entities.find(o => o.name === e.name && o.type === "output" && o.direction === e.direction
                    && tile(o)[0] === x + k * dx && tile(o)[1] === y + k * dy);
                if (exit) return [256 * k];
            }
            return [];
        }
        default: return [];
    }
}

describe.each(SHAPES)("the output-lines fixture %s", shape => {
    const blueprint = read<{ blueprint: { entities: Entity[] } }>(shape, "blueprint.json");
    const lists = read<Lists>(shape, "lists.json");
    const section = read<OutputLinesGraph>(shape, "output_lines.json");
    const entities = blueprint.blueprint.entities;
    const entity = (n: number) => entities.find(e => e.entity_number === n);

    it("is a blueprint of the game's version that imports with the belts and inserters of its lists", () => {
        expect((blueprint.blueprint as unknown as { version: number }).version).toBe(VERSION_2);
        const inlet = CLOSED_INLETS[shape];
        const paste = inlet === undefined ? blueprint : { blueprint: { ...blueprint.blueprint, entities: [
            ...entities, { entity_number: entities.length + 1, name: "steel-chest", position: inlet },
        ] } };
        const outcome = importBlueprint(pack(paste), STACKS_OF_4, DATA);
        expect(outcome.kind).toBe("build");
        if (outcome.kind !== "build") return;
        expect(outcome.belts).toEqual(lists.belts);
        expect(outcome.inserters).toEqual(lists.inserters);
        const rows = Object.fromEntries(outcome.entities.flatMap(e => e.row?.list === "inserters" ? [[String(e.row.id), e.entity_number]] : []));
        expect(rows).toEqual(lists.inserter_entities);
    });

    it("names the blueprint's entities, at the lengths of their kinds", () => {
        const lines = new Map(section.lines.map(line => [line.id, line]));
        for (const line of section.lines) {
            if (line.entity === undefined) {
                // a drain: a loader of 128 after the last line of a belt that leaves the blueprint
                const source = lines.get(line.id.replace(/^drain\//, ""));
                expect(line).toMatchObject({ length: 128, end: "loader" });
                expect(source?.feeds).toBe(line.id);
                continue;
            }
            const e = entity(line.entity)!;
            expect(e, line.id).toBeDefined();
            expect(line.id).toBe(`${line.entity}/${line.line}`);
            expect(lengthsOf(e, line.line!, entities), line.id).toContain(line.length);
            if (e.name === "turbo-loader") expect(line.end).toBe("loader");
            if (e.name === "turbo-transport-belt") {
                // the other transport line is left out where its lines were refused (no lane for its end)
                const other = lines.get(`${line.entity}/${3 - line.line!}`);
                if (other === undefined) continue;
                expect([line.length, other.length].sort(), line.id).toSatisfy(([a, b]: number[]) => (a === 256 && b === 256) || (a === 106 && b === 295));
            }
        }
        for (const drop of section.drops) {
            expect(entity(drop.entity!)?.name).toBe("stack-inserter");
            expect(lists.inserter_entities[String(drop.inserter)]).toBe(drop.entity);
        }
    });

    it("passes the checks of output lines with its lists", () => {
        expect(outputLinesProblems(section, lists)).toEqual([]);
    });

    it("is written by the writer from its lines in another order, and takes out the side-loaded note of each drop", () => {
        const walk: OutputLinesWalk = {
            lines: [...section.lines].reverse(),
            side_loads: [...section.side_loads].reverse(),
            splitters: section.splitters,
            drops: [...section.drops].reverse().map(({ entity: _, ...drop }) => drop),
            copies: section.copies,
            fallbacks: section.fallbacks,
        };
        const written = writeOutputLines({
            belts: lists.belts, inserters: lists.inserters, graph: walk, notes: lists.notes,
            inserter_entities: new Map(Object.entries(lists.inserter_entities).map(([id, n]) => [Number(id), n])),
            terminal_sources: new Map(Object.entries(lists.terminal_sources)),
        });
        expect(written.output_lines).toEqual(section);
        expect(Object.keys(written)).toEqual(["inserters", "belts", "output_lines", "notes"]);
        expect(written.belts).toBe(lists.belts);
        // the marks stay on the inserters
        expect(written.inserters).toBe(lists.inserters);
        const dropped = new Set(section.drops.map(drop => drop.entity));
        expect(written.notes).toEqual(lists.notes.filter(note => !(note.code === "drop:side-loaded" && dropped.has(note.entity_number))));
        expect(written.notes.some(note => note.code === "drop:side-loaded")).toBe(false);
    });
});

describe("the output-lines fixtures the join model runs", () => {
    const config = (shape: string) => ({ setpoint: { item: "iron-plate", copies: 1 }, inserters: [], belts: [], output_lines: read<OutputLinesGraph>(shape, "output_lines.json") });

    it.each(RUNNABLE)("builds a join model of %s", shape => {
        expect(() => new JoinModel(outputLineOf(config(shape))!.layout)).not.toThrow();
    });

    it("builds none of the splitter with no priority", () => {
        expect(() => new JoinModel(outputLineOf(config("j"))!.layout)).toThrow("a splitter's input priority is \"none\"");
    });

    it("moves the first stack of the drop onto an entrance from upstream 32 into the tunnel's line (c2)", () => {
        const line = outputLineOf(config("c2"))!;
        const [drop] = line.drops.values();
        expect(drop).toMatchObject({ line: "1/2", spot: 0 });
        const model = new JoinModel(line.layout);
        model.tick({ put_ons: [{ line: drop.line, position: drop.spot, time: "before-movement" }] });
        const tunnel = line.layout.lines.find(it => it.id === "1/4")!;
        expect(model.stacks()).toEqual([{ id: 1, line: "1/4", position: tunnel.length - 32 }]);
    });

    it("stands the upstream sender lane first where it has the higher transport line (k)", () => {
        const section = read<OutputLinesGraph>("k", "output_lines.json");
        // entity 6 heads south onto the line's north side: its line 2 (west) is on the upstream side
        const senders = section.lines.filter(line => line.entity === 6).map(line => line.id);
        expect(senders).toEqual(["6/2", "6/1"]);
        expect(section.side_loads.map(load => [load.sender, load.side])).toEqual([["6/2", "upstream"], ["6/1", "downstream"]]);
    });
});

describe("the writer of output lines", () => {
    const lists = read<Lists>("a", "lists.json");
    const fallbacks = [
        { inserter: 1, copy: 1, entity: 8, rule: "splitter-priority-none" as const, reason: "The splitter has no priority." },
    ];
    const write = (graph: OutputLinesWalk) => writeOutputLines({ belts: lists.belts, inserters: lists.inserters, graph, notes: lists.notes,
        inserter_entities: new Map([[1, 8]]), terminal_sources: new Map(Object.entries(lists.terminal_sources)) });

    it("writes the lines of fallbacks alone as { fallbacks }, and keeps the notes", () => {
        const written = write({ lines: [], side_loads: [], splitters: [], drops: [], copies: 1, fallbacks });
        expect(written.output_lines).toStrictEqual({ fallbacks });
        expect(written.notes).toBe(lists.notes);
    });

    it("writes no section where the walk gives no line and no fallback", () => {
        expect("output_lines" in write({ lines: [], side_loads: [], splitters: [], drops: [], copies: 1, fallbacks: [] })).toBe(false);
    });

    it("refuses a line with an end that it has no config belt for", () => {
        const section = read<OutputLinesGraph>("a", "output_lines.json");
        expect(() => writeOutputLines({ belts: lists.belts, inserters: lists.inserters, notes: [], inserter_entities: new Map(), terminal_sources: new Map(),
            graph: { ...section, drops: [] } })).toThrow("Output line \"4/1\" has an end and no config belt it ends on");
    });

    /** The walk of a fixture's section: its lines and drops as the writer takes them */
    const walkOf = (section: OutputLinesGraph): OutputLinesWalk => ({ lines: section.lines, side_loads: section.side_loads, splitters: section.splitters,
        drops: section.drops.map(({ entity: _, ...drop }) => drop), copies: section.copies, fallbacks: section.fallbacks });

    it("writes the drops of lines that end on a transport line with no lane as fallbacks (graph-refused), and leaves those lines out", () => {
        // fixture a with the buffer onto transport line 1 of the straight belt, whose row lists only transport line 2 (lanes [2])
        const section = read<OutputLinesGraph>("a", "output_lines.json");
        const graph = walkOf({ ...section, side_loads: section.side_loads.map(load => ({ ...load, receiver: "2/1" })) });
        const written = writeOutputLines({ belts: lists.belts, inserters: lists.inserters, graph, notes: lists.notes, inserter_entities: new Map([[1, 8]]),
            terminal_sources: new Map<string, OutputLineSource>([["4/1", { belt: 1, lane: null, physical: 1 }], ["4/2", { belt: 1, lane: 1, physical: 2 }]]) });
        expect(written.output_lines).toEqual({
            lines: section.lines.filter(line => ["1/2", "2/2", "3/2", "4/2"].includes(line.id)),
            side_loads: [], splitters: [], drops: [],
            terminal_lanes: [{ line: "4/2", belt: 1, lane: 1, physical: 2 }],
            copies: 1,
            fallbacks: [{ inserter: 1, copy: 1, entity: 8, rule: "graph-refused", reason: "Output line \"4/1\" ends on transport line 1 of belt 1, which has no lane for it." }],
        });
        // the drop is not on the lines, so its side-loaded note stays
        expect(written.notes).toEqual(lists.notes);
    });

    it("writes every drop as a fallback (graph-refused) where a splitter output that no inserter touches ends on no belt row", () => {
        // fixture j without the drop onto the top output: the import gives that output belt and its loader no belt row
        const j = read<Lists>("j", "lists.json");
        const section = read<OutputLinesGraph>("j", "output_lines.json");
        const terminal_sources = new Map(Object.entries(j.terminal_sources));
        for (const id of ["7/1", "7/2"]) terminal_sources.set(id, { ...terminal_sources.get(id)!, belt: null, lane: null });
        const written = writeOutputLines({ belts: j.belts, inserters: j.inserters, notes: j.notes, terminal_sources,
            inserter_entities: new Map(Object.entries(j.inserter_entities).map(([id, n]) => [Number(id), n])),
            graph: walkOf({ ...section, drops: section.drops.filter(drop => drop.inserter !== 2) }) });
        const reason = "Output line \"7/1\" ends on no belt of the config.";
        expect(written.output_lines).toStrictEqual({ fallbacks: [
            { inserter: 1, copy: 1, entity: 12, rule: "graph-refused", reason },
            { inserter: 3, copy: 1, entity: 16, rule: "graph-refused", reason },
        ] });
        expect(written.notes).toEqual(j.notes);
    });
});
