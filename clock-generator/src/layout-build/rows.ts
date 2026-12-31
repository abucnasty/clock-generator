/**
 * The additions on the rows that the import gives, where they win over what it calculated, and whether the import used an
 * addition that answers a question. The rules are those of the site's form: a lane with an export rate has no lane end, its
 * belt has the strategy `export`, and a lane that is an export or that each copy has to itself states no supply length.
 */
import { BeltStrategy } from "../common/entity-types";
import type { BeltConfig, ChestConfig, InserterConfig, MachineConfiguration, MiningDrillConfig } from "../config";
import { sameItem } from "../data/item-ref";
import type { EntityRecord } from "../entities/record/all";
import type { ImportBuild, ImportList, LayoutLine } from "../import/outcome";
import type { Addition } from "./answers";
import type { LineAddition } from "./belt-additions";
import { entityAdditionOf, type EntityAddition, type LaneAddition } from "./additions";

/** The rows of the chosen section or those of the whole paste */
type View = Pick<ImportBuild, "machines" | "drills" | "inserters" | "belts" | "chests" | "layout" | "entities" | "fluid_topology">;
type Used = (field: keyof EntityAddition | keyof LaneAddition | "flow_direction", lane?: 1 | 2) => void;
type Lane = BeltConfig["lanes"][number] & { consumption_per_second?: number };

/** The fields of an addition that a row takes as they are */
function withValues<Row extends object, Field extends keyof EntityAddition>(row: Row, addition: EntityAddition, fields: readonly Field[], used: Used): Row {
    const stated = fields.filter(field => addition[field] !== undefined);
    stated.forEach(field => used(field));
    return stated.length === 0 ? row : { ...row, ...Object.fromEntries(stated.map(field => [field, addition[field]])) };
}

function withEnableControl<Row extends MiningDrillConfig | InserterConfig>(row: Row, { enable_control }: EntityAddition, used: Used): Row {
    if (enable_control === undefined) return row;
    used("enable_control");
    return { ...row, overrides: { ...row.overrides, enable_control } };
}

function withInserterAddition(row: InserterConfig, addition: EntityAddition, used: Used): InserterConfig {
    const inserter = withEnableControl(row, addition, used);
    const { source } = inserter;
    // the schema refuses a supply at any other pickup
    if (addition.front_end_supply === undefined || source.type !== "belt" || source.pickup_layout !== "front-straight-end") return inserter;
    used("front_end_supply");
    return { ...inserter, source: { ...source, front_end_supply: addition.front_end_supply } };
}

type SiloRow = Extract<ChestConfig, { type: "rocket-silo" }>;

function withSiloAddition(row: SiloRow, addition: EntityAddition, used: Used): SiloRow {
    const silo = { ...withValues(row, addition, ["crafting_speed", "productivity", "remove_cargo"], used) };
    // as the form writes a silo that keeps its cargo
    if (silo.remove_cargo === false) delete silo.remove_cargo;
    return silo;
}

function withChestAddition(row: ChestConfig, addition: EntityAddition, used: Used): ChestConfig {
    const by_slot = row.type === "car" || row.type === "tank" || row.type === "cargo-wagon";
    if (!by_slot && row.type !== "rocket-silo") return row;
    const chest = row.type === "rocket-silo" ? withSiloAddition(row, addition, used) : row;
    return addition.contents?.every(content => "slot" in content === by_slot) === true ? withValues(chest, addition, ["contents"], used) : chest;
}

function withLaneAddition(row: Lane, addition: LaneAddition, used: Used, number: 1 | 2): Lane {
    const { supply_rate, sharing, export_rate, lane_end } = addition;
    const lane = { ...row };
    // no item comes onto an empty lane or leaves it
    const carries = lane.ingredient !== null;
    if (sharing !== undefined) { lane.sharing = sharing; used("sharing", number); }
    if (supply_rate !== undefined && carries) { lane.supply_rate = supply_rate; used("supply_rate", number); }
    if (export_rate !== undefined && carries) { lane.consumption_per_second = export_rate; used("export_rate", number); }
    if (lane.consumption_per_second !== undefined) delete lane.lane_end;
    else if (lane_end !== undefined) { lane.lane_end = { kind: lane_end }; used("lane_end", number); }
    if (lane.consumption_per_second !== undefined || lane.sharing === "per_copy") {
        delete lane.supply_tiles;
        delete lane.underground_entrances;
    }
    return lane;
}

function withBeltAdditions(row: BeltConfig, additions: readonly LineAddition[], { lane_lines }: LayoutLine, used: Used): BeltConfig {
    const belt = { ...row };
    for (const addition of additions) if (addition.on === "belt") { belt.flow_direction = addition.value as BeltConfig["flow_direction"]; used("flow_direction"); }
    const lanes = belt.lanes.map((lane, index) => {
        const number = lane_lines?.[index];
        const stated = additions.filter(addition => addition.on === "lane" && addition.lane === number);
        return number === undefined || stated.length === 0 ? lane
            : withLaneAddition(lane, Object.fromEntries(stated.map(({ field, value }) => [field, value])), used, number);
    });
    return { ...belt, lanes, ...(lanes.some(lane => "consumption_per_second" in lane) && { strategy: BeltStrategy.EXPORT }) } as BeltConfig;
}

/** The key of an addition in the set of those that a view used */
export const additionKey = (at: number, field: string, lane?: 1 | 2) => `${at}:${lane ?? 0}:${field}`;

/** The view with the additions on its rows. `used` gets the key of each addition that a row states. `lines` are at the first piece of their line. */
export function withAdditions<Part extends View>(view: Part, records: ReadonlyMap<number, EntityRecord>, lines: readonly LineAddition[], used: Set<string>): Part {
    const entity_of = new Map<string, number>(view.entities.flatMap(({ entity_number, row }) => row === undefined || row.list === "belts" ? [] : [[`${row.list}:${row.id}`, entity_number] as const]));
    const change = <Row extends { id?: number }>(list: Exclude<ImportList, "belts">, rows: readonly Row[], put: (row: Row, addition: EntityAddition, used: Used) => Row): Row[] => rows.map(row => {
        const entity_number = entity_of.get(`${list}:${row.id}`);
        const record = entity_number === undefined ? undefined : records.get(entity_number);
        return record === undefined ? row : put(row, entityAdditionOf(record), field => used.add(additionKey(entity_number!, field)));
    });
    const machines = change("machines", view.machines, (row: MachineConfiguration, addition, put) =>
        withValues(row, addition, ["crafting_speed", "productivity", "energy_consumption_bonus"], put));
    const machine_of = new Map(machines.map(machine => [machine.id, machine]));
    const line_of = new Map(view.layout.lines.map(line => [line.belt, line]));
    return {
        ...view,
        machines,
        inserters: change("inserters", view.inserters, withInserterAddition),
        chests: change("chests", view.chests, withChestAddition),
        belts: view.belts.map(row => {
            const line = line_of.get(row.id);
            const stated = lines.filter(addition => addition.at === line?.first);
            return line === undefined || stated.length === 0 ? row : withBeltAdditions(row, stated, line, (field, lane) => used.add(additionKey(line.first, field, lane)));
        }),
        // the fluid connections have a speed and a productivity of their own for each machine
        ...(view.fluid_topology && { fluid_topology: { ...view.fluid_topology, machines: view.fluid_topology.machines.map(profile => {
            const row = machine_of.get(profile.machine_id);
            return row === undefined ? profile : { ...profile, crafting_speed: row.crafting_speed, productivity: row.productivity };
        }) } }),
    };
}

/** The belt and the lane of a line as the view has them: its row, or the row that an open question holds back. Undefined for a line with none. */
function laneAt(view: View, first: number, number: 1 | 2): { lane?: Lane; belt: BeltConfig } | undefined {
    const line = view.layout.lines.find(line => line.first === first);
    if (line === undefined) return undefined;
    const held = line.belt === null;
    const belt = held ? view.layout.held_back.belts.find(row => row.id === line.place) : view.belts.find(row => row.id === line.belt);
    if (belt === undefined) return undefined;
    const index = (held ? [1, 2] : line.lane_lines ?? []).indexOf(number);
    return { belt, ...(index >= 0 && { lane: belt.lanes[index] }) };
}

function statesItem(view: View & { notes?: ImportBuild["notes"] }, { at, lane: number, value }: Extract<Addition, { field: "item" }>): boolean {
    const found = laneAt(view, at, number);
    // an empty lane of a line that got no row is empty as stated
    if (found === undefined) return value === null && view.layout.lines.some(line => line.first === at);
    const { lane, belt } = found;
    // the items of a belt of splitters are known, and not their lanes
    if (lane === undefined) return value === null || belt.lanes.some(({ ingredient }) => sameItem(ingredient, value));
    return sameItem(lane.ingredient, value)
        || (lane.ingredient === null && (view.notes ?? []).some(note => note.code === "ids:splitter-or-loader-lane" && note.entity_number === at && note.lane === number));
}

function statesOre(view: View, { at, value }: Extract<Addition, { field: "ore" }>): boolean {
    const row = view.entities.find(entity => entity.entity_number === at)?.row;
    if (row !== undefined) return row.list === "drills" && sameItem(view.drills.find(drill => drill.id === row.id)?.mined_item_name, value);
    // a drill whose ore is known can wait for the answer to another question, or mine into what has no row
    const left_out = view.layout.left_out_drills.find(drill => drill.entity_number === at);
    return view.layout.drills.some(drill => drill.entity_number === at) && (left_out === undefined || left_out.code === "drill-left-out:target-has-no-id");
}

function drillAt(view: View, entity_number: number): MiningDrillConfig | undefined {
    const row = view.entities.find(entity => entity.entity_number === entity_number)?.row;
    return row?.list === "drills" ? view.drills.find(drill => drill.id === row.id) : undefined;
}

function machineAt(view: View, entity_number: number): MachineConfiguration | undefined {
    const row = view.entities.find(entity => entity.entity_number === entity_number)?.row;
    return row?.list === "machines" ? view.machines.find(machine => machine.id === row.id) : undefined;
}

/** Whether the import used an addition that it reads itself; false for one that only `withAdditions` puts on a row */
export function isImportAdditionUsed(build: ImportBuild, addition: Addition): boolean {
    const views = [build, ...(build.whole ? [build.whole] : [])];
    const { at } = addition;
    if (build.stated_contradictions?.some(c => c.entity_number === at && c.field === addition.field
        && (addition.on !== "lane" || c.lane === addition.lane))) return true;
    switch (addition.field) {
        case "item": return views.some(view => statesItem(view, addition));
        case "fuel": return views.some(view => sameItem(machineAt(view, at)?.fuel, addition.value));
        case "ore": return views.some(view => statesOre(view, addition));
        case "stack_size": return views.some(view => {
            const found = laneAt(view, at, addition.lane);
            const matches = found?.lane !== undefined
                ? found.lane.stack_size === addition.value
                : found !== undefined && found.belt.lanes.length > 0 && found.belt.lanes.every(lane => lane.stack_size === addition.value);
            return matches || view.layout.walked_stack_lanes?.some(entry => entry.line === at && entry.lane === addition.lane) === true;
        });
        case "speed_bonus": return views.some(view => drillAt(view, at)?.speed_bonus === addition.value);
        case "productivity": return views.some(view => drillAt(view, at)?.productivity === addition.value);
        case "enable_control": return views.some(view => {
            const actual = drillAt(view, at)?.overrides?.enable_control;
            return actual !== undefined && JSON.stringify(actual) === JSON.stringify(addition.value);
        });
        case "output_end": return views.some(view => view.layout.unpaired_output_entrances?.includes(at));
        case "filters": return views.some(view => view.entities.some(entity => entity.entity_number === at && entity.circuit_filters !== undefined));
        case "recipe": return build.missing_circuit_recipes?.includes(at) !== true
            && build.circuit_recipe_choices?.some(({ entity_number, options }) => entity_number === at && options.includes(addition.value.name)) === true;
        default: return false;
    }
}

/** Whether the rows of the build, those of the chosen section, state the rate or the sharing of a lane. The sharing is asked also for a line with no row. */
export function isLaneAnswerStated(build: ImportBuild, addition: Extract<Addition, { on: "lane" }>): boolean {
    const found = laneAt(build, addition.at, addition.lane);
    if (found === undefined) return addition.field === "sharing";
    const { lane } = found;
    switch (addition.field) {
        case "export_rate": return lane?.consumption_per_second === addition.value;
        case "supply_rate": return lane?.supply_rate === addition.value;
        case "sharing": return lane?.sharing === addition.value;
        default: return false;
    }
}

/** Whether an open question holds back the row that an addition is for: it is then not known yet whether the row takes it */
export function isHeldBack(build: ImportBuild, { on, at }: Addition): boolean {
    return [build, ...(build.whole ? [build.whole] : [])].some(({ layout }) => on === "entity"
        ? layout.inserter_lines.some(line => line.held_back && line.entity_number === at)
            || layout.drills.some(drill => drill.drill === null && drill.entity_number === at) && !layout.left_out_drills.some(drill => drill.entity_number === at)
        : layout.lines.some(line => line.first === at && line.belt === null && layout.held_back.belts.some(belt => belt.id === line.place)));
}
