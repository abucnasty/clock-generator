-- Inserters that wait at a belt or at a container, one cell for each of options.cells (cases.ts), all in one game run. The
-- probe builds every cell on its own spot beside the build (the idle assembler the recorder needs), all in the tick it
-- starts in. That is tick 0. Afterwards it only sets held inserters free, stops the ones that take a single hand, and puts
-- on the stacks a cell asks for in a later tick.
-- Every tick up to options.end it reads each cell before the game updates the tick's entities: row t is the state before
-- the update of tick t, so what that update does is first seen in row t + 1.
-- A series is written as [t, value] at its first row and at every row in which the value differs from the row before.
local entities, surface = ...
local base
for _, entity in pairs(entities) do if entity.valid then base = entity.position end end

local STORE = {["steel-chest"] = defines.inventory.chest, ["infinity-chest"] = defines.inventory.chest, ["car"] = defines.inventory.car_trunk,
    ["tank"] = defines.inventory.car_trunk, ["cargo-wagon"] = defines.inventory.cargo_wagon}
local KIND = {["legendary stack"] = {"stack-inserter", "legendary"}, ["rare stack"] = {"stack-inserter", "rare"},
    ["normal stack"] = {"stack-inserter", "normal"}, ["normal plain"] = {"inserter", "normal"}}
local PITCH, PER_ROW, WEST, EAST, HALF = {x = 44, y = 28}, 6, 26, 14, 12
local LETTER = {}
for letter, item in pairs(options.items) do LETTER[item] = letter end

local player = game.forces["player"]
surface.create_global_electric_network()
local source = surface.create_entity({name = "electric-energy-interface", position = {base.x - 6, base.y}, force = player})
source.electric_buffer_size, source.power_production, source.energy = 1e11, 1e10, 1e11

local info = {status = {}, checks = {}, cells = {}, game_version = helpers.game_version, mods = script.active_mods, belt_stack = {},
    force = {inserter_stack_size_bonus = player.inserter_stack_size_bonus, bulk_inserter_capacity_bonus = player.bulk_inserter_capacity_bonus}}
for key, value in pairs(defines.entity_status) do info.status[tostring(value)] = key end

--- a condition of the setup: every failure is kept, and the test asserts that there is none
local function check(ok, what) if not ok then table.insert(info.checks, what) end end

-- a force for each belt stack size, with the other bonuses of the player's
local FORCES = {}
local function force_of(stack)
    local made = FORCES[stack]
    if not made then
        made = game.create_force("belt-stack-" .. stack)
        made.inserter_stack_size_bonus = player.inserter_stack_size_bonus
        made.bulk_inserter_capacity_bonus = player.bulk_inserter_capacity_bonus
        made.belt_stack_size_bonus = stack - 1
        info.belt_stack[tostring(stack)] = made.belt_stack_size_bonus + 1
        FORCES[stack] = made
    end
    return made
end

local function create(cell, spec)
    spec.force = cell.force
    spec.position = {cell.ox + spec.position[1], cell.oy + spec.position[2]}
    local entity = surface.create_entity(spec)
    assert(entity, cell.spec.name .. ": could not build " .. spec.name)
    return entity
end

local function build_box(cell, id, box)
    local name = box.supply and "infinity-chest" or box.name or "steel-chest"
    if name == "cargo-wagon" then
        for y = -7, 9, 2 do create(cell, {name = "straight-rail", position = {box.x, y}, direction = defines.direction.north}) end
    end
    local direction = (name == "car" or name == "tank") and defines.direction.east or defines.direction.north
    local entity = create(cell, {name = name, position = {box.x, box.y}, direction = direction})
    local position = entity.position
    check(math.abs(position.x - cell.ox - box.x) < 0.01 and math.abs(position.y - cell.oy - box.y) < 0.01, cell.spec.name .. ": " .. id .. " stands elsewhere")
    local store = entity.get_inventory(STORE[name])
    if box.supply then
        entity.set_infinity_container_filter(1, {index = 1, name = options.items[box.supply], count = 200, mode = "exactly"})
    else
        local slots = box.slots or {}
        for k, slot in ipairs(slots) do check(store[k].set_stack({name = options.items[slot[1]], count = slot[2]}), cell.spec.name .. ": " .. id .. ": slot not filled") end
        if box.rest then
            local item = options.items[box.rest]
            for k = #slots + 1, #store do check(store[k].set_stack({name = item, count = prototypes.item[item].stack_size}), cell.spec.name .. ": " .. id .. ": slot not filled") end
        end
    end
    cell.boxes[id] = {entity = entity, store = store, supply = box.supply}
end

local function build_arm(cell, id, arm)
    local kind = KIND[arm.kind]
    local entity = create(cell, {name = kind[1], quality = kind[2], position = {arm.x, arm.y}, direction = defines.direction[arm.takes_from]})
    entity.inserter_stack_size_override = arm.stack
    if arm.filter then
        entity.use_filters = true
        entity.set_filter(1, options.items[arm.filter])
    end
    if arm.hand then check(entity.held_stack.set_stack({name = options.items[arm.hand[1]], count = arm.hand[2]}), cell.spec.name .. ": " .. id .. ": hand not put in") end
    if arm.held then entity.disabled_by_script = true end
    table.insert(cell.arms, {id = id, spec = arm, entity = entity})
end

--- tile 0 is the one at the end of the line, and a place on a piece is the distance to the end of that piece
local function put_on(cell, stacks)
    for place = stacks.from, stacks.to, 64 do
        local tile = math.floor(place / 256)
        local count = stacks.item == "A" and 1 or cell.spec.belt.stack
        local line = cell.pieces[tile].get_transport_line(stacks.lane)
        check(line.insert_at((place - tile * 256) / 256, {name = options.items[stacks.item], count = count}, count), cell.spec.name .. ": no stack put on at " .. place)
    end
end

local cells = {}
-- rails stand on even tiles only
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
    cells[index] = {spec = spec, ox = ox, oy = oy, force = force_of(spec.belt and spec.belt.stack or 1), pieces = {}, boxes = {}, arms = {}, last = {}, series = {}}
end
for _, cell in ipairs(cells) do
    local belt = cell.spec.belt
    if belt then
        for tile = 0, belt.tiles - 1 do
            cell.pieces[tile] = create(cell, {name = belt.name, position = {0.5 - tile, 0.5}, direction = defines.direction.east})
        end
        for _, stacks in ipairs(belt.stacks) do put_on(cell, stacks) end
    end
    for id, box in pairs(cell.spec.boxes) do build_box(cell, id, box) end
    -- the arms come as a list: a table read from JSON does not keep the order of its keys
    for _, arm in ipairs(cell.spec.arms) do build_arm(cell, arm.id, arm) end
end

local function round(value) return math.floor(value * 1e6 + 0.5) / 1e6 end

--- a lane as groups of equal stacks a quarter tile apart, from the end of the line on: "<place><item><items in a stack>x<stacks>"
local function lane_of(cell, lane)
    local found = {}
    for tile = 0, cell.spec.belt.tiles - 1 do
        for _, detailed in pairs(cell.pieces[tile].get_transport_line(lane).get_detailed_contents()) do
            table.insert(found, {place = tile * 256 + math.floor(detailed.position * 256 + 0.5), what = (LETTER[detailed.stack.name] or "?") .. detailed.stack.count})
        end
    end
    table.sort(found, function(a, b) return a.place < b.place end)
    local groups, group = {}, nil
    for _, stack in ipairs(found) do
        if group and group.what == stack.what and stack.place == group.place + 64 * group.n then
            group.n = group.n + 1
        else
            group = {place = stack.place, what = stack.what, n = 1}
            table.insert(groups, group)
        end
    end
    local words = {}
    for _, g in ipairs(groups) do table.insert(words, g.place .. g.what .. "x" .. g.n) end
    return table.concat(words, " ")
end

--- a digit for each two neighbouring tiles of a lane, from the end of the line on: 1 when the game holds both as one line
local function joins_of(cell, lane)
    local digits = {}
    for tile = 1, cell.spec.belt.tiles - 1 do
        digits[tile] = cell.pieces[tile - 1].get_transport_line(lane).line_equals(cell.pieces[tile].get_transport_line(lane)) and "1" or "0"
    end
    return table.concat(digits)
end

local function read(cell, put)
    if cell.spec.belt then for lane = 1, 2 do put("lane" .. lane, lane_of(cell, lane)) put("joins" .. lane, joins_of(cell, lane)) end end
    for id, box in pairs(cell.boxes) do
        if not box.supply then for letter, item in pairs(options.items) do put(id .. ":" .. letter, box.store.get_item_count(item)) end end
    end
    for _, arm in ipairs(cell.arms) do
        local held, hand = arm.entity.held_stack, arm.entity.held_stack_position
        put(arm.id .. ".status", arm.entity.status)
        put(arm.id .. ".hand", held.valid_for_read and held.count or 0)
        put(arm.id .. ".x", round(hand.x - arm.entity.position.x))
        put(arm.id .. ".y", round(hand.y - arm.entity.position.y))
    end
end

--- what each hand reaches
local function facts_of(cell)
    local facts = {name = cell.spec.name, slots = {}, arms = {}}
    for id, box in pairs(cell.boxes) do facts.slots[id] = #box.store end
    local function at(position)
        for id, box in pairs(cell.boxes) do
            if surface.count_entities_filtered({position = position, name = box.entity.name}) == 1 then
                for _, entity in pairs(surface.find_entities_filtered({position = position, name = box.entity.name})) do
                    if entity == box.entity then return id end
                end
            end
        end
        for tile, piece in pairs(cell.pieces) do
            if math.abs(piece.position.x - position.x) < 0.5 and math.abs(piece.position.y - position.y) < 0.5 then return "tile " .. tile end
        end
        return "nothing"
    end
    for _, arm in ipairs(cell.arms) do
        local entity = arm.entity
        local here, from, to = entity.position, entity.pickup_position, entity.drop_position
        facts.arms[arm.id] = {name = entity.name, quality = entity.quality.name, unit = entity.unit_number, stack = entity.inserter_target_pickup_count,
            from = at(from), to = at(to), pickup = {round(from.x - here.x), round(from.y - here.y)}, drop = {round(to.x - here.x), round(to.y - here.y)}}
    end
    return facts
end

for index, cell in ipairs(cells) do info.cells[index] = facts_of(cell) end
local started = game.tick
script.on_nth_tick(1, function()
    local t = game.tick - started
    for _, cell in ipairs(cells) do
        local later = cell.spec.belt and cell.spec.belt.later
        if later and t == later.tick then for _, stacks in ipairs(later.stacks) do put_on(cell, stacks) end end
        for _, arm in ipairs(cell.arms) do
            if arm.spec.held and t == arm.spec.held then arm.entity.disabled_by_script = false end
            local held = arm.entity.held_stack
            if arm.spec.once and held.valid_for_read and held.count == arm.spec.stack then arm.entity.disabled_by_script = true end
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
        helpers.write_file("waiting-inserters.json", helpers.table_to_json(out), false)
    end
end)
