-- A loader and a taker at one container, one container for each of options.cells (cases.ts), all in one game run. The
-- probe builds each cell on its own spot beside the build (the idle assembler the recorder needs), all in the tick it
-- starts in. That is tick 0. Afterwards it only sets held inserters free and switches the constant combinators.
-- Every tick up to options.end it reads each cell before the game updates the tick's entities: row t is the state before
-- the update of tick t, so what that update does is first seen in row t + 1.
-- A series is written as [t, value] at its first row and at every row in which the value differs from the row before.
local entities, surface = ...
local base
for _, entity in pairs(entities) do if entity.valid then base = entity.position end end

local STORE = {["rocket-silo"] = defines.inventory.rocket_silo_rocket, ["steel-chest"] = defines.inventory.chest,
    ["car"] = defines.inventory.car_trunk, ["cargo-wagon"] = defines.inventory.cargo_wagon}
local SIDE = {north = {0, -1}, east = {1, 0}, south = {0, 1}, west = {-1, 0}}
local PITCH, PER_ROW, HALF = 32, 5, 14
local SIGNAL = {type = "virtual", name = "signal-A"}
-- a constant combinator changed before the update of tick t switches an inserter on for the update of tick t + 2
local SWITCH_DELAY = 2

local force = game.forces["player"]
surface.create_global_electric_network()
local source = surface.create_entity({name = "electric-energy-interface", position = {base.x - 6, base.y}, force = force})
source.electric_buffer_size, source.power_production, source.energy = 1e11, 1e10, 1e11

local info = {status = {}, checks = {}, cells = {}, game_version = helpers.game_version, mods = script.active_mods,
    force = {inserter_stack_size_bonus = force.inserter_stack_size_bonus, bulk_inserter_capacity_bonus = force.bulk_inserter_capacity_bonus}}
for key, value in pairs(defines.entity_status) do info.status[tostring(value)] = key end

--- a condition of the setup: every failure is kept, and the test asserts that there is none
local function check(ok, what) if not ok then table.insert(info.checks, what) end end

local function create(spec)
    spec.force = force
    local entity = surface.create_entity(spec)
    assert(entity, "could not build " .. spec.name)
    return entity
end

local function infinity_chest(position, item)
    local chest = create({name = "infinity-chest", position = position})
    chest.remove_unfiltered_items = true
    if item then chest.set_infinity_container_filter(1, {index = 1, name = item, count = 200, mode = "exactly"}) end
end

local function build_container(cell)
    local spec = cell.spec
    if spec.container == "cargo-wagon" then
        for y = -7, 9, 2 do create({name = "straight-rail", position = {cell.ox + spec.x, cell.oy + y}, direction = defines.direction.north}) end
    end
    local direction = spec.container == "car" and defines.direction.east or defines.direction.north
    cell.container = create({name = spec.container, position = {cell.ox + spec.x, cell.oy + spec.y}, direction = direction})
    cell.store = cell.container.get_inventory(STORE[spec.container])
    if spec.contents > 0 then
        check(cell.store.insert({name = spec.item, count = spec.contents}) == spec.contents, spec.name .. ": contents not put in")
    end
end

--- a constant combinator that is the inserter's circuit condition, on at first
local function switch(cell, inserter)
    local constant = create({name = "constant-combinator", position = {cell.ox + 4.5, cell.oy + 4.5}})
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

local function build_arm(cell, id)
    local arm, spec = cell.spec[id], cell.spec
    local position = {cell.ox + arm.x, cell.oy + arm.y}
    local entity = create({name = arm.prototype or "stack-inserter", quality = "legendary", position = position, direction = defines.direction[arm.takes_from]})
    if id == "taker" then
        if arm.stack < 16 then entity.inserter_stack_size_override = arm.stack end
        if options.no_takes then
            entity.use_filters = true
            entity.set_filter(1, "wood")
        end
    end
    if arm.hand then check(entity.held_stack.set_stack({name = spec.item, count = arm.hand}), spec.name .. ": " .. id .. ": hand not put in") end
    if arm.held then entity.disabled_by_script = true end
    cell.arms[id] = {spec = arm, entity = entity, gate = arm.switched and switch(cell, entity)}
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
    local cell = {spec = spec, ox = ox, oy = oy, arms = {}, last = {}, series = {}}
    -- the loader takes from the chest behind it, the taker drops into the one on its other side
    local from, to = SIDE[spec.loader.takes_from], SIDE[spec.taker.takes_from]
    infinity_chest({ox + spec.loader.x + from[1], oy + spec.loader.y + from[2]}, spec.item)
    infinity_chest({ox + spec.taker.x - to[1], oy + spec.taker.y - to[2]})
    cells[index] = cell
end
for _, cell in ipairs(cells) do
    build_container(cell)
    local first = cell.spec.last == "loader" and "taker" or "loader"
    build_arm(cell, first)
    build_arm(cell, cell.spec.last)
end

local function round(value) return math.floor(value * 1e6 + 0.5) / 1e6 end

local function read(cell, put)
    put("contents", cell.store.get_item_count(cell.spec.item))
    check(cell.store.get_item_count() == cell.store.get_item_count(cell.spec.item), cell.spec.name .. ": other items in the container")
    for id, arm in pairs(cell.arms) do
        local held, hand = arm.entity.held_stack, arm.entity.held_stack_position
        put(id .. ".status", arm.entity.status)
        put(id .. ".hand", held.valid_for_read and held.count or 0)
        put(id .. ".x", round(hand.x - arm.entity.position.x))
        put(id .. ".y", round(hand.y - arm.entity.position.y))
    end
end

local function reaches(position, name) return surface.count_entities_filtered({position = position, name = name}) == 1 end

--- what the cell is made of, and what each hand reaches
local function facts_of(cell)
    local spec, facts = cell.spec, {name = cell.spec.name, container = cell.container.name, slots = #cell.store, arms = {}}
    local position = cell.container.position
    check(math.abs(position.x - cell.ox - spec.x) < 0.01 and math.abs(position.y - cell.oy - spec.y) < 0.01, spec.name .. ": the container stands elsewhere")
    for id, arm in pairs(cell.arms) do
        local entity, name = arm.entity, spec.name .. ": " .. id
        local at, from, to = entity.position, entity.pickup_position, entity.drop_position
        facts.arms[id] = {name = entity.name, quality = entity.quality.name, unit = entity.unit_number, stack = entity.inserter_target_pickup_count,
            pickup = {round(from.x - at.x), round(from.y - at.y)}, drop = {round(to.x - at.x), round(to.y - at.y)}}
        local loads = id == "loader"
        check(reaches(loads and to or from, cell.container.name), name .. " is not at the container")
        check(reaches(loads and from or to, "infinity-chest"), name .. " is not at its chest")
        check(facts.arms[id].stack == arm.spec.stack, name .. " has a hand of " .. tostring(facts.arms[id].stack))
    end
    check((facts.arms.loader.unit > facts.arms.taker.unit) == (spec.last == "loader"), spec.name .. ": built in the other order")
    return facts
end

local started = game.tick
script.on_nth_tick(1, function()
    local t = game.tick - started
    for _, cell in ipairs(cells) do
        for _, arm in pairs(cell.arms) do
            if arm.spec.held and t == arm.spec.held - options.earlier then arm.entity.disabled_by_script = false end
            if arm.gate and t == arm.spec.switched.off - SWITCH_DELAY then arm.gate.enabled = false end
            if arm.gate and t == arm.spec.switched.on - SWITCH_DELAY - options.earlier then arm.gate.enabled = true end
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
        for index, cell in ipairs(cells) do
            info.cells[index] = facts_of(cell)
            out.cells[cell.spec.name] = cell.series
        end
        helpers.write_file("waiting-loaders.json", helpers.table_to_json(out), false)
    end
end)
