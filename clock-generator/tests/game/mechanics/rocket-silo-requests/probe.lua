-- Rocket silos under a space platform's request, one silo for each of options.cells and one platform for each of options.requests
-- (cases.ts), all in one game run. The probe builds each cell on its own spot beside the build (the idle assembler the recorder
-- needs), makes the first rocket and the next 50 parts by script, puts the cell's cargo, ingredients and hands in and lets it
-- stand until options.start ticks after its own start. Every later time is counted from there.
-- Every tick from options.log_from to options.end the probe first does what the tick asks for (requests, switches, orders by
-- script) and then reads each cell. It runs before the game updates the tick's entities: row t is the state after the scripts
-- of tick t and before that tick's update, so what an update of tick t changes is first seen in row t + 1.
-- A series is written as [t, value] at its first row and at every row in which the value differs from the row before.
local entities, surface = ...
local base
for _, entity in pairs(entities) do if entity.valid then base = entity.position end end

local INPUT, CARGO = defines.inventory.crafter_input, defines.inventory.rocket_silo_rocket
local INGREDIENTS = {"rocket-fuel", "low-density-structure", "processing-unit"}
local PITCH, PER_ROW = 60, 6
local PREPARE = options.start - 150
local LIFT = 1000000

local force = game.forces["player"]
surface.create_global_electric_network()
local source = surface.create_entity({name = "electric-energy-interface", position = {base.x - 6, base.y}, force = force})
source.electric_buffer_size, source.power_production, source.energy = 1e11, 1e10, 1e11

local info = {status = {}, silo_status = {}, orders = {}, events = {}, checks = {}, cells = {}, rocket_loads = {}, start = options.start,
    force = {inserter_stack_size_bonus = force.inserter_stack_size_bonus, bulk_inserter_capacity_bonus = force.bulk_inserter_capacity_bonus,
        mining_drill_productivity_bonus = force.mining_drill_productivity_bonus, worker_robots_storage_bonus = force.worker_robots_storage_bonus,
        rocket_part_productivity = force.recipes["rocket-part"].productivity_bonus}}
for key, value in pairs(defines.entity_status) do info.status[tostring(value)] = key end
for key, value in pairs(defines.rocket_silo_status) do info.silo_status[tostring(value)] = key end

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
    chest.set_infinity_container_filter(1, {index = 1, name = item, count = 200, mode = "exactly"})
    return chest
end

local function rocket_load(item)
    local load = math.floor(LIFT / prototypes.item[item].weight)
    info.rocket_loads[item] = load
    return load
end

local cells = {}
for index, spec in ipairs(options.cells) do
    local cx = math.floor(base.x) + 60.5 + ((index - 1) % PER_ROW) * PITCH
    local cy = math.floor(base.y) + 60.5 + math.floor((index - 1) / PER_ROW) * PITCH
    surface.request_to_generate_chunks({cx, cy}, 1)
    surface.force_generate_chunk_requests()
    for _, other in pairs(surface.find_entities_filtered({area = {{cx - 19, cy - 19}, {cx + 19, cy + 19}}})) do
        if other.valid and other.type ~= "character" then other.destroy() end
    end
    local tiles = {}
    for x = -19, 18 do for y = -19, 18 do table.insert(tiles, {name = "concrete", position = {cx + x, cy + y}}) end end
    surface.set_tiles(tiles)
    local cell = {spec = spec, inserters = {}}
    if spec.drill then
        for x = -15, -5 do for y = -5, 5 do create({name = "iron-ore", position = {cx + x, cy + y}, amount = 1000000}) end end
    end
    cell.silo = create({name = "rocket-silo", position = {cx, cy}})
    cell.automatic = spec.automatic ~= nil and not (spec.automatic[1] and spec.automatic[1].on)
    cell.silo.use_transitional_requests = cell.automatic
    for k, wanted in ipairs(spec.inserters or {}) do
        infinity_chest({cx + wanted.x, cy - 6}, wanted.item or spec.item)
        local inserter = create({name = "stack-inserter", quality = "legendary", position = {cx + wanted.x, cy - 5}, direction = defines.direction.north})
        inserter.disabled_by_script = true
        cell.inserters[k] = {entity = inserter, spec = wanted}
    end
    if spec.drill then
        cell.drill = create({name = "big-mining-drill", position = {cx - 7, cy}, direction = defines.direction.east})
        cell.drill.disabled_by_script = true
        assert(cell.drill.get_module_inventory().insert({name = "speed-module-3", quality = "legendary", count = 4}) == 4)
    end
    if spec.robots then
        local port = create({name = "roboport", position = {cx + 9.5, cy - 0.5}})
        port.energy = 1e9
        check(port.insert({name = "logistic-robot", count = spec.robots.count}) == spec.robots.count, spec.name .. ": robots not put in")
        cell.provider = create({name = "passive-provider-chest", position = {cx + 7, cy + 6}})
    end
    cells[index] = cell
    info.cells[index] = {name = spec.name, unit = cell.silo.unit_number, crafting_speed = cell.silo.crafting_speed, quality = cell.silo.quality.name}
end

local platforms = {}
for index, spec in ipairs(options.requests) do
    local platform = assert(force.create_space_platform({name = spec.name, planet = "nauvis", starter_pack = "space-platform-starter-pack"}))
    local hub = assert(platform.apply_starter_pack(true))
    hub.request_missing_construction_materials = false
    local sections = hub.get_logistic_sections()
    platforms[index] = {spec = spec, hub = hub, section = sections.get_section(1) or sections.add_section(), last = {}}
end

local function ask(platform, on)
    if on then
        platform.section.set_slot(1, {value = {type = "item", name = platform.spec.item, quality = "normal", comparator = "="},
            min = platform.spec.rockets * rocket_load(platform.spec.item), import_from = "nauvis"})
    else platform.section.clear_slot(1) end
    platform.asks = on
end

local function free(inserter) inserter.entity.disabled_by_script = false end

--- the cell's cargo, slots and hands; the inserters without a tick of release are free from here on
local function prepare(cell)
    local spec, silo = cell.spec, cell.silo
    local load = rocket_load(spec.item)
    check(silo.use_transitional_requests == cell.automatic, spec.name .. ": the switch does not stand as it should")
    if spec.no_rocket then check(silo.rocket == nil, spec.name .. ": has a rocket")
    else
        check(silo.rocket_silo_status == defines.rocket_silo_status.rocket_ready, spec.name .. ": no rocket ready")
        check(silo.rocket_parts == 50, spec.name .. ": next parts not made")
    end
    if spec.cargo then check(silo.get_inventory(CARGO).insert({name = spec.item, count = spec.cargo * load}) == spec.cargo * load, spec.name .. ": cargo not put in") end
    if spec.ingredients then
        local input = silo.get_inventory(INPUT)
        for _, item in ipairs(INGREDIENTS) do
            if spec.ingredients == "full" then
                for _ = 1, 400 do if input.insert({name = item, count = 20}) == 0 then break end end
            else check(input.insert({name = item, count = spec.ingredients}) == spec.ingredients, spec.name .. ": ingredient not put in") end
        end
    end
    for _, inserter in ipairs(cell.inserters) do
        if inserter.spec.hand then
            check(inserter.entity.held_stack.set_stack({name = inserter.spec.item or spec.item, count = inserter.spec.hand}), spec.name .. ": hand not put in")
        end
        if not inserter.spec.release then free(inserter) end
    end
    if spec.robots then
        check(cell.provider.insert({name = spec.item, count = load}) == load, spec.name .. ": provider not filled")
        check(silo.logistic_network ~= nil or #surface.find_logistic_networks_by_construction_area(silo.position, force) > 0, spec.name .. ": no robots over the silo")
    end
end

local function order(cell, t)
    local ok, launched = pcall(cell.silo.launch_rocket)
    check(ok and launched, cell.spec.name .. ": launch refused at " .. t)
    table.insert(info.orders, {cell = cell.spec.name, t = t, launched = ok and launched or false})
end

local function contents(inventory)
    if not (inventory and inventory.valid) then return "none" end
    local parts = {}
    for _, content in pairs(inventory.get_contents()) do table.insert(parts, content.name .. "=" .. content.count) end
    table.sort(parts)
    return table.concat(parts, ",")
end

local function round(value) return math.floor(value * 1e6 + 0.5) / 1e6 end

local function read(cell, put)
    local silo = cell.silo
    put("status", silo.status)
    put("silo_status", silo.rocket_silo_status)
    put("parts", silo.rocket_parts)
    put("switch", silo.use_transitional_requests)
    put("cargo", contents(silo.get_inventory(CARGO)))
    put("silo_can_insert", silo.can_insert({name = cell.spec.item, count = 1}))
    local input = silo.get_inventory(INPUT)
    put("fuel", input.get_item_count("rocket-fuel"))
    local rocket = silo.rocket
    local pod = rocket and rocket.attached_cargo_pod
    put("rocket", rocket ~= nil)
    put("pod_cargo", pod and contents(pod.get_inventory(defines.inventory.cargo_unit)) or "none")
    local station = pod and pod.cargo_pod_destination.station
    put("pod_to", station and station.valid and station.surface.platform and station.surface.platform.name or "none")
    for k, inserter in ipairs(cell.inserters) do
        local entity = inserter.entity
        local held, hand = entity.held_stack, entity.held_stack_position
        put("i" .. k .. ".status", entity.status)
        put("i" .. k .. ".hand", held.valid_for_read and (held.name .. "=" .. held.count) or "")
        put("i" .. k .. ".x", round(hand.x - entity.position.x))
        put("i" .. k .. ".y", round(hand.y - entity.position.y))
    end
    if cell.drill then
        put("drill.status", cell.drill.status)
        put("drill.progress", round(cell.drill.mining_progress))
        put("drill.bonus", round(cell.drill.bonus_mining_progress))
    end
    if cell.spec.automatic then
        put("trash", contents(silo.get_inventory(defines.inventory.rocket_silo_trash)))
        -- what the silo itself asks its network for, and what robots are on their way with
        local point = silo.get_logistic_point(defines.logistic_member_index.rocket_silo_requester)
        local wanted, coming = 0, 0
        for _, filter in pairs(point and point.filters or {}) do if filter.name == cell.spec.item then wanted = wanted + filter.count end end
        for _, item in pairs(point and point.targeted_items_deliver or {}) do if item.name == cell.spec.item then coming = coming + item.count end end
        put("wanted", wanted)
        put("coming", coming)
    end
    if cell.provider then put("provider", contents(cell.provider.get_inventory(defines.inventory.chest))) end
end

local function read_platform(platform, put)
    put("asks", platform.asks or false)
    local on_the_way = 0
    for _, item in pairs(platform.hub.get_logistic_point(defines.logistic_member_index.space_platform_hub_requester).targeted_items_deliver) do
        if item.name == platform.spec.item then on_the_way = on_the_way + item.count end
    end
    put("on_the_way", on_the_way)
    put("has", platform.hub.get_item_count(platform.spec.item))
end

local started = game.tick
for _, name in ipairs({"on_rocket_launch_ordered", "on_rocket_launched", "on_cargo_pod_finished_ascending", "on_cargo_pod_delivered_cargo"}) do
    script.on_event(defines.events[name], function(event)
        local silo = event.rocket_silo
        local cell = silo and silo.valid and silo.unit_number or nil
        for _, it in ipairs(info.cells) do if it.unit == cell then cell = it.name end end
        table.insert(info.events, {name = name, t = event.tick - started - options.start, cell = cell})
    end)
end

local out = {info = info, first = options.log_from, cells = {}, platforms = {}}
local function logger(holder, log)
    holder.last = {}
    return function(name, value, t)
        if holder.last[name] == value then return end
        holder.last[name] = value
        if not log[name] then log[name] = {} end
        table.insert(log[name], {t, value})
    end
end
for _, cell in ipairs(cells) do out.cells[cell.spec.name] = {}; cell.log = logger(cell, out.cells[cell.spec.name]) end
for _, platform in ipairs(platforms) do out.platforms[platform.spec.name] = {}; platform.log = logger(platform, out.platforms[platform.spec.name]) end

script.on_nth_tick(1, function()
    local since = game.tick - started
    local t = since - options.start
    if since == 1 or since == PREPARE - 20 then for _, cell in ipairs(cells) do if not cell.spec.no_rocket then cell.silo.rocket_parts = 50 end end end
    if since == PREPARE then for _, cell in ipairs(cells) do prepare(cell) end end
    if since < PREPARE then return end
    for _, platform in ipairs(platforms) do
        for _, during in ipairs(platform.spec.during) do
            if t == during[1] then ask(platform, true) elseif t == during[2] then ask(platform, false) end
        end
    end
    for _, cell in ipairs(cells) do
        local spec = cell.spec
        for _, inserter in ipairs(cell.inserters) do if t == inserter.spec.release then free(inserter) end end
        if cell.drill and t == spec.drill.release then cell.drill.disabled_by_script = false end
        for _, change in ipairs(spec.automatic or {}) do if t == change.t then cell.silo.use_transitional_requests = change.on end end
        if spec.robots and t == spec.robots.emptied then cell.provider.get_inventory(defines.inventory.chest).clear() end
        for _, tick in ipairs(spec.wake or {}) do
            if t == tick or t == tick + 1 then
                for _, inserter in ipairs(cell.inserters) do inserter.entity.disabled_by_script = t == tick end
                if cell.drill then cell.drill.disabled_by_script = t == tick end
            end
        end
        if t == spec.script_order then order(cell, t) end
        -- the parts of the rocket after the next, long before that one is ready
        local starting = cell.silo.rocket_silo_status == defines.rocket_silo_status.launch_starting
        if starting and not cell.starting then cell.parts_at = t + options.parts_again end
        cell.starting = starting
        if t == cell.parts_at then cell.silo.rocket_parts = 50 end
    end
    if t >= options.log_from then
        for _, cell in ipairs(cells) do read(cell, function(name, value) cell.log(name, value, t) end) end
        for _, platform in ipairs(platforms) do read_platform(platform, function(name, value) platform.log(name, value, t) end) end
    end
    if t >= options["end"] then
        script.on_nth_tick(1, nil)
        for index, cell in ipairs(cells) do
            local facts = info.cells[index]
            facts.inserters = {}
            for k, inserter in ipairs(cell.inserters) do
                local entity = inserter.entity
                facts.inserters[k] = {x = inserter.spec.x, pickup = entity.pickup_target and entity.pickup_target.name or "none", drop = entity.drop_target and entity.drop_target.name or "none"}
            end
            if cell.drill then
                facts.drill = {speed_bonus = cell.drill.speed_bonus, productivity_bonus = cell.drill.productivity_bonus,
                    drop = cell.drill.drop_target and cell.drill.drop_target.name or "none"}
            end
        end
        out.last = t
        helpers.write_file("rocket-silo-requests.json", helpers.table_to_json(out), false)
    end
end)
