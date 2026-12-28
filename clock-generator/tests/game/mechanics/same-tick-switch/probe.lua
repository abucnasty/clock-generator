-- Two inserters, A and B, at one container or machine, switched on by decider combinators in one tick (or a tick apart), one
-- spot for each of options.cells (cases.ts), all in one game run beside the build (the idle assembler the recorder needs).
--   constant combinator (signal A, switched by the probe) -> decider (A > 0 gives E = 1) -> inserter (enabled while E > 0)
-- The probe builds a cell in steps: the constant combinators, the deciders, the wires to the deciders' inputs, the container
-- or machine, the inserters, the wires to the inserters, the inserters' conditions. cell.order says for each step
-- whether A's part comes before B's ("AB") or after it ("BA"). Everything is built in the tick the probe starts in: tick 0.
-- Every tick up to options.ticks it switches the constant combinators and then reads each cell, before the game updates the
-- tick's entities: row t is the state before the update of tick t, so what that update does is first seen in row t + 1.
local entities, surface = ...
local base
for _, entity in pairs(entities) do if entity.valid then base = entity.position end end

local PITCH, PER_ROW, HALF = 20, 8, 10
local PLATE, GEAR = "iron-plate", "iron-gear-wheel"
local SIG_A = {type = "virtual", name = "signal-A"}
local SIG_E = {type = "virtual", name = "signal-E"}
local W = defines.wire_connector_id

-- where A and B stand, what the place holds when both fill and take (`full`) or both take (`one_hand`)
local SITES = {
    chest = {name = "steel-chest", x = 0.5, y = 0.5, a = -0.5, b = 1.5, inventory = defines.inventory.chest, item = PLATE, full = 4800, one_hand = 16},
    wagon = {name = "cargo-wagon", x = 1, y = 0.5, a = -0.5, b = 2.5, inventory = defines.inventory.cargo_wagon, item = PLATE, full = 4000},
    machine = {name = "assembling-machine-3", x = 0.5, y = 0.5, a = -1.5, b = 2.5, inventory = defines.inventory.crafter_output, item = GEAR, full = 12, one_hand = 12},
}

local force = game.forces["player"]
surface.create_global_electric_network()
local source = surface.create_entity({name = "electric-energy-interface", position = {base.x - 6, base.y}, force = force})
source.electric_buffer_size, source.power_production, source.energy = 1e11, 1e10, 1e11

local info = {game_version = helpers.game_version, mods = script.active_mods, status = {}, checks = {}, cells = {}}
for key, value in pairs(defines.entity_status) do info.status[tostring(value)] = key end

--- a condition of the setup: every failure is kept, and the test asserts that there is none
local function check(ok, what) if not ok then table.insert(info.checks, what) end end

local function create(spec)
    spec.force = force
    local entity = surface.create_entity(spec)
    assert(entity, "could not build " .. spec.name)
    return entity
end

local function connect(from, output, to, input)
    assert(from.get_wire_connector(output, true).connect_to(to.get_wire_connector(input, true), false, defines.wire_origin.player), "no wire")
end

--- the sides of a step in its order
local function sides(cell, step) if cell.spec.order[step] == "BA" then return {"B", "A"} end return {"A", "B"} end

local function build_constant(cell, y)
    local constant = create({name = "constant-combinator", position = {cell.ox - 5.5, cell.oy + y}})
    local gate = constant.get_or_create_control_behavior()
    local section = gate.get_section(1) or gate.add_section()
    section.set_slot(1, {value = {type = SIG_A.type, name = SIG_A.name, quality = "normal"}, min = 1})
    gate.enabled = false
    return {entity = constant, gate = gate}
end

local function build_decider(cell, y)
    local decider = create({name = "decider-combinator", position = {cell.ox - 3, cell.oy + y}, direction = defines.direction.east})
    decider.get_or_create_control_behavior().parameters = {
        conditions = {{first_signal = SIG_A, comparator = ">", constant = 0}},
        outputs = {{signal = SIG_E, copy_count_from_input = false, constant = 1}},
    }
    return decider
end

local function infinity_chest(position, item)
    local chest = create({name = "infinity-chest", position = position})
    chest.remove_unfiltered_items = true
    if item then chest.set_infinity_container_filter(1, {index = 1, name = item, count = 200, mode = "exactly"}) end
end

local ROW_OF = {A = -3.5, B = -5.5}

local function build(cell)
    local spec, site = cell.spec, SITES[cell.spec.site]
    -- the switches: one constant combinator, or one each where the two are switched on a tick apart
    cell.constant = {A = build_constant(cell, ROW_OF.A)}
    cell.constant.B = spec.apart ~= 0 and build_constant(cell, ROW_OF.B) or cell.constant.A
    cell.decider = {}
    if spec.deciders == 1 then
        cell.decider.A = build_decider(cell, ROW_OF.A)
        cell.decider.B = cell.decider.A
        connect(cell.constant.A.entity, W.circuit_red, cell.decider.A, W.combinator_input_red)
    else
        for _, side in ipairs(sides(cell, "deciders")) do cell.decider[side] = build_decider(cell, ROW_OF[side]) end
        for _, side in ipairs(sides(cell, "input")) do
            connect(cell.constant[side].entity, W.circuit_red, cell.decider[side], W.combinator_input_red)
        end
    end

    if spec.site == "wagon" then
        for y = -7, 9, 2 do create({name = "straight-rail", position = {cell.ox + site.x, cell.oy + y}, direction = defines.direction.north}) end
    end
    local place = create({name = site.name, position = {cell.ox + site.x, cell.oy + site.y}, direction = defines.direction.north,
        recipe = spec.site == "machine" and GEAR or nil})
    if spec.site == "machine" and not place.get_recipe() then place.set_recipe(GEAR) end
    cell.place, cell.store = place, place.get_inventory(site.inventory)
    local contents = spec.a == "fill" and site.full or site.one_hand
    check(cell.store.insert({name = site.item, count = contents}) == contents, spec.name .. ": contents not put in")

    -- the outer chests: a supply for an inserter that fills, a sink for one that takes
    infinity_chest({cell.ox + site.a - 1, cell.oy + site.y}, spec.a == "fill" and PLATE or nil)
    infinity_chest({cell.ox + site.b + 1, cell.oy + site.y})
    cell.arm = {}
    for _, side in ipairs(sides(cell, "build")) do
        -- an inserter's direction names the side it takes from
        local direction = (side == "B" or spec.a == "fill") and defines.direction.west or defines.direction.east
        cell.arm[side] = create({name = "stack-inserter", quality = "legendary", direction = direction,
            position = {cell.ox + (side == "A" and site.a or site.b), cell.oy + site.y}})
    end
    for _, side in ipairs(sides(cell, "wire")) do connect(cell.decider[side], W.combinator_output_red, cell.arm[side], W.circuit_red) end
    for _, side in ipairs(sides(cell, "set")) do
        local behavior = cell.arm[side].get_or_create_control_behavior()
        behavior.circuit_enable_disable = true
        behavior.circuit_condition = {first_signal = SIG_E, comparator = ">", constant = 0}
    end
end

local cells = {}
-- rails stand on even tiles only
local even_x, even_y = 2 * math.floor(base.x / 2), 2 * math.floor(base.y / 2)
for index, spec in ipairs(options.cells) do
    local ox = even_x + 40 + ((index - 1) % PER_ROW) * PITCH
    local oy = even_y + 40 + math.floor((index - 1) / PER_ROW) * PITCH
    surface.request_to_generate_chunks({ox, oy}, 2)
    surface.force_generate_chunk_requests()
    for _, other in pairs(surface.find_entities_filtered({area = {{ox - HALF, oy - HALF}, {ox + HALF, oy + HALF}}})) do
        if other.valid and other.type ~= "character" then other.destroy() end
    end
    local tiles = {}
    for x = -HALF, HALF - 1 do for y = -HALF, HALF - 1 do table.insert(tiles, {name = "concrete", position = {ox + x, oy + y}}) end end
    surface.set_tiles(tiles)
    cells[index] = {spec = spec, ox = ox, oy = oy, log = {}}
end
for _, cell in ipairs(cells) do build(cell) end

local function reaches(position, name) return surface.count_entities_filtered({position = position, name = name}) == 1 end

--- what the cell is made of; the numbers of the deciders and the inserters say in which order they were built
local function facts_of(cell)
    local spec, site, facts = cell.spec, SITES[cell.spec.site], {name = cell.spec.name, inserters = {}, deciders = {}}
    for _, side in ipairs({"A", "B"}) do
        local arm, fills = cell.arm[side], side == "A" and spec.a == "fill"
        local name = spec.name .. ": " .. side
        facts.inserters[side], facts.deciders[side] = arm.unit_number, cell.decider[side].unit_number
        check(reaches(fills and arm.drop_position or arm.pickup_position, site.name), name .. " is not at its " .. site.name)
        check(reaches(fills and arm.pickup_position or arm.drop_position, "infinity-chest"), name .. " is not at its chest")
        check(arm.inserter_target_pickup_count == 16, name .. " has a hand of " .. tostring(arm.inserter_target_pickup_count))
    end
    check((facts.inserters.A < facts.inserters.B) == (spec.order.build == "AB"), spec.name .. ": the inserters are not built in the cell's order")
    check(spec.deciders == 1 and facts.deciders.A == facts.deciders.B
        or spec.deciders == 2 and facts.deciders.A ~= facts.deciders.B and (facts.deciders.A < facts.deciders.B) == (spec.order.deciders == "AB"),
        spec.name .. ": the deciders are not built in the cell's order")
    return facts
end

local function signal_at(entity, connector, signal)
    local network = entity.get_circuit_network(connector)
    return network and network.get_signal(signal) or 0
end

info.columns = {"t"}
for _, side in ipairs({"a", "b"}) do
    for _, name in ipairs({"gate", "input", "output", "signal", "disabled", "status", "hand"}) do table.insert(info.columns, side .. "." .. name) end
end
for _, name in ipairs({"stock", "plates", "machine"}) do table.insert(info.columns, name) end

local function read(cell, t)
    local row = {t}
    for _, side in ipairs({"A", "B"}) do
        local decider, arm = cell.decider[side], cell.arm[side]
        local held = arm.held_stack
        table.insert(row, cell.constant[side].gate.enabled and 1 or 0)
        table.insert(row, signal_at(decider, W.combinator_input_red, SIG_A))
        table.insert(row, signal_at(decider, W.combinator_output_red, SIG_E))
        table.insert(row, signal_at(arm, W.circuit_red, SIG_E))
        table.insert(row, arm.get_control_behavior().disabled and 1 or 0)
        table.insert(row, arm.status or -1)
        table.insert(row, held.valid_for_read and held.count or 0)
    end
    local machine = cell.spec.site == "machine"
    table.insert(row, cell.store.get_item_count(SITES[cell.spec.site].item))
    table.insert(row, machine and cell.place.get_inventory(defines.inventory.crafter_input).get_item_count(PLATE) or 0)
    table.insert(row, machine and cell.place.status or -1)
    table.insert(cell.log, row)
end

local started = game.tick
script.on_nth_tick(1, function()
    local t = game.tick - started
    for _, cell in ipairs(cells) do
        if t == options.switch_at then cell.constant.A.gate.enabled = true end
        if t == options.switch_at + cell.spec.apart then cell.constant.B.gate.enabled = true end
        read(cell, t)
    end
    if t >= options.ticks then
        script.on_nth_tick(1, nil)
        local out = {info = info, cells = {}}
        for index, cell in ipairs(cells) do
            info.cells[index] = facts_of(cell)
            out.cells[cell.spec.name] = cell.log
        end
        helpers.write_file("same-tick-switch.json", helpers.table_to_json(out), false)
    end
end)
