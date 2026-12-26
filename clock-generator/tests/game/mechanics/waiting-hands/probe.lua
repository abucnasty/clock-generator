-- Builds every cell of options.cells (cases.ts) on its own spot, all in one tick (tick 0), and reads them in every tick.
-- Row t is read before the game updates tick t, after the probe's own changes: what that update does is first seen in row t + 1.
-- A series holds [t, value] at row 0 and at every change.
local entities, surface = ...
local base
for _, entity in pairs(entities) do if entity.valid then base = entity.position end end
local WEST, EAST, HALF, PITCH, PER_ROW = 26, 14, 14, {x = 44, y = 32}, 8
local SIDE = {north = {0, -1}, east = {1, 0}, south = {0, 1}, west = {-1, 0}}
local LETTER = {["iron-plate"] = "A", ["copper-plate"] = "B", ["steel-plate"] = "C", ["copper-cable"] = "G"}
local SIGNAL = {type = "virtual", name = "signal-A"}
-- a constant combinator changed before the update of tick t switches an inserter for the update of tick t + 2
local SWITCH_DELAY = 2
local player = game.forces["player"]
surface.create_global_electric_network()
local source = surface.create_entity({name = "electric-energy-interface", position = {base.x - 6, base.y}, force = player})
source.electric_buffer_size, source.power_production, source.energy = 1e11, 1e10, 1e11
local single = game.create_force("single-items")
single.inserter_stack_size_bonus = player.inserter_stack_size_bonus
single.bulk_inserter_capacity_bonus = player.bulk_inserter_capacity_bonus
single.recipes["electronic-circuit"].enabled = true
local info = {status = {}, checks = {}, cells = {}, game_version = helpers.game_version, mods = script.active_mods}
for key, value in pairs(defines.entity_status) do info.status[tostring(value)] = key end
local function check(ok, what) if not ok then table.insert(info.checks, what) end end
local function create(cell, spec)
    spec.force = cell.force
    spec.position = {cell.ox + spec.position[1], cell.oy + spec.position[2]}
    local entity = surface.create_entity(spec)
    assert(entity, cell.spec.name .. ": could not build " .. spec.name)
    return entity
end
local function build_container(cell, spec)
    if spec.name == "cargo-wagon" then
        for y = -7, 9, 2 do create(cell, {name = "straight-rail", position = {spec.x, y}, direction = defines.direction.north}) end
    end
    local entity = create(cell, {name = spec.name, position = {spec.x, spec.y}, direction = defines.direction.north})
    check(entity.position.x == cell.ox + spec.x and entity.position.y == cell.oy + spec.y, cell.spec.name .. ": the container stands elsewhere")
    local store = entity.get_inventory(spec.name == "cargo-wagon" and defines.inventory.cargo_wagon or defines.inventory.chest)
    for _, content in ipairs(spec.contents) do
        store.insert({name = content[1], count = content[2]})
    end
    cell.container, cell.store = entity, store
end
local function build_belt(cell, spec)
    for tile = 0, spec.tiles - 1 do
        cell.pieces[tile] = create(cell, {name = spec.name, position = {0.5 - tile, 0.5}, direction = defines.direction.east})
    end
    for _, stacks in ipairs(spec.stacks) do
        for place = stacks.from, stacks.to, 64 do
            local tile = math.floor(place / 256)
            local line = cell.pieces[tile].get_transport_line(stacks.lane)
            line.insert_at((place - tile * 256) / 256, {name = stacks.item, count = 1}, 1)
        end
    end
end
local function build_machine(cell, spec)
    local entity = create(cell, {name = "assembling-machine-2", position = {spec.x, spec.y}, recipe = "electronic-circuit"})
    if not entity.get_recipe() then entity.set_recipe("electronic-circuit") end
    local input, output = entity.get_inventory(defines.inventory.crafter_input), entity.get_inventory(defines.inventory.crafter_output)
    if spec.plates > 0 then input.insert({name = "iron-plate", count = spec.plates}) end
    if spec.made then output.insert({name = "electronic-circuit", count = spec.made}) end
    table.insert(cell.machines, {id = spec.id, spec = spec, entity = entity, input = input, output = output})
end
local function build_chest(cell, arm)
    local side, at_container = SIDE[arm.takes_from], cell.spec.container
    local sign = arm.hand and 1 or ((at_container or arm.once) and -1)
    if not sign then return end
    local chest = create(cell, {name = at_container and "infinity-chest" or "steel-chest", position = {arm.x + sign * side[1], arm.y + sign * side[2]}})
    if at_container then
        chest.remove_unfiltered_items = true
        if arm.source then chest.set_infinity_container_filter(1, {index = 1, name = arm.source, count = 200, mode = "exactly"}) end
    end
end
local function switch(cell, inserter)
    local place = cell.spec.container and {4.5, 4.5} or {0.5, 6.5}
    local constant = create(cell, {name = "constant-combinator", position = place})
    local gate = constant.get_or_create_control_behavior()
    local section = gate.get_section(1) or gate.add_section()
    section.set_slot(1, {value = {type = SIGNAL.type, name = SIGNAL.name, quality = "normal"}, min = 1})
    gate.enabled = true
    local red = defines.wire_connector_id.circuit_red
    assert(constant.get_wire_connector(red, true).connect_to(inserter.get_wire_connector(red, true)), "could not wire the inserter")
    local behavior = inserter.get_or_create_control_behavior()
    behavior.circuit_enable_disable = true
    behavior.circuit_condition = {first_signal = SIGNAL, comparator = ">", constant = 0}
    return gate
end
local function build_arm(cell, spec)
    local entity = create(cell, {name = "stack-inserter", quality = spec.quality, position = {spec.x, spec.y}, direction = defines.direction[spec.takes_from]})
    if spec.stack < 16 then entity.inserter_stack_size_override = spec.stack end
    if spec.filter then
        entity.use_filters = true
        entity.set_filter(1, spec.filter)
    end
    if spec.hand then entity.held_stack.set_stack({name = spec.hand[1], count = spec.hand[2]}) end
    local held = entity.held_stack
    check((held.valid_for_read and held.name) == (spec.hand and spec.hand[1] or false), cell.spec.name .. ": " .. spec.id .. ": another item in the hand")
    if spec.held then entity.disabled_by_script = true end
    table.insert(cell.arms, {id = spec.id, spec = spec, entity = entity, gate = spec.switched and switch(cell, entity)})
end
local cells = {}
local even_x, even_y = 2 * math.floor(base.x / 2), 2 * math.floor(base.y / 2)
for index, spec in ipairs(options.cells) do
    local ox = even_x + 60 + ((index - 1) % PER_ROW) * PITCH.x
    local oy = even_y + 40 + math.floor((index - 1) / PER_ROW) * PITCH.y
    surface.request_to_generate_chunks({ox, oy}, 2)
    surface.force_generate_chunk_requests()
    for _, other in pairs(surface.find_entities_filtered({area = {{ox - WEST, oy - HALF}, {ox + EAST, oy + HALF}}})) do
        if other.valid and other.type ~= "character" then other.destroy() end
    end
    local tiles = {}
    for x = -WEST, EAST - 1 do for y = -HALF, HALF - 1 do table.insert(tiles, {name = "concrete", position = {ox + x, oy + y}}) end end
    surface.set_tiles(tiles)
    cells[index] = {spec = spec, ox = ox, oy = oy, force = spec.belt and single or player, pieces = {}, machines = {}, arms = {}, last = {}, series = {}}
end
for _, cell in ipairs(cells) do
    local spec = cell.spec
    if spec.container then build_container(cell, spec.container) else build_belt(cell, spec.belt) end
    for _, arm in ipairs(spec.arms) do build_chest(cell, arm) end
    for _, machine in ipairs(spec.machines or {}) do build_machine(cell, machine) end
    for _, arm in ipairs(spec.arms) do build_arm(cell, arm) end
end
-- SHARED: round, lane_of and joins_of of ../waiting-inserters/probe.lua, put in by the test
local function read(cell, put)
    if cell.store then for _, item in ipairs({"iron-plate", "copper-plate", "steel-plate"}) do put("contents." .. item, cell.store.get_item_count(item)) end end
    if cell.spec.belt then for lane = 1, 2 do put("lane" .. lane, lane_of(cell, lane)) put("joins" .. lane, joins_of(cell, lane)) end end
    for _, machine in ipairs(cell.machines) do
        put(machine.id .. ":A", machine.input.get_item_count("iron-plate"))
        put(machine.id .. ":G", machine.input.get_item_count("copper-cable"))
        put(machine.id .. ":made", machine.output.get_item_count("electronic-circuit"))
        put(machine.id .. ".status", machine.entity.status)
    end
    for _, arm in ipairs(cell.arms) do
        local held, hand = arm.entity.held_stack, arm.entity.held_stack_position
        put(arm.id .. ".status", arm.entity.status)
        put(arm.id .. ".hand", held.valid_for_read and held.count or 0)
        put(arm.id .. ".x", round(hand.x - arm.entity.position.x))
        put(arm.id .. ".y", round(hand.y - arm.entity.position.y))
    end
end
local function facts_of(cell)
    local facts = {name = cell.spec.name, arms = {}, machines = {}}
    local function at(position)
        for _, entity in pairs(surface.find_entities_filtered({position = position})) do
            if entity == cell.container then return "container" end
            for _, machine in ipairs(cell.machines) do if entity == machine.entity then return machine.id end end
            for tile, piece in pairs(cell.pieces) do if entity == piece then return "tile " .. tile end end
            if entity.type == "container" or entity.type == "infinity-container" then return "chest" end
        end
        return "nothing"
    end
    for _, arm in ipairs(cell.arms) do
        local entity = arm.entity
        local here, from, to = entity.position, entity.pickup_position, entity.drop_position
        facts.arms[arm.id] = {quality = entity.quality.name, unit = entity.unit_number, stack = entity.inserter_target_pickup_count, from = at(from), to = at(to),
            pickup = {round(from.x - here.x), round(from.y - here.y)}, drop = {round(to.x - here.x), round(to.y - here.y)}}
    end
    for _, machine in ipairs(cell.machines) do
        facts.machines[machine.id] = {unit = machine.entity.unit_number, recipe = machine.entity.get_recipe().name}
    end
    return facts
end
for index, cell in ipairs(cells) do info.cells[index] = facts_of(cell) end
local started = game.tick
script.on_nth_tick(1, function()
    local t = game.tick - started
    for _, cell in ipairs(cells) do
        for _, machine in ipairs(cell.machines) do
            local raise = machine.spec.raise
            if raise and t == raise.tick then machine.input.insert({name = "iron-plate", count = raise.plates}) end
        end
        for _, arm in ipairs(cell.arms) do
            if arm.spec.held and t == arm.spec.held then arm.entity.disabled_by_script = false end
            local held = arm.entity.held_stack
            if arm.spec.once and held.valid_for_read and held.count == arm.spec.stack then arm.entity.disabled_by_script = true end
            if arm.gate and t == arm.spec.switched.off - SWITCH_DELAY then arm.gate.enabled = false end
            if arm.gate and t == arm.spec.switched.on - SWITCH_DELAY then arm.gate.enabled = true end
        end
        read(cell, function(name, value)
            if value ~= nil and cell.last[name] ~= value then
                cell.last[name] = value
                cell.series[name] = cell.series[name] or {}
                table.insert(cell.series[name], {t, value})
            end
        end)
    end
    if t >= options["end"] then
        script.on_nth_tick(1, nil)
        local out = {info = info, first = 0, last = t, cells = {}}
        for _, cell in ipairs(cells) do out.cells[cell.spec.name] = cell.series end
        helpers.write_file("waiting-hands.json", helpers.table_to_json(out), false)
    end
end)
