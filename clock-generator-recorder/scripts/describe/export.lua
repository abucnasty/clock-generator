-- JSON Export for Clock Generator Sidecar
-- Converts extraction results to clock-generator compatible JSON format.

require("__clock-generator-recorder__.scripts.describe.types")
local suggested_target = require("__clock-generator-recorder__.scripts.describe.suggested-target")

local export = {}

local function item(name, quality)
    return name and { name = name, quality = quality } or nil
end

local function item_rows(rows)
    local exported = {}
    for _, row in ipairs(rows or {}) do
        table.insert(exported, { slot = row.slot, item = item(row.item, row.quality), count = row.count, blocked = row.blocked })
    end
    return #exported > 0 and exported or nil
end

-- Helper Functions

---Resolve a target reference to its ID using the unit_number mappings
---@param target InserterTargetRef|nil The target reference with type and unit_number
---@param result ExtractionResult The extraction result containing ID mappings
---@param is_sink boolean Whether the inserter drops into the target
---@param options ExportOptions|nil
---@return table|nil config The resolved target config with type and id, or nil when the inserter is left out
local function resolve_target_id(target, result, is_sink, options)
    if not target then
        return nil
    end
    
    local target_id = nil
    if target.unit_number then
        if target.type == "belt" then
            -- Look up belt ID
            target_id = result.belt_unit_number_to_id[target.unit_number]
        elseif target.type == "chest" then
            -- Look up chest ID
            target_id = result.chest_unit_number_to_id[target.unit_number]
        else
            -- Look up machine ID
            target_id = result.unit_number_to_id[target.unit_number]
        end
    end
    
    if not target_id then
        -- An end without an id (an empty belt or chest whose item the inserters around it do not give, a machine that is
        -- not exported such as a lab, anything outside the selection) leaves the inserter out: pointing it at belt, chest
        -- or machine 1 would name some other entity.
        -- Only the recorder keeps an inserter that drops onto an empty belt or into an empty chest: an output belt is
        -- often empty when a build is recorded, and a recording is matched to its config by the type of what an
        -- inserter drops into, never by its id (ExportOptions).
        if not (options and options.keep_unexported_sinks and is_sink and (target.type == "belt" or target.type == "chest")) then
            return nil
        end
        target_id = 1
    end
    
    local pickup_capture
    if not is_sink and target.type == "belt" then
        local problem = target.supply_problem or target.pickup_problem
        if not target.pickup_length or not target.pickup_layout or not target.entity_type then problem = problem or "unsupported" end
        pickup_capture = {
            status = problem and "unsupported" or "supported",
            entity_type = target.entity_type, entity_name = target.name,
            reason = problem,
            model = not problem and "belt" or nil,
            model_version = not problem and (target.pickup_layout == "bend-right-upstream" and 3 or 2) or nil,
        }
    end
    local drop_capture
    if is_sink and target.type == "belt" and target.side_load_tiles then
        drop_capture = {
            status = "side-loaded", tiles = target.side_load_tiles,
        }
    end
    return {
        type = target.type,
        id = target_id,
        -- Preferred pickup lane; determined by mirroring for a supported inline underground pickup.
        near_lane = target.near_lane,
        pickup_length = not is_sink and target.pickup_length or nil,
        pickup_layout = not is_sink and target.pickup_layout or nil,
        pickup_capture = pickup_capture,
        drop_capture = drop_capture,
        belt_direction = is_sink and target.type == "belt" and target.belt_direction or nil
    }
end

-- Main Export Function

---@class ExportOptions
---@field keep_unexported_sinks boolean|nil For the recorder only: keep an inserter that drops onto a belt or into a chest that is not exported, pointing it at belt or chest 1. The sidecar never sets it.

---The two lanes of a belt in the config. A belt whose items are only on the lines of a splitter or loader lists one
---lane per item; with one item, the item goes on lane 1 beside an empty lane 2 when an exported inserter takes from the
---belt, else on both lanes, as the importer lists such a belt
---@param belt BeltData
---@param belt_id number The belt's id in the config
---@param exported {source: table}[] What export.exported_inserters gives
---@return BeltLaneData[]
function export.config_lanes(belt, belt_id, exported)
    if #belt.lanes ~= 1 then
        return belt.lanes
    end
    local lane = belt.lanes[1]
    for _, inserter in ipairs(exported) do
        if inserter.source.type == "belt" and inserter.source.id == belt_id then
            return { lane, { ingredient = nil, stack_size = lane.stack_size } }
        end
    end
    return { lane, { ingredient = lane.ingredient, ingredient_quality = lane.ingredient_quality, stack_size = lane.stack_size } }
end

---Inserters that end up in the exported config, paired with their config id (index + 1 in export order)
---@param result ExtractionResult
---@param options ExportOptions|nil
---@return {id: number, inserter: InserterData, source: table, sink: table}[]
function export.exported_inserters(result, options)
    local exported = {}
    for _, inserter in ipairs(result.inserters) do
        local source_config = resolve_target_id(inserter.source, result, false, options)
        local sink_config = resolve_target_id(inserter.sink, result, true, options)
        -- Only include inserter if both source and sink are known
        if source_config and sink_config then
            table.insert(exported, {
                id = #exported + 1,
                inserter = inserter,
                source = source_config,
                sink = sink_config
            })
        end
    end
    return exported
end

---Inserters that are left out of the exported config, each with the end it is left out for: the pickup when that has
---no id, else the drop. The target is nil when the sidecar has no type for what is at that end (the ground, a wagon).
---@param result ExtractionResult
---@param options ExportOptions|nil
---@return {inserter: InserterData, pickup: boolean, target: InserterTargetRef|nil}[]
function export.left_out_inserters(result, options)
    local left_out = {}
    for _, inserter in ipairs(result.inserters) do
        if not resolve_target_id(inserter.source, result, false, options) then
            table.insert(left_out, { inserter = inserter, pickup = true, target = inserter.source })
        elseif not resolve_target_id(inserter.sink, result, true, options) then
            table.insert(left_out, { inserter = inserter, pickup = false, target = inserter.sink })
        end
    end
    return left_out
end

---What a drill drops into, as the config's target: an exported machine, else an exported chest; nil when neither, or
---when what it mines is not known
---@param drill DrillData
---@param result ExtractionResult
---@return {type: "machine"|"chest", id: number}|nil
function export.drill_target(drill, result)
    local unit_number = drill.drop_target_unit_number
    if not unit_number or not drill.mined_item_name then
        return nil
    end
    local machine_id = result.unit_number_to_id[unit_number]
    if machine_id then
        return { type = "machine", id = machine_id }
    end
    local chest_id = result.chest_unit_number_to_id[unit_number]
    if chest_id then
        return { type = "chest", id = chest_id }
    end
    return nil
end

---The machine or container a machine that places its results itself puts them into, as the config's result_target;
---nil when the receiver is not part of the export
---@param machine MachineData
---@param result ExtractionResult
---@return {type: "machine"|"chest", id: number}|nil
function export.result_target(machine, result)
    local machine_id = machine.result_target_unit_number and result.unit_number_to_id[machine.result_target_unit_number]
    if machine_id then return { type = "machine", id = machine_id } end
    local chest_id = machine.result_target_unit_number and result.chest_unit_number_to_id[machine.result_target_unit_number]
    if chest_id then
        return { type = "chest", id = chest_id }
    end
    return nil
end

---Where an entity stands, as a plain {x, y} for the JSON (the clock generator keeps it for tools; nothing reads it); nil
---for an entity no longer valid
---@param entity LuaEntity|nil
---@return {x: number, y: number}|nil
function export.position_of(entity)
    if not entity or not entity.valid then
        return nil
    end
    return { x = entity.position.x, y = entity.position.y }
end

---Drills that are left out of the exported config: the ones that drop into nothing the export has (the ground, or an
---entity that is not exported), each with the name of what it drops into, nil for the ground, and the ones whose
---resource is not known (`no_resource`)
---@param result ExtractionResult
---@return {drill: DrillData, target_name: string|nil, no_resource: boolean}[]
function export.left_out_drills(result)
    local left_out = {}
    for _, drill in ipairs(result.drills) do
        if not export.drill_target(drill, result) then
            table.insert(left_out, { drill = drill, target_name = drill.drop_target_name, no_resource = drill.mined_item_name == nil })
        end
    end
    return left_out
end

---The product that leaves the selection and what its machines make of it per second at most, held to what the belt it
---is put on carries; nil when there is none. The window shows it and the export carries it, so both call this.
---@param result ExtractionResult
---@return SuggestedTarget|nil suggestion
---@return {belt_id: number, machines_per_second: number}|nil limit The belt and what the machines make, where the belt carries less
function export.suggested_target(result)
    local found = suggested_target.find(result.machines)
    if not found then
        return nil, nil
    end
    local machines = {}
    for i, machine in ipairs(result.machines) do
        table.insert(machines, { id = i, recipe = machine.recipe, recipe_quality = machine.recipe_quality, places_results = export.result_target(machine, result) ~= nil })
    end
    local inserters = {}
    local exported_inserters = export.exported_inserters(result)
    for _, exported in ipairs(exported_inserters) do
        table.insert(inserters, { source = exported.source, sink = exported.sink, filters = exported.inserter.filters })
    end
    local belts = {}
    for i, belt in ipairs(result.belts) do
        belts[i] = { belt_type = belt.belt_type, lanes = export.config_lanes(belt, i, exported_inserters) }
    end
    return suggested_target.held_to_belt(found, suggested_target.output_belt(found.item.name, found.item.quality, machines, inserters, belts))
end

---Convert extraction result to a clock-generator compatible config table
---@param result ExtractionResult
---@param options ExportOptions|nil
---@return table
function export.to_table(result, options)
    local output = {
        machines = {},
        drills = {
            configs = {}
        },
        inserters = {},
        belts = {},
        chests = {},
        -- nil, which leaves the key out, when the selection has no final product
        suggested_target = (export.suggested_target(result))
    }
    -- The copy spacing goes in the suggested target, which a paste makes the setpoint: an export with a setpoint of its
    -- own is taken for a build file of the site and refused. Without a suggested target it is not exported.
    if output.suggested_target and result.copy_offset then
        output.suggested_target.copy_offset = { x = result.copy_offset.x, y = result.copy_offset.y }
    end

    -- Format machines for clock-generator
    for i, machine in ipairs(result.machines) do
        table.insert(output.machines, {
            id = i,
            recipe = { name = machine.recipe, quality = machine.recipe_quality or "normal" },
            crafting_speed = machine.crafting_speed,
            productivity = machine.productivity,
            energy_consumption_bonus = machine.energy_consumption_bonus,
            position = export.position_of(machine.entity),
            -- what the machine is: the generator works out how to simulate it from the prototype, and shows its icon
            prototype = machine.name,
            quality = machine.quality,
            -- the exported container a recycler puts its results into; nil when it puts them into none the export has
            result_target = export.result_target(machine, result)
        })
    end
    
    -- Format belts for clock-generator
    -- A belt an inserter picks up from has the end of each lane (unknown where the export cannot tell which line a lane
    -- is) and the way its items pass the copies: the way of the copy spacing where the export states one, else the way
    -- every pickup piece gives where the line does not turn after it
    local spacing = output.suggested_target and output.suggested_target.copy_offset
    local spacing_way = nil
    if spacing then
        if spacing.y == 0 then
            spacing_way = spacing.x > 0 and defines.direction.east or defines.direction.west
        elseif spacing.x == 0 then
            spacing_way = spacing.y > 0 and defines.direction.south or defines.direction.north
        end
    end
    local exported_inserters = export.exported_inserters(result, options)
    for i, belt in ipairs(result.belts) do
        local lanes = {}
        for index, lane in ipairs(export.config_lanes(belt, i, exported_inserters)) do
            local line = belt.lane_lines and belt.lane_lines[index]
            local lane_end = nil
            if belt.line_ends then
                lane_end = line and belt.line_ends[line] or { kind = "unknown" }
            end
            table.insert(lanes, {
                ingredient = item(lane.ingredient, lane.ingredient_quality),
                stack_size = lane.stack_size,
                lane_end = lane_end and { kind = lane_end.kind } or nil
            })
        end

        -- a copy spacing that is not along one axis gives no way
        local flow = belt.flow_direction or nil
        if spacing and belt.line_ends then flow = spacing_way end
        table.insert(output.belts, {
            id = i,
            type = belt.belt_type,
            flow_direction = flow,
            lanes = lanes
        })
    end
    
    -- Format drills for clock-generator (different schema): a drill whose drop target is neither an exported machine
    -- nor an exported chest is left out (export.left_out_drills), as the clock generator needs what it drops into
    for _, drill in ipairs(result.drills) do
        local target = export.drill_target(drill, result)
        if target then
            table.insert(output.drills.configs, {
                id = #output.drills.configs + 1,
                type = drill.drill_type,
                mined_item_name = item(drill.mined_item_name, "normal"),
                speed_bonus = drill.speed_bonus,
                productivity = drill.productivity,
                target = target,
                position = export.position_of(drill.entity),
                direction = drill.entity.valid and drill.entity.direction or nil
            })
        end
    end
    
    -- Capture diagnostics stay outside the simulator config and refer to exported inserter IDs.
    local pickup_warnings, filter_warnings, stack_size_warnings = {}, {}, {}
    local function warn_filters(kind, id, warnings)
        for _, warning in ipairs(warnings or {}) do
            table.insert(filter_warnings, { entity_type = kind, entity_id = id, slot = warning.slot,
                item = warning.item, quality = warning.quality, comparator = warning.comparator, reason = warning.reason })
        end
    end
    -- Format inserters for clock-generator
    for _, exported in ipairs(export.exported_inserters(result, options)) do
        local inserter = exported.inserter
        local inserter_export = {
            source = exported.source,
            sink = exported.sink,
            -- The clock generator times the swing by the prototype and quality, and refuses a belt pickup by any
            -- inserter but the legendary stack inserter. Without them it would run every inserter as that one.
            prototype = inserter.inserter_type,
            quality = inserter.quality,
            stack_size = inserter.stack_size,
            position = export.position_of(inserter.entity),
            direction = inserter.entity.valid and inserter.entity.direction or nil
        }

        -- Only the filters set on the inserter itself are exported. Which items it moves is worked out by the
        -- clock generator from what its source provides and its sink accepts; guessing it here produces filters
        -- the sink does not accept.
        if #inserter.filters > 0 then
            inserter_export.filters = inserter.filters
            -- The clock generator reads filters as the items to move and refuses a blacklist, which names the items
            -- to leave. A whitelist needs no mode.
            if inserter.filter_mode == "blacklist" then
                inserter_export.filter_mode = "blacklist"
            end
        end

        table.insert(output.inserters, inserter_export)
        warn_filters("inserter", exported.id, inserter.filter_warnings)
        if inserter.unused_stack_size_override then
            table.insert(stack_size_warnings, { inserter_id = exported.id,
                override = inserter.unused_stack_size_override, stack_size = inserter.stack_size })
        end
        if exported.source.type == "belt" and (not exported.source.pickup_length or inserter.source.supply_problem) then
            table.insert(pickup_warnings, { inserter_id = exported.id,
                reason = inserter.source.supply_problem or inserter.source.pickup_problem or "unsupported" })
        end
    end
    if #pickup_warnings > 0 then output.pickup_warnings = pickup_warnings end
    if #stack_size_warnings > 0 then output.stack_size_warnings = stack_size_warnings end
    
    -- Format chests for clock-generator
    for i, chest in ipairs(result.chests) do
        warn_filters("chest", i, chest.filter_warnings)
        if chest.chest_type == "infinity-chest" then
            -- Infinity chest format
            local filters = {}
            for _, filter in ipairs(chest.item_filters) do
                table.insert(filters, {
                    item_name = item(filter.item_name, filter.quality),
                    request_count = filter.request_count
                })
            end
            table.insert(output.chests, {
                type = "infinity-chest",
                id = i,
                -- Missing filters default to [] in the config; avoid ambiguous JSON for an empty Lua table.
                item_filter = #filters > 0 and filters or nil,
                remove_unfiltered_items = chest.remove_unfiltered_items == true,
                position = chest.position
            })
        elseif chest.chest_type == "rocket-silo" then
            table.insert(output.chests, {
                type = "rocket-silo",
                id = i,
                recipe_quality = chest.recipe_quality,
                crafting_speed = chest.crafting_speed,
                productivity = chest.productivity,
                contents = item_rows(chest.contents),
                position = chest.position,
            })
        elseif chest.chest_type == "car" or chest.chest_type == "tank" or chest.chest_type == "cargo-wagon" then
            -- a car's or a tank's quality does not change its slots: only a wagon's is exported
            table.insert(output.chests, {
                type = chest.chest_type,
                id = i,
                quality = chest.chest_type == "cargo-wagon" and chest.quality or nil,
                slot_filters = item_rows(chest.slot_filters),
                contents = item_rows(chest.contents),
                position = chest.position,
            })
        else
            -- Buffer chest format
            table.insert(output.chests, {
                type = "buffer-chest",
                id = i,
                storage_size = chest.storage_size,
                item_filter = item(chest.item_filter, chest.item_filter_quality),
                prototype = chest.name,
                position = chest.position
            })
        end
    end

    if #filter_warnings > 0 then output.filter_warnings = filter_warnings end
    return output
end

---The exported inserters whose drop is marked as side-loading onto a belt downstream, for the copy window
---@param exported_table table The result of export.to_table
---@return {inserter_id: number, tiles: number}[]
function export.drop_marks(exported_table)
    local marks = {}
    for index, inserter in ipairs(exported_table.inserters) do
        local capture = inserter.sink and inserter.sink.drop_capture
        if capture then
            table.insert(marks, { inserter_id = index, tiles = capture.tiles })
        end
    end
    return marks
end

---Convert extraction result to clock-generator compatible JSON
---@param result ExtractionResult
---@return string
function export.to_json(result)
    return helpers.table_to_json(export.to_table(result))
end

return export
