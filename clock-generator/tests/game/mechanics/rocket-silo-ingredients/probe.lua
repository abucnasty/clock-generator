-- Rocket silos that make parts, each with its own inserters: with how many of an ingredient left an inserter starts a new
-- hand, how high the slot rises, and what the hands do when the silo has made both rockets. options.cases lists the silos
-- (SiloCase in cases.ts). The script builds them beside the build (the idle assembler the recorder needs) and touches a
-- silo again only where its case says so: `scripted` ingredients; in tick options.source_on the late sources, the slots and
-- the hands, and a tick later the cargo; with `wake`, in options.empty_at the slots and in options.wake_at the inserters.
-- Every value is read every tick for options.ticks ticks. A log keeps only the ticks in which the value changes, as
-- {tick, value}; a progress bar keeps {tick, value, step} and goes on by the step every tick (within 1e-7), so every tick
-- can be read back.
local entities, surface = ...
local base
for _, entity in pairs(entities) do if entity.valid then base = entity.position end end

local INGREDIENTS = {"rocket-fuel", "low-density-structure", "processing-unit"}
local PITCH, PER_ROW = 20, 7
--- the tick in which the setup is checked
local SETUP = 5
local PLACES = {[1] = {0}, [4] = {-3, -1, 1, 3}, [9] = {-4, -3, -2, -1, 0, 1, 2, 3, 4}}
local direction, inventory = defines.direction, defines.inventory
local player = game.forces["player"]

local function names_of(values)
    local names = {}
    for name, value in pairs(values) do names[tostring(value)] = name end
    return names
end
local info = {version = script.active_mods["base"], status = names_of(defines.entity_status),
    silo_status = names_of(defines.rocket_silo_status), cases = {}, errors = {}, set = {},
    force = {bulk_inserter_capacity_bonus = player.bulk_inserter_capacity_bonus, belt_stack_size_bonus = player.belt_stack_size_bonus}}
local function check(ok, message) if not ok then table.insert(info.errors, message) end end

--- a force of its own for each rocket part productivity, with the player's inserters and belts
local forces = {}
local function force_of(productivity)
    if forces[productivity] then return forces[productivity] end
    local force = productivity == 0 and player or game.create_force("rocket-parts-" .. #game.forces)
    for _, key in ipairs({"inserter_stack_size_bonus", "bulk_inserter_capacity_bonus", "belt_stack_size_bonus"}) do force[key] = player[key] end
    force.recipes["rocket-part"].enabled = true
    force.recipes["rocket-part"].productivity_bonus = productivity
    forces[productivity] = force
    return force
end

local function put_modules(entity, modules)
    for _, module in ipairs(modules) do
        local put = entity.get_module_inventory().insert({name = module.name, quality = module.quality, count = module.count})
        check(put == module.count, "no room for " .. module.name)
    end
end

--- the game says a loader's container only after a tick: a loader that has another one then is built again the other way
local loaders = {}
local function loader(create, kind, chest, x, y)
    local row = {chest = chest, way = direction.east}
    function row.build() row.entity = create("turbo-loader", x, y, {direction = row.way, type = kind}) end
    row.build()
    table.insert(loaders, row)
end
local function turn_loaders()
    for _, row in ipairs(loaders) do
        if row.entity.loader_container ~= row.chest then
            row.entity.destroy()
            row.way = direction.west
            row.build()
        end
    end
end
local function check_loaders()
    for _, row in ipairs(loaders) do
        local entity, container = row.entity, row.entity.loader_container
        check(container == row.chest, string.format("loader (%s) at %.1f, %.1f, direction %d: container %s, chest at %.1f, %.1f", entity.loader_type,
            entity.position.x, entity.position.y, entity.direction, container and container.name or "none", row.chest.position.x, row.chest.position.y))
    end
end

local function build(spec, index)
    local cx = math.floor(base.x) + 20.5 + (index % PER_ROW) * PITCH
    local cy = math.floor(base.y) + 20.5 + math.floor(index / PER_ROW) * PITCH
    local force = force_of(spec.productivity or 0)
    surface.request_to_generate_chunks({cx, cy}, 1)
    surface.force_generate_chunk_requests()
    for _, other in pairs(surface.find_entities_filtered({area = {{cx - 10, cy - 10}, {cx + 10, cy + 10}}})) do
        if other.valid and other.type ~= "character" then other.destroy() end
    end
    local tiles = {}
    for dx = -10, 9 do for dy = -10, 9 do table.insert(tiles, {name = "lab-dark-1", position = {cx + dx, cy + dy}}) end end
    surface.set_tiles(tiles)
    local function create(name, dx, dy, more)
        local request = {name = name, position = {cx + dx, cy + dy}, force = force}
        for key, value in pairs(more or {}) do request[key] = value end
        return assert(surface.create_entity(request), "could not build " .. name .. " of " .. spec.name)
    end
    local power = create("electric-energy-interface", -6.5, -8.5)
    power.electric_buffer_size, power.power_production, power.energy = 1e10, 1e8, 1e10
    create("substation", -8.5, -8.5, {quality = "legendary"})
    create("substation", 8.5, 8.5, {quality = "legendary"})
    local silo = create("rocket-silo", 0, 0, {quality = spec.quality})
    put_modules(silo, spec.modules)
    if spec.beacons then
        for k = 1, spec.beacons.count do put_modules(create("beacon", k * 4 - 6, 7), spec.beacons.modules) end
    end
    local input = silo.get_inventory(inventory.crafter_input)
    if spec.stock then
        for _, name in ipairs(INGREDIENTS) do check(input.insert({name = name, count = spec.stock}) == spec.stock, spec.name .. ": stock") end
    end
    local run = {spec = spec, silo = silo, input = input, inserters = {}, sources = {}, given = 0, log = {inserters = {}}}
    for _, feed in ipairs(spec.feeds) do
        --- a place beside the silo: `along` its side, `out` from its middle
        local function at(along, out)
            if feed.side == "north" then return along, -out elseif feed.side == "west" then return -out, along else return out, along end
        end
        local places = PLACES[feed.inserters]
        local chests = {}
        if feed.source == "chest" then
            for k, along in ipairs(places) do chests[k] = create("steel-chest", at(along, 6)) end
            table.insert(run.sources, {feed = feed, chests = chests})
        else
            -- only on the north side
            local chest = create("infinity-chest", -7, -6)
            chest.remove_unfiltered_items = true
            loader(create, "output", chest, -5.5, -6)
            for along = -4, 4 do
                local belt = create("turbo-transport-belt", along, -6, {direction = direction.east})
                if along == 0 then run.belt = belt end
            end
            if feed.source == "moving-belt" then
                local sink = create("infinity-chest", 7, -6)
                sink.remove_unfiltered_items = true
                loader(create, "input", sink, 5.5, -6)
            end
            table.insert(run.sources, {feed = feed, chest = chest})
        end
        local first = #run.inserters
        for turn = 1, #places do
            local k = feed.build_order and feed.build_order[turn] or turn
            local x, y = at(places[k], 5)
            local entity = create("stack-inserter", x, y, {direction = direction[feed.side], quality = "legendary"})
            run.inserters[first + k] = {entity = entity, feed = feed, place = k, built = turn, source = chests[k]}
        end
    end
    return run
end

local function open_source(source)
    if source.chest then
        source.chest.set_infinity_container_filter(1, {name = source.feed.item, count = 1000, mode = "exactly"})
    else
        for _, chest in ipairs(source.chests) do chest.insert({name = source.feed.item, count = 10000}) end
    end
end

local runs = {}
for index, spec in ipairs(options.cases) do
    local run = build(spec, index - 1)
    runs[index] = run
    for _, source in ipairs(run.sources) do if not source.feed.late then open_source(source) end end
end

--- keeps a value's changes; `linear` also keeps a value that goes on by the same step every tick as one entry
local function keep(log, key, t, value, linear)
    local entries = log[key]
    if not entries then entries = {}; log[key] = entries end
    local last = entries[#entries]
    if last then
        if linear then
            if math.abs(last[2] + last[3] * (t - last[1]) - value) <= 1e-7 then return end
            if last[3] == 0 and t == last[1] + 1 then last[3] = value - last[2]; return end
        elseif last[2] == value then return end
    end
    entries[#entries + 1] = linear and {t, value, 0} or {t, value}
end

local function describe()
    for index, run in ipairs(runs) do
        local spec, silo = run.spec, run.silo
        local recipe = silo.get_recipe()
        local data = {name = spec.name, crafting_speed = silo.crafting_speed, productivity_bonus = silo.productivity_bonus,
            recipe = recipe and recipe.name, energy_required = recipe and recipe.prototype.energy, ingredients = {}, stacks = {},
            parts_required = silo.prototype.rocket_parts_required, inserters = {}}
        for _, it in ipairs(recipe and recipe.prototype.ingredients or {}) do
            data.ingredients[it.name] = it.amount
            data.stacks[it.name] = prototypes.item[it.name].stack_size
        end
        -- the game may cut a beacon's percent another way
        check(math.abs(silo.crafting_speed - spec.speed) < (spec.beacons and 0.01 or 1e-6), spec.name .. ": speed " .. silo.crafting_speed)
        check(silo.is_connected_to_electric_network(), spec.name .. ": the silo has no power")
        for k, row in ipairs(run.inserters) do
            local entity = row.entity
            local pickup, drop = entity.pickup_target, entity.drop_target
            check(drop == silo, spec.name .. ": inserter " .. k .. " does not drop into the silo")
            check(pickup and (row.source == nil and pickup.type == "transport-belt" or pickup == row.source), spec.name .. ": inserter " .. k .. " has another source")
            check(entity.is_connected_to_electric_network(), spec.name .. ": inserter " .. k .. " has no power")
            data.inserters[k] = {item = row.feed.item, source = row.feed.source, place = row.place, built = row.built,
                x = entity.position.x - silo.position.x, y = entity.position.y - silo.position.y, unit_number = entity.unit_number}
        end
        info.cases[index] = data
    end
end

local function belt_key(belt)
    local parts = {}
    for line = 1, 2 do
        for _, it in pairs(belt.get_transport_line(line).get_detailed_contents()) do
            parts[#parts + 1] = it.unique_id .. "@" .. string.format("%.4f", it.position)
        end
    end
    return table.concat(parts, ",")
end

--- what the script does to a silo in the tick of the late sources
local function intervene(run)
    local spec, set = run.spec, {}
    if spec.slots == "full" then
        for _, name in ipairs(INGREDIENTS) do
            repeat until run.input.insert({name = name, count = 20}) == 0
        end
    elseif spec.slots then
        for name, count in pairs(spec.slots) do check(run.input.insert({name = name, count = count}) == count, spec.name .. ": slots") end
    end
    for _, row in ipairs(run.inserters) do
        if row.feed.hand then row.entity.held_stack.set_stack({name = row.feed.item, count = row.feed.hand}) end
    end
    for _, name in ipairs(INGREDIENTS) do set[name] = run.input.get_item_count(name) end
    for _, source in ipairs(run.sources) do if source.feed.late then open_source(source) end end
    info.set[spec.name] = set
end

--- the cargo is filled after the hands: a full hand has not reached the silo yet
local function fill_cargo(run)
    for k, row in ipairs(run.inserters) do
        local held = row.entity.held_stack
        check(held.valid_for_read and held.count == row.feed.hand, run.spec.name .. ": hand " .. k .. " before the cargo is full")
    end
    local put = run.silo.get_inventory(inventory.rocket_silo_rocket).insert({name = "iron-plate", count = 2000})
    check(put == 1000, run.spec.name .. ": cargo " .. put)
end

--- no inserter can sleep through this: the first is switched off for a tick, the second is built anew, the third stays
local function wake(run, t)
    local first, second = run.inserters[1], run.inserters[2]
    first.entity.disabled_by_script = t == options.wake_at
    if t ~= options.wake_at then return end
    local old = second.entity
    local request = {name = old.name, position = old.position, direction = old.direction, quality = old.quality, force = old.force}
    old.destroy()
    second.entity = assert(surface.create_entity(request))
end

local function sample(run, t)
    local silo, log = run.silo, run.log
    keep(log, "status", t, silo.status)
    keep(log, "silo_status", t, silo.rocket_silo_status)
    keep(log, "crafting_speed", t, silo.crafting_speed)
    keep(log, "parts", t, silo.rocket_parts)
    keep(log, "finished", t, silo.products_finished)
    keep(log, "progress", t, silo.crafting_progress, true)
    keep(log, "bonus", t, silo.bonus_progress, true)
    for _, name in ipairs(INGREDIENTS) do keep(log, name, t, run.input.get_item_count(name)) end
    local cargo = silo.get_inventory(inventory.rocket_silo_rocket)
    keep(log, "cargo", t, cargo and cargo.get_item_count() or 0)
    if run.belt then
        local key = belt_key(run.belt)
        keep(log, "belt_items", t, run.belt.get_item_count())
        keep(log, "belt_moved", t, run.belt_key ~= nil and run.belt_key ~= key and 1 or 0)
        run.belt_key = key
    end
    for k, row in ipairs(run.inserters) do
        local entity, held = row.entity, row.entity.held_stack
        local mine = log.inserters[k]
        if not mine then mine = {}; log.inserters[k] = mine end
        keep(mine, "status", t, entity.status)
        keep(mine, "hand", t, held.valid_for_read and held.count or 0)
        if held.valid_for_read then check(held.name == row.feed.item, run.spec.name .. ": a hand of " .. held.name) end
        -- the hand from the inserter's middle, in 1/256 of a tile
        local at = entity.held_stack_position
        keep(mine, "x", t, math.floor((at.x - entity.position.x) * 256 + 0.5))
        keep(mine, "y", t, math.floor((at.y - entity.position.y) * 256 + 0.5))
    end
end

local started = game.tick
script.on_nth_tick(1, function()
    local t = game.tick - started
    if t == 2 then turn_loaders() end
    if t == SETUP then check_loaders(); describe() end
    if t == options.source_on then for _, run in ipairs(runs) do intervene(run) end end
    for _, run in ipairs(runs) do
        local spec = run.spec
        if spec.full_cargo and t == options.source_on + 1 then fill_cargo(run) end
        if spec.wake and t == options.empty_at then run.input.clear() end
        if spec.wake and (t == options.wake_at or t == options.wake_at + 1) then wake(run, t) end
        if spec.scripted and run.given < spec.scripted and run.input.get_item_count("rocket-fuel") < 10 then
            local count = math.min(10, spec.scripted - run.given)
            for _, name in ipairs(INGREDIENTS) do check(run.input.insert({name = name, count = count}) == count, spec.name .. ": supply") end
            run.given = run.given + count
        end
        sample(run, t)
    end
    -- a wrong setup ends the run at once, with everything that is wrong
    if (#info.errors > 0 and t >= SETUP) or t >= options.ticks then
        script.on_nth_tick(1, nil)
        local out = {info = info, ticks = t, finished = #info.errors == 0 and t >= options.ticks, logs = {}}
        for _, run in ipairs(runs) do out.logs[run.spec.name] = run.log end
        helpers.write_file("rocket-silo-ingredients.json", helpers.table_to_json(out), false)
    end
end)
