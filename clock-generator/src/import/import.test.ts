/**
 * The import at its one interface: the 8 builds that a read of the game holds, each pasted as its blueprint and held to
 * that read, then the outcomes for texts that are no blueprint, and the cases that the builds do not reach.
 *
 * Each build's read is what the Sidecar wrote for it (fixtures/assemble/reads/), and tier1.json gives the frame that lays
 * the read on the blueprint (read = blueprint + translation), the research numbers of the force it was read with, and the
 * setpoint. A question is answered with the value of the build's configuration in the repository (the read where the
 * build is an export). Then each read entity lies on one import entity, and each field the read holds is equal, within
 * 1e-9 relative for a speed, or is a row of allowed-differences.tsv. A field that the read's version did not write, or
 * that a hand set in the configuration, is not compared (tier1.json `not_held`).
 */
import fs from "fs";
import path from "path";
import * as pako from "pako";
import { describe, expect, it } from "vitest";
import { byKind } from "../../tests/import/by-kind";
import { parseConfig } from "../config/loader";
import { ConfigSchema } from "../config/schema";
import { beltPickupSinkRefusal } from "../config/inserter-scope";
import { createInserterCoverageValidator, validateInserterCoverage } from "../config/inserter-coverage-validator";
import { currentPickupSource, pickupCaptureProblem } from "../config/pickup-capture";
import { compareItems, itemLabel, itemRef, sameItem, type ItemRef } from "../data/item-ref";
import type { FactorioData } from "../data/factorio-data-types";
import { applyResearch } from "./apply-research";
import * as assembleData from "./assemble-data";
import { geometryDataOf, worldDataOf } from "./assemble-data";
import { decodeBlueprint } from "./decode";
import { geometryOf } from "./geometry";
import { beltPathOf, pickupPathOf } from "./geometry-paths";
import { importBlueprint, isPleaseCheck, NOTE_CODES, type ImportBuild, type ImportInputs, type ImportOutcome, type NoteCode } from "./index";
import { drillsOf, pasteConfigOf, pasteSetpointOf, readItem, samePoint, settleAnswers, type Asked, type End, type PasteAnswers, type Point, type Raw, type ReadFile, type ReadLane } from "../../tests/import/paste-clock/paste-clock-helpers";
import { worldOf } from "./world";

const ENGINE = path.resolve(__dirname, "../..");
const FIXTURES = path.join(__dirname, "fixtures", "assemble");
const read = (file: string) => fs.readFileSync(file, "utf8");
const DATA = JSON.parse(read(path.join(ENGINE, "resources", "data-filtered.json"))) as FactorioData;

type Bonuses = ImportInputs["research"]["bonuses"];
type NotHeld = { kind: "inserter" | "belt"; entity_number?: number; read_belt?: number; line?: number; lane?: number; field: string; class: string; source: string };
type Tier1Build = {
    name: string;
    blueprint: string;
    read: string;
    read_kind: "export" | "config" | "capture";
    frame: { transform: "identity"; translation: Point };
    research: { profile: string; template: null; bonuses: Bonuses };
    setpoint: { item: ItemRef; copies: number };
    not_held: NotHeld[];
};
const TIER1 = (JSON.parse(read(path.join(FIXTURES, "tier1.json"))) as { builds: Tier1Build[] }).builds;

/** A row where a read holds a value and the import is expected to give another */
type Allowed = { build: string; kind: string; entity_number: string; read_belt: string; line: string; lane: string; field: string; class: string; source: string };
const ALLOWED: Allowed[] = (() => {
    const lines = read(path.join(FIXTURES, "allowed-differences.tsv")).split("\n").filter((l) => l !== "" && !l.startsWith("#"));
    const header = lines[0].split("\t");
    return lines.slice(1).map((l) => Object.fromEntries(l.split("\t").map((v, i) => [header[i], v])) as Allowed);
})();

// ---------------------------------------------------------------- one build: paste, answer, compare

type Run = {
    build: Tier1Build;
    text: string;
    outcome: ImportBuild;
    first: ImportBuild;
    answers: PasteAnswers;
    asked: Asked[];
    unanswered: string[];
};

const inputsOf = (build: Tier1Build, answers: PasteAnswers): ImportInputs => ({ research: build.research, answers, setpoint: build.setpoint });

function buildOf(outcome: ImportOutcome, what: string): ImportBuild {
    if (outcome.kind !== "build") throw new Error(`${what}: the problem ${outcome.problem}`);
    return outcome;
}

/** The answers the build's configuration (or its export) gives, asked again until no question is open */
function settle(build: Tier1Build): Run {
    const text = read(path.join(ENGINE, build.blueprint)).trim();
    const source = JSON.parse(read(build.read_kind === "config" ? path.join(ENGINE, build.blueprint.replace(/\.scaffold$/, ".json")) : path.join(FIXTURES, build.read))) as ReadFile;
    const settled = settleAnswers({ name: build.name, text, data: DATA, source, translation: build.frame.translation, research: build.research, setpoint: build.setpoint });
    return { build, text, ...settled };
}

/** The class of a closed-list row where the read's export gave one belt id to two or more physical lines */
const JOINED_BY_EXPORT = "joined by the Sidecar export";
/** The class and field of a row that lets a read chest have no import entity: the import leaves out a chest no inserter touches */
const LEFT_OUT_BY_IMPORT = "left out by the import";
const WHOLE_ENTITY = "(the entity)";

/** The physical lines (first pieces) whose pieces the import gives each belt id */
function beltLinesOf(run: Pick<Run, "text" | "outcome">): Map<number, number[]> {
    const decoded = decodeBlueprint(run.text);
    if (decoded.kind !== "blueprint") throw new Error("not a blueprint");
    const geometry = geometryOf(worldOf(decoded.entities, worldDataOf(DATA)), byKind(decoded.entities), geometryDataOf(DATA));
    const belt_of = new Map(run.outcome.entities.flatMap((e) => (e.row?.list === "belts" ? [[e.entity_number, e.row.id] as const] : [])));
    const out = new Map<number, number[]>();
    for (const line of geometry.lines) {
        for (const id of new Set(line.pieces.flatMap((p) => (belt_of.has(p) ? [belt_of.get(p)!] : [])))) out.set(id, [...(out.get(id) ?? []), line.first]);
    }
    return out;
}

type Compared = { differences: string[]; allowed_used: string[]; compared: number; not_held_skipped: number; pairs: Record<string, number> };

/** Holds the import of one build to its read, under its frame */
function compare(run: Run): Compared {
    const { build, outcome } = run;
    const file = JSON.parse(read(path.join(FIXTURES, build.read))) as ReadFile;
    const t = build.frame.translation;
    const differences: string[] = [];
    const allowed_used: string[] = [];
    let compared = 0;
    let not_held_skipped = 0;
    const pairs: Record<string, number> = {};

    const decoded = decodeBlueprint(run.text);
    if (decoded.kind !== "blueprint") throw new Error("not a blueprint");
    const entityAt = (p: Point | undefined, what: string) => {
        const found = decoded.entities.find((e) => samePoint(p, e.position, t));
        // a read entity that lies on no blueprint entity would match every row of the closed list and of not_held
        if (!found) differences.push(`${build.name} ${what}: no blueprint entity at its place`);
        return found;
    };

    const allowed = (where: { kind: string; entity_number?: number; read_belt?: number; line?: number; lane?: number }, field: string): Allowed | undefined =>
        ALLOWED.find((a) => a.build === build.name && a.kind === where.kind && a.field === field
            && (where.entity_number === undefined || a.entity_number === String(where.entity_number))
            && (where.read_belt === undefined || a.read_belt === String(where.read_belt))
            && (a.line === "" || a.line === String(where.line)) && (a.lane === "" || a.lane === String(where.lane)));
    const notHeld = (where: { kind: string; entity_number?: number; read_belt?: number; line?: number; lane?: number }, field: string): boolean =>
        build.not_held.some((n) => n.kind === where.kind && n.field === field
            && (where.entity_number === undefined || n.entity_number === where.entity_number)
            && (where.read_belt === undefined || n.read_belt === where.read_belt)
            && (n.line === undefined || n.line === where.line) && (n.lane === undefined || n.lane === where.lane));

    /** One compared field: equal, within 1e-9 relative for a speed, or on the closed list */
    const check = (what: string, where: Parameters<typeof allowed>[0], field: string, expected: unknown, actual: unknown, speed = false) => {
        compared += 1;
        const equal = speed && typeof expected === "number" && typeof actual === "number"
            ? Math.abs(actual - expected) <= 1e-9 * Math.max(Math.abs(expected), Math.abs(actual))
            : JSON.stringify(expected) === JSON.stringify(actual);
        if (equal) return;
        const row = allowed(where, field);
        if (row) allowed_used.push(`${build.name} ${what} ${field}: ${row.source}`);
        else differences.push(`${build.name} ${what} ${field}: read ${JSON.stringify(expected)}, import ${JSON.stringify(actual)}`);
    };

    // the maps from a read id to an import id, made by the match only
    const maps = { machine: new Map<number, number>(), chest: new Map<number, number>(), belt: new Map<number, number>() };
    // a read belt that the read's export joined over two or more lines maps to one import belt per line, only on a
    // row of the closed list of class "joined by the Sidecar export" (its entity_number lists the lines' first pieces)
    const more_belts = new Map<number, number[]>();
    const lines_of_belt = beltLinesOf(run);
    const joined_rows = new Set<Allowed>();
    const joinedBy = (read_belt: number, import_belts: number[]): boolean => {
        const row = ALLOWED.find((a) => a.build === build.name && a.kind === "belt" && a.class === JOINED_BY_EXPORT && a.read_belt === String(read_belt));
        if (!row) return false;
        const lines = row.entity_number.split(" ");
        if (!import_belts.every((id) => (lines_of_belt.get(id) ?? []).length === 1 && lines.includes(String(lines_of_belt.get(id)![0])))) return false;
        if (!joined_rows.has(row)) allowed_used.push(`${build.name} belt ${read_belt} ${row.field}: ${row.source}`);
        joined_rows.add(row);
        return true;
    };
    const endOf = (what: string, where: Parameters<typeof allowed>[0], field: string, read_end: End | undefined, import_end: Raw | undefined) => {
        check(what, where, `${field}.type`, read_end?.type, import_end?.type);
        if (read_end === undefined || import_end === undefined || read_end.type !== import_end.type) return;
        const map = maps[read_end.type as keyof typeof maps];
        let expected = map.get(read_end.id);
        if (read_end.type === "belt") {
            const id = import_end.id as number;
            const more = more_belts.get(read_end.id) ?? [];
            if (expected === undefined) map.set(read_end.id, (expected = id));
            else if (id !== expected && (more.includes(id) || joinedBy(read_end.id, [expected, ...more, id]))) {
                if (!more.includes(id)) more_belts.set(read_end.id, [...more, id]);
                expected = id;
            }
        }
        check(what, where, `${field}.id (through the match)`, expected, import_end.id);
    };
    /** Every key the read holds, but ids, positions, the version stamp and the ends (compared through the maps) */
    const SKIP = new Set(["id", "position", "sidecar_version", "source", "sink", "target", "result_target"]);
    const SPEEDS = new Set(["crafting_speed", "speed_bonus"]);
    const fields = (what: string, where: Parameters<typeof allowed>[0], read_row: Raw, import_row: Raw) => {
        for (const [key, value] of Object.entries(read_row)) {
            if (SKIP.has(key) || (where.kind === "machine" && key === "recipe_quality")) continue;
            // an empty list in the read is the same as none
            let expected = Array.isArray(value) && value.length === 0 ? undefined : value;
            if (where.kind === "machine" && key === "recipe" && typeof expected === "string") {
                expected = { name: expected, quality: read_row.recipe_quality ?? "normal" };
            }
            if (typeof expected === "string" && ["fuel", "item_filter", "mined_item_name"].includes(key)) expected = readItem(expected);
            if (Array.isArray(expected)) {
                if (key === "filters") expected = expected.map(readItem);
                else if (key === "item_filter") expected = expected.map(row => ({ ...row, item_name: readItem(row.item_name) }));
                else if (key === "slot_filters" || key === "contents") {
                    expected = expected.map(row => "item" in row ? { ...row, item: readItem(row.item) } : row);
                }
            }
            const actual = Array.isArray(import_row[key]) && (import_row[key] as unknown[]).length === 0 ? undefined : import_row[key];
            check(what, where, key, expected, actual, SPEEDS.has(key));
        }
    };

    const importAt = <T extends Raw>(list: readonly T[], p: Point | undefined) => list.find((x) => samePoint(p, x.position as Point | undefined, t));

    // machines, chests, drills: each read entity on one import entity, then its fields
    const lists = [
        ["machine", file.machines ?? [], outcome.machines],
        ["chest", file.chests ?? [], outcome.chests],
    ] as const;
    for (const [kind, read_list, import_list] of lists) {
        pairs[kind] = 0;
        for (const r of read_list) {
            const mine = importAt(import_list as unknown as Raw[], r.position);
            if (!mine) {
                // a read chest that the import leaves out on purpose, on a row of the closed list of class "left out by the import"
                const row = kind === "chest" ? allowed({ kind, entity_number: entityAt(r.position, `${kind} ${r.id}`)?.entity_number ?? -1 }, WHOLE_ENTITY) : undefined;
                if (row?.class === LEFT_OUT_BY_IMPORT) allowed_used.push(`${build.name} ${kind} ${r.id} ${WHOLE_ENTITY}: ${row.source}`);
                else differences.push(`${build.name} ${kind} ${r.id}: no import entity at its place`);
                continue;
            }
            pairs[kind] += 1;
            maps[kind].set(r.id, mine.id as number);
        }
    }
    for (const r of file.machines ?? []) {
        const mine = importAt(outcome.machines as unknown as Raw[], r.position);
        if (!mine) continue;
        const where = { kind: "machine", entity_number: entityAt(r.position, `machine ${r.id}`)?.entity_number ?? -1 };
        fields(`machine ${r.id}`, where, r, mine);
        if (r.result_target || mine.result_target) endOf(`machine ${r.id}`, where, "result_target", r.result_target, mine.result_target as Raw | undefined);
    }
    for (const r of file.chests ?? []) {
        const mine = importAt(outcome.chests as unknown as Raw[], r.position);
        if (mine) fields(`chest ${r.id}`, { kind: "chest", entity_number: entityAt(r.position, `chest ${r.id}`)?.entity_number ?? -1 }, r, mine);
    }
    pairs.drill = 0;
    for (const r of drillsOf(file)) {
        const mine = importAt(outcome.drills as unknown as Raw[], r.position);
        if (!mine) {
            differences.push(`${build.name} drill ${r.id}: no import entity at its place`);
            continue;
        }
        pairs.drill += 1;
        const where = { kind: "drill", entity_number: entityAt(r.position, `drill ${r.id}`)?.entity_number ?? -1 };
        fields(`drill ${r.id}`, where, r, mine);
        endOf(`drill ${r.id}`, where, "target", r.target, mine.target as Raw | undefined);
    }

    // inserters: their fields, their ends through the maps, and a drop onto a belt where the read holds none
    pairs.inserter = 0;
    for (const [index, r] of (file.inserters ?? []).entries()) {
        const mine = importAt(outcome.inserters as unknown as Raw[], r.position);
        if (!mine) {
            differences.push(`${build.name} inserter ${index + 1}: no import entity at its place`);
            continue;
        }
        pairs.inserter += 1;
        const entity_number = entityAt(r.position, `inserter ${index + 1}`)?.entity_number ?? -1;
        const where = { kind: "inserter", entity_number };
        const what = `inserter ${index + 1} (entity ${entity_number})`;
        fields(what, where, r, mine);
        for (const side of ["source", "sink"] as const) {
            // the Sidecar wrote a right bend's upstream pickup without its physical lines
            const read_end = currentPickupSource(r[side] as Raw, file.belts) as typeof r[typeof side];
            const import_end = mine[side] as Raw;
            endOf(what, where, side, read_end, import_end);
            const { type: _type, id: _id, pickup_capture: read_capture, drop_capture: _drop, belt_direction: _direction, ...rest } = read_end as Raw;
            fields(what, where, rest, import_end);
            if (read_capture !== undefined) {
                const { sidecar_version: _stamp, ...capture } = read_capture as Raw;
                const import_capture = (import_end.pickup_capture ?? {}) as Raw;
                for (const [key, value] of Object.entries(capture)) check(what, where, `pickup_capture.${key}`, value, import_capture[key]);
            }
            // on a read drop onto a belt, the drop's side load and the belt's way there: absent is none
            if (side === "sink" && read_end.type === "belt" && import_end.type === "belt") {
                for (const [field, expected, actual] of [
                    ["drop_capture.tiles", (read_end.drop_capture as Raw | undefined)?.tiles, (import_end.drop_capture as Raw | undefined)?.tiles],
                    ["belt_direction", read_end.belt_direction, import_end.belt_direction],
                ] as const) {
                    if (notHeld(where, field)) not_held_skipped += 1;
                    else check(what, where, field, expected ?? null, actual ?? null);
                }
                const capture = read_end.drop_capture as Raw | undefined;
                if (capture !== undefined && import_end.drop_capture !== undefined) check(what, where, "drop_capture.status", capture.status, (import_end.drop_capture as Raw).status);
            }
        }
    }

    // belts, paired through the inserter ends: type, lanes, the end of each lane and the way the items pass the copies
    pairs.belt = 0;
    for (const r of file.belts ?? []) for (const id of [maps.belt.get(r.id), ...(more_belts.get(r.id) ?? [])]) {
        const mine = outcome.belts.find((b) => b.id === id) as unknown as (Raw & { lanes: ReadLane[]; flow_direction?: number }) | undefined;
        if (!mine) {
            differences.push(`${build.name} belt ${r.id}: no import belt through the inserter ends`);
            continue;
        }
        pairs.belt += 1;
        const what = `belt ${r.id}`;
        const where = { kind: "belt", read_belt: r.id };
        if (r.type !== undefined) check(what, where, "type", r.type, mine.type);
        const lanes = r.lanes ?? [];
        check(what, where, "lanes (count)", lanes.length, mine.lanes.length);
        const lines = lanes.length === 2 ? [1, 2] : [2];
        lanes.forEach((lane, place) => {
            const theirs = mine.lanes[place] ?? {};
            const at = { ...where, line: lines[place], lane: place + 1 };
            if (lane.ingredient !== undefined) check(`${what} lane ${place + 1}`, at, "ingredient", readItem(lane.ingredient), theirs.ingredient);
            if (lane.stack_size !== undefined) check(`${what} lane ${place + 1}`, at, "stack_size", lane.stack_size, theirs.stack_size);
            if (notHeld(at, "lane_end")) not_held_skipped += 1;
            else check(`${what} lane ${place + 1}`, at, "lane_end", lane.lane_end?.kind ?? null, theirs.lane_end?.kind ?? null);
        });
        if (notHeld(where, "flow_direction")) not_held_skipped += 1;
        else check(what, where, "flow_direction", r.flow_direction ?? null, mine.flow_direction ?? null);
    }
    for (const [kind, map] of Object.entries(maps)) {
        const values = [...map.values(), ...(kind === "belt" ? [...more_belts.values()].flat() : [])];
        if (new Set(values).size !== values.length) differences.push(`${build.name}: the map from read ${kind} ids to import ids is not one to one`);
    }
    return { differences, allowed_used, compared, not_held_skipped, pairs };
}

const RUNS = TIER1.map(settle);
const COMPARED = new Map(RUNS.map((run) => [run.build.name, compare(run)]));

/** The build's configuration with a setpoint, as the dialog would make it */
const configOf = (run: Run) => ({
    setpoint: { item: run.build.setpoint.item, items_per_second: 1, copies: run.build.setpoint.copies },
    machines: run.outcome.machines,
    drills: { configs: run.outcome.drills },
    inserters: run.outcome.inserters,
    belts: run.outcome.belts,
    chests: run.outcome.chests,
    research: run.outcome.research,
});

describe("the 8 builds with reads, each held to its read", () => {
    it.each(RUNS.map((run) => [run.build.name, run] as const))("%s: every question answered, every read entity on an import entity, every compared field equal or allowed", (_name, run) => {
        expect(run.unanswered).toEqual([]);
        expect(run.outcome.questions).toEqual([]);
        const result = COMPARED.get(run.build.name)!;
        expect(result.differences).toEqual([]);
        expect(result.compared).toBeGreaterThan(0);
    });

    it("uses each row of the closed list, and no other", () => {
        const used = [...COMPARED.values()].flatMap((c) => c.allowed_used);
        expect(used.length).toBe(ALLOWED.length);
        for (const row of ALLOWED) expect(used.some((u) => u.endsWith(row.source)), row.source).toBe(true);
    });

    it("gives each build a suggested target that the machines infer", () => {
        for (const run of RUNS) {
            expect(run.outcome.suggested_target, run.build.name).not.toBeNull();
            expect(run.outcome.suggested_target!.source, run.build.name).toBe("inferred");
        }
        const electromagnetic = RUNS.find(run => run.build.name === "electromagnetic-240")!.outcome;
        expect(electromagnetic.products?.map(product => product.item)).toEqual([{ name: "electromagnetic-science-pack", quality: "normal" }]);
        expect(electromagnetic.suggested_target!.target).toEqual({
            item: { name: "electromagnetic-science-pack", quality: "normal" }, items_per_second: 96.421875, copies: 1,
        });
    });

    it("gives the same outcome on a second call, and sorts every list by its key", () => {
        for (const run of RUNS) {
            const again = importBlueprint(run.text, inputsOf(run.build, run.answers), DATA);
            expect(again, run.build.name).toStrictEqual(run.outcome);
            for (const list of [run.outcome.machines, run.outcome.drills, run.outcome.belts, run.outcome.chests, run.outcome.inserters] as { id?: number }[][]) {
                const ids = list.map((x) => x.id as number);
                expect(ids, run.build.name).toEqual([...ids].sort((a, b) => a - b));
            }
            const notes = run.outcome.notes.map((n) => [n.entity_number, n.code, n.lane ?? 0, n.field ?? ""] as const);
            const sorted_notes = [...notes].sort((a, b) => a[0] - b[0] || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) || a[2] - b[2] || (a[3] < b[3] ? -1 : a[3] > b[3] ? 1 : 0));
            expect(notes, run.build.name).toEqual(sorted_notes);
            const names = run.outcome.ignored.map((x) => x.name);
            expect(names).toEqual([...names].sort());
            const numbers = run.outcome.entities.map((e) => e.entity_number);
            expect(numbers, run.build.name).toEqual([...numbers].sort((a, b) => a - b));
            const speeds = run.outcome.speeds.map((x) => [["machines", "drills", "chests"].indexOf(x.list), x.id] as const);
            expect(speeds, run.build.name).toEqual([...speeds].sort((a, b) => a[0] - b[0] || a[1] - b[1]));
        }
    });

    it("names the entity of every note and question, and the row each listed entity is", () => {
        for (const run of RUNS) {
            const { outcome } = run;
            const known = new Set(outcome.entities.map((e) => e.entity_number));
            for (const note of outcome.notes) if (note.entity_number !== 0) expect(known.has(note.entity_number), `${run.build.name} note ${note.code}`).toBe(true);
            for (const list of ["machines", "drills", "inserters", "chests"] as const) {
                const rows = outcome.entities.flatMap((e) => (e.row?.list === list ? [e.row.id] : []));
                expect(rows.sort((a, b) => a - b), `${run.build.name} ${list}`).toEqual(outcome[list].map((x) => x.id));
            }
            const belts = new Set(outcome.entities.flatMap((e) => (e.row?.list === "belts" ? [e.row.id] : [])));
            expect([...belts].sort((a, b) => a - b), run.build.name).toEqual(outcome.belts.map((b) => b.id));
        }
    });

    it("gives what each productivity is made of, and their sum held to the cap is the value written", () => {
        for (const run of RUNS) {
            const { outcome } = run;
            const written = (list: string, id: number) => list === "machines" ? outcome.machines.find((m) => m.id === id)!.productivity
                : list === "drills" ? outcome.drills.find((d) => d.id === id)!.productivity : (outcome.chests.find((c) => c.id === id) as { productivity?: number }).productivity ?? 0;
            const silos = outcome.chests.filter((c) => c.type === "rocket-silo").length;
            expect(outcome.speeds.length, run.build.name).toBe(outcome.machines.length + outcome.drills.length + silos);
            for (const row of outcome.speeds) {
                const { base, modules, own_modules = 0, beacons = 0, research, cap } = row.productivity;
                expect(own_modules + beacons, `${run.build.name} ${row.list} ${row.id}`).toBeCloseTo(modules, 9);
                const sum = Math.max(0, base + modules + research);
                expect(written(row.list, row.id), `${run.build.name} ${row.list} ${row.id}`).toBeCloseTo(cap === null ? sum : Math.min(cap, sum), 9);
                expect(row.beacons).toBeGreaterThanOrEqual(0);
                if (row.speed !== undefined) {
                    const { quality_speed, base: sb, modules: sm, beacons: sbc, min, total, crafting_speed } = row.speed;
                    expect(total).toBeCloseTo(Math.max(min, sb + sm + sbc), 9);
                    expect(crafting_speed).toBeCloseTo(quality_speed * (100 + total) / 100, 9);
                    const actual_speed = row.list === "machines" ? outcome.machines.find((m) => m.id === row.id)!.crafting_speed
                        : (outcome.chests.find((c) => c.id === row.id) as { crafting_speed?: number }).crafting_speed;
                    expect(actual_speed, `${run.build.name} ${row.list} ${row.id}`).toBeCloseTo(crafting_speed, 9);
                }
                if (row.speed_bonus !== undefined) {
                    const { base: sb, modules: sm, beacons: sbc, min, total } = row.speed_bonus;
                    expect(total).toBeCloseTo(Math.max(min, sb + sm + sbc), 9);
                    expect(outcome.drills.find((d) => d.id === row.id)!.speed_bonus).toBeCloseTo(total / 100, 9);
                }
            }
            for (const m of outcome.machines) {
                const base = 100 * (DATA.crafting_machine[m.prototype!]?.effect_receiver?.base_effect?.productivity ?? 0);
                expect(outcome.speeds.find((x) => x.list === "machines" && x.id === m.id)!.productivity.base, run.build.name).toBe(base);
            }
        }
        expect(RUNS.some((run) => run.outcome.speeds.some((x) => x.beacons > 0 && x.modules > 0))).toBe(true);
        expect(RUNS.some((run) => run.outcome.speeds.some((x) => x.productivity.base > 0))).toBe(true);
    });

    it("gives a configuration that parses, and a supported capture on a belt pickup that the generator takes", () => {
        for (const run of RUNS) {
            const parsed = ConfigSchema.safeParse(configOf(run));
            expect(parsed.success ? [] : parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`), run.build.name).toEqual([]);
            for (const inserter of run.outcome.inserters) {
                const source = inserter.source as Parameters<typeof pickupCaptureProblem>[0];
                if (source.type === "belt" && source.pickup_capture?.status === "supported") expect(pickupCaptureProblem(source), run.build.name).toBeNull();
            }
            const text = JSON.stringify(configOf(run));
            for (const key of ["sidecar_version", "pickup_warnings", "output_belt", "\"drop\""]) expect(text.includes(key), `${run.build.name} ${key}`).toBe(false);
        }
    });

    it("puts no research on the base: each value is the build's own", () => {
        const none: Bonuses = { mining_drill_productivity_bonus: 0, inserter_stack_size_bonus: 0, bulk_inserter_capacity_bonus: 0, belt_stack_size_bonus: 0, recipes: {} };
        const run = RUNS.find((r) => r.build.name === "utility-320")!;
        const { research, ...lists } = run.outcome;
        const plain = applyResearch({ machines: lists.machines, drills: { configs: lists.drills }, inserters: lists.inserters, belts: lists.belts, chests: lists.chests }, research.base, { profile: "No research", template: "no-research", bonuses: none }, DATA);
        for (const m of plain.build.machines) expect(m.productivity).toBe(research.base.machines.find((b) => b.id === m.id)!.productivity);
        for (const b of plain.build.belts) for (const lane of b.lanes) expect(lane.stack_size).toBe(1);
        for (const i of plain.build.inserters) {
            const override = research.base.inserters.find((b) => b.id === i.id)!.stack_size;
            const prototype = DATA.inserter[i.prototype ?? "stack-inserter"];
            const allowed = 1 + (prototype.stack_size_bonus ?? 0);
            expect(i.stack_size).toBe(Math.min(override ?? allowed, allowed));
        }
        expect(plain.block.bonuses).toEqual(none);
        // the build's own research gives the read's values back
        expect(research.bonuses).toEqual(run.build.research.bonuses);
    });
});

// ---------------------------------------------------------------- a belt for each separate belt line

describe("a belt for each separate belt line", () => {
    it("gives each belt id of every build one physical line", () => {
        for (const run of RUNS) {
            const lines = beltLinesOf(run);
            expect([...lines.keys()].sort((a, b) => a - b), run.build.name).toEqual(run.outcome.belts.map((b) => b.id));
            for (const [id, of] of lines) expect(of, `${run.build.name} belt ${id}`).toHaveLength(1);
        }
    });

    describe("logistic 240: two rows of 11 copies, whose input and output belts pass splitters", () => {
        const run = RUNS.find((r) => r.build.name === "logistic-240")!;
        const { outcome } = run;
        const belts = (ends: ImportBuild["inserters"][number]["source"][]) => {
            const count = new Map<number, number>();
            for (const end of ends) if (end.type === "belt") count.set(end.id, (count.get(end.id) ?? 0) + 1);
            return count;
        };

        it("gives a belt for each of the 8 lines that inserters touch", () => {
            const touched = new Set(outcome.inserters.flatMap((i) => [i.source, i.sink]).flatMap((end) => (end.type === "belt" ? [end.id] : [])));
            expect(outcome.belts).toHaveLength(8);
            expect(touched.size).toBe(8);
            expect([...beltLinesOf(run).values()].every((of) => of.length === 1)).toBe(true);
        });

        it("puts the 22 pickups on two belts of 11, with transport belts on lane 1 and inserters on lane 2 of the top row, mirrored on the bottom row", () => {
            const pickups = outcome.inserters.filter((i) => i.source.type === "belt");
            expect(pickups).toHaveLength(22);
            const count = belts(pickups.map((i) => i.source));
            expect([...count.values()]).toEqual([11, 11]);
            const rowY = (id: number) => Math.min(...pickups.filter((i) => i.source.id === id).map((i) => i.position!.y));
            const [top, bottom] = [...count.keys()].sort((a, b) => rowY(a) - rowY(b));
            const lanes = (id: number) => outcome.belts.find((b) => b.id === id)!.lanes.map((l) => l.ingredient);
            expect(lanes(top)).toEqual([{ name: "transport-belt", quality: "normal" }, { name: "inserter", quality: "normal" }]);
            expect(lanes(bottom)).toEqual([{ name: "inserter", quality: "normal" }, { name: "transport-belt", quality: "normal" }]);
        });

        it("puts the 22 output drops on four belts: 10, 10 and the two 11th copies' 1 each", () => {
            const drops = outcome.inserters.filter((i) => i.sink.type === "belt" && i.source.type === "machine");
            expect(drops).toHaveLength(22);
            expect([...belts(drops.map((i) => i.sink)).values()].sort((a, b) => a - b)).toEqual([1, 1, 10, 10]);
        });
    });
});

// ---------------------------------------------------------------- texts that are no build

/** A blueprint string for a JSON text, as the game writes them: a zero, then base64 of the deflated text */
const pack = (json: unknown): string => "0" + Buffer.from(pako.deflate(new TextEncoder().encode(JSON.stringify(json)))).toString("base64");
const unpack = (text: string): { blueprint: { entities: Raw[] } & Raw } => JSON.parse(new TextDecoder().decode(pako.inflate(Buffer.from(text.slice(1), "base64"))));
const VERSION_2 = 2 * 2 ** 48 + 1 * 2 ** 32 + 25 * 2 ** 16 + 10;
const NO_RESEARCH: ImportInputs = { research: { profile: "No research", template: "no-research", bonuses: { mining_drill_productivity_bonus: 0, inserter_stack_size_bonus: 0, bulk_inserter_capacity_bonus: 0, belt_stack_size_bonus: 0, recipes: {} } }, answers: {} };

const at = (entity_number: number, name: string, x: number, y: number, extra: Raw = {}): Raw => ({ entity_number, name, position: { x, y }, ...extra });
const blueprintOf = (entities: Raw[], wires?: number[][]) =>
    pack({ blueprint: { item: "blueprint", version: VERSION_2, entities, ...(wires ? { wires } : {}) } });
const importRaw = (entities: Raw[], what: string, inputs: Partial<ImportInputs> = {}, wires?: number[][]) =>
    buildOf(importBlueprint(blueprintOf(entities, wires), { ...NO_RESEARCH, ...inputs }, DATA), what);
const rowOf = (build: ImportBuild, entity_number: number) => build.entities.find(e => e.entity_number === entity_number)?.row;
const rowId = (build: ImportBuild, entity_number: number) => rowOf(build, entity_number)?.id;
const inserterRow = (build: ImportBuild, entity_number: number) => build.inserters.find(i => i.id === rowId(build, entity_number));
const chestRow = (build: ImportBuild, entity_number: number) => build.chests.find(c => c.id === rowId(build, entity_number));
const beltOf = (build: ImportBuild, piece: number) => build.belts.find(b => b.id === rowId(build, piece));
const beltStrip = (first: number, x: number, y: number, length: number, direction = 4) =>
    Array.from({ length }, (_, i) => at(first + i, "turbo-transport-belt", x + i, y, { direction }));
const foldedUTurn = (arm_start: number, belt_start: number, y: number, chest_name: string): Raw[] => [
    ...beltStrip(belt_start, 0.5, y, 3), at(belt_start + 3, "turbo-transport-belt", 3.5, y, { direction: 8 }),
    ...[3.5, 2.5, 1.5, 0.5].map((x, i) => at(belt_start + 4 + i, "turbo-transport-belt", x, y + 1, { direction: 12 })),
    at(arm_start, "stack-inserter", 1.5, y - 1, { direction: 8 }), at(arm_start + 1, chest_name, 1.5, y - 2),
    at(arm_start + 2, "stack-inserter", 2.5, y - 1, { direction: 8 }), at(arm_start + 3, chest_name, 2.5, y - 2),
    at(arm_start + 4, "stack-inserter", 2.5, y + 2, { direction: 0 }), at(arm_start + 5, chest_name, 2.5, y + 3),
    at(arm_start + 6, "stack-inserter", 1.5, y + 2, { direction: 0 }), at(arm_start + 7, chest_name, 1.5, y + 3),
];

describe("copy spacing proved by the pasted entities", () => {
    type Copy = { machine: Raw; output: Raw; drop: Raw };
    type Layout = { entities: Raw[]; copies: Copy[]; beacons: Raw[] };
    const offset = { x: 9, y: 0 };
    const entity = (name: string, x: number, y: number, direction = 0): Raw => ({ name, position: { x, y }, direction });
    const modules = (names: string[], inventory: number) => names.map((name, stack) => ({
        id: { name, quality: "normal" }, items: { in_inventory: [{ inventory, stack }] },
    }));

    function row(side: -1 | 1, count: number, with_beacons: boolean): Layout {
        const copies: Copy[] = [];
        const entities: Raw[] = [];
        const input = side * 8.5;
        const mirror = side === 1;
        const inward = mirror ? 0 : 8;
        const outward = mirror ? 8 : 0;
        if (with_beacons) {
            entities.push({ ...entity("infinity-chest", -2.5, input), infinity_settings: { filters: [{ index: 1, name: "iron-plate", count: 50, mode: "at-least" }] } });
            entities.push(entity("inserter", -1.5, input, 12));
        }
        for (let x = -0.5; x <= count * 9 + 0.5; x += 1) {
            entities.push(entity("transport-belt", x, input, 4));
            // Two turns in the north row's output line between the last two side-load buffers.
            const shift = side === -1 && count === 3 && x >= 20.5 && x <= 22.5;
            if (shift) {
                entities.push(entity("transport-belt", x, -1.5, x === 22.5 ? 8 : 4));
                if (x !== 21.5) entities.push(entity("transport-belt", x, -0.5, x === 20.5 ? 0 : 4));
            } else {
                entities.push(entity("transport-belt", x, side * 0.5, 4));
            }
        }
        for (let i = 0; i < count; i += 1) {
            const x = 8.5 + i * 9;
            const machine = { ...entity("assembling-machine-3", x, side * 5.5), recipe: "iron-gear-wheel", mirror };
            const taker = { ...entity("inserter", x, side * 7.5, outward), mirror };
            const output = { ...entity("inserter", x, side * 3.5, outward), mirror };
            const drop = entity("transport-belt", x, side * 2.5, inward);
            entities.push(machine, taker, output, drop, entity("transport-belt", x, side * 1.5, inward));
            copies.push({ machine, output, drop });
        }
        // Each machine sees two beacons. An interior beacon reaches the machines on both sides.
        const beacons = with_beacons ? [4.5, 13.5, 22.5, 31.5].map((x) => entity("beacon", x, side * 5.5)) : [];
        entities.push(...beacons);
        return { entities, copies, beacons };
    }

    function multiMachine(layout: Layout): Raw[] {
        return layout.copies.map(({ machine, output }, i) => {
            const { x, y } = machine.position as Point;
            const next = { ...entity("assembling-machine-3", x + 4, y), recipe: "transport-belt" };
            layout.entities.push(entity("inserter", x + 2, y, 12), next);
            machine.items = modules(i === 1 ? ["speed-module", "productivity-module"] : ["productivity-module", "speed-module"], 4);
            output.control_behavior = { circuit_enabled: true, circuit_condition: { constant: i, comparator: "=" } };
            return next;
        });
    }

    function check(entities: Raw[], value: Point | null, basis: string): void {
        const text = pack({ blueprint: { item: "blueprint", version: VERSION_2, entities: entities.map((e, i) => ({ ...e, entity_number: i + 1 })) } });
        const decoded = decodeBlueprint(text);
        if (decoded.kind !== "blueprint") throw new Error("Copy spacing mock did not decode");
        const geometry = geometryOf(worldOf(decoded.entities, worldDataOf(DATA)), byKind(decoded.entities), geometryDataOf(DATA));
        const build = buildOf(importBlueprint(text, NO_RESEARCH, DATA), "copy spacing mock");
        expect(geometry.copy_offset.value).toEqual(value);
        expect(build.copy_offset).toEqual(value);
        const copy_notes = build.notes.filter((n) => n.code === "unread:copy-offset").map((n) => ({ code: n.code, please_check: n.please_check }));
        expect({ basis: geometry.copy_offset.basis, copyNotes: copy_notes }).toEqual({
            basis, copyNotes: basis === "unread" ? [{ code: "unread:copy-offset", please_check: true }] : [],
        });
    }

    it("proves three alike copies on a shared belt", () => check(row(-1, 3, false).entities, offset, "blueprint"));

    it("proves two mirrored rows with shared beacons, west feeders and output buffers", () => {
        check([...row(-1, 3, true).entities, ...row(1, 3, true).entities], offset, "blueprint");
    });

    it("proves three multi-machine units with exchanged module slots and different enable windows", () => {
        const layout = row(-1, 3, false);
        multiMachine(layout);
        check(layout.entities, offset, "blueprint");
    });

    it("proves one retained row with the feeders and all the beacons", () => {
        const north = row(-1, 3, true);
        check([...north.entities, ...row(1, 3, true).beacons], offset, "blueprint");
    });

    const remove = (layout: Layout, entity: Raw) => { layout.entities = layout.entities.filter((e) => e !== entity); };
    const changes: Record<string, (layout: Layout, second: Copy) => void> = {
        "rotated output inserter": (_, { output }) => { output.direction = 4; },
        "mirrored output inserter": (_, { output }) => { output.mirror = true; },
        "machine module": (_, { machine }) => { machine.items = modules(["speed-module-2"], 4); },
        "machine quality": (_, { machine }) => { machine.quality = "rare"; },
        "recipe quality": (_, { machine }) => { machine.recipe_quality = "rare"; },
        "second machine recipe": (layout) => { multiMachine(layout)[1].recipe = "fast-transport-belt"; },
        "inserter filter": (_, { output }) => { output.use_filters = true; output.filters = [{ index: 1, name: "iron-gear-wheel" }]; },
        "inserter stack override": (_, { output }) => { output.override_stack_size = 2; },
        "missing output inserter": (layout, { output }) => remove(layout, output),
        "missing output belt piece": (layout, { drop }) => remove(layout, drop),
        "missing last flanking beacon": (layout) => remove(layout, layout.beacons[3]),
        "beacon module": (layout) => { layout.beacons[1].items = modules(["speed-module"], 1); },
        "beacon quality": (layout) => { layout.beacons[1].quality = "rare"; },
    };
    it.each(Object.entries(changes))("keeps the spacing unread with a %s difference", (name, change) => {
        const layout = row(-1, 3, name.includes("beacon"));
        change(layout, layout.copies[1]);
        check(layout.entities, offset, "unread");
    });

    it("keeps the default for a single retained unit with its beacons", () => {
        check(row(-1, 1, true).entities, null, "default");
    });

    it("keeps the default when a different recipe breaks the taker run", () => {
        const layout = row(-1, 3, false);
        layout.copies[1].machine.recipe = "copper-cable";
        check(layout.entities, null, "default");
    });
});

describe("input lane ends at the blueprint edge", () => {
    const belt = (n: number, x: number, y: number, direction = 4) => at(n, "turbo-transport-belt", x, y, { direction });
    const underground = (n: number, x: number, y: number, direction: number, type: "input" | "output") =>
        at(n, "turbo-underground-belt", x, y, { direction, type });
    const arm = (n: number, x: number, y: number, direction = 0) => at(n, "fast-inserter", x, y, { direction });
    const gear = (n: number, x: number, y: number) => at(n, "assembling-machine-2", x, y, { recipe: "iron-gear-wheel" });
    const independent = [
        at(30, "steel-chest", 20.5, -2.5), arm(31, 20.5, -1.5),
        at(32, "assembling-machine-2", 20.5, 0.5, { recipe: "copper-cable" }),
        arm(33, 20.5, 2.5), at(34, "steel-chest", 20.5, 3.5),
    ];
    const dead_end = { kind: "dead_end" };
    const ends = (build: ImportBuild, piece: number) => {
        expect(rowOf(build, piece)?.list).toBe("belts");
        return beltOf(build, piece)!.lanes.map(l => l.lane_end);
    };
    const laneEndNotes = (build: ImportBuild) => build.notes.filter(n => n.code === "default:lane-end");
    const run = (entities: Raw[], answers: ImportInputs["answers"] = {}, selection?: number[]) =>
        importRaw(entities, "input lane ends", { answers, selection });

    it.each([
        ["straight belt", belt(3, 2.5, 0.5)],
        ["unpaired underground entrance", underground(3, 2.5, 0.5, 4, "input")],
    ])("reads a whole paste ending at a %s", (_shape, last) => {
        const build = run([belt(1, 0.5, 0.5), belt(2, 1.5, 0.5), last, arm(4, 1.5, 1.5), gear(5, 1.5, 3.5)]);
        expect(ends(build, 1)).toEqual([dead_end, dead_end]);
        expect(build.notes.filter(n => n.please_check).map(n => n.code)).toEqual([]);
    });

    it("reads both BioFlux input shapes and leaves an output-only belt without lane ends", () => {
        const build = run([
            underground(1, 0.5, 0.5, 4, "input"), underground(2, 3.5, 0.5, 4, "output"),
            arm(3, 0.5, 1.5), gear(4, 0.5, 3.5),
            arm(5, 0.5, 5.5), belt(6, 0.5, 6.5), belt(7, 1.5, 6.5),
            belt(11, 0.5, 10.5), belt(12, 1.5, 10.5, 8),
            underground(13, 1.5, 11.5, 8, "input"), underground(14, 1.5, 14.5, 8, "output"),
            belt(15, 1.5, 15.5, 8), arm(16, 2.5, 10.5, 12), gear(17, 4.5, 10.5),
        ]);
        expect(ends(build, 1)).toEqual([dead_end, dead_end]);
        expect(ends(build, 11)).toEqual([dead_end, dead_end]);
        expect(ends(build, 6)).toEqual([undefined, undefined]);
        expect(laneEndNotes(build)).toEqual([]);
    });

    const shared = [
        ...Array.from({ length: 8 }, (_, i) => belt(i + 1, i + 0.5, 0.5)),
        arm(11, 1.5, 1.5), gear(12, 1.5, 3.5),
        arm(13, 1.5, 5.5), at(14, "steel-chest", 1.5, 6.5),
        arm(21, 5.5, 1.5), gear(22, 5.5, 3.5),
        arm(23, 5.5, 5.5), at(24, "steel-chest", 5.5, 6.5),
        ...independent,
    ];
    it.each([
        { scope: "the whole paste", selection: undefined, lanes: [] },
        { scope: "a cut with a removed downstream unit", selection: [12], lanes: [1, 2] },
        { scope: "a cut with a removed upstream unit", selection: [22], lanes: [] },
        { scope: "a cut removing only the independent part", selection: [12, 22], lanes: [] },
    ])("reads lane ends in $scope", ({ selection, lanes }) => {
        const build = run(shared, {}, selection);
        expect(build.parts.map(p => p.units)).toEqual([[12, 22], [32]]);
        if (selection) expect(build.selection?.units).toEqual(selection);
        expect(ends(build, 1)).toEqual([dead_end, dead_end]);
        expect(laneEndNotes(build)).toEqual(lanes.map(lane => ({
            code: "default:lane-end", entity_number: 1, lane, please_check: true,
        })));
    });

    it("keeps the cut note when a curve and tunnel lead to a removed taker", () => {
        const build = run([
            belt(1, 0.5, 0.5), belt(2, 1.5, 0.5), belt(3, 2.5, 0.5, 8),
            underground(4, 2.5, 1.5, 8, "input"), underground(5, 2.5, 4.5, 8, "output"),
            belt(6, 2.5, 5.5, 8),
            arm(11, 0.5, -0.5, 8), gear(12, 0.5, -2.5),
            arm(13, 0.5, -4.5, 8), at(14, "steel-chest", 0.5, -5.5),
            arm(21, 3.5, 5.5, 12), gear(22, 5.5, 5.5),
            arm(23, 7.5, 5.5, 12), at(24, "steel-chest", 8.5, 5.5),
            ...independent,
        ], {}, [12]);
        expect(build.selection?.units).toEqual([12]);
        expect(ends(build, 1)).toEqual([dead_end, dead_end]);
        expect(laneEndNotes(build).map(n => n.lane)).toEqual([1, 2]);
    });

    it("keeps the hood-blocked lane read when a taker before the hood is cut", () => {
        const build = run([
            ...Array.from({ length: 8 }, (_, i) => belt(i + 1, 0.5, i + 0.5, 8)),
            underground(9, 0.5, 8.5, 4, "input"), underground(10, 3.5, 8.5, 4, "output"),
            arm(11, -0.5, 1.5, 4), gear(12, -2.5, 1.5),
            arm(13, -4.5, 1.5, 4), at(14, "steel-chest", -5.5, 1.5),
            arm(21, -0.5, 5.5, 4), gear(22, -2.5, 5.5),
            arm(23, -4.5, 5.5, 4), at(24, "steel-chest", -5.5, 5.5),
            ...independent,
        ], {}, [12]);
        expect(build.selection?.units).toEqual([12]);
        // the hood proves the end of the lane that it holds back; the taker that was cut stood on the way of the other lane
        expect(ends(build, 1)).toEqual([dead_end, dead_end]);
        expect(laneEndNotes(build).map(n => n.lane)).toEqual([2]);
    });
});

describe("the machines an unknown recipe reaches in a paste", () => {
    const machine = (number: number, x: number, y: number, recipe: string) => at(number, "assembling-machine-2", x, y, { recipe });
    const arm = (number: number, x: number, y: number) => at(number, "fast-inserter", x, y, { direction: 0 });
    const read = (entities: Raw[], inputs: Partial<ImportInputs> = {}) => importRaw(entities, "unknown recipe", inputs);
    const owner = machine(73, 0.5, 0.5, "modded-cable");
    const cause = { code: "unknown-recipe", recipe: "modded-cable", entity_number: 73 };

    it("follows the owner through a belt and a buffer to its downstream consumer", () => {
        const build = read([
            owner, arm(74, 0.5, 2.5),
            at(75, "turbo-transport-belt", 0.5, 3.5, { direction: 4 }),
            at(76, "turbo-transport-belt", 1.5, 3.5, { direction: 4 }),
            arm(77, 1.5, 4.5), at(78, "steel-chest", 1.5, 5.5),
            arm(79, 1.5, 6.5), machine(80, 1.5, 8.5, "electronic-circuit"),
        ]);
        expect(build).toMatchObject({ paste_causes: [{ ...cause, dependencies: [74, 75, 76, 77, 78, 79, 80] }] });
    });

    it("retains whole-paste evidence when a unit cut removes the owner", () => {
        const build = read([owner, at(91, "steel-chest", 20.5, -2.5), arm(92, 20.5, -1.5), machine(93, 20.5, 0.5, "iron-gear-wheel")], { selection: [93] });
        expect(build.selection?.units).toEqual([93]);
        expect(build.entities.map(e => e.entity_number)).toEqual([91, 92, 93]);
        const paste_causes = [{ ...cause, dependencies: [] }];
        expect(build).toMatchObject({ paste_causes, whole: { paste_causes } });
    });
});

describe("installed quality modules in a paste", () => {
    type Held = readonly [name: string, quality?: string];
    /** The module request of an entity: one module a slot of the inventory (4 of a machine, 2 of a drill, 1 of a silo or a beacon) */
    const modules = (inventory: number, held: readonly Held[]) => ({
        items: held.map(([name, quality = "normal"], stack) => ({ id: { name, quality }, items: { in_inventory: [{ inventory, stack }] } })),
    });
    const QUALITY: Held = ["quality-module"];
    const arm = (number: number, x: number, y: number) => at(number, "fast-inserter", x, y, { direction: 0 });
    const stock = (number: number, x: number, y: number, name: string) =>
        at(number, "infinity-chest", x, y, { infinity_settings: { filters: [{ index: 1, name, count: 50, mode: "at-least" }] } });
    /** A crafting machine that takes from a chest and fills one; the machine is the third entity */
    const line = (first: number, x: number, material: string, recipe: string, extra: Raw = {}) => [
        stock(first, x, -2.5, material), arm(first + 1, x, -1.5),
        at(first + 2, "assembling-machine-2", x, 0.5, { recipe, ...extra }), arm(first + 3, x, 2.5), at(first + 4, "steel-chest", x, 3.5),
    ];
    const cable = (extra: Raw = {}) => line(71, 0.5, "copper-plate", "copper-cable", extra);
    const gear = line(91, 20.5, "iron-plate", "iron-gear-wheel");
    const read = (entities: Raw[], inputs: Partial<ImportInputs> = {}) => importRaw(entities, "installed quality modules", inputs);
    const qualityNotes = (build: ImportBuild) => build.notes.filter(n => n.code === "speeds:quality-modules");
    const noteOf = (entity_number: number) => ({ code: "speeds:quality-modules", entity_number, please_check: false });

    // assembling machine 2: speed 0.75, two slots; a quality module of any tier and quality: speed -0.05
    it.each<[string, Held[], Raw[], number]>([
        ["two modules", [QUALITY, QUALITY], [], 0.675], // 0.75 x (1 - 2 x 0.05)
        ["a tier 3 module", [["quality-module-3"]], [], 0.7125], // 0.75 x (1 - 0.05)
        ["a legendary module", [["quality-module", "legendary"]], [], 0.7125], // 0.75 x (1 - 0.05)
        ["a speed module beside it", [QUALITY, ["speed-module"]], [], 0.8625], // 0.75 x (1 - 0.05 + 0.2)
        // one beacon, efficiency 1.5, two speed modules: 0.75 x (1 - 2 x 0.05 + 1.5 x 2 x 0.2)
        ["a beacon in reach", [QUALITY, QUALITY], [at(80, "beacon", 4.5, 0.5, modules(1, [["speed-module"], ["speed-module"]]))], 1.125],
    ])("imports a crafting machine at the speed of %s, with one note", (_name, held, beacons, speed) => {
        const build = read([...cable(modules(4, held)), ...beacons]);
        expect(build.paste_causes).toEqual([]);
        expect(build.machines).toHaveLength(1);
        expect(build.machines[0].crafting_speed).toBeCloseTo(speed, 9);
        expect(qualityNotes(build)).toEqual([noteOf(73)]);
    });

    it("imports a mining drill at its negative speed bonus, with one note beside the one on its quality", () => {
        const build = read([
            at(1, "electric-mining-drill", 1.5, 4.5, { direction: 0, ...modules(2, [QUALITY, QUALITY, QUALITY]) }),
            at(2, "electric-furnace", 1.5, 1.5, { recipe: "iron-plate" }),
        ]);
        expect(build.paste_causes).toEqual([]);
        expect(build.drills.map(drill => drill.speed_bonus)).toEqual([-0.15]); // 3 x -0.05
        expect(qualityNotes(build)).toEqual([noteOf(1)]);
        expect(notesOf(build, "speeds:quality")).toEqual([1]);
    });

    it("imports a rocket silo at its slower speed, with one note beside the one on its allowed effects", () => {
        const build = read([
            stock(1, 4.5, -1.5, "low-density-structure"), arm(2, 4.5, -0.5),
            at(3, "rocket-silo", 4.5, 4.5, { recipe: "rocket-part", ...modules(1, [QUALITY, QUALITY, QUALITY, QUALITY]) }), ...gear,
        ]);
        expect(build.paste_causes).toEqual([]);
        expect(chestRow(build, 3)).toMatchObject({ type: "rocket-silo", crafting_speed: 0.8 }); // 1 x (1 - 4 x 0.05)
        expect(qualityNotes(build)).toEqual([noteOf(3)]);
        expect(notesOf(build, "speeds:allowed-effects")).toEqual([3]);
    });

    it.each<[string, Raw[]]>([
        ["a legendary speed module", cable(modules(4, [["speed-module", "legendary"]]))],
        ["a quality module outside the module slots", cable(modules(1, [QUALITY]))],
        ["a quality module that an inserter carries between chests", [stock(1, 0.5, 0.5, "quality-module"), arm(2, 0.5, 1.5), at(3, "steel-chest", 0.5, 2.5), ...gear]],
        ["a machine without a recipe", [at(73, "assembling-machine-2", 0.5, 0.5, modules(4, [QUALITY])), ...gear]],
        ["a drill that is left out", [at(1, "electric-mining-drill", 1.5, 4.5, { direction: 0, ...modules(2, [QUALITY]) }), ...gear]],
    ])("gives no note and no cause for %s", (_name, entities) => {
        const build = read(entities);
        expect(build.paste_causes).toEqual([]);
        expect(qualityNotes(build)).toEqual([]);
    });

    it("gives only the notes of the chosen section or product", () => {
        const entities = [...cable(modules(4, [QUALITY, QUALITY])), ...gear];
        expect(qualityNotes(read(entities))).toEqual([noteOf(73)]);
        expect(qualityNotes(read(entities, { selection: [73] }))).toEqual([noteOf(73)]);
        expect(qualityNotes(read(entities, { selection: [93] }))).toEqual([]);
        const productOf = (name: string) => read(entities, { product: itemRef(name) });
        expect(productOf("copper-cable").selection?.product).toEqual(itemRef("copper-cable"));
        expect(qualityNotes(productOf("copper-cable"))).toEqual([noteOf(73)]);
        expect(productOf("iron-gear-wheel").selection?.product).toEqual(itemRef("iron-gear-wheel"));
        expect(qualityNotes(productOf("iron-gear-wheel"))).toEqual([]);
    });
});

describe("a drill waiting for ore", () => {
    const read = (target: string, answers: PasteAnswers = {}) => buildOf(importBlueprint(pack({
        blueprint: { item: "blueprint", version: VERSION_2, entities: [
            { entity_number: 1, name: "electric-mining-drill", position: { x: 1.5, y: 4.5 }, direction: 0 },
            { entity_number: 2, name: target, position: { x: 1.5, y: 1.5 } },
            { entity_number: 3, name: "electric-mining-drill", position: { x: 10.5, y: 4.5 }, direction: 0 },
        ] },
    }), { ...NO_RESEARCH, answers }, DATA), "drill ore");

    it("waits even without a drawable target, and reports the missing target after an answer", () => {
        const open = read("assembling-machine-2");
        const settled = read("assembling-machine-2", { "drill-ore:1": { name: "iron-ore", quality: "normal" } });
        expect(open.read).toContainEqual({ name: "drill", count: 2 });
        expect(open.questions).toMatchObject([{ kind: "drill-ore", subject: { entity_number: 1 } }]);
        expect(open.drills).toEqual([]);
        expect(open.layout.held_back.drills).toEqual([]);
        expect(open.notes).toContainEqual(expect.objectContaining({ code: "drill:no-target", entity_number: 3 }));
        expect(settled.questions).toEqual([]);
        expect(settled.drills).toEqual([]);
        expect(settled.notes).toContainEqual(expect.objectContaining({ code: "drill-left-out:target-has-no-id", entity_number: 1 }));
        expect(open.notes).not.toContainEqual(expect.objectContaining({ code: "drill-left-out:no-ore", entity_number: 1 }));
    });

    it("imports the drill after the answer gives a furnace its recipe", () => {
        const settled = read("electric-furnace", { "drill-ore:1": { name: "iron-ore", quality: "normal" } });
        expect(settled.questions).toEqual([]);
        expect(settled.drills).toMatchObject([{ mined_item_name: { name: "iron-ore", quality: "normal" }, target: { type: "machine", id: 1 } }]);
        expect(settled.notes).toContainEqual(expect.objectContaining({ code: "drill:no-target", entity_number: 3 }));
    });
});

const fluidSetpointMock = (): {
    blueprint: { entities: (Raw & { entity_number: number; position: Point })[] }; research: ImportInputs["research"];
} => JSON.parse(read(path.join(__dirname, "fixtures", "fluid-setpoint-mock.json")));

it("suggests the molten iron and its modeled ceiling for the five-entity foundry paste", () => {
    const { blueprint, research } = fluidSetpointMock();
    const result = importBlueprint(pack({ blueprint }), { research, answers: {} }, DATA);
    expect(result.kind === "build" ? result.suggested_target?.target : result).toMatchObject({
        item: { name: "molten-iron", quality: "normal" }, items_per_second: 93.75, copies: 1,
    });
});

describe("a text that gives no build", () => {
    it.each([
        ["book", pack({ blueprint_book: { blueprints: [{ index: 0, blueprint: { item: "blueprint", entities: [], version: VERSION_2 } }], item: "blueprint-book", version: VERSION_2 } })],
        ["planner", pack({ deconstruction_planner: { settings: {}, item: "deconstruction-planner" } })],
        ["no-entities", pack({ blueprint: { item: "blueprint", entities: [], version: VERSION_2 } })],
        ["game-version", pack({ blueprint: { item: "blueprint", entities: [{ entity_number: 1, name: "stack-inserter", position: { x: 0.5, y: 0.5 } }], version: 1 * 2 ** 48 + 1 * 2 ** 32 } })],
        ["not-a-blueprint", "0eNotABlueprint"],
        ["not-a-blueprint", "{\"machines\": []}"],
        ["not-a-blueprint", ""],
    ])("is the problem %s, with no throw", (problem, text) => {
        expect(importBlueprint(text, NO_RESEARCH, DATA)).toStrictEqual({ kind: "problem", problem });
    });
});

// ---------------------------------------------------------------- what the 8 builds do not reach, on a build changed by hand

const runOf = (name: string) => RUNS.find((r) => r.build.name === name)!;

/** A build's blueprint with its entities changed, imported with the build's own inputs and answers */
function changed(name: string, change: (entities: Raw[]) => void, answers?: PasteAnswers): ImportBuild {
    const run = runOf(name);
    const json = unpack(run.text);
    change(json.blueprint.entities);
    return buildOf(importBlueprint(pack(json), inputsOf(run.build, answers ?? run.answers), DATA), name);
}
const entity = (entities: Raw[], n: number) => entities.find((e) => e.entity_number === n)!;
const insertersAt = (build: ImportBuild, entities: ReturnType<typeof unpack>["blueprint"]["entities"], n: number) => {
    const e = entity(entities, n);
    return build.inserters.find((i) => i.position!.x === (e.position as Point).x && i.position!.y === (e.position as Point).y)!;
};
const notesOf = (build: ImportBuild, code: NoteCode) => build.notes.filter((n) => n.code === code).map((n) => n.entity_number);

describe("filters", () => {
    const steel = unpack(runOf("steel").text).blueprint.entities;

    it("writes an inserter's filters only while it uses them, and a blacklist as its mode", () => {
        const off = changed("steel", (es) => {
            Object.assign(entity(es, 8), { use_filters: false, filter_mode: "blacklist" });
        });
        const empty = changed("steel", (es) => {
            Object.assign(entity(es, 8), { use_filters: true, filters: [{ index: 1 }], filter_mode: "blacklist" });
        });
        for (const build of [off, empty]) {
            expect(insertersAt(build, steel, 8)).not.toHaveProperty("filters");
            expect(insertersAt(build, steel, 8)).not.toHaveProperty("filter_mode");
        }
        const black = changed("steel", (es) => { entity(es, 8).filter_mode = "blacklist"; });
        expect(insertersAt(black, steel, 8)).toMatchObject({ filters: [{ name: "iron-plate", quality: "normal" }], filter_mode: "blacklist" });
        expect(insertersAt(runOf("steel").outcome, steel, 8).filter_mode).toBeUndefined();
    });

    it("writes a wagon's blocking filter as a blocked slot", () => {
        const wagon = (build: ImportBuild) => build.chests.find((c) => c.type === "cargo-wagon") as { slot_filters?: Raw[] };
        expect(wagon(runOf("steel").outcome).slot_filters!.filter((s) => s.blocked === true).map((s) => s.slot)).toEqual([31, 32, 33, 34, 35, 36, 37, 38, 39, 40]);
        const no_item = changed("steel", (es) => {
            const filters = (entity(es, 5).inventory as { filters: Raw[] }).filters;
            filters[0] = { ...filters[0], name: "no-item" };
        });
        expect(wagon(no_item).slot_filters![0]).toEqual({ slot: 1, blocked: true });
    });

    it("leaves out a filter row with no item, with a note to check it: an inserter's, a wagon's slot, a splitter's", () => {
        const build = changed("steel", (es) => {
            (entity(es, 8).filters as Raw[]).push({ index: 2, quality: "normal", comparator: "=" });
            (entity(es, 5).inventory as { filters: Raw[] }).filters.push({ index: 41, quality: "normal", comparator: "=" });
            es.push({ entity_number: 900, name: "turbo-splitter", position: { x: -300, y: -600.5 }, filter: { quality: "normal", comparator: "=" }, output_priority: "left" });
        });
        expect(insertersAt(build, steel, 8).filters).toEqual([{ name: "iron-plate", quality: "normal" }]);
        expect(notesOf(build, "filter-no-item:filters")).toEqual([8]);
        expect(notesOf(build, "filter-no-item:inventory")).toEqual([5]);
        expect(notesOf(build, "filter-no-item:splitter")).toEqual([900]);
        for (const code of ["filter-no-item:filters", "filter-no-item:inventory", "filter-no-item:splitter"] as const) expect(build.notes.find((n) => n.code === code)!.please_check).toBe(true);
    });

    describe.each(["car", "tank", "cargo-wagon"])("a slot filter of a %s", (vehicle) => {
        // the steel build's wagon takes the vehicle's name; its first slot filter gets the change
        const withFirstFilter = (change: Raw) => changed("steel", (es) => {
            const holder = entity(es, 5);
            holder.name = vehicle;
            Object.assign((holder.inventory as { filters: Raw[] }).filters[0], change);
        });
        const slotsOf = (build: ImportBuild) => (build.chests.find((c) => c.type === vehicle) as { slot_filters: Raw[] }).slot_filters.map((s) => s.slot);

        it.each([
            ["an unknown quality", { quality: "quality-unknown" }],
            ["a comparator other than =", { comparator: ">" }],
        ])("is left out with a note to check it when it has %s", (_, change) => {
            const build = withFirstFilter(change);
            expect(slotsOf(build)).not.toContain(1);
            expect(build.notes.filter((n) => n.code === "filter-inexact-quality:inventory"))
                .toEqual([{ code: "filter-inexact-quality:inventory", entity_number: 5, please_check: true }]);
        });

        it("is kept without a note when its quality is exact", () => {
            const build = withFirstFilter({ quality: "rare", comparator: "=" });
            expect(slotsOf(build)).toContain(1);
            expect(notesOf(build, "filter-inexact-quality:inventory")).toEqual([]);
        });
    });
});

describe("an inserter set to take spoiled or fresh items first", () => {
    const steel = unpack(runOf("steel").text).blueprint.entities;
    const SPOILED = "inserter:spoiled-first" as string as NoteCode;
    const FRESH = "inserter:fresh-first" as string as NoteCode;
    const numbersOf = (build: ImportBuild, code: string) => build.notes.filter((n) => (n.code as string) === code).map((n) => n.entity_number);

    it.each([
        ["spoiled-first", "fresh-first"],
        ["fresh-first", "spoiled-first"],
    ] as const)("notes %s once without please check, leaves out %s, and keeps the inserter row unchanged", (setting, other) => {
        const build = changed("steel", (es) => { entity(es, 8).spoil_priority = setting; });
        expect(build.notes).toContainEqual(expect.objectContaining({ code: `inserter:${setting}`, entity_number: 8, please_check: false }));
        expect(numbersOf(build, `inserter:${setting}`)).toEqual([8]);
        expect(build.notes).not.toContainEqual(expect.objectContaining({ code: `inserter:${other}` }));
        expect(insertersAt(build, steel, 8)).toStrictEqual(insertersAt(runOf("steel").outcome, steel, 8));
    });

    it("gives each inserter its own note when one paste holds both settings", () => {
        const other = runOf("steel").outcome.entities.find((e) => e.row?.list === "inserters" && e.entity_number !== 8)!.entity_number;
        const both = changed("steel", (es) => {
            entity(es, 8).spoil_priority = "spoiled-first";
            entity(es, other).spoil_priority = "fresh-first";
        });
        expect(both.notes).toContainEqual(expect.objectContaining({ code: "inserter:spoiled-first", entity_number: 8, please_check: false }));
        expect(both.notes).toContainEqual(expect.objectContaining({ code: "inserter:fresh-first", entity_number: other, please_check: false }));
        expect(numbersOf(both, "inserter:spoiled-first")).toEqual([8]);
        expect(numbersOf(both, "inserter:fresh-first")).toEqual([other]);
    });

    it("gives no note for another text value", () => {
        const other = changed("steel", (es) => { entity(es, 8).spoil_priority = "toString"; });
        expect(other.notes.filter((n) => (n.code as string).startsWith("inserter:"))).toEqual([]);
    });

    it("has codes that are not marked please check", () => {
        expect(isPleaseCheck(SPOILED)).toBe(false);
        expect(isPleaseCheck(FRESH)).toBe(false);
    });

    it("that is left out, as nothing stands at its drop, has only its left-out note", () => {
        const text = pack({ blueprint: { item: "blueprint", version: VERSION_2, entities: [
            { entity_number: 1, name: "infinity-chest", position: { x: 0.5, y: 0.5 } },
            // it takes from the chest north of it and drops onto the empty tile south of it
            { entity_number: 2, name: "inserter", position: { x: 0.5, y: 1.5 }, direction: 0, spoil_priority: "spoiled-first" },
        ] } });
        const build = buildOf(importBlueprint(text, NO_RESEARCH, DATA), "left out");
        expect(notesOf(build, "inserter-left-out:ground-drop")).toEqual([2]);
        expect(build.notes).not.toContainEqual(expect.objectContaining({ code: "inserter:spoiled-first" }));
    });
});

it("caps a blueprint stack size at what research allows, notes it, and keeps the blueprint's values in the base", () => {
    const text = pack({ blueprint: { item: "blueprint", version: VERSION_2, entities: [
        { entity_number: 1, name: "infinity-chest", position: { x: 1.5, y: 0.5 }, infinity_settings: { remove_unfiltered_items: false, filters: [{ index: 1, name: "iron-plate", count: 100, mode: "at-least" }] } },
        { entity_number: 2, name: "stack-inserter", position: { x: 1.5, y: 1.5 }, direction: 0, override_stack_size: 16 },
        { entity_number: 3, name: "assembling-machine-3", position: { x: 1.5, y: 3.5 }, recipe: "iron-gear-wheel" },
        { entity_number: 4, name: "stack-inserter", position: { x: 1.5, y: 5.5 }, direction: 0, override_stack_size: 3 },
        { entity_number: 5, name: "infinity-chest", position: { x: 1.5, y: 6.5 }, infinity_settings: { remove_unfiltered_items: true, filters: [] } },
    ] } });
    const build = buildOf(importBlueprint(text, NO_RESEARCH, DATA), "stack sizes");
    const idOf = (n: number) => build.entities.find((e) => e.entity_number === n)!.row!.id;
    const handsOf = (rows: readonly { id?: number; stack_size?: number }[]) => [2, 4].map((n) => rows.find((row) => row.id === idOf(n))!.stack_size);
    expect(handsOf(build.inserters)).toEqual([5, 3]);
    expect(build.notes.filter((n) => n.code === "inserter:hand-capped")).toEqual([{ code: "inserter:hand-capped", entity_number: 2, value: 5, please_check: false }]);
    expect(handsOf(build.research.base.inserters)).toEqual([16, 3]);
});

/** Two belt lines that inserters take from into infinity chests: line A ends, line B is a loop; and a side load where asked */
function twoLines(side_load = false): string {
    const belt = (n: number, x: number, y: number, direction: number) => ({ entity_number: n, name: "transport-belt", position: { x, y }, direction });
    const entities: Raw[] = [
        // line A: three belts east, an inserter taking from its middle into a chest below
        belt(1, 0.5, 0.5, 4), belt(2, 1.5, 0.5, 4), belt(3, 2.5, 0.5, 4),
        { entity_number: 4, name: "stack-inserter", position: { x: 1.5, y: 1.5 }, direction: 0 },
        { entity_number: 5, name: "infinity-chest", position: { x: 1.5, y: 2.5 } },
        // line B: a ring of eight belts, an inserter taking from its top into a chest above
        belt(11, 0.5, 10.5, 4), belt(12, 1.5, 10.5, 4), belt(13, 2.5, 10.5, 8), belt(14, 2.5, 11.5, 8),
        belt(15, 2.5, 12.5, 12), belt(16, 1.5, 12.5, 12), belt(17, 0.5, 12.5, 0), belt(18, 0.5, 11.5, 0),
        { entity_number: 19, name: "stack-inserter", position: { x: 1.5, y: 9.5 }, direction: 8 },
        { entity_number: 20, name: "infinity-chest", position: { x: 1.5, y: 8.5 } },
    ];
    // a belt that side-loads onto line A at the pickup
    if (side_load) entities.push(belt(30, 1.5, -0.5, 8));
    return pack({ blueprint: { item: "blueprint", version: VERSION_2, entities } });
}
const plates = (b: string): PasteAnswers => ({ "lane-item:1:1": itemRef("iron-plate"), "lane-item:1:2": itemRef("iron-plate"), "lane-item:11:1": itemRef(b), "lane-item:11:2": itemRef(b) });

describe("a belt for each line, also of the same items", () => {
    it("asks each line's lanes, then gives each line a belt", () => {
        const first = buildOf(importBlueprint(twoLines(), NO_RESEARCH, DATA), "two lines");
        expect(first.questions.map((q) => q.key)).toEqual(["lane-item:1:1", "lane-item:1:2", "lane-item:11:1", "lane-item:11:2"]);
        expect(first.belts).toEqual([]);
        const apart = buildOf(importBlueprint(twoLines(), { ...NO_RESEARCH, answers: plates("copper-plate") }, DATA), "two lines");
        expect(apart.belts.map((b) => [b.lanes.map((l) => l.lane_end?.kind), b.flow_direction])).toEqual([[["dead_end", "dead_end"], 4], [["unknown", "unknown"], undefined]]);
    });

    it("keeps two lines of the same items on the same lanes two belts, each with its own lane ends and way", () => {
        const same = buildOf(importBlueprint(twoLines(), { ...NO_RESEARCH, answers: plates("iron-plate") }, DATA), "two lines");
        expect(same.belts.map((b) => [b.id, b.type, b.lanes.map((l) => [l.ingredient, l.lane_end?.kind]), b.flow_direction])).toEqual([
            [1, "transport-belt", [[itemRef("iron-plate"), "dead_end"], [itemRef("iron-plate"), "dead_end"]], 4],
            [2, "transport-belt", [[itemRef("iron-plate"), "unknown"], [itemRef("iron-plate"), "unknown"]], undefined],
        ]);
        expect(same.inserters.map((i) => i.source)).toEqual([expect.objectContaining({ type: "belt", id: 1 }), expect.objectContaining({ type: "belt", id: 2 })]);
    });
});

describe("captures", () => {
    it("gives a supported capture with the belt's type and name and no version stamp", () => {
        const build = buildOf(importBlueprint(twoLines(), { ...NO_RESEARCH, answers: plates("copper-plate") }, DATA), "two lines");
        const line_a = build.inserters.find((i) => i.position!.y === 1.5)!;
        expect(line_a.source).toEqual({ type: "belt", id: 1, near_lane: expect.any(Number), path_position: { 1: 1.5, 2: 1.5 }, pickup_length: 1, pickup_layout: "side-straight", pickup_capture: { status: "supported", model: "belt", model_version: 2, entity_type: "transport-belt", entity_name: "transport-belt" } });
    });

    it("gives a refused pickup its unsupported capture with the reason, and a note", () => {
        const build = buildOf(importBlueprint(twoLines(true), { ...NO_RESEARCH, answers: plates("copper-plate") }, DATA), "side load");
        const line_a = build.inserters.find((i) => i.position!.y === 1.5)!;
        const capture = (line_a.source as { pickup_capture?: { status: string; reason?: string } }).pickup_capture!;
        expect(capture.status).toBe("unsupported");
        expect(build.notes.filter((n) => n.code.startsWith("pickup:")).map((n) => [n.code, n.entity_number])).toEqual([[`pickup:${capture.reason}`, 4]]);
        expect(pickupCaptureProblem(line_a.source as Parameters<typeof pickupCaptureProblem>[0])).not.toBeNull();
    });
});

describe("the sharing of a line", () => {
    it("asks only with more than one copy, and each answer sets both lanes of the belt", () => {
        const run = runOf("stone-brick-120");
        const ask = (copies: number, answers: PasteAnswers) => buildOf(importBlueprint(run.text, { research: run.build.research, answers, setpoint: { ...run.build.setpoint, copies } }, DATA), "stone-brick-120");
        expect(ask(1, {}).questions.filter((q) => q.kind === "lane-sharing")).toEqual([]);
        expect(ask(3, {}).questions.filter((q) => q.kind === "lane-sharing").map((q) => [q.key, q.subject.label, q.candidates])).toEqual([["lane-sharing:10", "Belt 1", ["shared", "per_copy"]]]);
        for (const answer of ["shared", "per_copy"]) {
            const build = ask(3, { "lane-sharing:10": answer });
            expect(build.questions).toEqual([]);
            expect(build.belts.flatMap((b) => b.lanes.map((l) => l.sharing))).toEqual(build.belts.flatMap((b) => b.lanes.map(() => answer)));
        }
    });
});

describe("the other lane of a line that no drop or loader feeds", () => {
    /** A belt line of four pieces with a taker into a machine that makes logistic science packs and a taker into a chest */
    function oneLeft(): string {
        const belt = (n: number, y: number) => ({ entity_number: n, name: "transport-belt", position: { x: 0.5, y }, direction: 8 });
        const entities: Raw[] = [
            belt(1, 0.5), belt(2, 1.5), belt(3, 2.5), belt(4, 3.5),
            { entity_number: 5, name: "stack-inserter", position: { x: 1.5, y: 0.5 }, direction: 12 },
            { entity_number: 6, name: "assembling-machine-3", position: { x: 3.5, y: 0.5 }, recipe: "logistic-science-pack" },
            { entity_number: 7, name: "stack-inserter", position: { x: 1.5, y: 3.5 }, direction: 12 },
            { entity_number: 8, name: "steel-chest", position: { x: 2.5, y: 3.5 } },
        ];
        return pack({ blueprint: { item: "blueprint", version: VERSION_2, entities } });
    }
    const at = (answers: PasteAnswers) => buildOf(importBlueprint(oneLeft(), { ...NO_RESEARCH, answers }, DATA), "one item left");

    it("gives the belt both items after the first lane is answered, as the dialog asks the import again with the answers so far", () => {
        const none = at({});
        expect(none.questions.map((q) => [q.key, q.candidates])).toEqual([["lane-item:1:1", [itemRef("inserter"), itemRef("transport-belt")]], ["lane-item:1:2", [itemRef("inserter"), itemRef("transport-belt")]]]);
        const one = at({ "lane-item:1:1": { name: "inserter", quality: "normal" } });
        expect(one.questions).toEqual([]);
        expect(one.belts.map((b) => b.lanes.map((l) => l.ingredient))).toEqual([[{ name: "inserter", quality: "normal" }, { name: "transport-belt", quality: "normal" }]]);
        // the filled lane is marked as filled; apart from that the outcome holds no field that only repeats the answers given
        expect(one.layout.lines.map((l) => l.filled_lanes)).toEqual([[2]]);
        const unmarked = { ...one, layout: { ...one.layout, lines: one.layout.lines.map(({ filled_lanes: _filled, ...l }) => l) } };
        expect(unmarked).toEqual(at({ "lane-item:1:1": { name: "inserter", quality: "normal" }, "lane-item:1:2": { name: "transport-belt", quality: "normal" } }));
    });

    it("imports a lane with candidates empty when it is answered with nothing, beside the item of the other lane", () => {
        expect(at({ "lane-item:1:1": null }).questions.map(q => q.key)).toEqual(["lane-item:1:2"]);
        const build = at({ "lane-item:1:1": null, "lane-item:1:2": itemRef("inserter") });
        expect(build.questions).toEqual([]);
        expect(build.belts.map(b => b.lanes.map(l => l.ingredient))).toEqual([[null, itemRef("inserter")]]);
    });
});

describe("notes", () => {
    it("lists an entity off the grid as a note, and still gives the build", () => {
        const build = changed("steel", (es) => { (entity(es, 8).position as Point).x += 0.25; });
        expect(build.kind).toBe("build");
        expect(notesOf(build, "world:off-grid")).toEqual([8]);
    });

    it("lists an entity the data has no row for as a note, and counts it as not read", () => {
        const steel = runOf("steel");
        const rails = unpack(steel.text).blueprint.entities.filter((e) => e.name === "straight-rail").map((e) => e.entity_number as number);
        expect(rails.length).toBeGreaterThan(0);
        expect(notesOf(steel.outcome, "world:unknown-name")).toEqual(rails);
        expect(steel.outcome.ignored).toContainEqual({ name: "straight-rail", count: rails.length });
    });

    it("leaves out a buffer chest whose limit leaves it no slot, and the inserters at it, each with a note", () => {
        const run = RUNS.find((r) => r.outcome.chests.some((c) => c.type === "buffer-chest" && r.outcome.inserters.some((i) => (i.sink.type === "chest" && i.sink.id === c.id) || (i.source.type === "chest" && i.source.id === c.id))))!;
        expect(run).toBeDefined();
        const chest = run.outcome.chests.find((c) => c.type === "buffer-chest" && run.outcome.inserters.some((i) => i.sink.type === "chest" && i.sink.id === c.id || i.source.type === "chest" && i.source.id === c.id))!;
        const n = run.outcome.entities.find((e) => e.row?.list === "chests" && e.row.id === chest.id)!.entity_number;
        const build = changed(run.build.name, (es) => { entity(es, n).bar = 0; });
        expect(build.chests.map((c) => c.position)).not.toContainEqual(chest.position);
        expect(notesOf(build, "chest:no-slots")).toEqual([n]);
        const chest_ids = new Set(build.chests.map((c) => c.id));
        for (const i of build.inserters) for (const end of [i.source, i.sink]) if (end.type === "chest") expect(chest_ids.has(end.id)).toBe(true);
        expect([...notesOf(build, "inserter-left-out:drop"), ...notesOf(build, "inserter-left-out:pickup")].length).toBeGreaterThan(0);
        const parsed = ConfigSchema.safeParse({ setpoint: { item: run.build.setpoint.item, items_per_second: 1, copies: 1 }, machines: build.machines, drills: { configs: build.drills },
            inserters: build.inserters, belts: build.belts, chests: build.chests, research: build.research });
        expect(parsed.success ? [] : parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`)).toEqual([]);
    });

    it("has a code for every note a step can give", () => {
        const mapped = [
            assembleData.WORLD_NOTES, assembleData.GEOMETRY_NOTES, assembleData.FLOWS_UNREAD_NOTES, assembleData.CIRCUIT_NOTES, assembleData.LEFT_OUT_DRILL_NOTES, assembleData.RECYCLER_NOTES,
            assembleData.SPEED_UNREAD_NOTES, assembleData.SPEED_PROBLEM_NOTES, assembleData.ID_DIFFERENCE_NOTES, assembleData.LEFT_OUT_INSERTER_NOTES, assembleData.LEFT_OUT_DRILL_ID_NOTES,
            assembleData.ID_PROBLEM_NOTES, assembleData.PICKUP_NOTES,
        ].flatMap((record) => Object.values(record));
        for (const code of mapped) expect(NOTE_CODES).toContain(code);
        expect(new Set(NOTE_CODES).size).toBe(NOTE_CODES.length);
    });
});

// ---------------------------------------------------------------- witnesses, written where a folder is named

const WITNESS = process.env.IMPORT_WITNESS_DIRECTORY;
describe("witnesses", () => {
    it.skipIf(!WITNESS)("writes the suggested targets, the questions and the comparison counts", () => {
        const suggested = ["build\timport item\timport items per second\timport source\texport item\texport items per second\texport copies"];
        for (const run of RUNS) {
            const s = run.outcome.suggested_target;
            const file = JSON.parse(read(path.join(FIXTURES, run.build.read))) as { suggested_target?: { recipe?: string; item?: string; items_per_second?: number; copies?: number } };
            const theirs = run.build.read_kind === "export" ? file.suggested_target : undefined;
            suggested.push([run.build.name, s?.target.item ?? { name: "-", quality: "normal" }, s?.target.items_per_second ?? "-", s?.source ?? "-", theirs ? theirs.recipe ?? theirs.item : "-", theirs?.items_per_second ?? "-", theirs?.copies ?? "-"].join("\t"));
        }
        fs.writeFileSync(path.join(WITNESS!, "suggested.tsv"), suggested.join("\n") + "\n");
        const questions = ["build\tkey\tlabel\tcandidates\tanswer"];
        for (const run of RUNS) {
            if (run.asked.length === 0) questions.push([run.build.name, "-", "-", "-", "none asked"].join("\t"));
            for (const q of run.asked) questions.push([run.build.name, q.key, q.label, q.candidates.map(value => typeof value === "string" ? value : itemLabel(value)).join(" "), typeof q.answer === "string" ? q.answer : q.answer ? itemLabel(q.answer) : "(none)"].join("\t"));
        }
        fs.writeFileSync(path.join(WITNESS!, "questions.tsv"), questions.join("\n") + "\n");
        const counts = ["build\tmachines\tchests\tdrills\tinserters\tbelts\tfields compared\tnot held\tallowed used\tdifferences\tone call (ms)\tnotes\tread\tignored"];
        for (const run of RUNS) {
            const c = COMPARED.get(run.build.name)!;
            const start = performance.now();
            importBlueprint(run.text, inputsOf(run.build, run.answers), DATA);
            const ms = (performance.now() - start).toFixed(1);
            counts.push([run.build.name, c.pairs.machine, c.pairs.chest, c.pairs.drill, c.pairs.inserter, c.pairs.belt, c.compared, c.not_held_skipped, c.allowed_used.length, c.differences.length, ms,
                run.outcome.notes.map((n) => n.code).join(" ") || "-", run.outcome.read.map((r) => `${r.count} ${r.name}`).join(", "), run.outcome.ignored.map((r) => `${r.count} ${r.name}`).join(", ") || "-"].join("\t"));
        }
        fs.writeFileSync(path.join(WITNESS!, "comparison.tsv"), counts.join("\n") + "\n");
        expect(counts.length).toBe(RUNS.length + 1);
    });
});

// ---------------------------------------------------------------- a throttle: the belt moving on

describe("a throttle: an inserter from a belt into an infinity chest that removes every item", () => {
    type Part = Raw;
    /** Six belts going east on y 0.5, entities 1 to 6 */
    const beltRow = (): Part[] => [1, 2, 3, 4, 5, 6].map((n) => ({ entity_number: n, name: "transport-belt", position: { x: n - 0.5, y: 0.5 }, direction: 4 }));
    /** A second line above it, entities 21 to 26 */
    const upperRow = (): Part[] => [21, 22, 23, 24, 25, 26].map((n) => ({ entity_number: n, name: "transport-belt", position: { x: n - 20.5, y: -3.5 }, direction: 4 }));
    /** A stack inserter beside the belt at tile `x`: north of it takes from lane 1, south of it from lane 2 */
    const arm = (n: number, x: number, lane: 1 | 2, extra: Part = {}): Part =>
        lane === 1
            ? { entity_number: n, name: "stack-inserter", position: { x: x + 0.5, y: -0.5 }, direction: 8, ...extra }
            : { entity_number: n, name: "stack-inserter", position: { x: x + 0.5, y: 1.5 }, direction: 0, ...extra };
    const chestAt = (n: number, x: number, lane: 1 | 2, name = "infinity-chest", settings: Part = { remove_unfiltered_items: true }): Part => ({
        entity_number: n, name, position: { x: x + 0.5, y: lane === 1 ? -1.5 : 2.5 }, ...(name === "infinity-chest" ? { infinity_settings: settings } : {}),
    });
    const throttle = (n: number, x: number, lane: 1 | 2): Part[] => [arm(n, x, lane), chestAt(n + 1, x, lane)];
    const taker = (n: number, x: number, lane: 1 | 2): Part[] => [arm(n, x, lane), chestAt(n + 1, x, lane, "steel-chest")];
    const FILTER = [{ index: 1, name: "iron-plate", quality: "normal", comparator: "=" }];
    const ANSWERS: PasteAnswers = { "lane-item:1:1": { name: "iron-plate", quality: "normal" }, "lane-item:1:2": { name: "iron-plate", quality: "normal" }, "lane-item:21:1": { name: "iron-plate", quality: "normal" }, "lane-item:21:2": { name: "iron-plate", quality: "normal" } };

    const importOf = (entities: Part[]): ImportBuild =>
        buildOf(importBlueprint(pack({ blueprint: { item: "blueprint", version: VERSION_2, entities } }), { ...NO_RESEARCH, answers: ANSWERS }, DATA), "throttles");

    /** What an outcome holds of the lists, the lanes' ends, the notes and the entities' rows, one line each */
    function sketch(build: ImportBuild): string[] {
        const sourceLane = (end: object) => ("near_lane" in end ? ` lane ${end.near_lane}` : "");
        return [
            ...build.inserters.map((i) => `inserter ${i.id}: ${i.source.type} ${i.source.id}${sourceLane(i.source)} to ${i.sink.type} ${i.sink.id}${i.filters ? ` filters ${i.filters.map(item => itemLabel(item)).join(" ")}` : ""}`),
            ...build.chests.map((c) => `chest ${c.id}: ${c.type}${c.type === "infinity-chest" ? ` removes ${c.remove_unfiltered_items}${c.item_filter ? ` filter ${JSON.stringify(c.item_filter)}` : ""}` : ""} at ${c.position?.x},${c.position?.y}`),
            ...build.belts.map((b) => `belt ${b.id}: ${b.lanes.map((l) => `${l.ingredient === null ? "empty" : itemLabel(l.ingredient)} ${l.lane_end?.kind ?? "none"}`).join(", ")}`),
            ...build.notes.map((n) => `note ${n.code} ${n.entity_number}${n.lane ? ` lane ${n.lane}` : ""}`),
            `rows ${build.entities.filter((e) => e.row).map((e) => `${e.entity_number}=${e.row!.list[0]}${e.row!.id}`).join(" ")}`,
        ];
    }
    const noRows = (build: ImportBuild, numbers: number[]) => numbers.every((n) => build.entities.find((e) => e.entity_number === n)!.row === undefined);

    const exportValue = (n: number, lane: 1 | 2) => `lane-export:${n}:${lane}`;
    const keyed = (build: ImportBuild) => build.questions.map((q) => [q.key, q.kind, q.subject, q.candidates]);

    it("leaves out a throttle on lane 1 and its chest, and asks the rate of lane 1 with no end written for it", () => {
        const build = importOf([...beltRow(), ...throttle(10, 5, 1)]);
        expect(keyed(build)).toEqual([[exportValue(1, 1), "lane-export", { label: "Belt 1", entity_number: 1, lane: 1, item: { name: "iron-plate", quality: "normal" } }, []]]);
        expect(build.inserters).toEqual([]);
        expect(build.chests).toEqual([]);
        expect(build.belts.map((b) => [b.strategy, b.lanes.map((l) => l.lane_end)])).toEqual([[undefined, [undefined, { kind: "dead_end" }]]]);
        expect(build.notes.map((n) => [n.code, n.entity_number, n.lane ?? 0, n.please_check])).toEqual([
            ["inserter-left-out:throttle", 10, 0, false],
            ["chest:throttle", 11, 0, false],
        ]);
        expect(noRows(build, [10, 11])).toBe(true);
    });

    it("leaves out a throttle on each lane, as the scaffold has them, and asks the rate of both lanes", () => {
        const build = importOf([...beltRow(), ...throttle(10, 5, 1), ...throttle(12, 5, 2)]);
        expect(build.questions.map((q) => q.key)).toEqual([exportValue(1, 1), exportValue(1, 2)]);
        expect(build.inserters).toEqual([]);
        expect(build.chests).toEqual([]);
        expect(build.belts.map((b) => b.lanes.map((l) => l.lane_end))).toEqual([[undefined, undefined]]);
        expect(build.notes.map((n) => [n.code, n.entity_number, n.lane ?? 0])).toEqual([
            ["inserter-left-out:throttle", 10, 0], ["chest:throttle", 11, 0], ["inserter-left-out:throttle", 12, 0], ["chest:throttle", 13, 0],
        ]);
    });

    it("leaves out two throttles that drop into one chest, each on the lane of its own line, and asks a lane of each line", () => {
        const build = importOf([...beltRow(), ...upperRow(), ...throttle(10, 5, 1), arm(20, 5, 1, { position: { x: 5.5, y: -2.5 }, direction: 0 })]);
        expect(keyed(build).map(([key, , subject]) => [key, (subject as { label: string }).label])).toEqual([[exportValue(1, 1), "Belt 1"], [exportValue(21, 2), "Belt 2"]]);
        expect(build.inserters).toEqual([]);
        expect(build.chests).toEqual([]);
        expect(build.belts.map((b) => b.lanes.map((l) => l.lane_end?.kind))).toEqual([[undefined, "dead_end"], ["dead_end", undefined]]);
        expect(build.notes.filter((n) => n.code.endsWith(":throttle")).map((n) => [n.code, n.entity_number])).toEqual([
            ["inserter-left-out:throttle", 10], ["chest:throttle", 11], ["inserter-left-out:throttle", 20],
        ]);
    });

    it("leaves out two throttles one after the other on one lane, and asks that lane once", () => {
        const build = importOf([...beltRow(), ...throttle(10, 3, 1), ...throttle(12, 5, 1)]);
        expect(build.questions.map((q) => q.key)).toEqual([exportValue(1, 1)]);
        expect(build.inserters).toEqual([]);
        expect(build.chests).toEqual([]);
        expect(build.notes.filter((n) => n.code.endsWith(":throttle")).map((n) => [n.code, n.entity_number])).toEqual([
            ["inserter-left-out:throttle", 10], ["chest:throttle", 11], ["inserter-left-out:throttle", 12], ["chest:throttle", 13],
        ]);
    });

    it("keeps a real taker upstream of a throttle, with its id after the gap, and asks the lane's rate", () => {
        const build = importOf([...beltRow(), ...throttle(10, 5, 1), ...taker(30, 1, 1)]);
        expect(build.questions.map((q) => q.key)).toEqual([exportValue(1, 1)]);
        expect(sketch(build)).toEqual([
            "inserter 2: belt 1 lane 1 to chest 2",
            "chest 2: buffer-chest at 1.5,-1.5",
            "belt 1: iron-plate none, iron-plate dead_end",
            "note inserter-left-out:throttle 10",
            "note chest:throttle 11",
            "rows 1=b1 2=b1 3=b1 4=b1 5=b1 6=b1 30=i2 31=c2",
        ]);
    });

    describe("the rate", () => {
        const withRate = (answers: PasteAnswers, entities: Part[] = [...beltRow(), ...throttle(10, 5, 1)]) =>
            buildOf(importBlueprint(pack({ blueprint: { item: "blueprint", version: VERSION_2, entities } }), { ...NO_RESEARCH, answers: { ...ANSWERS, ...answers } }, DATA), "throttles");

        it("writes the answered lane as an export at that rate with no end, the belt as an export belt, and leaves the other lane as it was", () => {
            const build = withRate({ [exportValue(1, 1)]: "40" });
            expect(build.questions).toEqual([]);
            expect(build.belts).toEqual([expect.objectContaining({ strategy: "export", lanes: [{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 1, consumption_per_second: 40 }, { ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 1, lane_end: { kind: "dead_end" } }] })]);
            // the answered lane has no note; the other lane keeps its own
            expect(build.notes.filter((n) => n.code.endsWith("lane-end")).map((n) => [n.code, n.lane])).toEqual([]);
        });

        it("takes a decimal and an exponent, as the number the text spells", () => {
            expect(withRate({ [exportValue(1, 1)]: "2.5" }).belts[0].lanes[0]).toMatchObject({ consumption_per_second: 2.5 });
            expect(withRate({ [exportValue(1, 1)]: "1e1" }).belts[0].lanes[0]).toMatchObject({ consumption_per_second: 10 });
        });

        it.each(["0", "-5", "abc", "", "Infinity", "40abc", " "])("leaves the question asked and writes nothing for the answer %j", (text) => {
            const build = withRate({ [exportValue(1, 1)]: text });
            expect(build.questions.map((q) => q.key)).toEqual([exportValue(1, 1)]);
            expect(build.belts[0].strategy).toBeUndefined();
            expect(build.belts[0].lanes[0]).toEqual({ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 1 });
        });

        it("does not ask the rate while the lane's item is asked, and asks it with the item once that is answered", () => {
            const entities = [...beltRow(), ...throttle(10, 5, 1)];
            const asked = buildOf(importBlueprint(pack({ blueprint: { item: "blueprint", version: VERSION_2, entities } }), { ...NO_RESEARCH, answers: {} }, DATA), "throttles");
            expect(asked.questions.map((q) => [q.key, q.subject.item])).toEqual([["lane-item:1:1", undefined], ["lane-item:1:2", undefined]]);
            const answered = buildOf(importBlueprint(pack({ blueprint: { item: "blueprint", version: VERSION_2, entities } }), { ...NO_RESEARCH, answers: ANSWERS }, DATA), "throttles");
            expect(answered.questions.map((q) => [q.key, q.subject.item])).toEqual([[exportValue(1, 1), itemRef("iron-plate")]]);
        });

        it("gives a belt with one answered throttle lane and one dead-end lane that the configuration reads", () => {
            const build = withRate({ [exportValue(1, 1)]: "40" }, [...beltRow(), ...throttle(10, 5, 1), ...taker(30, 1, 2)]);
            const parsed = ConfigSchema.safeParse({ setpoint: { item: { name: "iron-plate", quality: "normal" }, items_per_second: 1, copies: 1 }, machines: build.machines, drills: { configs: build.drills },
                inserters: build.inserters, belts: build.belts, chests: build.chests, research: build.research });
            expect(parsed.success ? [] : parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`)).toEqual([]);
        });
    });

    describe("the processing unit circuit export scaffold", () => {
        const text = () => read(path.join(ENGINE, "resources", "config-samples", "intermediates", "processing-unit", "processing-unit-80-circuit-export.scaffold")).trim();
        const research: ImportInputs["research"] = {
            profile: "save force", template: null,
            bonuses: { mining_drill_productivity_bonus: 79990.00000001134, inserter_stack_size_bonus: 3, bulk_inserter_capacity_bonus: 11, belt_stack_size_bonus: 3, recipes: { "processing-unit": { productivity_bonus: 250 } } },
        };
        const asked = (answers: PasteAnswers) => buildOf(importBlueprint(text(), { research, answers, setpoint: { item: { name: "processing-unit", quality: "normal" }, copies: 1 } }, DATA), "circuit export");
        const BOTH = { "lane-export:30:1": "40", "lane-export:30:2": "40" };

        it("asks the rate of each lane of the circuit belt, and leaves out its four throttles and their chests", () => {
            const build = asked({});
            expect(keyed(build)).toEqual([
                ["lane-export:30:1", "lane-export", { label: "Belt 3", entity_number: 30, lane: 1, item: { name: "electronic-circuit", quality: "normal" } }, []],
                ["lane-export:30:2", "lane-export", { label: "Belt 3", entity_number: 30, lane: 2, item: { name: "electronic-circuit", quality: "normal" } }, []],
            ]);
            // the four throttles (97, 99, 107 and 109) and their chests (96, 100, 106 and 110) are in no row
            for (const n of [96, 97, 99, 100, 106, 107, 109, 110]) expect(build.entities.find((e) => e.entity_number === n)!.row, `entity ${n}`).toBeUndefined();
            expect(build.notes.filter((n) => n.code.endsWith("lane-end") && n.entity_number === 30)).toEqual([]);
        });

        it("with 40 for each lane, gives the sample's export belt, and a build the generator takes", async () => {
            const build = asked(BOTH);
            expect(build.questions).toEqual([]);
            // belt 3 of the sample's export, with the saved force's belt stack size
            expect(build.belts.find((b) => b.id === 3)).toEqual({
                id: 3, type: "turbo-transport-belt", flow_direction: 4, strategy: "export",
                lanes: [{ ingredient: { name: "electronic-circuit", quality: "normal" }, stack_size: 4, consumption_per_second: 40 }, { ingredient: { name: "electronic-circuit", quality: "normal" }, stack_size: 4, consumption_per_second: 40 }],
            });
            expect(beltPickupSinkRefusal({ inserters: build.inserters, chests: build.chests, belts: build.belts })).toBeNull();
            const config = pasteConfigOf(build, pasteSetpointOf({ item: { name: "processing-unit", quality: "normal" }, items_per_second: 80, copies: 1 }, 1));
            await expect(parseConfig(JSON.stringify(config))).resolves.toBeDefined();
        });
    });

    describe("keeps the inserter and the chest, with today's outcome, where", () => {
        const unchanged = (entities: Part[]) => {
            const build = importOf(entities);
            expect(build.questions).toEqual([]);
            return sketch(build);
        };
        it("the chest has a filter", () => {
            expect(unchanged([...beltRow(), arm(10, 5, 1), chestAt(11, 5, 1, "infinity-chest", { remove_unfiltered_items: true, filters: [{ index: 1, name: "iron-plate", count: 50 }] })])).toMatchInlineSnapshot(`
              [
                "inserter 1: belt 1 lane 1 to chest 1",
                "chest 1: infinity-chest removes true filter [{"item_name":{"name":"iron-plate","quality":"normal"},"request_count":50}] at 5.5,-1.5",
                "belt 1: iron-plate dead_end, iron-plate dead_end",
                "rows 1=b1 2=b1 3=b1 4=b1 5=b1 6=b1 10=i1 11=c1",
              ]
            `);
        });
        it("the chest does not remove unfiltered items", () => {
            expect(unchanged([...beltRow(), arm(10, 5, 1), chestAt(11, 5, 1, "infinity-chest", { remove_unfiltered_items: false })])).toMatchInlineSnapshot(`
              [
                "inserter 1: belt 1 lane 1 to chest 1",
                "chest 1: infinity-chest removes false filter [] at 5.5,-1.5",
                "belt 1: iron-plate dead_end, iron-plate dead_end",
                "rows 1=b1 2=b1 3=b1 4=b1 5=b1 6=b1 10=i1 11=c1",
              ]
            `);
        });
        it("an inserter takes from the chest", () => {
            expect(unchanged([...beltRow(), ...throttle(10, 5, 1), { entity_number: 30, name: "stack-inserter", position: { x: 6.5, y: -1.5 }, direction: 12 }, { entity_number: 31, name: "steel-chest", position: { x: 7.5, y: -1.5 } }])).toMatchInlineSnapshot(`
              [
                "inserter 1: belt 1 lane 1 to chest 1",
                "chest 1: infinity-chest removes true filter [] at 5.5,-1.5",
                "belt 1: iron-plate dead_end, iron-plate dead_end",
                "note inserter-left-out:drop 30",
                "note chest:item-unknown 31",
                "rows 1=b1 2=b1 3=b1 4=b1 5=b1 6=b1 10=i1 11=c1",
              ]
            `);
        });
        it("a machine's output inserter also drops into the chest", () => {
            expect(unchanged([...beltRow(), ...throttle(10, 5, 1), { entity_number: 30, name: "assembling-machine-3", position: { x: 5.5, y: -4.5 }, recipe: "iron-gear-wheel" }, { entity_number: 31, name: "stack-inserter", position: { x: 5.5, y: -2.5 }, direction: 0 }])).toMatchInlineSnapshot(`
              [
                "inserter 1: belt 1 lane 1 to chest 1",
                "inserter 2: machine 1 to chest 1",
                "chest 1: infinity-chest removes true filter [] at 5.5,-1.5",
                "belt 1: iron-plate dead_end, iron-plate dead_end",
                "rows 1=b1 2=b1 3=b1 4=b1 5=b1 6=b1 10=i1 11=c1 30=m1 31=i2",
              ]
            `);
        });
        it("the inserter has a filter", () => {
            expect(unchanged([...beltRow(), arm(10, 5, 1, { use_filters: true, filters: FILTER }), chestAt(11, 5, 1)])).toMatchInlineSnapshot(`
              [
                "inserter 1: belt 1 lane 1 to chest 1 filters iron-plate",
                "chest 1: infinity-chest removes true filter [] at 5.5,-1.5",
                "belt 1: iron-plate dead_end, iron-plate dead_end",
                "rows 1=b1 2=b1 3=b1 4=b1 5=b1 6=b1 10=i1 11=c1",
              ]
            `);
        });
        it("the pickup has no near lane", () => {
            expect(unchanged([...beltRow(), { entity_number: 7, name: "transport-belt", position: { x: 6.5, y: 0.5 }, direction: 4 },
                { entity_number: 10, name: "long-handed-inserter", position: { x: 7.5, y: 0.5 }, direction: 12 }, { entity_number: 11, name: "infinity-chest", position: { x: 9.5, y: 0.5 }, infinity_settings: { remove_unfiltered_items: true } }])).toMatchInlineSnapshot(`
              [
                "inserter 1: belt 1 to chest 1",
                "chest 1: infinity-chest removes true filter [] at 9.5,0.5",
                "belt 1: iron-plate dead_end, iron-plate dead_end",
                "note pickup:inline 10",
                "rows 1=b1 2=b1 3=b1 4=b1 5=b1 6=b1 7=b1 10=i1 11=c1",
              ]
            `);
        });
        it("the pickup is in front of the belt's last tile, and takes from both lanes", () => {
            expect(unchanged([...beltRow(), { entity_number: 10, name: "stack-inserter", position: { x: 6.5, y: 0.5 }, direction: 12 }, { entity_number: 11, name: "infinity-chest", position: { x: 7.5, y: 0.5 }, infinity_settings: { remove_unfiltered_items: true } }])).toMatchInlineSnapshot(`
              [
                "inserter 1: belt 1 lane 1 to chest 1",
                "chest 1: infinity-chest removes true filter [] at 7.5,0.5",
                "belt 1: iron-plate dead_end, iron-plate dead_end",
                "note default:front-end-supply 10",
                "rows 1=b1 2=b1 3=b1 4=b1 5=b1 6=b1 10=i1 11=c1",
              ]
            `);
        });
        it("a taker of the lane that is not a throttle is downstream", () => {
            expect(unchanged([...beltRow(), ...throttle(10, 3, 1), ...taker(30, 5, 1)])).toMatchInlineSnapshot(`
              [
                "inserter 1: belt 1 lane 1 to chest 1",
                "inserter 2: belt 1 lane 1 to chest 2",
                "chest 1: infinity-chest removes true filter [] at 3.5,-1.5",
                "chest 2: buffer-chest at 5.5,-1.5",
                "belt 1: iron-plate dead_end, iron-plate dead_end",
                "rows 1=b1 2=b1 3=b1 4=b1 5=b1 6=b1 10=i1 11=c1 30=i2 31=c2",
              ]
            `);
        });
        it("the chest is a steel chest", () => {
            expect(unchanged([...beltRow(), arm(10, 5, 1), chestAt(11, 5, 1, "steel-chest")])).toMatchInlineSnapshot(`
              [
                "inserter 1: belt 1 lane 1 to chest 1",
                "chest 1: buffer-chest at 5.5,-1.5",
                "belt 1: iron-plate dead_end, iron-plate dead_end",
                "rows 1=b1 2=b1 3=b1 4=b1 5=b1 6=b1 10=i1 11=c1",
              ]
            `);
        });
    });
});

describe("fuel lane choices in an encoded paste", () => {
    const taker = (n: number, y: number, more: Raw = {}) => [
        at(n, "stack-inserter", 1.5, y, { direction: 12, ...more }),
        at(n + 1, "biochamber", 3.5, y, { recipe: "jellynut-processing" }),
    ];
    const line = Array.from({ length: 10 }, (_, i) => at(i + 1, "turbo-transport-belt", 0.5, i + 0.5, { direction: 8 }));
    const feed = (y: number) => [
        at(40, "infinity-chest", -1.5, y, { infinity_settings: { filters: [{ index: 1, name: "jellynut", count: 50, mode: "at-least" }] } }),
        at(41, "stack-inserter", -0.5, y, { direction: 12 }),
    ];
    const paste = (entities: Raw[], inputs: Partial<ImportInputs> = {}) => importRaw(entities, "biochamber feed", inputs);
    const keys = ["lane-item:1:1", "lane-item:1:2"];
    const questions = (build: ImportBuild) => build.questions.filter(q => keys.includes(q.key));
    const saved = (build: ImportBuild) => build.belts.find(b => b.id === build.layout.lines.find(l => l.first === 1)?.belt)?.lanes.map(l => l.ingredient);
    const missingFuel = async (build: ImportBuild) => {
        const config = await parseConfig(JSON.stringify(pasteConfigOf(build, { item: { name: "jelly", quality: "normal" }, copies: 1, items_per_second: 1 })));
        return validateInserterCoverage(config).filter(issue => "item_name" in issue && sameItem(issue.item_name, itemRef("nutrients")));
    };

    it.each([0, 1])("keeps the other lane open after the first answer goes on lane index %s", async first => {
        const entities = [...line, ...taker(20, 2.5)];
        const initial = paste(entities);
        expect(questions(initial).map(q => [q.key, q.candidates])).toEqual(keys.map(key => [key, [itemRef("jellynut"), itemRef("nutrients")]]));
        expect(saved(initial)).toBeUndefined();
        const items = [itemRef("jellynut"), itemRef("nutrients")];
        expect(questions(paste(entities, { answers: { [keys[first]]: items[first] } })).map(q => q.key)).toEqual([keys[1 - first]]);
        const answered = paste(entities, { answers: { [keys[0]]: items[0], [keys[1]]: items[1] } });
        expect(saved(answered)).toEqual(items);
        expect(await missingFuel(answered)).toEqual([]);
        const no_fuel = paste(entities, { answers: { [keys[0]]: itemRef("jellynut"), [keys[1]]: itemRef("jellynut") } });
        expect(await missingFuel(no_fuel)).not.toEqual([]);
    });

    it("keeps a downstream drop from settling a lane with an unreached fuel pickup", () => {
        const entities = [...line, ...taker(20, 2.5), ...taker(30, 7.5), ...feed(4.5)];
        expect(questions(paste(entities))).toContainEqual(expect.objectContaining({ key: keys[0], candidates: [itemRef("jellynut"), itemRef("nutrients")] }));
        const known = paste([...line, ...taker(20, 2.5), ...taker(30, 7.5), ...feed(1.5)]);
        expect(questions(known).map(q => q.key)).toEqual([keys[1]]);
    });

    it("keeps a conflicting answer open and identifies the dropper", () => {
        const entities = [...line, ...taker(20, 2.5), ...taker(30, 7.5), ...feed(4.5)];
        const blocked = paste(entities, { answers: { [keys[0]]: itemRef("nutrients"), [keys[1]]: itemRef("jellynut") } });
        expect(questions(blocked)).toMatchObject([{ key: keys[0], feed_conflict: { entity_number: 41, item: { name: "jellynut", quality: "normal" } } }]);
        expect(saved(blocked)).toBeUndefined();
        const agreed = paste(entities, { answers: { [keys[0]]: itemRef("jellynut"), [keys[1]]: itemRef("nutrients") } });
        expect(questions(agreed)).toEqual([]);
        expect(saved(agreed)).toEqual([{ name: "jellynut", quality: "normal" }, { name: "nutrients", quality: "normal" }]);
    });

    it("reports the same conflict for the answer of nothing, and none where another item has none", () => {
        const answers = (item: ItemRef | null) => ({ [keys[0]]: item, [keys[1]]: null });
        const both = [...line, ...taker(20, 2.5), ...taker(30, 7.5), ...feed(4.5)];
        const conflict = questions(paste(both, { answers: answers(itemRef("nutrients")) }));
        expect(conflict).toMatchObject([{ key: keys[0], feed_conflict: { entity_number: 41 } }]);
        expect(questions(paste(both, { answers: answers(null) }))).toEqual(conflict);
        // the drop is after the only pickup: no conflict, and both lanes are empty as answered
        const after = [...line, ...taker(20, 2.5), ...feed(4.5)];
        expect(questions(paste(after, { answers: answers(itemRef("nutrients")) }))).toEqual([]);
        const empty = paste(after, { answers: answers(null) });
        expect(questions(empty)).toEqual([]);
        expect(saved(empty)).toBeUndefined();
    });

    describe("two items on one lane, which no answer settles", () => {
        const dropper = (first: number, y: number, name: string, quality = "normal", east = false) => [
            at(first, "infinity-chest", east ? 2.5 : -1.5, y, { infinity_settings: { filters: [{ index: 1, name, quality, count: 50, mode: "at-least" }] } }),
            at(first + 1, "stack-inserter", east ? 1.5 : -0.5, y, { direction: east ? 4 : 12 }),
        ];
        const [jellynut, nutrients, spoilage] = ["jellynut", "nutrients", "spoilage"].map(name => itemRef(name));
        const conflictOf = (entities: Raw[], answer: ItemRef | null, inputs: Partial<ImportInputs> = {}, key = keys[0]) =>
            paste(entities, { ...inputs, answers: { ...inputs.answers, [key]: answer } }).questions.find(q => q.key === key)?.feed_conflict;
        const two = [...line, ...taker(30, 7.5), ...dropper(40, 3.5, "nutrients"), ...dropper(42, 4.5, "jellynut")];

        it.each([["one of them", jellynut], ["the other one", nutrients], ["a third item", spoilage], ["Nothing", null]] as const)(
            "names both for the answer of %s", (_, answer) => {
                expect(conflictOf(two, answer)?.both_reach).toEqual([jellynut, nutrients]);
            });

        it("names both in a section of the build", () => {
            const entities = [...two, at(50, "assembling-machine-3", 10.5, 2.5, { recipe: "iron-gear-wheel" })];
            expect(conflictOf(entities, jellynut, { selection: [31] })?.both_reach).toEqual([jellynut, nutrients]);
        });

        it("names an item with its quality", () => {
            const entities = [...line, ...taker(30, 7.5), ...dropper(40, 3.5, "nutrients"), ...dropper(42, 4.5, "nutrients", "rare")];
            expect(conflictOf(entities, nutrients)?.both_reach).toEqual([nutrients, itemRef("nutrients", "rare")]);
        });

        it("names of three items the picked one and the one it conflicts with, else the first two", () => {
            const three = [...two, ...dropper(44, 5.5, "spoilage")];
            const conflict = conflictOf(three, spoilage);
            expect(conflict?.item).toEqual(nutrients);
            expect(conflict?.both_reach).toEqual([nutrients, spoilage]);
            expect(conflictOf(three, itemRef("iron-plate"))?.both_reach).toEqual([jellynut, nutrients]);
        });

        it("names no second item where one item is dropped", () => {
            const one = [...line, ...taker(20, 2.5), ...taker(30, 7.5), ...dropper(40, 3.5, "jellynut")];
            for (const answer of [nutrients, null]) expect(conflictOf(one, answer)).toEqual({ entity_number: 41, item: jellynut, source: "inserter" });
        });

        const pastSplitter = (output_priority: string) => [...line.filter(e => e.entity_number !== 6),
            at(6, "turbo-splitter", 1, 5.5, { direction: 8, filter: { name: "jellynut", quality: "normal", comparator: "=" }, output_priority }),
            ...taker(30, 8.5), ...dropper(40, 4.5, "jellynut"), ...dropper(42, 6.5, "nutrients")];

        it("names no second item where one of them comes through a filtered splitter", () => {
            const split = pastSplitter("right");
            const key = paste(split).questions.find(q => q.reason === "fuel" && q.subject.lane === 1)!.key;
            // both items are known there, and each one refuses the answer of the other
            expect(conflictOf(split, nutrients, {}, key)).toEqual({ entity_number: 41, item: jellynut, source: "inserter" });
            expect(conflictOf(split, jellynut, {}, key)).toEqual({ entity_number: 43, item: nutrients, source: "inserter" });
        });

        it("does not ask a lane where a splitter's filter keeps the second item away", () => {
            expect(paste(pastSplitter("left")).questions.filter(q => q.subject.entity_number !== 1 && q.subject.lane === 1)).toEqual([]);
        });

        it("names no item that only the user's own answer brings back by a loop", () => {
            // the furnace takes the answered ore from the lane and drops its plates back onto it, beside the nutrients that are dropped there
            const loop = [...line, ...dropper(40, 0.5, "nutrients", "normal", true), at(50, "stone-furnace", 3, 3),
                at(51, "fast-inserter", 1.5, 2.5, { direction: 4 }), ...taker(60, 8.5),
                at(52, "fast-inserter", 1.5, 3.5, { direction: 12, use_filters: true, filters: [{ index: 1, name: "iron-ore", quality: "normal", comparator: "=" }] })];
            const answers = { [keys[0]]: null };
            const conflict = conflictOf(loop, itemRef("iron-ore"), { answers }, keys[1]);
            expect(conflict).toMatchObject({ source: "inserter" });
            expect(conflict).not.toHaveProperty("both_reach");
        });
    });

    it("keeps the physical questions and the answered fuel role in a section cut", () => {
        const entities = [...line, ...taker(20, 2.5), at(50, "assembling-machine-3", 10.5, 2.5, { recipe: "iron-gear-wheel" })];
        const selection = [21];
        const cut = paste(entities, { selection });
        expect(cut.selection?.units).toEqual(selection);
        expect(questions(cut).map(q => q.key)).toEqual(keys);
        const answered = paste(entities, { selection, answers: { [keys[0]]: itemRef("jellynut"), [keys[1]]: itemRef("nutrients") } });
        expect(questions(answered)).toEqual([]);
        expect(answered.selection?.lanes).toContainEqual(expect.objectContaining({ line: 1, lane: 2, role: "takes", item: { name: "nutrients", quality: "normal" } }));
    });
});

describe("a belt whose inserters take nothing from its dropped lane but bring biochambers their nutrients", () => {
    const SAMPLE = path.join(ENGINE, "resources", "config-samples", "gleba", "rocket-fuel");
    const RESEARCH = JSON.parse(read(path.join(__dirname, "fixtures", "parts", "all-research.json"))) as ImportInputs["research"];
    const sample = JSON.parse(read(path.join(SAMPLE, "rocket-fuel-60.json"))) as { belts: { id: number; lanes: { ingredient: string }[] }[] };
    /**
     * The rocket fuel sample's scaffold cut out of a factory: no infinity chest gives anything, and the nutrients chest and
     * its inserter are taken out, so only the jellynut seeds drop onto the nutrients row
     */
    function cutOut(): string {
        const json = unpack(read(path.join(SAMPLE, "rocket-fuel-60.scaffold")).trim());
        const entities = json.blueprint.entities;
        const named = (e: Raw, item: string) => ((e.infinity_settings as { filters?: { name: string }[] } | undefined)?.filters ?? []).some((f) => f.name === item);
        const chest = entities.find((e) => e.name === "infinity-chest" && named(e, "nutrients"))!;
        const at = chest.position as Point;
        const feeder = entities.find((e) => e.name === "stack-inserter" && (e.position as Point).x === at.x && (e.position as Point).y === at.y - 1)!;
        expect([chest, feeder].every((e) => e !== undefined)).toBe(true);
        json.blueprint.entities = entities
            .filter((e) => e !== chest && e !== feeder)
            .map((e) => (e.infinity_settings ? { ...e, infinity_settings: { ...(e.infinity_settings as Raw), filters: [] } } : e));
        return pack(json);
    }
    /** Belt 1 answered as the sample's belt 1, bioflux and jellynut; every other question as the parts test settles it */
    function settled(): ImportBuild {
        const text = cutOut();
        const answers: PasteAnswers = {};
        const [lane1, lane2] = sample.belts.find((b) => b.id === 1)!.lanes.map((l) => l.ingredient);
        for (let round = 0; round < 20; round++) {
            const build = buildOf(importBlueprint(text, { research: RESEARCH, answers }, DATA), "rocket fuel cut out");
            if (build.questions.length === 0) return build;
            for (const q of build.questions) {
                answers[q.key] = q.key === "lane-item:13:1" ? itemRef("nutrients") : q.key === "lane-item:13:2" ? itemRef("jellynut-seed")
                    : q.kind === "lane-item" && q.subject.label === "Belt 1" ? (q.subject.lane === 1 ? lane1 : lane2)
                    : q.kind === "lane-export" ? "10" : q.kind === "lane-sharing" ? "per_copy" : q.candidates[0];
            }
        }
        throw new Error("the questions did not settle");
    }

    it("asks for an explicit nutrient answer on the sample's fuel lane", () => {
        const initial = buildOf(importBlueprint(cutOut(), { research: RESEARCH, answers: {} }, DATA), "rocket fuel cut out");
        expect(initial.questions).toContainEqual(expect.objectContaining({ key: "lane-item:13:1", suggested_fuel: { name: "nutrients", quality: "normal" } }));
        expect(initial.questions).toContainEqual(expect.objectContaining({ key: "lane-item:13:2", candidates: expect.arrayContaining([itemRef("jellynut-seed")]) }));
    });

    it("gives the nutrients belt the sample's lanes, its three takers into the three biochambers and no missing nutrients", async () => {
        const build = settled();
        const belt1 = build.layout.lines.find((l) => l.place === 1)!.belt;
        const takers = build.inserters.filter((i) => i.source.type === "belt" && i.source.id !== belt1 && i.sink.type === "machine");
        const belt_ids = [...new Set(takers.map((i) => i.source.id))];
        expect(belt_ids).toHaveLength(1);
        const belt = build.belts.find((b) => b.id === belt_ids[0])!;
        expect(belt.lanes.map((l) => l.ingredient)).toEqual(sample.belts.find((b) => b.id === 3)!.lanes.map((l) => l.ingredient));
        const chambers = build.machines.filter((m) => m.prototype === "biochamber").map((m) => m.id).sort((a, b) => a - b);
        expect(chambers).toHaveLength(3);
        expect(takers.map((i) => i.sink.id).sort((a, b) => a - b)).toEqual(chambers);
        const config = await parseConfig(JSON.stringify(pasteConfigOf(build, { item: { name: "rocket-fuel", quality: "normal" }, copies: 1, items_per_second: 60 })));
        expect(validateInserterCoverage(config).filter((issue) => "item_name" in issue && sameItem(issue.item_name, itemRef("nutrients")))).toEqual([]);
    });
});

describe("the suggested setpoint of a paste with a nutrient return", () => {
    const tile = (entity_number: number, name: string, x: number, y: number, fields: Raw = {}): Raw =>
        at(entity_number, name, x + 0.5, y + 0.5, fields);
    const belt = (n: number, x: number, y: number, direction = 4) => tile(n, "turbo-transport-belt", x, y, { direction });
    const arm = (n: number, x: number, y: number, direction: number, item?: string) => tile(n, "stack-inserter", x, y, {
        direction, ...(item !== undefined && { use_filters: true, filters: [{ index: 1, name: item }] }),
    });
    const chest = (n: number, x: number, y: number, name: string) => tile(n, "infinity-chest", x, y, {
        infinity_settings: { filters: [{ index: 1, name, count: 10, mode: "at-least" }] },
    });
    const maker = [
        tile(100, "biochamber", 4, 3, { recipe: "nutrients-from-bioflux" }),
        arm(101, 4, 1, 8, "nutrients"),
        chest(102, 1, 3, "bioflux"), arm(103, 2, 3, 12),
    ];
    const rocket = [
        tile(200, "biochamber", 7, -3, { recipe: "rocket-fuel-from-jelly" }),
        arm(201, 7, -1, 8),
        chest(202, 10, -3, "bioflux"), arm(203, 9, -3, 4),
        chest(204, 10, -4, "jelly"), arm(205, 9, -4, 4),
        arm(206, 7, -5, 8, "rocket-fuel"), belt(20, 6, -6), belt(21, 7, -6), belt(22, 8, -6),
        belt(23, 9, -7, 8), belt(24, 9, -6, 8), belt(25, 9, -5, 8),
    ];
    const straight = [3, 4, 5, 6, 7, 8].map(x => belt(x, x, 0));
    const separate_export = [
        arm(104, 4, 5, 0, "nutrients"), belt(30, 3, 6), belt(31, 4, 6), belt(32, 5, 6),
        belt(33, 6, 5, 8), belt(34, 6, 6, 8), belt(35, 6, 7, 8),
    ];
    const third_part = [
        tile(300, "assembling-machine-2", 20, 3, { recipe: "iron-gear-wheel" }),
        arm(301, 20, 1, 8, "iron-gear-wheel"), belt(40, 19, 0), belt(41, 20, 0), belt(42, 21, 0),
    ];
    const imported = (entities: Raw[], extra: Partial<ImportInputs> = {}) => importRaw(entities, "nutrient return", extra);
    const beltId = (build: ImportBuild, first: number) => build.layout.lines.find(l => l.first === first)?.belt;
    const laneItem = (build: ImportBuild, first: number, lane: 1 | 2) => {
        const line = build.layout.lines.find(l => l.first === first)!;
        return build.belts.find(b => b.id === line.belt)?.lanes[line.lane_lines?.indexOf(lane) ?? -1]?.ingredient;
    };
    const expectNutrientsCut = (entities: Raw[], extra: Partial<ImportInputs>, rate: number) => {
        const whole = imported(entities, extra);
        expect(whole.suggested_target).toBeNull();
        expect(whole.products?.map(product => product.item)).toEqual([itemRef("nutrients"), itemRef("rocket-fuel")]);
        const cut = imported(entities, { ...extra, product: itemRef("nutrients") });
        expect(cut.selection?.product).toEqual(itemRef("nutrients"));
        expect(cut.suggested_target?.target.item).toEqual(itemRef("nutrients"));
        expect(cut.suggested_target?.target.items_per_second).toBeCloseTo(rate, 6);
    };

    it("suggests rocket fuel when the dropped nutrients reach a taker into the rocket fuel biochamber", () => {
        const build = imported([...maker, ...straight, ...rocket], { answers: { "lane-item:3:2": { name: "jelly", quality: "normal" } } });
        expect(build.machines.map(m => m.recipe.name)).toEqual(["nutrients-from-bioflux", "rocket-fuel-from-jelly"]);
        expect(inserterRow(build, 101)).toMatchObject({
            source: { type: "machine", id: rowId(build, 100) }, sink: { type: "belt", id: beltId(build, 3) },
        });
        expect(inserterRow(build, 201)).toMatchObject({
            source: { type: "belt", id: beltId(build, 3), near_lane: 1 }, sink: { type: "machine", id: rowId(build, 200) },
        });
        expect(laneItem(build, 3, 1)).toEqual({ name: "nutrients", quality: "normal" });
        expect(build.suggested_target?.target.item).toEqual({ name: "rocket-fuel", quality: "normal" });
    });

    it("still excludes nutrients when a separate nutrients lane leaves the build", () => {
        const build = imported([...maker, ...straight, ...rocket, ...separate_export]);
        expect(laneItem(build, 30, 2)).toEqual({ name: "nutrients", quality: "normal" });
        expect(build.suggested_target?.target.item).toEqual({ name: "rocket-fuel", quality: "normal" });
    });

    it("uses edited circuit filters on both arms of a nutrient return", () => {
        const control_behavior = { circuit_set_filters: true };
        const drop = { ...arm(101, 4, 1, 8, "bioflux"), control_behavior };
        const pickup = { ...arm(201, 7, -1, 8, "bioflux"), control_behavior };
        const entities = [maker[0], drop, ...maker.slice(2), ...straight, rocket[0], pickup, ...rocket.slice(2), ...separate_export];
        const returned = imported(entities, { inserterFilters: { 101: [itemRef("nutrients")], 201: [itemRef("nutrients")] } });
        expect(returned.suggested_target?.target.item).toEqual(itemRef("rocket-fuel"));
        // One edited arm breaks the return, so nutrients also leave the build and the paste asks for a product.
        for (const [arm_id, rate] of [[101, 21.428571], [201, 10.714286]] as const) {
            expectNutrientsCut(entities, { inserterFilters: { [arm_id]: [itemRef("nutrients")] } }, rate);
        }
    });

    it("follows the return through an underground pair", () => {
        const underground = [
            ...straight.filter(e => e.entity_number !== 5 && e.entity_number !== 6),
            tile(5, "turbo-underground-belt", 5, 0, { direction: 4, type: "input" }),
            tile(6, "turbo-underground-belt", 6, 0, { direction: 4, type: "output" }),
        ];
        const build = imported([...maker, ...underground, ...rocket, ...separate_export]);
        expect(build.suggested_target?.target.item).toEqual({ name: "rocket-fuel", quality: "normal" });
    });

    it.each(["upstream", "disconnected", "filtered"])("keeps a separate export eligible with a %s pickup", route => {
        const belts = route === "disconnected" ? straight.filter(e => e.entity_number !== 6)
            : route === "upstream" ? [3, 4, 5, 6, 7, 8].map(x => belt(x, x, 0, 12)) : straight;
        const taker = route === "filtered" ? arm(201, 7, -1, 8, "bioflux") : rocket[1];
        const answers: NonNullable<ImportInputs["answers"]> = route === "disconnected" ? { "lane-item:7:1": itemRef("nutrients"), "lane-item:7:2": itemRef("jelly") }
            : route === "upstream" ? { "lane-item:3:1": itemRef("jelly"), "lane-item:3:2": itemRef("bioflux") } : {};
        const entities = [...maker, ...belts, rocket[0], taker, ...rocket.slice(2), ...separate_export];
        const build = imported(entities, { answers });
        expect(inserterRow(build, 201)).toMatchObject({ source: { type: "belt", near_lane: route === "upstream" ? 2 : 1 }, sink: { type: "machine", id: rowId(build, 200) } });
        if (route === "disconnected") expect(laneItem(build, 7, 1)).toEqual(itemRef("nutrients"));
        expect(laneItem(build, 30, 2)).toEqual(itemRef("nutrients"));
        // The cut removes the rocket fuel section and caps nutrients at the two export arms' rate.
        expectNutrientsCut(entities, { answers }, 21.428571);
    });

    it("excludes nutrients returned from only the far lane of a side-straight pickup", () => {
        const producer = [
            tile(100, "biochamber", 4, -3, { recipe: "nutrients-from-bioflux" }),
            arm(101, 4, -1, 0, "nutrients"),
            chest(102, 1, -3, "bioflux"), arm(103, 2, -3, 12),
        ];
        const export_lane = [arm(104, 4, -5, 8, "nutrients"), belt(30, 3, -6), belt(31, 4, -6)];
        const taker = arm(201, 7, -1, 8, "nutrients");
        const build = imported([...producer, ...straight, rocket[0], taker, ...rocket.slice(2), ...export_lane], { answers: { "lane-item:3:1": { name: "jelly", quality: "normal" } } });
        expect(inserterRow(build, 101)).toMatchObject({
            source: { type: "machine", id: rowId(build, 100) }, sink: { type: "belt", id: beltId(build, 3) },
        });
        expect(inserterRow(build, 201)).toMatchObject({
            source: { type: "belt", id: beltId(build, 3), near_lane: 1, pickup_layout: "side-straight" },
            sink: { type: "machine", id: rowId(build, 200) },
        });
        expect(laneItem(build, 3, 1)).toEqual({ name: "jelly", quality: "normal" });
        expect(laneItem(build, 3, 2)).toEqual({ name: "nutrients", quality: "normal" });
        expect(laneItem(build, 30, 1)).toEqual({ name: "nutrients", quality: "normal" });
        expect(build.suggested_target?.target.item).toEqual({ name: "rocket-fuel", quality: "normal" });
    });

    it("has no suggestion when the only product returns to its maker", () => {
        const return_belt = [
            ...[1, 2, 3, 4, 5].map(y => belt(50 + y, 8, y, 8)),
            ...[9, 8, 7, 6, 5, 4, 3].map(x => belt(60 + x, x, 6, 12)),
        ];
        const build = imported([...maker, ...straight.slice(0, -1), belt(8, 8, 0, 8), ...return_belt, arm(105, 4, 5, 8)],
            { answers: { "lane-item:3:1": { name: "bioflux", quality: "normal" } } });
        const taker = inserterRow(build, 105);
        expect(taker).toMatchObject({ source: { type: "belt", near_lane: 2 }, sink: { type: "machine", id: rowId(build, 100) } });
        const line = build.layout.lines.find(l => l.belt === taker?.source.id)!;
        expect(laneItem(build, line.first, 2)).toEqual({ name: "nutrients", quality: "normal" });
        expect(build.suggested_target).toBeNull();
    });

    const cut_entities = [...maker, ...straight, ...rocket, ...separate_export, ...third_part];
    const cut_research = { ...NO_RESEARCH.research, bonuses: { ...NO_RESEARCH.research.bonuses, belt_stack_size_bonus: 3 } };
    const cutLane = (build: ImportBuild, line: number, lane: number) => build.selection?.lanes.find(l => l.line === line && l.lane === lane);
    const exportQuestions = (build: ImportBuild) => build.questions.filter(q => q.kind === "lane-export").map(q => q.key);

    it("uses the cut's eligible product for the output walk, lane flags and export questions", () => {
        const build = imported(cut_entities, { selection: [100, 200], research: cut_research });
        expect(build.selection?.units).toEqual([100, 200]);
        expect(build.machines.map(m => m.recipe.name)).toEqual(["nutrients-from-bioflux", "rocket-fuel-from-jelly"]);
        expect(cutLane(build, 20, 1)).toMatchObject({ role: "drops", item: { name: "rocket-fuel", quality: "normal" }, target: true });
        expect(build.output_lines_item).toEqual({ name: "rocket-fuel", quality: "normal" });
        expect(cutLane(build, 30, 2)).toMatchObject({ role: "drops", item: { name: "nutrients", quality: "normal" }, target: false });
        expect(exportQuestions(build)).toEqual(["lane-export:30:2"]);
        expect(build.suggested_target?.target.item).toEqual({ name: "rocket-fuel", quality: "normal" });
    });

    it("honors a fluid picked in the cut and applies its input ceiling", () => {
        const { blueprint, research } = fluidSetpointMock();
        const foundry = blueprint.entities.map(entity => ({
            ...entity, entity_number: 399 + entity.entity_number,
            position: { x: entity.position.x + 40, y: entity.position.y },
            ...(entity.entity_number === 2 && { override_stack_size: 1 }),
        }));
        const entities = [...cut_entities, ...foundry];
        const inputs = { selection: [100, 200, 400], research };
        expect(imported(entities, inputs).suggested_target?.target.item).toEqual({ name: "rocket-fuel", quality: "normal" });

        const build = imported(entities, { ...inputs, setpoint: { item: { name: "molten-iron", quality: "normal" } } });
        expect(build.selection?.units).toEqual([100, 200, 400]);
        expect(build.suggested_target).toMatchObject({
            product_kind: "fluid",
            target: { item: { name: "molten-iron", quality: "normal" }, items_per_second: 37.5, copies: 1 },
            build_limit: { machines_per_second: 93.75 },
        });
        expect(build.output_lines_item).toBeNull();
    });

    it("suggests nutrients again when a cut removes the taker", () => {
        const build = imported(cut_entities, { selection: [100] });
        expect(build.selection?.units).toEqual([100]);
        expect(build.machines.map(m => m.recipe.name)).toEqual(["nutrients-from-bioflux"]);
        expect(cutLane(build, 3, 1)).toMatchObject({ role: "drops", item: { name: "nutrients", quality: "normal" }, target: true });
        expect(build.suggested_target?.target.item).toEqual({ name: "nutrients", quality: "normal" });
    });

    it("walks and asks about a cut using the explicit item while suggesting the eligible product", () => {
        const build = imported(cut_entities, { selection: [100, 200], research: cut_research, setpoint: { item: { name: "nutrients", quality: "normal" } } });
        expect(build.selection?.units).toEqual([100, 200]);
        expect(cutLane(build, 30, 2)).toMatchObject({ role: "drops", item: { name: "nutrients", quality: "normal" }, target: true });
        expect(build.output_lines_item).toEqual({ name: "nutrients", quality: "normal" });
        expect(cutLane(build, 20, 1)).toMatchObject({ role: "drops", item: { name: "rocket-fuel", quality: "normal" }, target: false });
        expect(exportQuestions(build)).toEqual(["lane-export:20:1"]);
        expect(build.suggested_target?.target.item).toEqual({ name: "rocket-fuel", quality: "normal" });
    });
});

describe("an inserter that drops onto a belt that side-loads onto a belt running east (the game's reads in four facings)", () => {
    /** A stack inserter west of the side belt's first tile, taking iron plates from a wooden chest and dropping onto the belt's lane 1 */
    const arm: Raw[] = [
        { entity_number: 6, name: "stack-inserter", position: { x: 3.5, y: -1.5 }, direction: 12, use_filters: true, filters: [{ index: 1, name: "iron-plate", quality: "normal", comparator: "=" }] },
        { entity_number: 7, name: "wooden-chest", position: { x: 2.5, y: -1.5 } },
    ];
    /** The side belt: two tiles running south onto the receiver's left at x 4.5 */
    const side: Raw[] = [
        { entity_number: 4, name: "turbo-transport-belt", position: { x: 4.5, y: -0.5 }, direction: 8 },
        { entity_number: 5, name: "turbo-transport-belt", position: { x: 4.5, y: -1.5 }, direction: 8 },
    ];
    const outcomeOf = (receiver: Raw[]) => importBlueprint(pack({ blueprint: { item: "blueprint", version: VERSION_2, entities: [...receiver, ...side, ...arm] } }), NO_RESEARCH, DATA);
    const notes = (receiver: Raw[]) => {
        const build = buildOf(outcomeOf(receiver), "side load");
        // the paste states no target item and has no machine to suggest one: the walk reads no output line, and the marked drop is a fallback whose note names it in place of the side-loaded note
        const rules = (build.output_lines?.fallbacks ?? []).map((f) => f.rule);
        return { side: notesOf(build, "drop:side-loaded"), fallback: notesOf(build, "drop:output-line-fallback"), rules, unread: notesOf(build, "unread:side-load-tiles") };
    };

    it("onto an underground exit with its entrance: notes the side-loaded drop as a fallback and no unread side-load tiles", () => {
        const exit: Raw[] = [
            { entity_number: 1, name: "turbo-underground-belt", position: { x: 1.5, y: 0.5 }, direction: 4, type: "input" },
            { entity_number: 2, name: "turbo-underground-belt", position: { x: 4.5, y: 0.5 }, direction: 4, type: "output" },
        ];
        expect(notes(exit)).toEqual({ side: [], fallback: [6], rules: ["drop-no-rule"], unread: [] });
    });

    it("onto a straight belt with a belt behind it: notes the side-loaded drop as a fallback and no unread side-load tiles", () => {
        const straight: Raw[] = [
            { entity_number: 1, name: "turbo-transport-belt", position: { x: 3.5, y: 0.5 }, direction: 4 },
            { entity_number: 2, name: "turbo-transport-belt", position: { x: 4.5, y: 0.5 }, direction: 4 },
        ];
        expect(notes(straight)).toEqual({ side: [], fallback: [6], rules: ["drop-no-rule"], unread: [] });
    });
});

describe("circuit-controlled inserters in an encoded paste", () => {
    const run = (blueprint: string, inputs = NO_RESEARCH) => buildOf(importBlueprint(blueprint, inputs, DATA), "circuit-controlled inserters");
    const stocked = (items: string[]) => ({ infinity_settings: { remove_unfiltered_items: false, filters: items.map((name, index) => ({ index: index + 1, name, count: 50, mode: "at-least" })) } });
    const circuitFilters = (items: string[], mode = "whitelist") => ({
        use_filters: true, filter_mode: mode, control_behavior: { circuit_set_filters: true },
        filters: items.map((name, index) => ({ index: index + 1, name })),
    });
    const predicate = { first_signal: { type: "item", name: "iron-plate" }, comparator: ">", constant: 0 };

    it("reads an inserter as without its circuit condition, and gives the condition no note of its own", () => {
        const build = (behavior: Raw, wired = true) => run(blueprintOf([
            at(10, "infinity-chest", 0.5, -0.5, stocked(["iron-plate"])),
            at(20, "fast-inserter", 0.5, 0.5, { direction: 0, control_behavior: behavior }),
            at(30, "assembling-machine-2", 0.5, 2.5, { recipe: "iron-gear-wheel", control_behavior: { circuit_enabled: true, circuit_condition: predicate } }),
            at(40, "constant-combinator", 10.5, 0.5),
        ], wired ? [[20, 1, 40, 1]] : []));
        const active = build({ circuit_enabled: true, circuit_condition: predicate });
        expect(inserterRow(active, 20)).toBeDefined();
        expect(inserterRow(active, 20)).toEqual(inserterRow(build({}, false), 20));
        expect(active.notes.filter(n => n.entity_number === 20)).toEqual(build({}).notes.filter(n => n.entity_number === 20));
    });

    const chestTransfer = (filters: Raw) => blueprintOf([
        at(10, "infinity-chest", 0.5, -0.5, stocked(["iron-plate", "copper-plate"])),
        at(20, "fast-inserter", 0.5, 0.5, { direction: 0, ...filters }),
        at(30, "steel-chest", 0.5, 1.5),
    ]);
    const edited = (filters: string[]): ImportInputs => ({ ...NO_RESEARCH, inserterFilters: { 20: filters.map(name => itemRef(name)) } });
    const received = (build: ImportBuild) => {
        const chest = chestRow(build, 30);
        return chest?.type === "buffer-chest" ? chest.item_filter : undefined;
    };

    it("rebuilds the receiving chest from the same circuit filter items that it writes", () => {
        const blueprint = chestTransfer(circuitFilters(["iron-plate", "stone"]));
        const saved = run(blueprint);
        expect({ filter: inserterRow(saved, 20)?.filters, chest: received(saved) }).toEqual({ filter: [itemRef("iron-plate"), itemRef("stone")], chest: itemRef("iron-plate") });
        const changed = run(blueprint, edited(["copper-plate"]));
        expect({ filter: inserterRow(changed, 20)?.filters, chest: received(changed) }).toEqual({ filter: [itemRef("copper-plate")], chest: itemRef("copper-plate") });
    });

    it("clears the missing filter item note once an edit supplies an item", () => {
        const blueprint = blueprintOf([
            at(10, "infinity-chest", 0.5, -0.5, stocked(["iron-plate"])),
            at(20, "fast-inserter", 0.5, 0.5, { direction: 0, ...circuitFilters([]), filters: [{ index: 1 }] }),
            at(30, "assembling-machine-2", 0.5, 2.5, { recipe: "iron-gear-wheel" }),
        ]);
        const missing = { code: "filter-no-item:filters", entity_number: 20, please_check: true };
        expect(run(blueprint).notes).toContainEqual(missing);
        expect(run(blueprint, edited([])).notes).toContainEqual(missing);
        const corrected = run(blueprint, edited(["iron-plate"]));
        expect(inserterRow(corrected, 20)?.filters).toEqual([{ name: "iron-plate", quality: "normal" }]);
        expect(corrected.notes).not.toContainEqual(missing);
        expect(corrected.notes).toContainEqual({ code: "circuit:filters", entity_number: 20, please_check: true });
    });

    it("distinguishes an absent override and a cleared blacklist", () => {
        const blueprint = blueprintOf([
            at(10, "infinity-chest", 0.5, -0.5, stocked(["iron-plate"])),
            at(20, "fast-inserter", 0.5, 0.5, { direction: 0, ...circuitFilters(["stone"], "blacklist") }),
            at(30, "assembling-machine-2", 0.5, 2.5, { recipe: "iron-gear-wheel" }),
        ]);
        expect(inserterRow(run(blueprint), 20)).toMatchObject({ filters: [{ name: "stone", quality: "normal" }], filter_mode: "blacklist" });
        expect(inserterRow(run(blueprint, edited(["copper-plate"])), 20)).toMatchObject({ filters: [{ name: "copper-plate", quality: "normal" }], filter_mode: "blacklist" });
        const cleared = inserterRow(run(blueprint, edited([])), 20);
        expect(cleared).toBeDefined();
        expect(cleared?.filters).toBeUndefined();
        expect(cleared?.filter_mode).toBeUndefined();
    });

    it("applies lane supply only while the selected circuit pickup lets that item through", () => {
        const blueprint = blueprintOf([
            at(1, "turbo-transport-belt", 0.5, 0.5, { direction: 8 }),
            at(2, "turbo-transport-belt", 0.5, 1.5, { direction: 8 }),
            at(10, "electric-furnace", -2.5, 0.5, { recipe: "iron-plate" }),
            at(11, "stack-inserter", -0.5, 0.5, { direction: 12 }),
            at(20, "stack-inserter", 1.5, 1.5, { direction: 12, ...circuitFilters(["copper-plate"]) }),
            at(21, "assembling-machine-2", 3.5, 1.5, { recipe: "iron-gear-wheel" }),
        ]);
        const whole = run(blueprint);
        expect(whole.parts.map(p => p.key)).toEqual([10, 21]);
        expect(whole.units.find(u => u.key === 10)?.inserters).toEqual([11]);
        expect(whole.belts.flatMap(belt => belt.lanes).map(lane => lane.ingredient)).toContainEqual({ name: "iron-plate", quality: "normal" });
        const lane = whole.layout.drop_lanes.find(l => l.inserter === 11)?.line;
        expect(lane).toBe(1);
        const key = "lane-supply:1:1";
        const answers: PasteAnswers = { "lane-item:1:1": itemRef("iron-plate"), [key]: "12" };
        const cut = (filters?: string[]) => run(blueprint, {
            ...NO_RESEARCH, selection: [21], answers, ...(filters && { inserterFilters: { 20: filters.map(name => itemRef(name)) } }),
        });
        const supplyKey = (b: ImportBuild) => {
            expect(b.selection?.units).toEqual([21]);
            const role = b.selection?.lanes.find(l => l.line === 1 && l.lane === 1);
            expect(role).toMatchObject({ role: "takes", item: { name: "iron-plate", quality: "normal" } });
            return role?.supply_key;
        };
        const rates = (b: ImportBuild) => b.belts.flatMap(belt => belt.lanes.flatMap(l => "supply_rate" in l ? [l.supply_rate] : []));
        // The known feed is iron plate, although the saved whitelist allows only copper plate.
        const blocked = cut();
        expect(supplyKey(blocked)).toBeUndefined();
        expect(rates(blocked)).toEqual([]);
        const allowed = cut(["iron-plate"]);
        expect(supplyKey(allowed)).toBe(key);
        expect(rates(allowed)).toEqual([12]);
        expect(inserterRow(allowed, 20)?.filters).toEqual([{ name: "iron-plate", quality: "normal" }]);
        const blocked_again = cut(["copper-plate"]);
        expect(supplyKey(blocked_again)).toBeUndefined();
        expect(rates(blocked_again)).toEqual([]);
    });
});

// ---------------------------------------------------------------- a paste with labs

describe("a paste with labs", () => {
    /** A blueprint of hand-written entities, numbered from 1 in their order */
    const numbered = (...entities: Raw[]) => blueprintOf(entities.map((e, i) => ({ entity_number: i + 1, ...e })));
    // an inserter's direction is the side it picks up from: 0 north, 8 south
    const part = (name: string, x: number, y: number, more: Raw = {}): Raw => ({ name, position: { x, y }, ...more });
    /** An infinity chest, an inserter that takes from it, and a lab of the name that the inserter drops into */
    const chestIntoLab = (lab: string): Raw[] => [part("infinity-chest", 0.5, 0.5), part("inserter", 0.5, 1.5, { direction: 0 }), part(lab, 0.5, lab === "biolab" ? 4.5 : 3.5)];
    /** A wooden chest, an inserter that takes from it, and an assembling machine it drops into, the machine with the recipe given (or none) */
    const chestIntoMachine = (x: number, recipe?: string): Raw[] => [
        part("wooden-chest", x, 0.5), part("inserter", x, 1.5, { direction: 0 }), part("assembling-machine-2", x, 3.5, recipe === undefined ? {} : { recipe }),
    ];
    const lab = (x: number, y: number) => part("lab", x, y);
    const refused = { kind: "problem", problem: "labs" };

    it.each([
        ["only labs as machines, an inserter at a lab", numbered(...chestIntoLab("lab"))],
        ["only labs as machines, with a beacon, no inserter at a lab", numbered(
            lab(10.5, 10.5), part("beacon", 13.5, 10.5),
            part("infinity-chest", 0.5, 0.5), part("inserter", 0.5, 1.5, { direction: 0 }), part("infinity-chest", 0.5, 2.5),
        )],
        ["a biolab, an inserter at it", numbered(...chestIntoLab("biolab"))],
        ["labs and a machine with a recipe, an inserter at a lab", numbered(...chestIntoLab("lab"), ...chestIntoMachine(10.5, "iron-gear-wheel"))],
        ["a lab no inserter reaches, beside a mining drill and no other machine", numbered(
            lab(20.5, 20.5),
            part("electric-mining-drill", 0.5, 0.5, { direction: 0 }), part("wooden-chest", 0.5, -1.5),
            part("inserter", 0.5, -2.5, { direction: 8, use_filters: true, filters: [{ index: 1, name: "iron-ore" }] }), part("infinity-chest", 0.5, -3.5),
        )],
    ])("refuses %s", (_case, text) => {
        expect(importBlueprint(text, NO_RESEARCH, DATA)).toStrictEqual(refused);
    });

    it("refuses an inserter whose pickup tile holds a lab and a car, beside a machine with a recipe", () => {
        const entities: Raw[] = [
            lab(0.5, -0.5),
            part("car", 0.5, 0, { orientation: 0 }),
            part("inserter", 0.5, 1.5, { direction: 0 }),
            part("infinity-chest", 0.5, 2.5),
            ...chestIntoMachine(10.5, "iron-gear-wheel"),
        ];
        const text = numbered(...entities);
        // the pickup has two candidates, so its source is null: the lab is found among the candidates only
        const decoded = decodeBlueprint(text);
        if (decoded.kind !== "blueprint") throw new Error("not a blueprint");
        const world = worldOf(decoded.entities, worldDataOf(DATA));
        const end = geometryOf(world, byKind(decoded.entities), geometryDataOf(DATA)).ends.find((e) => e.inserter === 3)!;
        expect({ source: end.source, candidates: end.source_candidates }).toStrictEqual({ source: null, candidates: [1, 2] });
        expect(importBlueprint(text, NO_RESEARCH, DATA)).toStrictEqual(refused);
    });

    describe("the selection: the whole paste is checked before the cut", () => {
        /** Part A: a chest into machine A (iron gear wheels), and with the lab an inserter from machine A into a lab. Part B: a chest into machine B (copper cable). */
        const parts = (with_lab: boolean): Raw[] => [
            ...chestIntoMachine(0.5, "iron-gear-wheel"),
            ...chestIntoMachine(20.5, "copper-cable"),
            ...(with_lab ? [part("inserter", 0.5, 5.5, { direction: 0 }), lab(0.5, 7.5)] : []),
        ];
        const machine_b = 6;
        const part_a = [1, 2, 3];

        it("cuts part B alone from the paste without the lab (the cut is real)", () => {
            const cut = buildOf(importBlueprint(numbered(...parts(false)), { ...NO_RESEARCH, selection: [machine_b] }, DATA), "cut");
            expect(cut.selection!.units).toHaveLength(1);
            expect(cut.entities.filter((e) => part_a.includes(e.entity_number))).toEqual([]);
        });

        it("refuses the paste with the lab, though the cut of part B reaches no lab", () => {
            expect(importBlueprint(numbered(...parts(true)), { ...NO_RESEARCH, selection: [machine_b] }, DATA)).toStrictEqual(refused);
        });
    });

    it.each([
        ["beside a machine with a recipe", "iron-gear-wheel"],
        ["beside an assembling machine with no recipe", undefined],
    ])("leaves a lab no inserter reaches unread, %s", (_case, recipe) => {
        const build = buildOf(importBlueprint(numbered(...chestIntoMachine(10.5, recipe), lab(20.5, 20.5)), NO_RESEARCH, DATA), "lab not reached");
        expect(build.ignored).toContainEqual({ name: "lab", count: 1 });
    });
});

describe("a paste with a parked car beside the jelly biochambers", () => {
    const biochamber = { name: "biochamber", quality: "legendary", recipe: "jellynut-processing" };
    const arm = { name: "bulk-inserter", quality: "legendary", use_filters: true, filters: [{ index: 1, name: "jelly" }], spoil_priority: "spoiled-first" };
    const other_section = [72, 73, 74];
    const entities = [
        { entity_number: 56, name: "car", position: { x: -191.50390625, y: 5.15625 }, orientation: 0 },
        { ...biochamber, entity_number: 68, position: { x: -190.5, y: 2.5 } },
        { ...arm, entity_number: 69, position: { x: -190.5, y: 4.5 }, mirror: true },
        { ...arm, entity_number: 70, position: { x: -190.5, y: 5.5 }, direction: 8 },
        { ...biochamber, entity_number: 71, position: { x: -190.5, y: 7.5 } },
        { entity_number: 72, name: "wooden-chest", position: { x: 10.5, y: 0.5 } },
        { entity_number: 73, name: "inserter", position: { x: 10.5, y: 1.5 } },
        { entity_number: 74, name: "assembling-machine-2", position: { x: 10.5, y: 3.5 }, recipe: "iron-gear-wheel" },
    ];

    it.each([
        { part: "whole paste", selection: undefined },
        { part: "selected jelly section", selection: [68, 71] },
    ])("keeps inserter 70 from biochamber 71 to car 56 in the $part", ({ part, selection }) => {
        const build = importRaw(entities, part, { selection });
        expect(rowOf(build, 68)?.list).toBe("machines");
        expect(rowOf(build, 71)?.list).toBe("machines");
        if (selection) {
            expect(build.selection?.units.length).toBeGreaterThan(0);
            expect(build.entities.filter((e) => other_section.includes(e.entity_number))).toEqual([]);
        } else {
            expect(rowOf(build, 74)?.list).toBe("machines");
        }
        expect(rowOf(build, 70)?.list).toBe("inserters");
        const car = rowOf(build, 56);
        expect(car?.list).toBe("chests");
        expect(inserterRow(build, 70)?.source).toMatchObject({ type: "machine", id: rowId(build, 71) });
        expect(inserterRow(build, 70)?.sink).toMatchObject({ type: "chest", id: car?.id });
        expect(notesOf(build, "inserter-left-out:pickup")).not.toContain(70);
    });
});

// ---------------------------------------------------------------- what the import leaves out: one reason each, also while a question is open

describe("what the import leaves out", () => {
    const blueprint = (...entities: Raw[]) => blueprintOf(entities);
    const imported = (text: string, inputs: ImportInputs = NO_RESEARCH) => buildOf(importBlueprint(text, inputs, DATA), "left out");
    const codesOf = (build: ImportBuild, entity: number, prefix: string) =>
        build.notes.filter((n) => n.entity_number === entity && (n.code as string).startsWith(prefix)).map((n) => n.code as string);
    const readOf = (build: ImportBuild, name: string) => build.read.find((r) => r.name === name)?.count ?? 0;
    const plates = (item: string) => ({ infinity_settings: { remove_unfiltered_items: false, filters: [{ index: 1, name: item, count: 50, mode: "at-least" }] } });
    const southBelt = (n: number, y: number): Raw => ({ entity_number: n, name: "transport-belt", position: { x: 0.5, y }, direction: 8 });
    /** A steel chest, an inserter from it, and below them a machine of the recipe */
    const chestIntoRecipe = (recipe: string): Raw[] => [
        { entity_number: 1, name: "steel-chest", position: { x: 0.5, y: -0.5 } },
        // an inserter's direction is the side it picks up from: 0 north
        { entity_number: 2, name: "fast-inserter", position: { x: 0.5, y: 0.5 }, direction: 0 },
        { entity_number: 3, name: "assembling-machine-2", position: { x: 0.5, y: 2.5 }, recipe },
    ];

    describe("a touched chest with no chest row", () => {
        it.each<[string, NoteCode, Raw[]]>([
            ["a steel chest whose flows give it no item (its machine takes two)", "chest:item-unknown", chestIntoRecipe("electronic-circuit")],
            ["a steel chest whose flows give it two items", "chest:item-unknown", [
                ...chestIntoRecipe("iron-gear-wheel"),
                at(4, "fast-inserter", 0.5, -1.5, { direction: 8 }),
                at(5, "assembling-machine-2", 0.5, -3.5, { recipe: "copper-cable" }),
            ]],
            ["a linked chest", "chest:linked", [
                at(1, "linked-chest", 0.5, -0.5),
                at(2, "fast-inserter", 0.5, 0.5, { direction: 0 }),
                at(3, "assembling-machine-2", 0.5, 2.5, { recipe: "iron-gear-wheel" }),
            ]],
        ])("notes %s, and still counts it as read", (_, code, entities) => {
            const build = imported(blueprint(...entities));
            expect(rowOf(build, 1)).toBeUndefined();
            expect(readOf(build, "chest")).toBe(1);
            expect(build.notes).toContainEqual(expect.objectContaining({ code, entity_number: 1 }));
        });
    });

    const whitelist = { use_filters: true, filter_mode: "whitelist", filters: [{ index: 1, name: "iron-plate", quality: "normal", comparator: "=" }] };

    it("gives an inserter between two buffer chests that have no slot one left-out note, for its pickup", () => {
        const build = imported(blueprint(
            { entity_number: 1, name: "buffer-chest", position: { x: 0.5, y: -0.5 }, bar: 0 },
            { entity_number: 2, name: "fast-inserter", position: { x: 0.5, y: 0.5 }, direction: 0, ...whitelist },
            { entity_number: 3, name: "buffer-chest", position: { x: 0.5, y: 1.5 }, bar: 0 }));
        // the mock: each chest has one item from the flows, so a row, and no slot
        expect(build.notes.filter((n) => n.code === "chest:no-slots").map((n) => n.entity_number)).toEqual([1, 3]);
        expect(codesOf(build, 2, "inserter-left-out:")).toEqual(["inserter-left-out:pickup"]);
    });

    it("gives an inserter from a buffer chest that has no slot, dropping onto nothing, its pickup note", () => {
        const build = imported(blueprint(
            { entity_number: 1, name: "buffer-chest", position: { x: 0.5, y: -0.5 }, bar: 0 },
            { entity_number: 2, name: "fast-inserter", position: { x: 0.5, y: 0.5 }, direction: 0, ...whitelist }));
        // the mock: the chest has a row and no slot, and the inserter's drop reaches nothing
        expect(build.notes).toContainEqual(expect.objectContaining({ code: "chest:no-slots", entity_number: 1 }));
        expect(codesOf(build, 2, "inserter-left-out:")).toEqual(["inserter-left-out:pickup"]);
        expect(build.ground_inserters).toBeUndefined();
    });

    describe("inserters that drop onto or pick up from the ground", () => {
        const machines: Raw[] = [
            { entity_number: 1, name: "assembling-machine-2", position: { x: 0.5, y: 0.5 }, recipe: "copper-cable" },
            { entity_number: 2, name: "assembling-machine-2", position: { x: 4.5, y: 2.5 }, recipe: "electronic-circuit" },
        ];
        const direct: Raw = { entity_number: 3, name: "fast-inserter", position: { x: 2.5, y: 1.5 }, direction: 12 };
        // The route goes around the corner via the tile at (3.5, -0.5).
        const drop: Raw = { entity_number: 8, name: "stack-inserter", quality: "legendary", position: { x: 2.5, y: -0.5 }, direction: 12 };
        const pickup: Raw = { entity_number: 9, name: "stack-inserter", quality: "legendary", position: { x: 3.5, y: 0.5 }, direction: 0 };
        const drop_geometry = { position: { x: 2.5, y: -0.5 }, pickup: { x: 1.5, y: -0.5 }, drop: { x: 3.69921875, y: -0.5 } };
        const pickup_geometry = { position: { x: 3.5, y: 0.5 }, pickup: { x: 3.5, y: -0.5 }, drop: { x: 3.5, y: 1.69921875 } };
        const drop_row = { ...drop_geometry, entity_number: 8, name: "stack-inserter", quality: "legendary", end: "drop", chained: true, connected: { list: "machines", id: 1 } };
        const pickup_row = { ...pickup_geometry, entity_number: 9, name: "stack-inserter", quality: "legendary", end: "pickup", chained: true, connected: { list: "machines", id: 2 } };
        const groundCodes = (build: ImportBuild) => build.notes.filter(note => note.code.startsWith("inserter-left-out:ground-"));

        it("leaves out a ground chain and keeps the direct inserter", () => {
            const build = imported(blueprint(...machines, direct, pickup, drop));
            expect(build.inserters).toHaveLength(1);
            expect(build.entities.find(entity => entity.entity_number === 3)?.row).toEqual({ list: "inserters", id: 1 });
            expect(build.ground_inserters).toEqual([drop_row, pickup_row]);
            expect(groundCodes(build)).toEqual([
                expect.objectContaining({ code: "inserter-left-out:ground-drop", entity_number: 8, please_check: false }),
                expect.objectContaining({ code: "inserter-left-out:ground-pickup", entity_number: 9, please_check: false }),
            ]);
            const left = new Set(build.notes.filter(note => /^(inserter-left-out:|geometry:)/.test(note.code)).map(note => note.entity_number));
            expect(readOf(build, "inserter")).toBe(build.inserters.length + build.layout.held_back.inserters.length + left.size);
        });

        it.each([[drop, drop_row, "drop"], [pickup, pickup_row, "pickup"]] as const)(
            "reports a standalone ground inserter (%j)", (inserter, row, end) => {
                const build = imported(blueprint(...machines, inserter));
                expect(codesOf(build, row.entity_number, "inserter-left-out:")).toEqual([`inserter-left-out:ground-${end}`]);
                expect(build.ground_inserters).toEqual([{ ...row, chained: false }]);
            },
        );

        it("reports an isolated inserter with both ends on empty ground", () => {
            const build = imported(blueprint(drop));
            expect(codesOf(build, 8, "inserter-left-out:")).toEqual(["inserter-left-out:ground-both"]);
            expect(build.ground_inserters).toEqual([
                { ...drop_geometry, entity_number: 8, name: "stack-inserter", quality: "legendary", end: "both", chained: false },
            ]);
        });

        it("reports a ground drop while the inserter's belt line has an open lane question", () => {
            const build = imported(blueprint(
                southBelt(1, 0.5), southBelt(2, 1.5), southBelt(3, 2.5),
                { entity_number: 4, name: "stack-inserter", position: { x: 1.5, y: 0.5 }, direction: 12 },
                { entity_number: 5, name: "stack-inserter", position: { x: -0.5, y: 1.5 }, direction: 4 },
                { entity_number: 6, name: "assembling-machine-3", position: { x: -2.5, y: 1.5 }, recipe: "logistic-science-pack" },
            ));
            expect(build.questions.some(question => question.kind === "lane-item")).toBe(true);
            expect(codesOf(build, 4, "inserter-left-out:")).toEqual(["inserter-left-out:ground-drop"]);
            expect(build.ground_inserters).toEqual([
                expect.objectContaining({ entity_number: 4, end: "drop", chained: false }),
            ]);
        });

        it("reports the ground chain when the machines have no remaining inserters", () => {
            const build = imported(blueprint(...machines, drop, pickup));
            expect(build.inserters).toEqual([]);
            expect(build.ground_inserters).toEqual([drop_row, pickup_row]);
        });

        it("reports a ground-only chain without any machine", () => {
            const build = imported(blueprint(drop, pickup));
            expect(build.machines).toEqual([]);
            expect(build.inserters).toEqual([]);
            expect(build.ground_inserters).toEqual([
                { ...drop_geometry, entity_number: 8, name: "stack-inserter", quality: "legendary", end: "both", chained: true },
                { ...pickup_geometry, entity_number: 9, name: "stack-inserter", quality: "legendary", end: "both", chained: true },
            ]);
        });

        const between = (name: string): Raw => ({ entity_number: 10, name, position: { x: 3.5, y: -0.5 } });

        it.each(["steel-chest", "buffer-chest"])("imports both inserters with a %s on the shared tile", name => {
            const build = imported(blueprint(...machines, direct, drop, pickup, between(name)));
            expect(build.inserters).toHaveLength(3);
            expect(build.ground_inserters).toBeUndefined();
            expect(groundCodes(build)).toEqual([]);
        });

        it.each(["linked-chest", "small-electric-pole", "unknown-name"])("keeps the generic drop note with a %s on the tile", name => {
            const build = imported(blueprint(...machines, drop, between(name)));
            expect(codesOf(build, 8, "inserter-left-out:")).toEqual(["inserter-left-out:drop"]);
            expect(build.ground_inserters).toBeUndefined();
        });

        it("keeps the generic pickup note for a chest with no known item", () => {
            const build = imported(blueprint(...chestIntoRecipe("electronic-circuit")));
            expect(codesOf(build, 2, "inserter-left-out:")).toEqual(["inserter-left-out:pickup"]);
            expect(build.ground_inserters).toBeUndefined();
        });
    });

    describe("while a lane question is open", () => {
        /** L (1) takes from a chest and drops onto nothing; H (7) takes from the asked line into a machine and is held back */
        const heldAndLeft = (): Raw[] => [
            { entity_number: 1, name: "fast-inserter", position: { x: 10.5, y: 0.5 }, direction: 0 },
            { entity_number: 2, name: "infinity-chest", position: { x: 10.5, y: -0.5 }, ...plates("iron-plate") },
            southBelt(3, 0.5), southBelt(4, 1.5), southBelt(5, 2.5), southBelt(6, 3.5),
            { entity_number: 7, name: "stack-inserter", position: { x: 1.5, y: 0.5 }, direction: 12 },
            { entity_number: 8, name: "assembling-machine-3", position: { x: 3.5, y: 0.5 }, recipe: "logistic-science-pack" },
        ];

        it("compares the held-back inserters by entity number: H keeps no note, L gets its note", () => {
            const build = imported(blueprint(...heldAndLeft()));
            // the mock: the question is open, and H's id after the kept ones is L's entity number
            expect(build.questions.length).toBeGreaterThan(0);
            expect(build.layout.held_back.inserters.map((i) => i.id)).toEqual([1]);
            expect(codesOf(build, 7, "inserter-left-out:")).toEqual([]);
            expect(codesOf(build, 1, "inserter-left-out:")).toEqual(["inserter-left-out:ground-drop"]);
        });

        /** heldAndLeft, with a belt line no lane flow reaches, an inserter of direction 1, a touched steel chest of no item, and an untouched chest */
        const fault2 = (): Raw[] => [
            ...heldAndLeft(),
            { entity_number: 9, name: "transport-belt", position: { x: 20.5, y: 0.5 }, direction: 4 },
            { entity_number: 10, name: "transport-belt", position: { x: 21.5, y: 0.5 }, direction: 4 },
            { entity_number: 11, name: "fast-inserter", position: { x: 30.5, y: 0.5 }, direction: 1 },
            { entity_number: 12, name: "steel-chest", position: { x: 40.5, y: -0.5 } },
            { entity_number: 13, name: "fast-inserter", position: { x: 40.5, y: 0.5 }, direction: 0 },
            { entity_number: 14, name: "assembling-machine-2", position: { x: 40.5, y: 2.5 }, recipe: "electronic-circuit" },
            { entity_number: 15, name: "wooden-chest", position: { x: 50.5, y: 0.5 } },
        ];

        it("notes each part it leaves out now, so read = imported + held back + left out with one note", () => {
            const build = imported(blueprint(...fault2()));
            expect(build.questions.length).toBeGreaterThan(0);
            expect(build.notes).toContainEqual(expect.objectContaining({ code: "inserter-left-out:ground-drop", entity_number: 1 }));
            expect(build.notes).toContainEqual(expect.objectContaining({ code: "inserter-left-out:pickup", entity_number: 13 }));
            expect(build.notes).toContainEqual(expect.objectContaining({ code: "belt-left-out:no-value", entity_number: 9 }));
            expect(build.notes).toContainEqual(expect.objectContaining({ code: "chest:item-unknown", entity_number: 12 }));
            const leftOut = (prefixes: string[]) => new Set(build.notes.filter((n) => prefixes.some((p) => (n.code as string).startsWith(p))).map((n) => n.entity_number)).size;
            const held = build.layout.held_back;
            expect(readOf(build, "inserter")).toBe(build.inserters.length + held.inserters.length + leftOut(["inserter-left-out:", "geometry:"]));
            expect(readOf(build, "belt")).toBe(build.belts.length + held.belts.length + leftOut(["belt-left-out:"]));
            expect(readOf(build, "chest")).toBe(build.chests.length + leftOut(["chest:no-slots", "chest:throttle", "chest:item-unknown", "chest:linked", "chest:line-end"]));
        });

        it("counts only the read chests: the untouched chest is not read (control)", () => {
            const build = imported(blueprint(...fault2()));
            expect(readOf(build, "chest")).toBe(2);
            expect(build.notes).toContainEqual(expect.objectContaining({ code: "chest:untouched", entity_number: 15 }));
        });
    });

    describe("a chest that a written line's loader ends in", () => {
        // the output lines are written for turbo belts with stacks of 4 (output-walk.test.ts, fixture a)
        const IRON_STACKS_OF_4: ImportInputs = { ...NO_RESEARCH, research: { ...NO_RESEARCH.research, bonuses: { ...NO_RESEARCH.research.bonuses, belt_stack_size_bonus: 3 } }, setpoint: { item: { name: "iron-plate", quality: "normal" } } };
        /** A drop onto a curve that joins a straight turbo belt, whose turbo loader (4) ends in the unfiltered infinity chest 5 */
        const written = (): Raw[] => [
            { entity_number: 1, name: "turbo-transport-belt", position: { x: 0.5, y: 0.5 }, direction: 4 },
            { entity_number: 2, name: "turbo-transport-belt", position: { x: 1.5, y: 0.5 }, direction: 4 },
            { entity_number: 3, name: "turbo-transport-belt", position: { x: 2.5, y: 0.5 }, direction: 4 },
            { entity_number: 4, name: "turbo-loader", position: { x: 4, y: 0.5 }, direction: 4, type: "input" },
            { entity_number: 5, name: "infinity-chest", position: { x: 5.5, y: 0.5 }, infinity_settings: { remove_unfiltered_items: true } },
            { entity_number: 6, name: "turbo-transport-belt", position: { x: 0.5, y: 1.5 }, direction: 4 },
            { entity_number: 7, name: "turbo-transport-belt", position: { x: 1.5, y: 1.5 }, direction: 0 },
            { entity_number: 8, name: "stack-inserter", position: { x: 0.5, y: 2.5 }, direction: 8 },
            { entity_number: 9, name: "infinity-chest", position: { x: 0.5, y: 3.5 }, ...plates("iron-plate") },
        ];

        it("notes the chest, which has no row and counts as read", () => {
            const build = imported(blueprint(...written()), IRON_STACKS_OF_4);
            // the witnesses: the line is written, the loop of its loaders took the chest out of the untouched ones, and it has no row
            expect(build.output_lines).not.toBeNull();
            expect(codesOf(build, 5, "chest:untouched")).toEqual([]);
            expect(build.entities.find((e) => e.entity_number === 5)!.row).toBeUndefined();
            expect(readOf(build, "chest")).toBe(2);
            expect(build.notes).toContainEqual(expect.objectContaining({ code: "chest:line-end", entity_number: 5 }));
        });

        it("keeps the row of such a chest that an inserter also takes from, with no chest note (control)", () => {
            const build = imported(blueprint(...written(),
                { entity_number: 10, name: "fast-inserter", position: { x: 5.5, y: 1.5 }, direction: 0 },
                { entity_number: 11, name: "steel-chest", position: { x: 5.5, y: 2.5 } }), IRON_STACKS_OF_4);
            expect(build.entities.find((e) => e.entity_number === 5)!.row).toBeDefined();
            expect(codesOf(build, 5, "chest:")).toEqual([]);
        });
    });
});

describe("requester feeds", () => {
    const filter = (name: string, count = 1, extra: Raw = {}) => ({ index: 1, name, count, ...extra });
    const request = (entity: Raw, ...sections: Raw[]): Raw => ({ ...entity, request_filters: { sections } });
    const arm = (n: number, x: number, y: number, direction: number, name?: string, extra: Raw = {}) =>
        at(n, "bulk-inserter", x, y, { direction, ...(name && { use_filters: true, filters: [{ index: 1, name, ...extra }] }) });
    const stock = (n: number, x: number, y: number, name: string) =>
        at(n, "infinity-chest", x, y, { infinity_settings: { filters: [filter(name, 50)] } });
    const gear = [stock(20, 19.5, 0.5, "iron-plate"), arm(21, 19.5, 1.5, 0), at(22, "assembling-machine-2", 19.5, 3.5, { recipe: "iron-gear-wheel" })];
    const source = at(1, "requester-chest", 0.5, 0.5);
    const foundry = [
        arm(2, 0.5, 1.5, 0, "calcite"),
        at(3, "foundry", 0.5, 3.5, { recipe: "iron-ore-melting" }),
        stock(4, -2.5, 3.5, "iron-ore"), arm(5, -1.5, 3.5, 12),
    ];
    const bio = [
        at(6, "biochamber", 3.5, 0.5, { recipe: "yumako-processing" }),
        arm(7, 1.5, 0.5, 12, "nutrients"),
        stock(8, 3.5, -2.5, "yumako"), arm(9, 3.5, -1.5, 0),
    ];
    const sections = [
        { index: 1, filters: [filter("calcite")] },
        { index: 2, multiplier: 2, filters: [filter("nutrients", 2), filter("calcite"), filter("stone", 0)] },
        { index: 3, active: false, filters: [filter("iron-plate", 15, { quality: "rare" })] },
    ];
    const run = (entities: Raw[], inputs: Partial<ImportInputs> = {}, wires: number[][] = []) =>
        importRaw(entities, "requester feeds", inputs, wires);
    const expectArm = (build: ImportBuild, n: number, machine: number) =>
        expect(inserterRow(build, n)).toMatchObject({ source: { type: "chest", id: rowId(build, 1) }, sink: { type: "machine", id: rowId(build, machine) } });
    const supported = [request(source, ...sections), ...foundry, ...bio];

    it("keeps one multi-item chest and its actual arms in the whole paste and cut", () => {
        const near = request(at(30, "requester-chest", 28.5, 0.5), ...sections);
        const belt = at(31, "transport-belt", 29.5, 0.5, { direction: 4 });
        const buffer = request(at(32, "buffer-chest", 33.5, 0.5), ...sections);
        const mismatched = arm(33, -0.5, 0.5, 4, "stone");
        const sink = at(34, "transport-belt", -1.5, 0.5);
        const entities = [...supported, ...gear, near, belt, buffer, mismatched, sink];
        const whole = run(entities);
        const cut = run(entities, { selection: [3, 6] });
        expect(whole.layout.lines.find(line => line.first === 31)).toBeDefined();
        for (const build of [whole, cut]) {
            expect(rowOf(build, 1)?.list).toBe("chests");
            expect(chestRow(build, 1)).toMatchObject({
                type: "infinity-chest", remove_unfiltered_items: false,
                item_filter: [{ item_name: { name: "calcite", quality: "normal" }, request_count: 50 }, { item_name: { name: "nutrients", quality: "normal" }, request_count: 100 }],
            });
            expectArm(build, 2, 3);
            expectArm(build, 7, 6);
            expect(inserterRow(build, 33)).toBeUndefined();
        }
        expect(cut.selection?.units).toEqual([3]);
        expect(rowOf(cut, 22)).toBeUndefined();
        expect(rowOf(whole, 30)).toBeUndefined();
        expect(rowOf(whole, 32)).toBeUndefined();
        expect(whole.layout.lines.find(line => line.first === 31)?.belt).toBeNull();
    });

    it.each([[2, 3, "calcite", "molten-iron"], [7, 6, "nutrients", "yumako-mash"]] as const)(
        "covers the ingredient or fuel on inserter %i into machine %i",
        async (arm_number, machine, item, product) => {
            // A fluid-only recipe refuses any other setpoint, so the nutrients case leaves the foundry out.
            const entities = item === "calcite" ? supported : [request(source, ...sections), ...bio];
            const present = run(entities);
            const removed = run(entities.filter(e => e.entity_number !== arm_number));
            const target = { item: itemRef(product), copies: 1, items_per_second: 1 };
            const configOf = (build: ImportBuild) => parseConfig(JSON.stringify(pasteConfigOf(build, target)));
            for (const validate of [validateInserterCoverage, createInserterCoverageValidator()]) {
                const missing = (build: ImportBuild) => ({
                    kind: "missing_input_inserter", machine_id: rowId(build, machine), item_name: itemRef(item),
                });
                expect(validate(await configOf(removed))).toContainEqual(expect.objectContaining(missing(removed)));
                expect(validate(await configOf(present))).not.toContainEqual(expect.objectContaining(missing(present)));
            }
            expectArm(present, arm_number, machine);
            expect(chestRow(present, 1)?.type).toBe("infinity-chest");
        },
    );

    it("leaves out an exact-rare whitelist arm on a normal requester", () => {
        const build = run([request(source, sections[0]), arm(2, 0.5, 1.5, 0, "calcite", { quality: "rare", comparator: "=" }), ...foundry.slice(1)]);
        expect(inserterRow(build, 2)).toBeUndefined();
    });

    it.each([
        { reason: "quality", make: () => [request(source, { index: 1, filters: [filter("calcite", 1, { quality: "rare" })] })], wires: [] },
        { reason: "inexact", make: () => [request(source, { index: 1, filters: [filter("calcite", 1, { comparator: ">=" })] })], wires: [] },
        { reason: "circuit", make: () => [{ ...request(source, sections[0]), control_behavior: { set_requests: true } }, at(10, "constant-combinator", -4.5, -4.5)], wires: [[1, 1, 10, 1]] },
        { reason: "incoming", make: () => [request(source, sections[0]), stock(10, 0.5, -1.5, "calcite"), arm(11, 0.5, -0.5, 0)], wires: [] },
    ])("names a requester with $reason and keeps the other section usable", ({ make, wires, reason }) => {
        const entities = [...make(), ...foundry, ...gear];
        const build = run(entities, {}, wires);
        expect(build).toHaveProperty("requester_blockers", [expect.objectContaining({ entity_number: 1, reason })]);
        expect(chestRow(build, 1)).toBeUndefined();
        const affected = run(entities, { selection: [3], answers: {} }, wires);
        expect(affected).toHaveProperty("requester_blockers", [expect.objectContaining({ entity_number: 1, reason })]);
        const cut = run(entities, { selection: [22] }, wires);
        expect(cut.selection?.units).toEqual([22]);
        expect(cut).not.toHaveProperty("requester_blockers");
    });

    it("does not block an unrelated section when a blocked requester feeds another section's belt", () => {
        const blocked_requester = { ...request(source, sections[0]), control_behavior: { set_requests: true } };
        const entities = [
            blocked_requester,
            at(10, "constant-combinator", -4.5, -4.5),
            arm(2, 0.5, 1.5, 0),
            at(30, "turbo-transport-belt", 0.5, 2.5, { direction: 4 }),
            at(31, "turbo-transport-belt", 1.5, 2.5, { direction: 4 }),
            at(32, "turbo-transport-belt", 2.5, 2.5, { direction: 4 }),
            arm(33, 2.5, 3.5, 0),
            at(3, "assembling-machine-2", 2.5, 5.5, { recipe: "pipe" }),
            ...gear,
        ];
        const wires = [[1, 1, 10, 1]];
        expect(run(entities, {}, wires)).toHaveProperty("requester_blockers", [expect.objectContaining({ entity_number: 1, reason: "circuit" })]);
        const affected = run(entities, { selection: [3] }, wires);
        expect(affected.selection?.units).toEqual([3]);
        expect(affected).toHaveProperty("requester_blockers", [expect.objectContaining({ entity_number: 1, reason: "circuit" })]);
        const unrelated = run(entities, { selection: [22] }, wires);
        expect(unrelated.selection?.units).toEqual([22]);
        expect(unrelated).not.toHaveProperty("requester_blockers");
    });

    it.each([
        { name: "no requests", requester: source },
        { name: "only an inactive section", requester: request(source, { index: 1, active: false, filters: [filter("iron-plate", 5)] }) },
    ])("keeps a requester used as an ordinary chest with $name", ({ requester }) => {
        const build = run([
            stock(10, 0.5, -1.5, "iron-plate"),
            arm(11, 0.5, -0.5, 0),
            requester,
            arm(2, 0.5, 1.5, 0),
            at(3, "assembling-machine-2", 0.5, 3.5, { recipe: "iron-gear-wheel" }),
        ]);
        expect(rowOf(build, 1)?.list).toBe("chests");
        expect(chestRow(build, 1)).toMatchObject({ type: "buffer-chest", item_filter: { name: "iron-plate", quality: "normal" } });
        expect(inserterRow(build, 11)).toMatchObject({
            source: { type: "chest", id: rowId(build, 10) },
            sink: { type: "chest", id: rowId(build, 1) },
        });
        expectArm(build, 2, 3);
        expect(build).not.toHaveProperty("requester_blockers");
    });

    it("does not guess a pickup-only requester's items from its taker", () => {
        expect(inserterRow(run([source, ...foundry]), 2)).toBeUndefined();
    });
});

describe("outside-fed lane questions", () => {
    const line = [
        ...[0.5, 1.5, 2.5].map((y, i) => at(i + 1, "turbo-transport-belt", 0.5, y, { direction: 8 })),
        at(10, "stack-inserter", 1.5, 1.5, { direction: 12 }),
        at(11, "steel-chest", 2.5, 1.5),
        at(20, "assembling-machine-3", 10.5, 0.5, { recipe: "iron-gear-wheel" }),
    ];
    const importLine = (extra: Raw[] = [], inputs: Partial<ImportInputs> = {}) => importRaw([...line, ...extra], "exposed input", inputs);
    const key = (lane: number) => `lane-item:1:${lane}`;
    const choices = (build: ImportBuild) => build.questions.filter(q => q.kind === "lane-item");
    const outside = (lane: number) => ({
        kind: "lane-item", key: key(lane), subject: { entity_number: 1, label: "Belt 1", lane },
        candidates: [], reason: "outside-feed",
    });
    const physicalItems = (build: ImportBuild) => {
        const layout = build.layout.lines.find(l => l.first === 1)!;
        const belt = build.belts.find(b => b.id === layout.belt);
        return belt?.lanes.map((lane, index) => [layout.lane_lines?.[index], lane.ingredient]);
    };

    it("asks both candidate-free lanes why they need a choice", () => {
        expect(choices(importLine())).toMatchObject([outside(1), outside(2)]);
    });

    it.each([[1, 2, "raw-fish", "copper-plate"], [2, 1, "raw-fish", "copper-plate"], [1, 2, "raw-fish", "raw-fish"]] as const)(
        "keeps lane %i's answer independent of lane %i (%s and %s)", (first, second, a, b) => {
            const answers = { [key(first)]: itemRef(a) };
            expect(choices(importLine([], { answers })).map(q => q.key)).toEqual([key(second)]);
            expect(choices(importLine([], { answers }))).toMatchObject([outside(second)]);
            const settled = importLine([], { answers: { ...answers, [key(second)]: itemRef(b) } });
            expect(choices(settled)).toEqual([]);
            expect(physicalItems(settled)).toEqual([[1, itemRef(first === 1 ? a : b)], [2, itemRef(first === 2 ? a : b)]]);
        });

    it.each(["", " ", "absent-from-the-item-catalog"])("keeps a lane open for invalid answer %j", (item) => {
        const answers = { [key(1)]: item, "lane-item:99:1": itemRef("iron-plate") };
        expect(choices(importLine([], { answers })).map(q => q.key)).toEqual([key(1), key(2)]);
    });

    it("asks the open lane beside a known drop and keeps both physical items", () => {
        const feed = [
            at(30, "stack-inserter", -0.5, 0.5, { direction: 12 }),
            at(31, "infinity-chest", -1.5, 0.5, {
                infinity_settings: { filters: [{ index: 1, name: "iron-plate", count: 50, mode: "at-least" }] },
            }),
        ];
        expect(choices(importLine(feed))).toMatchObject([outside(2)]);
        const settled = importLine(feed, { answers: { [key(2)]: itemRef("raw-fish") } });
        expect(choices(settled)).toEqual([]);
        expect(physicalItems(settled)).toEqual([[1, itemRef("iron-plate")], [2, itemRef("raw-fish")]]);
    });

    it("leaves the empty lane of an open output belt without a question when the line has no pickup", () => {
        const output = [
            ...line.filter(entity => entity.entity_number !== 10 && entity.entity_number !== 11),
            at(30, "stack-inserter", -0.5, 0.5, { direction: 12 }),
            at(31, "infinity-chest", -1.5, 0.5, {
                infinity_settings: { filters: [{ index: 1, name: "iron-plate", count: 50, mode: "at-least" }] },
            }),
        ];
        const text = pack({ blueprint: { item: "blueprint", version: VERSION_2, entities: output } });
        const build = buildOf(importBlueprint(text, NO_RESEARCH, DATA), "open output");
        expect(choices(build)).toEqual([]);
        expect(physicalItems(build)).toContainEqual([1, itemRef("iron-plate")]);
    });

    it.each(["steel-chest", "infinity-chest"])("excludes a side-loading output after the last pickup from a %s", (chest) => {
        // Loader runs west onto belt 3, south of the last pickup at belt 2.
        const extra = [at(30, "turbo-loader", 2, 2.5, { direction: 12, type: "output" }), at(31, chest, 3.5, 2.5)];
        const entities = [...line, ...extra];
        const blueprint = decodeBlueprint(pack({ blueprint: { item: "blueprint", version: VERSION_2, entities } }));
        if (blueprint.kind !== "blueprint") throw new Error("expected a blueprint");
        const world = worldOf(blueprint.entities, worldDataOf(DATA));
        expect(world.piece(1)?.inputs).toEqual([]);
        expect(world.lineAfter(world.piece(30)!)).toEqual([]);
        expect(choices(importLine(extra)).filter(q => Reflect.get(q, "reason") === "outside-feed")).toMatchObject([outside(2)]);
        expect(choices(importLine())).toMatchObject([outside(1), outside(2)]);
    });

    it("keeps ordinary lane questions when a section removes the entity behind the mouth", () => {
        const extra = [at(30, "assembling-machine-3", 0.5, -1.5, { recipe: "copper-cable" })];
        const whole = importLine(extra);
        expect(choices(whole).map(q => [q.key, q.candidates, Reflect.get(q, "reason")])).toEqual([
            [key(1), [], undefined], [key(2), [], undefined],
        ]);
        const cut = importLine(extra, { selection: [20] });
        expect(cut.selection?.units).toEqual([20]);
        expect(cut.machines.map(m => m.recipe.name)).toEqual(["iron-gear-wheel"]);
        expect(choices(cut)).toEqual(choices(whole));
        expect(choices(importLine(extra, { selection: [20], answers: { [key(1)]: itemRef("raw-fish") } }))).toEqual([]);
    });

    it.each([[1, 2], [2, 1]])("imports lane %i empty when it is answered with nothing, and still asks lane %i", (empty, other) => {
        const answers = { [key(empty)]: null };
        expect(choices(importLine([], { answers }))).toMatchObject([outside(other)]);
        const settled = importLine([], { answers: { ...answers, [key(other)]: itemRef("raw-fish") } });
        expect(choices(settled)).toEqual([]);
        expect(physicalItems(settled)).toEqual([1, 2].map(lane => [lane, lane === empty ? null : itemRef("raw-fish")]));
    });

    describe("in a section", () => {
        // the chest of the belt's taker supplies a gear machine, so the belt is where the section of that machine is cut
        const sections = [at(12, "stack-inserter", 3.5, 1.5, { direction: 12 }), at(13, "assembling-machine-3", 5.5, 1.5, { recipe: "iron-gear-wheel" }),
            at(30, "assembling-machine-3", 20.5, 0.5, { recipe: "copper-cable" })];
        const section = (answers: ImportInputs["answers"]) => {
            const cut = importLine(sections, { selection: [13], answers });
            expect(cut.selection?.units).toEqual([13]);
            return cut;
        };

        it("keeps the answer of nothing, and still asks the other lane", () => {
            const cut = section({ [key(1)]: null, [key(2)]: itemRef("iron-plate") });
            expect(choices(cut)).toEqual([]);
            expect(physicalItems(cut)).toEqual([[1, null], [2, itemRef("iron-plate")]]);
            expect(choices(section({ [key(1)]: null }))).toMatchObject([outside(2)]);
        });

        it("says that the cut lane is empty when both lanes are answered with nothing", () => {
            const cut = section({ [key(1)]: null, [key(2)]: null });
            expect(choices(cut)).toEqual([]);
            expect(cut.selection?.lanes).toMatchObject([{ line: 1, lane: 1, role: "takes", item: null, empty: true }]);
        });
    });

    it("leaves a belt out as one with no item when both lanes are answered with nothing", () => {
        const build = importLine([], { answers: { [key(1)]: null, [key(2)]: null } });
        expect(choices(build)).toEqual([]);
        expect(physicalItems(build)).toBeUndefined();
        expect(build.notes).toContainEqual(expect.objectContaining({ code: "belt-left-out:no-item", entity_number: 1 }));
    });

    it("still asks the other lane of a belt with no candidates that nothing can enter from outside", () => {
        const extra = [at(30, "assembling-machine-3", 0.5, -1.5, { recipe: "copper-cable" })];
        const asked = (answers: ImportInputs["answers"]) => choices(importLine(extra, { answers })).map(q => q.key);
        expect(asked({ [key(1)]: null })).toEqual([key(2)]);
        expect(asked({ [key(2)]: null })).toEqual([key(1)]);
        expect(asked({ [key(1)]: null, [key(2)]: null })).toEqual([]);
    });

    it("keeps an upstream mouth with a downstream input loader", () => {
        const extra = [at(30, "turbo-loader", 0.5, 4, { direction: 8, type: "input" }), at(31, "steel-chest", 0.5, 5.5)];
        expect(choices(importLine(extra))).toMatchObject([outside(1), outside(2)]);
    });
});

describe("qualified items in a pasted blueprint", () => {
    const stock = (name: string, quality: string) => ({ infinity_settings: {
        filters: [{ index: 1, name, quality, count: 100, mode: "at-least" }],
    } });
    const filter = (quality: string, comparator = "=", index = 1) => ({ index, name: "iron-plate", quality, comparator });
    const branch = (id: number, x: number, quality: string) => [
        at(id, "infinity-chest", x + 0.5, -1.5, stock("iron-plate", quality)),
        at(id + 1, "stack-inserter", x + 0.5, -0.5, { quality: "legendary", direction: 0 }),
        ...beltStrip(id + 2, x + 0.5, 0.5, 3),
        at(id + 5, "stack-inserter", x + 1.5, 1.5, {
            quality: "legendary", direction: 0, use_filters: true, filters: [filter(quality)],
        }),
        at(id + 6, "assembling-machine-3", x + 1.5, 3.5, { recipe: "iron-gear-wheel", recipe_quality: quality }),
        at(id + 7, "stack-inserter", x + 1.5, 5.5, { direction: 0 }),
        at(id + 8, "steel-chest", x + 1.5, 6.5),
    ];
    const run = (entities: Raw[], inputs: Partial<ImportInputs> = {}, wires: number[][] = []) =>
        importRaw(entities, "qualified paste", inputs, wires);

    it("keeps separate physical feeds and terminal gear qualities available for a product cut", () => {
        const entities = [...branch(1, 0, "normal"), ...branch(21, 12, "uncommon")];
        const whole = run(entities);
        expect(whole.belts.map(belt => belt.lanes.map(lane => lane.ingredient).filter(Boolean))).toEqual([
            [{ name: "iron-plate", quality: "normal" }], [{ name: "iron-plate", quality: "uncommon" }],
        ]);
        expect(whole.chests).toEqual(expect.arrayContaining([
            expect.objectContaining({ item_filter: [expect.objectContaining({ item_name: { name: "iron-plate", quality: "normal" } })] }),
            expect.objectContaining({ item_filter: [expect.objectContaining({ item_name: { name: "iron-plate", quality: "uncommon" } })] }),
        ]));
        expect(whole.inserters).toContainEqual(expect.objectContaining({ filters: [{ name: "iron-plate", quality: "uncommon" }] }));
        expect(whole.products?.map(product => product.item).sort(compareItems)).toEqual([itemRef("iron-gear-wheel"), itemRef("iron-gear-wheel", "uncommon")]);
        const cut = run(entities, { product: { name: "iron-gear-wheel", quality: "uncommon" } });
        expect(cut.selection?.product).toEqual({ name: "iron-gear-wheel", quality: "uncommon" });
        expect(cut.suggested_target?.target.item).toEqual({ name: "iron-gear-wheel", quality: "uncommon" });
        expect(cut.machines).toEqual([expect.objectContaining({ recipe: { name: "iron-gear-wheel", quality: "uncommon" } })]);
        expect(Object.keys(cut.machines[0]).filter(key => key.endsWith("recipe_quality"))).toEqual([]);
    });

    it("infers a furnace recipe at its unique input quality", () => {
        const build = run([
            at(1, "infinity-chest", 0.5, 0.5, stock("iron-ore", "uncommon")),
            at(2, "bulk-inserter", 0.5, 1.5, { direction: 0 }),
            at(3, "electric-furnace", 0.5, 3.5),
        ]);
        expect(build.machines).toEqual([expect.objectContaining({ recipe: { name: "iron-plate", quality: "uncommon" } })]);
        expect(Object.keys(build.machines[0]).filter(key => key.endsWith("recipe_quality"))).toEqual([]);
    });

    it("leaves a furnace with alternative input recipes unresolved", () => {
        const build = run([
            at(1, "infinity-chest", 0.5, 0.5, { infinity_settings: { filters: [
                { index: 1, name: "iron-ore", quality: "uncommon", count: 50, mode: "at-least" },
                { index: 2, name: "copper-ore", quality: "uncommon", count: 50, mode: "at-least" },
            ] } }),
            at(2, "bulk-inserter", 0.5, 1.5, { direction: 0 }),
            at(3, "electric-furnace", 0.5, 3.5),
        ]);
        expect(build.machines.every(machine => !machine.recipe)).toBe(true);
        expect(build.paste_causes).toEqual([]);
    });

    it("leaves two independently offered qualities into one furnace unresolved", () => {
        const build = run([
            at(1, "infinity-chest", 0.5, 0.5, stock("iron-ore", "normal")),
            at(2, "bulk-inserter", 0.5, 1.5, { direction: 0 }),
            at(3, "electric-furnace", 0.5, 3.5),
            at(4, "infinity-chest", -2.5, 3.5, stock("iron-ore", "uncommon")),
            at(5, "bulk-inserter", -1.5, 3.5, { direction: 12 }),
        ]);
        expect(build.machines.every(machine => !machine.recipe)).toBe(true);
    });

    it("keeps an exact qualified slot on a parked car", () => {
        const build = run([
            at(1, "car", -191.50390625, 5.15625, { orientation: 0, inventory: { filters: [filter("uncommon")] } }),
            at(2, "bulk-inserter", -190.5, 5.5, { direction: 8, use_filters: true, filters: [filter("uncommon")] }),
            at(3, "assembling-machine-3", -190.5, 7.5, { recipe: "iron-gear-wheel", recipe_quality: "uncommon" }),
        ]);
        expect(build.chests).toContainEqual(expect.objectContaining({ type: "car", slot_filters: [{ slot: 1, item: { name: "iron-plate", quality: "uncommon" } }] }));
        expect(build.inserters).toContainEqual(expect.objectContaining({ filters: [{ name: "iron-plate", quality: "uncommon" }] }));
    });

    it.each([
        ["whitelist", "uncommon", "≥", "filter-comparator"],
        ["blacklist", "uncommon", "≥", "filter-comparator"],
        ["whitelist", "uncommon", "??", "filter-comparator"],
        ["blacklist", "uncommon", "??", "filter-comparator"],
        ["whitelist", "modded-quality", "=", "filter-quality"],
        ["blacklist", "modded-quality", "=", "filter-quality"],
        ["whitelist", "quality-unknown", "=", "filter-quality"],
        ["blacklist", "quality-unknown", "=", "filter-quality"],
    ])("preserves active %s evidence at its original slot ($quality %s %s)", (mode, quality, comparator, code) => {
        const entities = branch(1, 0, "normal").map(entity => entity.entity_number === 6
            ? { ...entity, filter_mode: mode, filters: [filter(quality, comparator, 4)] } : entity);
        const cause = { code, entity_number: 6, index: 4, item: "iron-plate", quality, comparator, mode };
        expect(run(entities).paste_causes).toContainEqual(expect.objectContaining(cause));
        expect(run(entities, { setpoint: { item: { name: "iron-gear-wheel", quality: "uncommon" }, copies: 2 } }).paste_causes).toContainEqual(expect.objectContaining(cause));
        expect(run(entities.map(entity => entity.entity_number === 6 ? { ...entity, use_filters: false } : entity)).paste_causes).toEqual([]);
        const wired = entities.map(entity => entity.entity_number === 6
            ? { ...entity, control_behavior: { circuit_set_filters: true } } : entity);
        expect(run(wired, { inserterFilters: { 6: [] } }).paste_causes).toEqual([]);
    });

    it("keeps the belt-to-belt refusal independent of qualified item evidence", () => {
        const build = run([
            ...branch(1, 0, "uncommon"),
            at(31, "stack-inserter", 2.5, -0.5, { quality: "legendary", direction: 8 }),
            at(32, "turbo-transport-belt", 2.5, -1.5, { direction: 4 }),
        ]);
        const arm = build.entities.find(entity => entity.entity_number === 31)?.row?.id;
        expect(arm).toBeDefined();
        expect(beltPickupSinkRefusal(ConfigSchema.parse(pasteConfigOf(build, {
            item: { name: "iron-gear-wheel", quality: "uncommon" }, copies: 1, items_per_second: 1,
        })))).toMatchObject({
            inserters: [expect.objectContaining({ inserter_id: arm, sink: { type: "belt", id: expect.any(Number) } })],
        });
        expect(build.paste_causes).toEqual([]);
    });

    it("asks about alternative qualities without treating the filter as two feeds", () => {
        const entities = branch(1, 0, "normal").filter(entity => entity.entity_number !== 1 && entity.entity_number !== 2)
            .map(entity => entity.entity_number === 6 ? { ...entity, filters: [filter("normal"), filter("uncommon", "=", 2)] } : entity);
        const build = run(entities);
        expect(build.paste_causes).toEqual([]);
        expect(build.questions).toContainEqual(expect.objectContaining({
            kind: "lane-item", candidates: [itemRef("iron-plate"), itemRef("iron-plate", "uncommon")],
        }));
    });

    it("keeps proven same-lane feeds even after a lane answer and a section cut", () => {
        // Droppers 2 and 12 both feed the north side of eastbound belt 3, before exact taker 6.
        const main = branch(1, 0, "normal");
        main.splice(3, 0,
            at(11, "infinity-chest", 1.5, -1.5, stock("iron-plate", "uncommon")),
            at(12, "stack-inserter", 1.5, -0.5, { quality: "legendary", direction: 0 }));
        const entities = [...main, ...branch(21, 12, "uncommon")];
        const first = run(entities);
        const lane = first.layout.drop_lanes.find(drop => drop.inserter === 2)?.line;
        expect(lane).toBeDefined();
        expect(first.layout.drop_lanes.find(drop => drop.inserter === 12)?.line).toBe(lane);
        const cause = expect.objectContaining({ code: "mixed-quality-lane", entity_number: 3, lane, items: [itemRef("iron-plate"), itemRef("iron-plate", "uncommon")] });
        expect(first.paste_causes).toContainEqual(cause);
        const answers = { [`lane-item:3:${lane}`]: itemRef("iron-plate") };
        expect(run(entities, { answers }).paste_causes).toContainEqual(cause);
        const selected = run(entities, { selection: [7], answers });
        expect(selected.selection?.units).toContain(7);
        expect(selected.paste_causes).toContainEqual(cause);
    });
});

describe("belt pickup positions along the path", () => {
    const belt = (n: number, x: number, y: number, direction: number) => at(n, "turbo-transport-belt", x, y, { direction });
    const arm = (n: number, x: number, y: number, direction: number) => at(n, "stack-inserter", x, y, { direction });
    const chest = (n: number, x: number, y: number) => at(n, "infinity-chest", x, y);
    const underground = (n: number, x: number, type: string) => at(n, "turbo-underground-belt", x, 0.5, { direction: 4, type });
    const readPath = (entities: Raw[], copies = 1) => importRaw(entities, "pickup path", {
        setpoint: { copies },
        answers: { "lane-item:1:1": itemRef("iron-plate"), "lane-item:1:2": itemRef("iron-plate"), "lane-sharing:1": "shared" },
    });
    const folded = foldedUTurn(9, 1, 0.5, "infinity-chest");
    const feeder = [chest(17, -1.5, 0.5), arm(18, -0.5, 0.5, 12)];
    const positions = (build: ImportBuild) => build.inserters.flatMap(({ source }) => source.type === "belt"
        ? [source.path_position] : []);
    const ties = (build: ImportBuild) => build.notes.filter(({ code }) => code === "geometry:folded-lane-tie");

    it("places four takers in a U-turn in path order and measures both right curves", () => {
        const build = readPath([...folded, ...feeder]);
        expect(build.questions).toEqual([]);
        expect(positions(build)).toEqual([
            { 1: 1.5, 2: 1.5 }, { 1: 2.5, 2: 2.5 },
            { 1: 3.5 + 2 * 295 / 256, 2: 3.5 + 2 * 106 / 256 },
            { 1: 4.5 + 2 * 295 / 256, 2: 4.5 + 2 * 106 / 256 },
        ]);
        expect(ties(build)).toEqual([]);
        expect(positions(readPath([...folded, ...feeder], 2))).toEqual([undefined, undefined, undefined, undefined]);
    });

    it("counts the two exposed underground halves and the tunnel between their midpoints", () => {
        const build = readPath([
            underground(1, 0.5, "input"), underground(2, 3.5, "output"), belt(3, 4.5, 0.5, 4),
            arm(4, 0.5, 1.5, 0), chest(5, 0.5, 2.5), arm(6, 3.5, 1.5, 0), chest(7, 3.5, 2.5),
        ]);
        expect(build.questions).toEqual([]);
        expect(positions(build)).toEqual([{ 1: 0.25, 2: 0.25 }, { 1: 3.75, 2: 3.75 }]);
    });

    it("flags every tied pickup on a folded loop and leaves their path positions out", () => {
        const loop = folded.map(entity => entity.entity_number === 8 ? { ...entity, direction: 0 } : entity);
        const build = readPath(loop);
        expect(build.questions).toEqual([]);
        expect(positions(build)).toEqual([undefined, undefined, undefined, undefined]);
        expect(ties(build)).toEqual([9, 11, 13, 15].map(entity_number =>
            ({ code: "geometry:folded-lane-tie", entity_number, please_check: true })));
        expect(ties(readPath(loop, 2))).toEqual([]);
    });

    it("does not flag two pickups from opposite sides of the same piece on an unwalked line", () => {
        const build = readPath([
            belt(1, 0.5, 0.5, 4), belt(2, 1.5, 0.5, 4), belt(3, 2.5, 0.5, 4), belt(4, 2.5, -0.5, 8),
            arm(5, 1.5, 1.5, 0), chest(6, 1.5, 2.5), arm(7, 1.5, -0.5, 8), chest(8, 1.5, -1.5),
        ]);
        expect(build.questions).toEqual([]);
        expect(positions(build)).toEqual([undefined, undefined]);
        expect(ties(build)).toEqual([]);
    });
});

describe("lane sharing proof on belt paths", () => {
    const belt = (n: number, x: number, y: number, direction = 4) => at(n, "turbo-transport-belt", x, y, { direction });
    const gears = (n: number, x: number, y: number) => [
        at(n, "stack-inserter", x, y + 1),
        at(n + 1, "assembling-machine-3", x, y + 3, { recipe: "iron-gear-wheel" }),
    ];
    const copyRow = (xs = [2.5, 8.5, 14.5]) => [
        ...beltStrip(1, 0.5, 0.5, 17),
        ...xs.flatMap((x, i) => gears(30 + 10 * i, x, 0.5)),
    ];
    const shared = { value: "shared", basis: "blueprint" };
    const per_copy = { value: "per_copy", basis: "blueprint" };
    const default_lane = { value: "shared", basis: "default" };
    const path_options = { allow_tail_side_load: true, reject_splitter_output: true };
    const sharingNotes = (build: ImportBuild) => build.notes.filter(n => n.code === "unread:sharing");
    const sharingQuestions = (build: ImportBuild) => build.questions.filter(q => q.kind === "lane-sharing")
        .map(q => q.subject.entity_number);
    const paste = (entities: Raw[], copies = 1, answers: PasteAnswers = {}) =>
        importRaw(entities, "lane sharing", { setpoint: { copies }, answers });
    const geometryFor = (entities: Raw[]) => {
        const decoded = decodeBlueprint(blueprintOf(entities));
        if (decoded.kind !== "blueprint") throw new Error("expected a blueprint");
        const world = worldOf(decoded.entities, worldDataOf(DATA));
        const geometry = geometryOf(world, byKind(decoded.entities), geometryDataOf(DATA));
        const lineOf = (first: number) => geometry.lines.find(line => line.pieces.includes(first))!;
        return { world, geometry, lineOf };
    };
    const sharing = (build: ImportBuild, piece: number) => {
        expect(rowOf(build, piece)?.list).toBe("belts");
        return beltOf(build, piece)!.lanes.map(l => l.sharing);
    };

    it("proves both lanes shared for three evenly spaced takers on one belt", () => {
        const entities = copyRow();
        const { geometry, lineOf } = geometryFor(entities);
        expect(geometry.copy_offset.value).toEqual({ x: 6, y: 0 });
        const build = paste(entities);
        expect(sharing(build, 1)).toEqual(["shared", "shared"]);
        expect(sharingNotes(build)).toEqual([]);
        expect(lineOf(1).sharing).toEqual([shared, shared]);
    });

    const detached = [2.5, 8.5, 14.5].flatMap((x, i) => [
        ...beltStrip(60 + 10 * i, x - 1, 10.5, 3), ...gears(65 + 10 * i, x, 10.5),
    ]);

    it("proves both lanes per copy on three detached belts when a shared belt establishes the offset", () => {
        const entities = [...copyRow(), ...detached];
        const { geometry, lineOf } = geometryFor(entities);
        expect(geometry.copy_offset.value).toEqual({ x: 6, y: 0 });
        const build = paste(entities);
        for (const first of [60, 70, 80]) {
            expect(sharing(build, first)).toEqual(["per_copy", "per_copy"]);
            expect(lineOf(first).sharing).toEqual([per_copy, per_copy]);
        }
        expect(sharingNotes(build)).toEqual([]);
    });

    it.each([
        { name: "three unevenly spaced takers", entities: copyRow([1.5, 7.5, 14.5]), firsts: [1] },
        { name: "three separate belts with one taker each", entities: detached, firsts: [60, 70, 80] },
    ])("omits sharing with one copy and no offset for $name", ({ entities, firsts }) => {
        expect(geometryFor(entities).geometry.copy_offset.value).toBeNull();
        const build = paste(entities);
        for (const first of firsts) expect(sharing(build, first)).toEqual([undefined, undefined]);
        expect(sharingNotes(build)).toEqual([]);
    });

    it.each([["fed by", -0.5], ["feeding", 17.5]] as const)("keeps sharing unread on a path %s a splitter", (_, x) => {
        const entities = [...copyRow(), at(90, "turbo-splitter", x, 1, { direction: 4 })];
        const { world, geometry, lineOf } = geometryFor(entities);
        expect(geometry.copy_offset.value).toEqual({ x: 6, y: 0 });
        expect(lineOf(1).sharing).toEqual(Array(2).fill({ value: "shared", basis: "unread" }));
        expect(notesOf(paste(entities), "unread:sharing")).toEqual([1, 1]);
        expect(beltPathOf(world, lineOf(1).pieces, path_options)).toBeNull();
    });

    const folded = foldedUTurn(108, 100, 20.5, "wooden-chest");
    const foldedCopies = (loop: boolean) => [
        ...beltStrip(1, 0.5, 0.5, 4), ...[1.5, 2.5].flatMap((x, i) => [
            at(30 + 2 * i, "stack-inserter", x, 1.5), at(31 + 2 * i, "wooden-chest", x, 2.5),
        ]),
        ...folded.map(e => e.entity_number === 107 && loop ? { ...e, direction: 0 } : e),
    ];

    it.each([false, true])("proves the U-turn and keeps the closed loop unread (closed: %s)", loop => {
        const entities = foldedCopies(loop);
        const { world, geometry, lineOf } = geometryFor(entities);
        const line = lineOf(100);
        expect(geometry.copy_offset.value).toEqual({ x: 1, y: 0 });
        expect(pickupPathOf(world, line) === null).toBe(loop);
        const build = paste(entities, 1, {
            "lane-item:1:1": itemRef("iron-plate"), "lane-item:1:2": itemRef("iron-plate"),
            "lane-item:100:1": itemRef("iron-plate"), "lane-item:100:2": itemRef("iron-plate"),
        });
        expect(notesOf(build, "geometry:folded-lane-tie").sort((a, b) => a - b)).toEqual(loop ? [108, 110, 112, 114] : []);
        expect(notesOf(build, "unread:sharing")).toEqual(loop ? [100, 100] : []);
        expect(line.sharing).toEqual(Array(2).fill(loop ? { value: "shared", basis: "unread" } : shared));
    });

    const output_arms = [2.5, 8.5, 14.5].map((x, i) => at(32 + 10 * i, "stack-inserter", x, 5.5));
    const individualBuffers = () => [
        ...copyRow(), ...output_arms, ...[2.5, 8.5, 14.5].flatMap((x, i) => [
            at(100 + 10 * i, "turbo-underground-belt", x - 2, 8.5, { direction: 4, type: "input" }),
            at(101 + 10 * i, "turbo-underground-belt", x, 8.5, { direction: 4, type: "output" }),
            ...beltStrip(102 + 10 * i, x + 1, 8.5, 3),
            belt(105 + 10 * i, x, 6.5, 8), belt(106 + 10 * i, x, 7.5, 8),
        ]),
    ];

    it("proves three individual side-loading buffers feeding underground exits per copy", () => {
        const entities = individualBuffers();
        const { world, geometry, lineOf } = geometryFor(entities);
        expect(geometry.copy_offset.value).toEqual({ x: 6, y: 0 });
        expect([106, 116, 126].map(n => world.piece(n)?.side_loads[0]?.receiver)).toEqual([101, 111, 121]);
        const drops = geometry.drops.filter(d => [32, 42, 52].includes(d.inserter));
        expect(drops).toHaveLength(3);
        expect(drops[0].line).toEqual({ value: expect.any(Number), basis: "game" });
        const lane = (drops[0].line.value! - 1) % 2;
        expect(drops.map(d => d.line)).toEqual(Array(3).fill(drops[0].line));
        const build = paste(entities);
        expect(sharing(build, 100).filter(value => value !== undefined)).toEqual(["per_copy"]);
        expect(notesOf(build, "unread:sharing")).toEqual([]);
        expect(lineOf(100).sharing[lane]).toEqual(per_copy);
        expect(lineOf(100).sharing[1 - lane]).toEqual(default_lane);
    });

    it("proves an output lane shared across three arms dropping onto one side-loading buffer", () => {
        const entities = [
            ...copyRow(), ...output_arms,
            ...beltStrip(100, 0.5, 8.5, 17), ...beltStrip(130, 1.5, 6.5, 14),
            belt(144, 15.5, 6.5, 8), belt(145, 15.5, 7.5, 8),
        ];
        const { world, geometry, lineOf } = geometryFor(entities);
        expect(geometry.copy_offset.value).toEqual({ x: 6, y: 0 });
        expect(world.piece(145)?.side_loads[0]?.receiver).toBe(115);
        expect(geometry.drops).toHaveLength(3);
        const lane = (geometry.drops[0].line.value! - 1) % 2;
        const build = paste(entities);
        expect(sharing(build, 100).filter(value => value !== undefined)).toEqual(["shared"]);
        expect(notesOf(build, "unread:sharing")).toEqual([]);
        expect(lineOf(100).sharing[lane]).toEqual(shared);
    });

    it("still asks an external copy's sharing on a single-unit paste", () => {
        const build = paste([...beltStrip(1, 0.5, 0.5, 5), ...gears(30, 2.5, 0.5)], 3);
        expect(sharingQuestions(build)).toEqual([1]);
        expect(sharingNotes(build)).toEqual([]);
    });

    it("keeps sharing chips and an untouched-lane question when a proven build is pasted twice", () => {
        const entities = individualBuffers();
        const build = paste(entities, 2);
        expect(sharingQuestions(build)).toEqual([100]);
        expect(notesOf(build, "unread:sharing")).toEqual([1, 1, 100]);
        const answered = paste(entities, 2, { "lane-sharing:100": "per_copy" });
        expect(sharingQuestions(answered)).toEqual([]);
        expect(notesOf(answered, "unread:sharing")).toEqual([1, 1]);
        expect(notesOf(paste(entities), "unread:sharing")).toEqual([]);
    });
});

describe("a lane that carries more than the item it is imported with", () => {
    const stock = (...items: ItemRef[]) => ({ infinity_settings: { filters: items.map(({ name, quality }, index) =>
        ({ index: index + 1, name, quality, comparator: "=", count: 50, mode: "at-least" })) } });
    const [cable, gear, stick, plate] = ["copper-cable", "iron-gear-wheel", "iron-stick", "iron-plate"].map(name => itemRef(name));
    /** An assembler with its chest, north of the belt at y 0.5 (it drops onto lane 2) or south of it (onto lane 1) */
    const maker = (id: number, x: number, recipe: string, side: 1 | -1 = -1) => [
        at(id, "infinity-chest", x, 0.5 + 6 * side, stock(itemRef(recipe === "copper-cable" ? "copper-plate" : "iron-plate"))),
        at(id + 1, "stack-inserter", x, 0.5 + 5 * side, { direction: side === -1 ? 0 : 8 }),
        at(id + 2, "assembling-machine-3", x, 0.5 + 3 * side, { recipe }),
        at(id + 3, "stack-inserter", x, 0.5 + side, { direction: side === -1 ? 0 : 8 }),
    ];
    const run = (makers: Raw[], inputs: Partial<ImportInputs> = {}) => importRaw([...beltStrip(1, 0.5, 0.5, 14), ...makers], "shared lane", inputs);
    const answer = (item: ItemRef, lane = 2) => ({ answers: { [`lane-item:1:${lane}`]: item } });
    const shared = (item: ItemRef, ...others: ItemRef[]) => [{ line: 1, place: 1, lane: 2, item, others }];
    const two = [...maker(20, 1.5, "copper-cable"), ...maker(30, 5.5, "iron-gear-wheel")];

    it("names the item the answer leaves out, and none while the question is open", () => {
        const open = run(two);
        expect(open.questions).toMatchObject([{ key: "lane-item:1:2", candidates: [cable, gear] }]);
        expect(open.shared_lanes).toBeUndefined();
        expect(run(two, answer(cable)).shared_lanes).toEqual(shared(cable, gear));
        expect(run(two, answer(gear)).shared_lanes).toEqual(shared(gear, cable));
    });

    it("names the item of the section that was not chosen", () => {
        const cut = (unit: number, inputs: Partial<ImportInputs> = {}) => run(two, { selection: [unit], ...inputs });
        expect(cut(22).questions).toEqual([]);
        expect(cut(22).machines).toHaveLength(1);
        expect(cut(22).shared_lanes).toEqual(shared(cable, gear));
        expect(cut(32).shared_lanes).toEqual(shared(gear, cable));
        expect(cut(32, answer(cable)).shared_lanes).toEqual(shared(gear, cable));
        expect(run(two, { product: gear }).shared_lanes).toEqual(shared(gear, cable));
    });

    it("names every other item of three", () => {
        expect(run([...two, ...maker(40, 9.5, "iron-stick")], answer(gear)).shared_lanes).toEqual(shared(gear, cable, stick));
    });

    it("says nothing of one product, or of two products on the two lanes", () => {
        const one = run([...maker(20, 1.5, "copper-cable"), ...maker(30, 5.5, "copper-cable")]);
        const apart = run([...maker(20, 1.5, "copper-cable"), ...maker(30, 5.5, "iron-gear-wheel", 1)]);
        expect(one.belts[0].lanes.map(lane => lane.ingredient)).toEqual([null, cable]);
        expect(apart.belts[0].lanes.map(lane => lane.ingredient)).toEqual([gear, cable]);
        for (const build of [one, apart]) expect(build.shared_lanes).toBeUndefined();
    });

    it("leaves two qualities of one item to their own cause", () => {
        const uncommon = itemRef("iron-plate", "uncommon");
        const feed = (id: number, x: number, item: ItemRef) => [at(id, "infinity-chest", x, -1.5, stock(item)), at(id + 1, "stack-inserter", x, -0.5, { direction: 0 })];
        const qualities = [...feed(20, 1.5, plate), ...feed(30, 3.5, uncommon)];
        const build = run(qualities, answer(plate));
        expect(build.paste_causes).toMatchObject([{ code: "mixed-quality-lane", lane: 2, items: [plate, uncommon] }]);
        expect(build.shared_lanes).toBeUndefined();
        // a third item is still named
        expect(run([...qualities, ...maker(40, 7.5, "iron-gear-wheel")], answer(plate)).shared_lanes).toEqual(shared(plate, gear));
    });

    it("counts both products of one machine and both items of a loader's chest", () => {
        const uranium = at(20, "centrifuge", 1.5, -2.5, { recipe: "uranium-processing" });
        const both = run([uranium, at(21, "stack-inserter", 1.5, -0.5, { direction: 0 })], answer(itemRef("uranium-238")));
        expect(both.shared_lanes).toEqual(shared(itemRef("uranium-238"), itemRef("uranium-235")));
        const loaded = (extra: Raw = {}) => run([at(40, "infinity-chest", -2.5, 0.5, stock(plate, gear)), at(41, "turbo-loader", -1, 0.5, { direction: 4, type: "output", ...extra }),
            at(42, "stack-inserter", 5.5, 1.5, { direction: 0 }), at(43, "steel-chest", 5.5, 2.5)], { answers: { "lane-item:1:1": plate, "lane-item:1:2": gear } }).shared_lanes;
        expect(loaded()).toEqual([{ ...shared(plate, gear)[0], lane: 1 }, ...shared(gear, plate)]);
        expect(loaded({ filters: [{ index: 1, name: "iron-plate", quality: "normal", comparator: "=" }] })).toEqual(shared(gear, plate));
    });

    it("does not take an item that only a filter allows or that only comes from outside for one dropped there", () => {
        const chest = (filters: ItemRef[]) => [at(40, "infinity-chest", 9.5, -1.5, stock(gear, stick)), at(41, "stack-inserter", 9.5, -0.5, {
            direction: 0, use_filters: true, filters: filters.map(({ name, quality }, index) => ({ index: index + 1, name, quality, comparator: "=" })) })];
        const cables = maker(20, 1.5, "copper-cable");
        expect(run([...cables, ...chest([gear, stick])], answer(cable)).shared_lanes).toBeUndefined();
        expect(run([...cables, ...chest([gear])], answer(cable)).shared_lanes).toEqual(shared(cable, gear));
        // belt 50 comes in from outside; the arm at 60 moves on what it holds
        const passed = (more: Raw[]) => run([...cables, ...beltStrip(50, 6.5, -1.5, 4), at(60, "stack-inserter", 8.5, -0.5, { direction: 0 }), ...more],
            { answers: { "lane-item:1:2": cable, "lane-item:50:1": gear, "lane-item:50:2": gear } });
        expect(passed([]).belts).toHaveLength(2);
        expect(passed([]).shared_lanes).toBeUndefined();
        expect(passed([at(61, "infinity-chest", 6.5, -3.5, stock(gear)), at(62, "stack-inserter", 6.5, -2.5, { direction: 0 })]).shared_lanes)
            .toEqual(shared(cable, gear));
    });
});
