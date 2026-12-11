-- fixture is the original hand-written import layout with an isolated pipe per cell.
local trace = "fluid-capacity.ndjson"
local function emit(row)
    helpers.write_file(trace, helpers.table_to_json(row) .. "\n", true)
end

local function translated(position, offset)
    return {x = position.x + offset, y = position.y}
end

local function make_chains()
    local surface = game.create_surface("fluid-rate-capacity", {width = 192, height = 64})
    surface.generate_with_lab_tiles = true
    surface.request_to_generate_chunks({0, 0}, 2)
    surface.force_generate_chunk_requests()
    local force = game.create_force("fluid-rate-capacity")
    local chains = {}
    for i, plan in ipairs(fixture.chains) do
        local chain = {name = plan.name, offset = (2 * i - 3) * 32, entities = {}, ids = {}}
        chains[#chains + 1] = chain
        local function place(definition)
            local entity = assert(surface.create_entity{
                name = definition.name, position = translated(definition.position, chain.offset),
                direction = definition.direction or defines.direction.north, mirror = definition.mirror or false,
                quality = definition.quality or "normal", force = force,
            }, plan.name .. ": couldn't place #" .. definition.entity_number)
            local unit = assert(entity.unit_number, plan.name .. ": missing native unit number")
            chain.entities[#chain.entities + 1] = {entity = entity, definition = definition}
            chain.ids[unit] = definition.entity_number
        end
        local tiles = {}
        for _, tile in ipairs(plan.blueprint.tiles or {}) do
            tiles[#tiles + 1] = {name = tile.name, position = translated(tile.position, chain.offset)}
        end
        if #tiles > 0 then surface.set_tiles(tiles, true, false, false, false) end
        for _, definition in ipairs(plan.blueprint.entities) do place(definition) end
        local control = fixture.control
        place{entity_number = control.entity_number, name = control.prototype, position = control.position, quality = control.quality}
        for _, row in ipairs(chain.entities) do
            local definition = row.definition
            if definition.recipe then
                force.recipes[definition.recipe].enabled = true
                row.entity.set_recipe(definition.recipe, definition.recipe_quality or "normal")
                -- A foundry without a recipe has its fluid boxes off and is placed facing north; turn it once the recipe is set.
                local direction = definition.direction or defines.direction.north
                if row.entity.direction ~= direction then row.entity.direction = direction end
                assert(row.entity.direction == direction, plan.name .. ": #" .. definition.entity_number .. " faces "
                    .. row.entity.direction .. ", expected " .. direction)
                assert(row.entity.mirroring == (definition.mirror or false), plan.name .. ": #" .. definition.entity_number .. " mirror differs")
            end
        end
    end
    return chains
end

local function segment(entity, index)
    if entity.has_fluid_segment(index) then
        return entity.get_fluid_segment_id(index), entity.get_fluid_segment_capacity(index)
    end
end

local function read_box(chain, entity, index)
    local id, capacity = segment(entity, index)
    local filter = entity.get_fluid_filter(index)
    local row = {index = index, capacity = entity.get_fluid_capacity(index),
        segment_id = id, segment_capacity = capacity, filter = filter and filter.name,
        ports = {}, neighbours = {}}
    local neighbours = entity.get_fluid_box_neighbours(index) or {}
    for _, neighbour in pairs(neighbours) do
        local number = assert(chain.ids[neighbour.entity.unit_number], chain.name .. ": neighbour outside cell")
        row.neighbours[#row.neighbours + 1] = {entity_number = number, index = neighbour.index}
    end
    for _, port in ipairs(entity.get_fluid_box_pipe_connections(index) or {}) do
        local target = port.target
        local entry = {
            position = translated(port.position, -chain.offset),
            target_position = translated(port.target_position, -chain.offset),
            flow = port.flow_direction,
            kind = port.connection_type == "normal" and "surface" or port.connection_type,
            target_fluidbox_index = port.target_fluidbox_index,
        }
        if target then
            entry.target = assert(chain.ids[target.unit_number], chain.name .. ": pipe target outside cell")
            -- A recipe box can lack a segment ID of its own. Query the attached storage
            -- through each live port using the matching FluidStorageIndex neighbour.
            for _, neighbour in pairs(neighbours) do
                if neighbour.entity.unit_number == target.unit_number then
                    assert(not entry.target_index, chain.name .. ": ambiguous target storage")
                    entry.target_index = neighbour.index
                    entry.segment_id, entry.segment_capacity = segment(target, neighbour.index)
                end
            end
        end
        row.ports[#row.ports + 1] = entry
    end
    return row
end

local function read_entity(chain, entity, number)
    local row = {
        entity_number = number, unit = entity.unit_number, prototype = entity.name, quality = entity.quality.name,
        position = translated(entity.position, -chain.offset), direction = entity.direction, boxes = {},
    }
    if entity.type == "assembling-machine" then
        local recipe, recipe_quality = entity.get_recipe()
        row.mirror = entity.mirroring
        row.recipe = recipe and recipe.name
        row.recipe_quality = recipe and (recipe_quality and recipe_quality.name or "normal")
        row.crafting_speed = entity.crafting_speed
        row.raw_productivity = entity.productivity_bonus
        row.recipe_productivity = recipe and recipe.productivity_bonus
        row.productivity = recipe and 100 * math.min(recipe.prototype.maximum_productivity,
            row.raw_productivity + row.recipe_productivity)
        local input = entity.get_inventory(defines.inventory.crafter_input)
        local output = entity.get_output_inventory()
        row.solids = (input and input.get_item_count() or 0) + (output and output.get_item_count() or 0)
    end
    for index = 1, entity.fluids_count do
        row.boxes[#row.boxes + 1] = read_box(chain, entity, index)
    end
    return row
end

local function snapshot(chains, offset)
    local result = {kind = "snapshot", offset = offset, tick = game.tick, chains = {}}
    for _, chain in ipairs(chains) do
        local rows = {name = chain.name, entities = {}}
        result.chains[#result.chains + 1] = rows
        for _, row in ipairs(chain.entities) do
            rows.entities[#rows.entities + 1] = read_entity(chain, row.entity, row.definition.entity_number)
        end
    end
    emit(result)
end

local function checked(action)
    local ok, failure = xpcall(action, debug.traceback)
    if not ok then emit{kind = "stop", tick = game.tick, reason = failure} end
end

checked(function()
    emit{kind = "header", mods = script.active_mods}
    local chains = make_chains()
    local placed_at = game.tick
    snapshot(chains, 0)
    script.on_nth_tick(1, function()
        local offset = game.tick - placed_at
        if offset < fixture.settled_after then return end
        script.on_nth_tick(1, nil)
        checked(function() snapshot(chains, offset) end)
    end)
end)
