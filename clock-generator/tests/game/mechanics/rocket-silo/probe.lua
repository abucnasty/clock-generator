-- Rocket silos through a launch, one silo for each of options.cells (cases.ts), all in one game run. The probe builds each
-- cell on its own spot beside the build (the idle assembler the recorder needs), makes the first rocket and the next 50
-- parts by script, puts the cell's cargo, ingredients and hands in, lets it stand, and orders the launch by script
-- options.order ticks after its start. Every later time is counted from the order.
-- Every tick from options.log_from to options.end the probe first does what the tick asks for (the order included) and then
-- reads each cell. It runs before the game updates the tick's entities: row t is the state after the scripts of tick t and
-- before that tick's update, so what an update of tick t changes is first seen in row t + 1.
-- A series is written as [t, value] at its first row and at every row in which the value differs from the row before.
local entities, surface = ...
local base
for _, entity in pairs(entities) do if entity.valid then base = entity.position end end

local INPUT, CARGO = defines.inventory.crafter_input, defines.inventory.rocket_silo_rocket
local UNIT = defines.inventory.rocket_silo_attached_cargo_unit
local INGREDIENTS = {"rocket-fuel", "low-density-structure", "processing-unit"}
local PITCH, PER_ROW = 40, 5
local PREPARE = options.order - 240

local force = game.forces["player"]
-- +70%: the drills' rate stays far below what would fill the cargo during a launch
force.mining_drill_productivity_bonus = 0.7
if options.part_productivity then force.recipes["rocket-part"].productivity_bonus = options.part_productivity end
surface.create_global_electric_network()
local source = surface.create_entity({name = "electric-energy-interface", position = {base.x - 6, base.y}, force = force})
source.electric_buffer_size, source.power_production, source.energy = 1e11, 1e10, 1e11

local info = {status = {}, silo_status = {}, orders = {}, events = {}, checks = {}, cells = {}, order = options.order,
    force = {inserter_stack_size_bonus = force.inserter_stack_size_bonus, bulk_inserter_capacity_bonus = force.bulk_inserter_capacity_bonus,
        belt_stack_size_bonus = force.belt_stack_size_bonus, mining_drill_productivity_bonus = force.mining_drill_productivity_bonus,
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
    if item then chest.set_infinity_container_filter(1, {index = 1, name = item, count = 200, mode = "exactly"}) end
    return chest
end

local cells = {}
for index, spec in ipairs(options.cells) do
    local cx = math.floor(base.x) + 40.5 + ((index - 1) % PER_ROW) * PITCH
    local cy = math.floor(base.y) + 40.5 + math.floor((index - 1) / PER_ROW) * PITCH
    surface.request_to_generate_chunks({cx, cy}, 1)
    surface.force_generate_chunk_requests()
    local area = {{cx - 19, cy - 19}, {cx + 19, cy + 19}}
    for _, other in pairs(surface.find_entities_filtered({area = area})) do
        if other.valid and other.type ~= "character" then other.destroy() end
    end
    local tiles = {}
    for x = -19, 18 do for y = -19, 18 do table.insert(tiles, {name = "concrete", position = {cx + x, cy + y}}) end end
    surface.set_tiles(tiles)
    local cell = {spec = spec, cx = cx, cy = cy, inserters = {}}
    if spec.drill then
        for x = -15, -5 do for y = -5, 5 do create({name = "iron-ore", position = {cx + x, cy + y}, amount = 1000000}) end end
    end
    cell.silo = create({name = "rocket-silo", position = {cx, cy}, quality = spec.quality})
    if spec.belt then
        cell.belts = {}
        for x = -12, 3 do table.insert(cell.belts, create({name = "turbo-transport-belt", position = {cx + x, cy - 6}, direction = defines.direction.east})) end
    end
    for k, wanted in ipairs(spec.inserters or {}) do
        local out = wanted.source == "silo"
        if wanted.source ~= "belt" then infinity_chest({cx + wanted.x, cy - 6}, not out and wanted.source.chest or nil) end
        local inserter = create({name = "stack-inserter", quality = "legendary", position = {cx + wanted.x, cy - 5},
            direction = out and defines.direction.south or defines.direction.north})
        inserter.disabled_by_script = true
        cell.inserters[k] = {entity = inserter, spec = wanted}
    end
    if spec.drill then
        cell.drill = create({name = "big-mining-drill", position = {cx - 7, cy}, direction = defines.direction.east})
        cell.drill.disabled_by_script = true
        assert(cell.drill.get_module_inventory().insert({name = "speed-module-3", quality = "legendary", count = 4}) == 4)
    end
    cells[index] = cell
    info.cells[index] = {name = spec.name, unit = cell.silo.unit_number, crafting_speed = cell.silo.crafting_speed, quality = cell.silo.quality.name}
end

local function put_cargo(cell, cargo)
    local inventory = cell.silo.get_inventory(CARGO)
    inventory.clear()
    for _, content in ipairs(cargo) do
        check(inventory.insert({name = content[1], count = content[2]}) == content[2], cell.spec.name .. ": cargo not put in")
    end
end

local function free(inserter) inserter.entity.disabled_by_script = false end

--- the cell's cargo, slots and hands; the inserters without a tick of release are free from here on
local function prepare(cell)
    local spec, silo = cell.spec, cell.silo
    check(silo.rocket_silo_status == defines.rocket_silo_status.rocket_ready, spec.name .. ": no rocket ready")
    check(silo.rocket_parts == 50, spec.name .. ": next parts not made")
    if spec.cargo then put_cargo(cell, spec.cargo) end
    if spec.ingredients then
        local input = silo.get_inventory(INPUT)
        for _, item in ipairs(INGREDIENTS) do
            if spec.ingredients == "full" then
                for _ = 1, 400 do if input.insert({name = item, count = 20}) == 0 then break end end
            else check(input.insert({name = item, count = spec.ingredients}) == spec.ingredients, spec.name .. ": ingredient not put in") end
        end
    end
    for _, inserter in ipairs(cell.inserters) do
        local hand = inserter.spec.hand
        if hand then check(inserter.entity.held_stack.set_stack({name = hand[1], count = hand[2]}), spec.name .. ": hand not put in") end
        if not inserter.spec.release and not inserter.spec.prodded then free(inserter) end
    end
    if cell.drill and not spec.drill.release then cell.drill.disabled_by_script = false end
end

--- An inserter that is never in sleep while its hand is empty: held and freed again in every tick, so that it takes a hand in the
--- first update in which the game lets it. With a hand it stands still for `hold` ticks, then drops it and is prodded again.
local function prod(inserter, t)
    local wanted, entity = inserter.spec.prodded, inserter.entity
    if t < wanted.from then return end
    if entity.held_stack.valid_for_read then
        if not inserter.rest then inserter.rest = t + wanted.hold; entity.disabled_by_script = true
        elseif t == inserter.rest then entity.disabled_by_script = false end
    else
        inserter.rest = nil
        entity.disabled_by_script = true
        entity.disabled_by_script = false
    end
end

--- the parts made of the next rocket, the tick before the order: the silo takes its next craft's ingredients in that tick's update
local function set_parts(cell, t)
    local spec, silo = cell.spec, cell.silo
    if t == -1 then
        silo.rocket_parts = spec.parts
        check(silo.rocket_parts == spec.parts, spec.name .. ": parts not set")
    elseif t == 0 then
        check(silo.rocket_parts == spec.parts and silo.is_crafting(), spec.name .. ": not crafting at the order")
        if spec.progress then silo.crafting_progress = spec.progress end
    end
end

local function feed(cell)
    -- the belt runs east past the inserters on its south side: lane 2, its right one, is beside them
    for lane = cell.spec.belt.near_lane_only and 2 or 1, 2 do
        local line = cell.belts[1].get_transport_line(lane)
        if line.can_insert_at_back() then line.insert_at_back({name = "iron-plate", count = 4}, 4) end
    end
end

local function order(cell, t)
    local ok, launched = pcall(cell.silo.launch_rocket)
    local answer = {cell = cell.spec.name, t = t, launched = ok and launched, error = not ok and tostring(launched) or nil, by = "no destination"}
    if not (ok and launched) then
        ok, launched = pcall(cell.silo.launch_rocket, {type = defines.cargo_destination.orbit})
        answer.launched, answer.by, answer.orbit_error = ok and launched, "orbit", not ok and tostring(launched) or nil
    end
    check(answer.launched, cell.spec.name .. ": launch refused at " .. t)
    table.insert(info.orders, answer)
end

local function contents(inventory)
    if not (inventory and inventory.valid) then return "none" end
    local parts = {}
    for _, content in pairs(inventory.get_contents()) do table.insert(parts, content.name .. "=" .. content.count) end
    table.sort(parts)
    return table.concat(parts, ",")
end

local function round(value) return math.floor(value * 1e6 + 0.5) / 1e6 end

local PLATE = {name = "iron-plate", count = 1}
local function read(cell, put)
    local silo = cell.silo
    put("status", silo.status)
    put("silo_status", silo.rocket_silo_status)
    put("parts", silo.rocket_parts)
    put("progress", round(silo.crafting_progress))
    local cargo = silo.get_inventory(CARGO)
    put("cargo", contents(cargo))
    put("cargo_weight", cargo and cargo.valid and cargo.weight or -1)
    put("cargo_can_insert", cargo and cargo.valid and cargo.can_insert(PLATE) or false)
    put("silo_can_insert", silo.can_insert(PLATE))
    put("unit", contents(silo.get_inventory(UNIT)))
    local input = silo.get_inventory(INPUT)
    put("fuel", input.get_item_count("rocket-fuel"))
    put("structures", input.get_item_count("low-density-structure"))
    put("processors", input.get_item_count("processing-unit"))
    put("silo_can_insert_fuel", silo.can_insert({name = "rocket-fuel", count = 1}))
    local rocket = silo.rocket
    local pod = rocket and rocket.attached_cargo_pod
    put("rocket", rocket ~= nil)
    put("pod", pod and pod.cargo_pod_state or "none")
    put("pod_cargo", pod and contents(pod.get_inventory(defines.inventory.cargo_unit)) or "none")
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
    if cell.belts then
        local total = 0
        for _, belt in ipairs(cell.belts) do
            for lane = 1, 2 do total = total + belt.get_transport_line(lane).get_item_count() end
        end
        put("belt", total)
    end
end

local started = game.tick
for _, name in ipairs({"on_rocket_launch_ordered", "on_rocket_launched", "on_cargo_pod_started_ascending", "on_cargo_pod_finished_ascending",
    "on_cargo_pod_delivered_cargo", "on_cargo_pod_finished_descending"}) do
    script.on_event(defines.events[name], function(event)
        local silo = event.rocket_silo
        local cell = silo and silo.valid and silo.unit_number or nil
        for _, it in ipairs(info.cells) do if it.unit == cell then cell = it.name end end
        table.insert(info.events, {name = name, t = event.tick - started - options.order, cell = cell})
    end)
end

local series = {}
for index, cell in ipairs(cells) do series[index] = {}; cell.last = {} end

script.on_nth_tick(1, function()
    local since = game.tick - started
    local t = since - options.order
    if since == 1 or since == PREPARE - 20 then for _, cell in ipairs(cells) do cell.silo.rocket_parts = 50 end end
    if since == PREPARE then
        for _, cell in ipairs(cells) do prepare(cell) end
    end
    if since < PREPARE then return end
    for _, cell in ipairs(cells) do
        local spec = cell.spec
        for _, set in ipairs(spec.set_cargo or {}) do if t == set.t then put_cargo(cell, set.cargo) end end
        for _, inserter in ipairs(cell.inserters) do if t == inserter.spec.release then free(inserter) end end
        if spec.drill and t == spec.drill.release then cell.drill.disabled_by_script = false end
        if spec.belt and t >= spec.belt.from then feed(cell) end
        if spec.second ~= false and t == options.parts_again then cell.silo.rocket_parts = 50 end
        if spec.parts then set_parts(cell, t) end
        if t == 0 or (t == options.second and spec.second ~= false) then order(cell, t) end
    end
    for _, cell in ipairs(cells) do
        for _, inserter in ipairs(cell.inserters) do if inserter.spec.prodded then prod(inserter, t) end end
    end
    -- a long run ends here when its setup does not hold
    if options.stop_on_fault and t == 20 and #info.checks > 0 then error("setup: " .. table.concat(info.checks, "; ")) end
    if t >= options.log_from then
        for index, cell in ipairs(cells) do
            read(cell, function(name, value)
                if cell.last[name] ~= value then
                    cell.last[name] = value
                    local log = series[index][name]
                    if not log then log = {}; series[index][name] = log end
                    table.insert(log, {t, value})
                end
            end)
        end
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
        local out = {info = info, first = options.log_from, last = t, cells = {}}
        for index, cell in ipairs(cells) do out.cells[cell.spec.name] = series[index] end
        helpers.write_file("rocket-silo.json", helpers.table_to_json(out), false)
    end
end)
