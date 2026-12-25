-- Several fillers at one container, one container for each of options.cells (cases.ts), all in one game run. The probe
-- builds each cell on its own spot beside the build (the idle assembler the recorder needs), the parts in the order they
-- are listed, all in the tick it starts in. That is tick 0, and nothing but a filler's hold is touched afterwards.
-- Every tick up to options.end it reads each cell before the game updates the tick's entities: row t is the state before
-- the update of tick t, so what that update does is first seen in row t + 1.
-- A series is written as [t, value] at its first row and at every row in which the value differs from the row before.
local entities, surface = ...
local base
for _, entity in pairs(entities) do if entity.valid then base = entity.position end end

local STORE = {["rocket-silo"] = defines.inventory.rocket_silo_rocket, ["steel-chest"] = defines.inventory.chest, ["car"] = defines.inventory.car_trunk}
local BEHIND = {north = {0, -1}, east = {1, 0}, south = {0, 1}, west = {-1, 0}}
local PITCH, PER_ROW, HALF = 60, 4, 24

local force = game.forces["player"]
surface.create_global_electric_network()
local source = surface.create_entity({name = "electric-energy-interface", position = {base.x - 6, base.y}, force = force})
source.electric_buffer_size, source.power_production, source.energy = 1e11, 1e10, 1e11

local info = {status = {}, checks = {}, cells = {}, game_version = helpers.game_version, mods = script.active_mods,
    force = {inserter_stack_size_bonus = force.inserter_stack_size_bonus, bulk_inserter_capacity_bonus = force.bulk_inserter_capacity_bonus,
        belt_stack_size_bonus = force.belt_stack_size_bonus, mining_drill_productivity_bonus = force.mining_drill_productivity_bonus}}
for key, value in pairs(defines.entity_status) do info.status[tostring(value)] = key end

--- a condition of the setup: every failure is kept, and the test asserts that there is none
local function check(ok, what) if not ok then table.insert(info.checks, what) end end

--- the force of the cell that is being built
local owner = force
local function create(spec)
    spec.force = owner
    local entity = surface.create_entity(spec)
    assert(entity, "could not build " .. spec.name)
    return entity
end

local function infinity_chest(position, item)
    local chest = create({name = "infinity-chest", position = position})
    chest.remove_unfiltered_items = true
    if item then chest.set_infinity_container_filter(1, {index = 1, name = item, count = 200, mode = "exactly"}) end
end

local build = {}

function build.container(cell, part, at)
    local container = create({name = cell.spec.container, position = at, direction = part.direction and defines.direction[part.direction]})
    cell.container, cell.store = container, container.get_inventory(STORE[cell.spec.container])
    for _, content in ipairs(cell.spec.contents or {}) do
        check(cell.store.insert({name = content[1], count = content[2]}) == content[2], cell.spec.name .. ": contents not put in")
    end
    return container
end

function build.drill(_, part, at)
    local drill = create({name = "big-mining-drill", position = at, direction = defines.direction[part.direction]})
    assert(drill.get_module_inventory().insert({name = "speed-module-3", quality = "legendary", count = 4}) == 4)
    return drill
end

local function inserter(part, at)
    local entity = create({name = "stack-inserter", quality = part.quality or "legendary", position = at, direction = defines.direction[part.direction]})
    if part.hand then check(entity.held_stack.set_stack({name = part.item, count = part.hand}), part.id .. ": hand not put in") end
    if part.held then entity.disabled_by_script = true end
    return entity
end
function build.filler(_, part, at) return inserter(part, at) end
function build.taker(_, part, at) return inserter(part, at) end

--- a cell with a mining productivity of its own gets a force of its own, with the inserter bonuses of the save, and its own power
local function force_of(index, spec, ox, oy)
    if not spec.productivity then return force end
    local own = game.create_force("filler-cell-" .. index)
    own.inserter_stack_size_bonus, own.bulk_inserter_capacity_bonus = force.inserter_stack_size_bonus, force.bulk_inserter_capacity_bonus
    own.belt_stack_size_bonus, own.mining_drill_productivity_bonus = force.belt_stack_size_bonus, spec.productivity
    owner = own
    local power = create({name = "electric-energy-interface", position = {ox - 20, oy - 20}})
    power.electric_buffer_size, power.power_production, power.energy = 1e11, 1e10, 1e11
    return own
end

--- an empty spot of concrete around a place
local function clear(ox, oy)
    surface.request_to_generate_chunks({ox, oy}, 2)
    surface.force_generate_chunk_requests()
    for _, other in pairs(surface.find_entities_filtered({area = {{ox - HALF, oy - HALF}, {ox + HALF, oy + HALF}}})) do
        if other.valid and other.type ~= "character" then other.destroy() end
    end
    local tiles = {}
    for x = -HALF, HALF - 1 do for y = -HALF, HALF - 1 do table.insert(tiles, {name = "concrete", position = {ox + x, oy + y}}) end end
    surface.set_tiles(tiles)
end

--- the middle of the spot with this number
local function spot(index)
    return math.floor(base.x) + 60 + ((index - 1) % PER_ROW) * PITCH, math.floor(base.y) + 60 + math.floor((index - 1) / PER_ROW) * PITCH
end

local cells = {}
for index, spec in ipairs(options.cells) do
    local ox, oy = spot(index)
    clear(ox, oy)
    owner = force_of(index, spec, ox, oy)
    cells[index] = {spec = spec, force = owner, ox = ox, oy = oy, parts = {}, last = {}, series = {}}
    -- the ore and the chests at the inserters' far ends stand before the cell's parts
    for _, part in ipairs(spec.parts) do
        if part.ore then
            for x = part.ore[1], part.ore[3] do for y = part.ore[2], part.ore[4] do
                create({name = part.item, position = {ox + x + 0.5, oy + y + 0.5}, amount = 1000000})
            end end
        end
        if part.kind == "filler" or part.kind == "taker" then
            -- a filler takes from the chest behind it, a taker drops into the one on its other side
            local side, sign = BEHIND[part.direction], part.kind == "filler" and 1 or -1
            infinity_chest({ox + part.x + sign * side[1], oy + part.y + sign * side[2]}, part.kind == "filler" and part.item or nil)
        end
    end
end
for index, cell in ipairs(cells) do
    owner = cell.force
    local facts = {name = cell.spec.name, container = cell.spec.container, productivity = cell.spec.productivity and owner.mining_drill_productivity_bonus, built = {}}
    for k, part in ipairs(cell.spec.parts) do
        local entity = build[part.kind](cell, part, {cell.ox + part.x, cell.oy + part.y})
        cell.parts[k] = {spec = part, entity = entity, mined = {}}
        facts.built[k] = {id = part.id, name = entity.name, quality = entity.quality.name, unit = entity.unit_number,
            x = entity.position.x - cell.ox, y = entity.position.y - cell.oy}
        check(k == 1 or entity.unit_number > facts.built[k - 1].unit, cell.spec.name .. ": " .. part.id .. " is not built after the part before it")
        check(math.abs(facts.built[k].x - part.x) < 0.01 and math.abs(facts.built[k].y - part.y) < 0.01, cell.spec.name .. ": " .. part.id .. " stands elsewhere")
    end
    info.cells[index] = facts
end

owner = force
--- drills that only stand there, built in the order of the case, and the entity number of each in a blueprint of them. The numbers alone are written
local numbered = {}
for index, spec in ipairs(options.numbered or {}) do
    local ox, oy = spot(#cells + index)
    clear(ox, oy)
    local group = {name = spec.name, units = {}, area = {{ox - HALF, oy - HALF}, {ox + HALF, oy + HALF}}}
    for _, id in ipairs(spec.order) do
        local place = spec.places[id]
        group.units[create({name = "electric-mining-drill", position = {ox - 16 + place[1], oy - 10 + place[2]}}).unit_number] = id
    end
    numbered[index] = group
end

--- the ids of a build in the order of their entity numbers
local function entity_numbers(group)
    local inventory = game.create_inventory(1)
    inventory.insert({name = "blueprint"})
    local mapping, ids = inventory[1].create_blueprint({surface = surface, force = force, area = group.area}), {}
    for number, entity in pairs(mapping) do ids[number] = group.units[entity.unit_number] or entity.name end
    check(#ids == table_size(group.units) and table_size(mapping) == #ids, group.name .. ": the blueprint does not hold the drills alone")
    inventory.destroy()
    return table.concat(ids)
end
for index, group in ipairs(numbered) do
    info.numbered = info.numbered or {}
    info.numbered[index] = {name = group.name, when_built = entity_numbers(group)}
end

local function contents(inventory)
    local parts = {}
    for _, content in pairs(inventory.get_contents()) do table.insert(parts, content.name .. "=" .. content.count) end
    table.sort(parts)
    return table.concat(parts, ",")
end

local function round(value) return math.floor(value * 1e6 + 0.5) / 1e6 end

local function read(cell, put)
    put("contents", contents(cell.store))
    put("container.status", cell.container.status)
    for _, part in ipairs(cell.parts) do
        local id, entity = part.spec.id, part.entity
        if part.spec.kind == "drill" then
            -- a drill has a target only while it mines: every one it ever had is kept for the checks of the setup
            if entity.mining_target then part.mined[entity.mining_target.name] = true end
            put(id .. ".status", entity.status)
            put(id .. ".progress", round(entity.mining_progress))
            put(id .. ".bonus", round(entity.bonus_mining_progress))
        elseif part.spec.kind ~= "container" then
            local held, hand = entity.held_stack, entity.held_stack_position
            put(id .. ".status", entity.status)
            put(id .. ".hand", held.valid_for_read and (held.name .. "=" .. held.count) or "")
            put(id .. ".x", round(hand.x - entity.position.x))
            put(id .. ".y", round(hand.y - entity.position.y))
        end
    end
end

local function reaches(position, name) return surface.count_entities_filtered({position = position, name = name}) == 1 end

--- what each part is tied to, once every part has worked
local function audit(cell, facts)
    local name = cell.spec.name
    for k, part in ipairs(cell.parts) do
        local entity, built, id = part.entity, facts.built[k], name .. ": " .. part.spec.id
        if part.spec.kind == "drill" then
            built.speed_bonus, built.productivity_bonus = entity.speed_bonus, entity.productivity_bonus
            built.mines = part.mined[part.spec.item] and part.spec.item or "none"
            check(built.mines == part.spec.item and table_size(part.mined) == 1, id .. " does not mine its own ore alone")
            built.drops_into = entity.drop_target and entity.drop_target.name or "none"
            check(entity.drop_target == cell.container, id .. " does not drop into the container")
            check(math.abs(entity.speed_bonus - 5) < 1e-6, id .. " has speed bonus " .. entity.speed_bonus)
            local ores = {}
            for _, ore in pairs(surface.find_entities_filtered({type = "resource", position = entity.position, radius = 12})) do
                local reach = entity.prototype.get_mining_drill_radius(entity.quality)
                if math.abs(ore.position.x - entity.position.x) < reach and math.abs(ore.position.y - entity.position.y) < reach then ores[ore.name] = true end
            end
            check(ores[part.spec.item] and table_size(ores) == 1, id .. " reaches other ore than its own")
        elseif part.spec.kind ~= "container" then
            local filler = part.spec.kind == "filler"
            built.takes_from = entity.pickup_target and entity.pickup_target.name or "none"
            built.drops_into = entity.drop_target and entity.drop_target.name or "none"
            built.stack = entity.inserter_target_pickup_count
            -- the game names an inserter's targets only once it has needed them, so the places it reaches are checked
            check(reaches(filler and entity.drop_position or entity.pickup_position, cell.container.name), id .. " is not at the container")
            check(reaches(filler and entity.pickup_position or entity.drop_position, "infinity-chest"), id .. " is not at its chest")
            check(built.stack == 16, id .. " has a hand of " .. tostring(built.stack))
        end
    end
end

--- a container built full: in the tick before its taker starts, it is full still and every filler waits with items
local function check_waiting(cell)
    local name = cell.spec.name
    check(cell.store.get_item_count() == cell.spec.contents[1][2] and not cell.store.can_insert({name = cell.spec.contents[1][1], count = 1}), name .. ": not full")
    for _, part in ipairs(cell.parts) do
        local kind, id = part.spec.kind, name .. ": " .. part.spec.id
        if kind == "drill" or kind == "filler" then
            check(part.entity.status == defines.entity_status.waiting_for_space_in_destination, id .. " does not wait")
        end
        if kind == "filler" then check(part.entity.held_stack.valid_for_read and part.entity.held_stack.count == 16, id .. " has no full hand") end
    end
end

local started = game.tick
script.on_nth_tick(1, function()
    local t = game.tick - started
    for _, cell in ipairs(cells) do
        -- the row in which the first items are there: they were dropped in the tick before. A container that holds items
        -- when it is built counts from tick 0
        if not cell.first_drop and cell.store.get_item_count() > 0 then cell.first_drop = cell.spec.contents and 0 or t - 1 end
        for _, part in ipairs(cell.parts) do
            if cell.spec.contents and part.spec.held and t == part.spec.held - 1 then check_waiting(cell) end
            if part.spec.held and cell.first_drop and t == cell.first_drop + part.spec.held then part.entity.disabled_by_script = false end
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
        for index, group in ipairs(numbered) do info.numbered[index].at_the_end = entity_numbers(group) end
        for index, cell in ipairs(cells) do
            audit(cell, info.cells[index])
            check(cell.first_drop, cell.spec.name .. ": nothing was dropped")
            if options.rows then out.cells[cell.spec.name] = cell.series end
        end
        helpers.write_file("rocket-silo-fillers.json", helpers.table_to_json(out), false)
    end
end)
