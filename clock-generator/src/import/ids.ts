import { compareItems, isItemRef, ItemSet, type ItemRef } from "../data/item-ref";
/**
 * The ids of a pasted blueprint: the numbers that the build's configuration gives its machines, belts, chests, drills
 * and inserters, by the rule that the Sidecar's export numbers a selection by, but for an agriculture machine whose recipe
 * the game fixes, which the export leaves out, and for the belts: a pasted build keeps every copy, so each physical line is
 * a belt of its own, where the export gives one id to the lines of the same items.
 *
 * `idsOf` reads the world (`worldOf`), the blueprint's own entities (for an assembling machine's recipe), the geometry
 * (`geometryOf`: the two ends of each inserter and the belt lines), the flows (`flowsOf`: the items of each lane, the
 * recipe of each furnace, the items of each buffer chest, the target and ore of each drill) and a narrow slice of the
 * game data. It is pure and total: the same input gives the same ids, every list is sorted by a stated key, and a
 * malformed input is a listed problem, never a throw.
 *
 * The base order is the entity number: the blueprint keeps no other. A belt id belongs to one line, in the order of
 * the line's smallest piece number. The ids are final only when no question of the flows is open.
 */
import { entitiesByNumber, ofKind, type BuildEntity } from "./build-entity";
import type { BuildFlows, LaneFlow } from "./flows-helpers";
import type { BuildGeometry, BeltLine } from "./geometry-paths";
import type { BuildWorld, PlacedEntity } from "./world";

/**
 * What the ids read of one crafting machine of the game data: its type, its burner, the subgroup of the machine (or of the
 * item that places it) and the one recipe the game fixes for it, if any
 */
export type IdsMachineData = {
    type: string;
    burner_fuel_categories: readonly string[];
    subgroup: string;
    fixed_recipe?: string;
};

/** What the ids read of the game data, by crafting machine name */
export type IdsData = {
    crafting_machines: Readonly<Record<string, IdsMachineData>>;
};

/** A machine or a chest, as the target of a drill or a result */
export type TargetId = { type: "machine" | "chest"; id: number };
export type DrillTargetId = TargetId | { type: "belt"; id: number };

export type MachineId = {
    id: number;
    entity_number: number;
    name: string;
    /** Where a machine that places its results itself puts them: a machine id, else a chest id, else none */
    result_target: TargetId | null;
};

export type BeltLane = { ingredient: ItemRef | null };

/** A belt id: one physical line with items */
export type BeltId = {
    id: number;
    /** The line's smallest piece number: the one line of the belt */
    lines: number[];
    first_line: number;
    /** The sorted item set */
    items: ItemRef[];
    /** The lanes in the export's form: one per item where no lane has an item; lane 2 alone; else lane 1 and lane 2 (`ingredient` is null where lane 2 has none) */
    lanes: BeltLane[];
    /** The transport line of each listed lane: `[1, 2]`, `[2]`, or none where the lanes are items of splitter or loader lines */
    lane_lines: (1 | 2)[] | null;
};

export type ChestId = {
    id: number;
    entity_number: number;
    name: string;
    /** `infinity-chest` or `buffer-chest`; a car's or tank's prototype name; `cargo-wagon`; `rocket-silo` */
    chest_type: string;
    /** The items that the flows give a buffer chest; empty for the others */
    items: ItemRef[];
};

export type DrillId = { id: number; entity_number: number; name: string; target: DrillTargetId };

export type EndId = { type: "machine" | "belt" | "chest"; id: number };

export type InserterId = { id: number; entity_number: number; source: EndId; sink: EndId };

export type LeftOutInserter = { entity_number: number; end: "pickup" | "drop" };

export type LeftOutDrillReason = "no-ore" | "target-has-no-id";
export type LeftOutDrillId = { entity_number: number; name: string; reason: LeftOutDrillReason };

/** The ways this import differs from the export that a build can show; the code names the case, `lane` the lane of a line */
export type DifferenceCode = "crusher" | "splitter-drop" | "splitter-or-loader-lane";
export type IdsDifference = { code: DifferenceCode; entity_number: number; lane?: 1 | 2 };

export type IdsProblemCode = "bad-input" | "bad-entry" | "no-machine-data";
export type IdsProblem = { code: IdsProblemCode; entity_number?: number; name?: string };

/** Why a line has no belt id: a lane whose item is a question, no item on it, or no value of the flows */
export type LineWhy = "open" | "no-item" | "no-value";
export type LineId = { line: number; belt: number | null; why: LineWhy | null };

export type BuildIds = {
    /** By entity number (the id counts up in that order) */
    machines: MachineId[];
    /** By id */
    belts: BeltId[];
    /** By entity number */
    chests: ChestId[];
    /** By entity number */
    drills: DrillId[];
    /** By entity number */
    inserters: InserterId[];
    /** By entity number */
    left_out_inserters: LeftOutInserter[];
    /** By entity number */
    left_out_drills: LeftOutDrillId[];
    /** By line: the belt id of each belt line, or why it has none */
    lines: LineId[];
    /** By entity number, then code, then lane */
    differences: IdsDifference[];
    /** By code, then entity number */
    problems: IdsProblem[];
    /** True when no question of the flows is open: the ids move when an answer is given while it is false */
    final: boolean;
};

// ---------------------------------------------------------------- small helpers

const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const listOf = <T>(value: readonly T[] | undefined | null): readonly T[] => (Array.isArray(value) ? value : []);
const own = <T>(record: Readonly<Record<string, T>> | undefined | null, key: string): T | undefined =>
    record !== undefined && record !== null && Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;
const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** The game's subgroups whose crafting machines the export numbers */
const EXPORT_SUBGROUPS: readonly string[] = ["smelting-machine", "production-machine", "agriculture"];
/** Of the agriculture machines the export numbers those that burn this fuel category; this import also those of a fixed recipe */
const NUTRIENTS = "nutrients";
const MACHINE_TYPES: readonly string[] = ["assembling-machine", "furnace"];
/** The belt pieces whose lanes carry an item that sets lane 1 or 2; a splitter's or loader's lines only name the item */
const LANE_PIECE_TYPES: readonly string[] = ["transport-belt", "underground-belt"];
const BUFFER_CHEST_TYPES: readonly string[] = ["container", "logistic-container"];

const emptyIds = (problems: IdsProblem[]): BuildIds => ({
    machines: [],
    belts: [],
    chests: [],
    drills: [],
    inserters: [],
    left_out_inserters: [],
    left_out_drills: [],
    lines: [],
    differences: [],
    problems,
    final: false,
});

/**
 * The machine rule: an entity of type assembling machine or furnace whose subgroup is a smelting machine, a production
 * machine, or an agriculture machine that burns nutrients or whose recipe the game fixes (the export leaves the latter
 * out), and that has a recipe. Whether it has a recipe is for the caller.
 */
export function numbersMachine(row: IdsMachineData): boolean {
    if (!MACHINE_TYPES.includes(row.type)) return false;
    if (!EXPORT_SUBGROUPS.includes(row.subgroup)) return false;
    if (row.subgroup === "agriculture" && row.fixed_recipe === undefined && !listOf(row.burner_fuel_categories).includes(NUTRIENTS)) return false;
    return true;
}

/** Whether a crafting machine prototype can take a circuit-set recipe choice: an assembling machine with no fixed recipe that `numbersMachine` clocks once it has one. */
export function asksCircuitRecipe<T extends Omit<IdsMachineData, "burner_fuel_categories"> & { burner_fuel_categories?: readonly string[] }>(row: T | undefined): row is T {
    return row !== undefined && row.type === "assembling-machine" && row.fixed_recipe === undefined
        && numbersMachine({ ...row, burner_fuel_categories: row.burner_fuel_categories ?? [] });
}

/**
 * The ids of a build. A machine is numbered by the entity number, a belt by the smallest piece number of its first line,
 * a chest, a drill and an inserter by the entity number.
 */
export function idsOf(
    world: BuildWorld,
    entities: readonly BuildEntity[],
    geometry: BuildGeometry,
    flows: BuildFlows,
    data: IdsData,
): BuildIds {
    try {
        const sound = soundOf(world, entities, geometry, flows, data);
        if ("problems" in sound) return emptyIds(sound.problems.sort((x, y) => compareText(x.code, y.code) || compareText(x.name ?? "", y.name ?? "")));
        const result = numbered(sound.world, sound.entities, sound.geometry, sound.flows, sound.data);
        result.problems = [...sound.skipped, ...result.problems].sort((a, b) => compareText(a.code, b.code) || compareText(a.name ?? "", b.name ?? "") || (a.entity_number ?? 0) - (b.entity_number ?? 0));
        return result;
    } catch {
        return emptyIds([{ code: "bad-input" }]);
    }
}

type PlainRecord = Record<string, unknown>;
const isRecord = (value: unknown): value is PlainRecord => typeof value === "object" && value !== null && !Array.isArray(value);
const isLane = (value: unknown): value is 1 | 2 => value === 1 || value === 2;
const areNumbers = (value: unknown): boolean => Array.isArray(value) && value.every(isNumber);
const areItems = (value: unknown): boolean => Array.isArray(value) && value.every(isItemRef);
const isEnd = (value: unknown): boolean => value === null || value === undefined || (isRecord(value) && isNumber(value.entity_number) && (value.target === "machine" || value.target === "belt" || value.target === "chest"));

type Sound = { world: BuildWorld; entities: BuildEntity[]; geometry: BuildGeometry; flows: BuildFlows; data: IdsData; skipped: IdsProblem[] };

/**
 * The input with each malformed entry of a list left out and listed (`bad-entry`, the list's name and the entity number
 * where it has one), or the problems alone where an argument is missing or is no record or list (`bad-input`).
 */
function soundOf(world: BuildWorld, entities: readonly BuildEntity[], geometry: BuildGeometry, flows: BuildFlows, data: IdsData): Sound | { problems: IdsProblem[] } {
    const missing: IdsProblem[] = [];
    const need = (ok: boolean, name: string) => {
        if (!ok) missing.push({ code: "bad-input", name });
    };
    need(isRecord(world) && Array.isArray(world.entities) && typeof world.entity === "function" && typeof world.piece === "function", "world");
    need(Array.isArray(entities), "entities");
    need(isRecord(geometry) && Array.isArray(geometry.ends) && Array.isArray(geometry.lines), "geometry");
    const lists = ["lanes", "pieces", "machines", "chests", "drills", "recyclers", "circuit_set", "questions"] as const;
    need(isRecord(flows) && lists.every((name) => Array.isArray(flows[name])), "flows");
    need(isRecord(data), "data");
    if (missing.length > 0) return { problems: missing };

    const skipped: IdsProblem[] = [];
    const keep = <T>(list: readonly T[], name: string, ok: (entry: PlainRecord) => boolean): T[] =>
        list.filter((entry) => {
            if (isRecord(entry) && ok(entry)) return true;
            skipped.push({ code: "bad-entry", name, ...(isRecord(entry) && isNumber(entry.entity_number) ? { entity_number: entry.entity_number } : {}) });
            return false;
        });
    const clean_flows: BuildFlows = {
        ...flows,
        lanes: keep(flows.lanes, "flows.lanes", (l) => isNumber(l.line) && isLane(l.lane) && areItems(l.items)),
        pieces: keep(flows.pieces, "flows.pieces", (p) => isNumber(p.piece) && isLane(p.lane) && areItems(p.items)),
        machines: keep(flows.machines, "flows.machines", (m) => isNumber(m.entity_number)),
        chests: keep(flows.chests, "flows.chests", (c) => isNumber(c.entity_number) && areItems(c.items)),
        drills: keep(flows.drills, "flows.drills", (d) => isNumber(d.entity_number) && isRecord(d.target) && isNumber(d.target.entity_number)),
        recyclers: keep(flows.recyclers, "flows.recyclers", (r) => isNumber(r.entity_number) && (r.target === null || r.target === undefined || (isRecord(r.target) && isNumber(r.target.entity_number)))),
        circuit_set: keep(flows.circuit_set, "flows.circuit_set", (c) => isNumber(c.entity_number)),
        questions: keep(flows.questions, "flows.questions", (q) => typeof q.key === "string"),
    };
    const clean_geometry: BuildGeometry = {
        ...geometry,
        ends: keep(geometry.ends, "geometry.ends", (e) => isNumber(e.inserter) && isEnd(e.source) && isEnd(e.sink)),
        lines: keep(geometry.lines, "geometry.lines", (l) => isNumber(l.first) && areNumbers(l.pieces)),
    };
    const clean_world: BuildWorld = { ...world, entities: keep(world.entities, "world.entities", (e) => isNumber(e.entity_number) && typeof e.name === "string") };
    const clean_entities = keep(entities, "entities", (e) => isNumber(e.entity_number));
    const clean_data: IdsData = { crafting_machines: isRecord(data.crafting_machines) ? data.crafting_machines : {} };
    if (!isRecord(data.crafting_machines)) skipped.push({ code: "bad-input", name: "data.crafting_machines" });
    return { world: clean_world, entities: clean_entities, geometry: clean_geometry, flows: clean_flows, data: clean_data, skipped };
}

function numbered(world: BuildWorld, entities: readonly BuildEntity[], geometry: BuildGeometry, flows: BuildFlows, data: IdsData): BuildIds {
    const problems: IdsProblem[] = [];
    const differences: IdsDifference[] = [];
    const placed: PlacedEntity[] = [...world.entities].sort((a, b) => a.entity_number - b.entity_number);
    const by_number = entitiesByNumber(entities);
    const hasRecipe = (entity_number: number): boolean => {
        const recipe = ofKind(by_number.get(entity_number), "machine")?.recipe;
        return typeof recipe === "string" && recipe !== "";
    };
    // a machine whose recipe a wired circuit sets gets no row; with no wire, the blueprint's recipe holds
    const circuit_recipe = new Set(flows.circuit_set.filter((c) => c.sets === "recipe" && c.wired === true).map((c) => c.entity_number));
    const furnace_recipe = new Map<number, string>();
    for (const m of flows.machines) if (typeof m.recipe === "string" && m.recipe !== "") furnace_recipe.set(m.entity_number, m.recipe);

    // ------------------------------------------------------------ machines
    const machine_ids = new Map<number, number>();
    const machines: MachineId[] = [];
    for (const e of placed) {
        if (e.kind !== "machine") continue;
        if (e.prototype === null || !MACHINE_TYPES.includes(e.prototype)) continue;
        const row = own(data.crafting_machines, e.name);
        if (row === undefined) {
            problems.push({ code: "no-machine-data", entity_number: e.entity_number, name: e.name });
            continue;
        }
        const has_recipe = !circuit_recipe.has(e.entity_number) && (e.prototype === "furnace" ? furnace_recipe.has(e.entity_number) : hasRecipe(e.entity_number));
        if (!has_recipe) continue;
        if (!numbersMachine({ ...row, type: e.prototype })) {
            // an electric machine that a rule by type and burner alone would number, and the export leaves out by its subgroup
            const burner = listOf(row.burner_fuel_categories);
            if (!EXPORT_SUBGROUPS.includes(row.subgroup) && (burner.length === 0 || burner.includes(NUTRIENTS))) differences.push({ code: "crusher", entity_number: e.entity_number });
            continue;
        }
        const id = machines.length + 1;
        machine_ids.set(e.entity_number, id);
        machines.push({ id, entity_number: e.entity_number, name: e.name, result_target: null });
    }

    // ------------------------------------------------------------ chests
    const chest_items = new Map<number, ItemRef[]>();
    for (const c of flows.chests) chest_items.set(c.entity_number, [...listOf(c.items)].sort(compareItems));
    const requesters = new Set(flows.chests.filter(c => c.requester).map(c => c.entity_number));
    const chest_ids = new Map<number, number>();
    const chests: ChestId[] = [];
    for (const e of placed) {
        if (e.kind !== "chest" || e.prototype === null) continue;
        let chest_type: string | null = null;
        let items: ItemRef[] = [];
        if (requesters.has(e.entity_number)) {
            chest_type = "infinity-chest";
            items = chest_items.get(e.entity_number)!;
        } else if (e.prototype === "infinity-container") chest_type = "infinity-chest";
        else if (e.prototype === "car") chest_type = e.name;
        else if (e.prototype === "cargo-wagon") chest_type = "cargo-wagon";
        else if (e.prototype === "rocket-silo") chest_type = "rocket-silo";
        else if (BUFFER_CHEST_TYPES.includes(e.prototype)) {
            items = chest_items.get(e.entity_number) ?? [];
            // the export's chest has one item: with two or more the item is not known, as where its inserters leave a chest unresolved
            if (items.length === 1) chest_type = "buffer-chest";
        }
        if (chest_type === null) continue;
        const id = chests.length + 1;
        chest_ids.set(e.entity_number, id);
        chests.push({ id, entity_number: e.entity_number, name: e.name, chest_type, items });
    }

    // a machine that places its results itself: a machine id, else a chest id, else none
    const targetOf = (entity_number: number): TargetId | null => {
        const machine = machine_ids.get(entity_number);
        if (machine !== undefined) return { type: "machine", id: machine };
        const chest = chest_ids.get(entity_number);
        return chest !== undefined ? { type: "chest", id: chest } : null;
    };
    const result_of = new Map<number, number>();
    for (const r of flows.recyclers) if (r.target !== null && r.target !== undefined) result_of.set(r.entity_number, r.target.entity_number);
    for (const m of machines) {
        const target = result_of.get(m.entity_number);
        m.result_target = target === undefined ? null : targetOf(target);
    }

    // ------------------------------------------------------------ belts
    const lane_of = new Map<string, LaneFlow>();
    for (const l of flows.lanes) lane_of.set(`${l.line}:${l.lane}`, l);
    const piece_items = new Map<string, ItemSet>();
    for (const p of flows.pieces) {
        const key = `${p.piece}:${p.lane}`;
        let set = piece_items.get(key);
        if (!set) piece_items.set(key, (set = new ItemSet()));
        for (const x of listOf(p.items)) set.add(x);
    }
    const question_keys = new Set(flows.questions.map((q) => q.key));
    const pieceType = (n: number): string | null => world.entity(n)?.prototype ?? null;

    const lines: BeltLine[] = [...geometry.lines].sort((a, b) => a.first - b.first);
    // the belt pieces an inserter picks up from
    const picked_pieces = new Set(geometry.ends.flatMap((end) => end.source?.target === "belt" ? [end.source.entity_number] : []));
    const belts: BeltId[] = [];
    const line_ids: LineId[] = [];
    for (const line of lines) {
        const lane_flows = ([1, 2] as const).map((lane) => lane_of.get(`${line.first}:${lane}`));
        if (lane_flows.every((l) => l === undefined)) {
            line_ids.push({ line: line.first, belt: null, why: "no-value" });
            continue;
        }
        // a lane waits on a question, or is one
        const open = ([1, 2] as const).some((lane, i) => {
            const flow = lane_flows[i];
            if (question_keys.has(`lane-item:${line.first}:${lane}`)) return true;
            if (flow === undefined) return false;
            return flow.waiting || (flow.source !== "answered" && flow.source !== "other-lane" && listOf(flow.items).length !== 1);
        });
        if (open) {
            line_ids.push({ line: line.first, belt: null, why: "open" });
            continue;
        }

        // An unsettled lane can have provisional piece items, and a lane settled empty can have a post-pickup drop on its pieces.
        // They cannot name an ingredient of the belt.
        const set = new ItemSet();
        ([1, 2] as const).forEach((lane, i) => {
            const flow = lane_flows[i];
            if (flow?.unsettled || ((flow?.source === "answered" || flow?.source === "other-lane") && flow.items.length === 0)) return;
            for (const piece of line.pieces) for (const x of piece_items.get(`${piece}:${lane}`) ?? []) set.add(x);
        });
        const lane_item: (ItemRef | null)[] = [null, null];
        ([1, 2] as const).forEach((lane, i) => {
            const flow = lane_flows[i];
            const items = flow === undefined ? [] : listOf(flow.items);
            if (items.length !== 1) return;
            const item = items[0];
            set.add(item);
            // the export reads lane 1 and 2 on belts and underground belts only: an item seen on splitter or loader pieces alone names no lane
            let at_belt = false;
            let at_other = false;
            for (const piece of line.pieces) {
                if (!piece_items.get(`${piece}:${lane}`)?.has(item)) continue;
                if (LANE_PIECE_TYPES.includes(pieceType(piece) ?? "")) at_belt = true;
                else at_other = true;
            }
            if (at_other && !at_belt) differences.push({ code: "splitter-or-loader-lane", entity_number: line.first, lane });
            else lane_item[i] = item;
        });
        if (set.size === 0) {
            line_ids.push({ line: line.first, belt: null, why: "no-item" });
            continue;
        }
        const items = [...set].sort(compareItems);
        const [lane1, lane2] = lane_item;
        // each line its own id, also where another line carries the same items on the same lanes
        let lanes: BeltLane[];
        let lane_lines: (1 | 2)[] | null;
        if (lane1 === null && lane2 === null) {
            // the lanes are not known (items seen on splitter or loader pieces only): two items one a lane; one item on
            // both lanes, or on lane 1 beside an empty lane 2 where an inserter picks up from the line (it would pick it
            // up from both lanes otherwise); three or more items one a lane, which the schema refuses
            const picked = line.pieces.some((piece) => picked_pieces.has(piece));
            lanes = items.length === 1 ? [{ ingredient: items[0] }, { ingredient: picked ? null : items[0] }] : items.map((ingredient) => ({ ingredient }));
            lane_lines = null;
        } else {
            lanes = [{ ingredient: lane1 }, { ingredient: lane2 }];
            lane_lines = [1, 2];
        }
        const belt: BeltId = { id: belts.length + 1, lines: [line.first], first_line: line.first, items, lanes, lane_lines };
        belts.push(belt);
        line_ids.push({ line: line.first, belt: belt.id, why: null });
    }
    const belt_of_piece = new Map<number, number>();
    for (const line of lines) {
        const id = line_ids.find((l) => l.line === line.first)?.belt;
        if (id !== null && id !== undefined) for (const piece of line.pieces) belt_of_piece.set(piece, id);
    }

    // ------------------------------------------------------------ drills
    const drills: DrillId[] = [];
    const left_out_drills: LeftOutDrillId[] = [];
    for (const d of [...flows.drills].sort((a, b) => a.entity_number - b.entity_number)) {
        if (d.ore === null || d.ore === undefined) {
            left_out_drills.push({ entity_number: d.entity_number, name: d.name, reason: "no-ore" });
            continue;
        }
        const belt = d.target.kind === "belt" ? belt_of_piece.get(d.target.entity_number) : undefined;
        const target = belt !== undefined ? { type: "belt" as const, id: belt } : targetOf(d.target.entity_number);
        if (target === null) {
            left_out_drills.push({ entity_number: d.entity_number, name: d.name, reason: "target-has-no-id" });
            continue;
        }
        drills.push({ id: drills.length + 1, entity_number: d.entity_number, name: d.name, target });
    }

    // ------------------------------------------------------------ inserters
    const endId = (end: BuildGeometry["ends"][number]["source"]): EndId | null => {
        if (end === null || end === undefined) return null;
        if (end.target === "belt") {
            const belt = belt_of_piece.get(end.entity_number);
            return belt === undefined ? null : { type: "belt", id: belt };
        }
        if (end.target === "chest") {
            const chest = chest_ids.get(end.entity_number);
            return chest === undefined ? null : { type: "chest", id: chest };
        }
        const machine = machine_ids.get(end.entity_number);
        return machine === undefined ? null : { type: "machine", id: machine };
    };
    const inserters: InserterId[] = [];
    const left_out: LeftOutInserter[] = [];
    for (const end of [...geometry.ends].sort((a, b) => a.inserter - b.inserter)) {
        const source = end.source?.target === "chest" && requesters.has(end.source.entity_number) && !flows.requester_arms?.has(end.inserter)
            ? null : endId(end.source);
        const sink = endId(end.sink);
        if (end.sink?.target === "belt" && world.piece(end.sink.entity_number)?.kind === "splitter") differences.push({ code: "splitter-drop", entity_number: end.inserter });
        if (source === null) left_out.push({ entity_number: end.inserter, end: "pickup" });
        else if (sink === null) left_out.push({ entity_number: end.inserter, end: "drop" });
        else inserters.push({ id: inserters.length + 1, entity_number: end.inserter, source, sink });
    }

    differences.sort((a, b) => a.entity_number - b.entity_number || compareText(a.code, b.code) || (a.lane ?? 0) - (b.lane ?? 0));
    problems.sort((a, b) => compareText(a.code, b.code) || (a.entity_number ?? 0) - (b.entity_number ?? 0));
    return {
        machines,
        belts,
        chests,
        drills,
        inserters,
        left_out_inserters: left_out,
        left_out_drills,
        lines: line_ids,
        differences,
        problems,
        final: flows.questions.length === 0,
    };
}
