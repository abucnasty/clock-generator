/**
 * Checks whether the import used a stated addition on a finished or held-back row, and whether a paste's lane answer
 * appears on the chosen build's rows. All stated values are now applied inside the import itself.
 */
import type { BeltConfig, ChestConfig, InserterConfig, MachineConfiguration, MiningDrillConfig } from "../config";
import { sameItem } from "../data/item-ref";
import { laneSettledEmpty, type BuildFlows } from "../import/flows-helpers";
import type { ImportBuild, ImportInputs } from "../import/outcome";
import type { Addition } from "./answers";

/** The rows of the chosen section or those of the whole paste */
type View = Pick<ImportBuild, "machines" | "drills" | "inserters" | "belts" | "chests" | "layout" | "entities" | "fluid_topology">;
type Lane = BeltConfig["lanes"][number] & { consumption_per_second?: number };

/** The belt of a line as the view has it: its row, or the row that an open question holds back. Undefined for a line with none. */
function beltAt(view: View, first: number): { belt: BeltConfig; held: boolean; lane_lines: (1 | 2)[] | null } | undefined {
    const line = view.layout.lines.find(line => line.first === first);
    if (line === undefined) return undefined;
    const held = line.belt === null;
    const belt = held ? view.layout.held_back.belts.find(row => row.id === line.place) : view.belts.find(row => row.id === line.belt);
    return belt === undefined ? undefined : { belt, held, lane_lines: line.lane_lines };
}

/** The belt and the lane of a line as the view has them: its row, or the row that an open question holds back. Undefined for a line with none. */
function laneAt(view: View, first: number, number: 1 | 2): { lane?: Lane; belt: BeltConfig } | undefined {
    const found = beltAt(view, first);
    if (found === undefined) return undefined;
    const index = (found.held ? [1, 2] : found.lane_lines ?? []).indexOf(number);
    return { belt: found.belt, ...(index >= 0 && { lane: found.belt.lanes[index] }) };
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

function inserterAt(view: View, entity_number: number): InserterConfig | undefined {
    const row = view.entities.find(entity => entity.entity_number === entity_number)?.row;
    return row?.list === "inserters" ? view.inserters.find(inserter => inserter.id === row.id) : undefined;
}

function chestAt(view: View, entity_number: number): ChestConfig | undefined {
    const row = view.entities.find(entity => entity.entity_number === entity_number)?.row;
    return row?.list === "chests" ? view.chests.find(chest => chest.id === row.id) : undefined;
}

function siloAt(view: View, entity_number: number): Extract<ChestConfig, { type: "rocket-silo" }> | undefined {
    const chest = chestAt(view, entity_number);
    return chest?.type === "rocket-silo" ? chest : undefined;
}

/** Whether the import used an addition on the finished or held-back rows */
export function isImportAdditionUsed(build: ImportBuild, addition: Addition): boolean {
    const views = [build, ...(build.whole ? [build.whole] : [])];
    const { at } = addition;
    if (build.stated_contradictions?.some(c => c.entity_number === at && c.field === addition.field
        && (addition.on !== "lane" || c.lane === addition.lane))) return true;
    switch (addition.field) {
        case "flow_direction": return views.some(view => beltAt(view, at)?.belt.flow_direction === addition.value);
        case "sharing": return views.some(view => laneAt(view, at, addition.lane)?.lane?.sharing === addition.value);
        case "supply_rate": return views.some(view => laneAt(view, at, addition.lane)?.lane?.supply_rate === addition.value);
        case "export_rate": return views.some(view => laneAt(view, at, addition.lane)?.lane?.consumption_per_second === addition.value);
        case "lane_end": return views.some(view => laneAt(view, at, addition.lane)?.lane?.lane_end?.kind === addition.value);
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
        case "crafting_speed": return views.some(view => machineAt(view, at)?.crafting_speed === addition.value || siloAt(view, at)?.crafting_speed === addition.value);
        case "energy_consumption_bonus": return views.some(view => machineAt(view, at)?.energy_consumption_bonus === addition.value);
        case "speed_bonus": return views.some(view => drillAt(view, at)?.speed_bonus === addition.value);
        case "productivity": return views.some(view => drillAt(view, at)?.productivity === addition.value || machineAt(view, at)?.productivity === addition.value || siloAt(view, at)?.productivity === addition.value);
        case "enable_control": return views.some(view => {
            const actual = drillAt(view, at)?.overrides?.enable_control ?? inserterAt(view, at)?.overrides?.enable_control;
            return actual !== undefined && JSON.stringify(actual) === JSON.stringify(addition.value);
        });
        case "front_end_supply": return views.some(view => {
            const source = inserterAt(view, at)?.source;
            return source?.type === "belt" && source.pickup_layout === "front-straight-end" && source.front_end_supply === addition.value;
        });
        case "contents": return build.unknown_feed_chests?.includes(at) !== true && views.some(view => {
            const chest = chestAt(view, at);
            if (chest === undefined) return false;
            const by_slot = chest.type === "car" || chest.type === "tank" || chest.type === "cargo-wagon";
            if (!by_slot && chest.type !== "rocket-silo") return false;
            return chest.contents !== undefined && JSON.stringify(chest.contents) === JSON.stringify(addition.value);
        });
        case "remove_cargo": return views.some(view => siloAt(view, at) !== undefined);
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

/** Whether an open question holds back the row (or unresolved lane) that an addition is for: it is then not known yet whether the row takes it */
export function isHeldBack(build: ImportBuild, addition: Addition, held?: { flows?: BuildFlows; lane_values?: ImportInputs["lane_values"] }): boolean {
    const { on, at } = addition;
    const views = [build, ...(build.whole ? [build.whole] : [])];
    if (on === "entity") {
        return views.some(({ layout }) =>
            layout.inserter_lines.some(line => line.held_back && line.entity_number === at)
            || layout.drills.some(drill => drill.drill === null && drill.entity_number === at) && !layout.left_out_drills.some(drill => drill.entity_number === at));
    }
    if (on === "belt") return false;
    return views.some(view => {
        const found = beltAt(view, at);
        if (found === undefined || !found.held) return false;
        const lane_row = found.belt.lanes[addition.lane - 1];
        if (lane_row === undefined || lane_row.ingredient !== null) return false;
        if (held?.lane_values?.[`${at}:${addition.lane}`]?.item === null) return false;
        if (held?.flows !== undefined && laneSettledEmpty(held.flows, at, addition.lane)) return false;
        return true;
    });
}
