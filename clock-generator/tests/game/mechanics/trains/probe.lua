-- Trains that arrive, stand and leave beside inserters. options.lines lists straight tracks, built side by side beside the
-- build (the idle assembler the recorder needs). Trains drive north, the track's x is 1 and the train stop of the station is
-- at y 0; every place of a line is given and logged from there, so a train that has stopped lies south of the stop, at y > 0.
-- A line: {name, from, to, stops, signals, trains, inserters, actions}
--   from, to     the south and the north end of the track
--   stops        {name, y, limit}: a train stop east of the track
--   signals      {y, closed}: a rail signal for northbound trains at the joint of two rails (y even); closed: held red by a
--                constant combinator
--   trains       {front, records, cargo, filters, manual, coast}: the locomotive's front coupling at y `front`, one wagon behind it
--     records    {station, ticks}: the schedule, each stop left after `ticks` ticks of standing there
--     cargo      {slot, item, count}; filters {slot, item}
--     manual     the train starts in manual mode, and drives only when an action says so
--   inserters    {side, y, name, quality, filters, chest}: `in` fills the wagon from a chest west of the track, `out`
--                empties it into a chest east of it; chest: a list of {item, count} in the chest at the start
--   actions      {t, train, act, value}: done before the row of tick t is read: manual (boolean), speed (number), open (signal
--                number: its combinator is switched off)
-- Every tick of options.ticks gives each line a row: for each train its state, speed, station, wagon position and wagon
-- slots, for each inserter its status, hand, hand position, pickup target, drop target and the chest. A row is read before
-- the game updates the entities of its tick. Slots are given in the ticks they changed, "=" in the others. The train state
-- events are logged with the tick the game raised them in.
local entities, surface = ...
local base
for _, entity in pairs(entities) do if entity.valid then base = entity.position end end

local PITCH = 10
local force = game.forces["player"]
local info = {lines = {}, status = {}, state = {}, version = script.active_mods["base"],
    inserter_stack_size_bonus = force.inserter_stack_size_bonus, bulk_inserter_capacity_bonus = force.bulk_inserter_capacity_bonus,
    train_braking_force_bonus = force.train_braking_force_bonus}
for key, value in pairs(defines.entity_status) do info.status[tostring(value)] = key end
for key, value in pairs(defines.train_state) do info.state[tostring(value)] = key end

-- rails lie on odd coordinates
local function odd(value) return 2 * math.floor(value / 2) + 1 end
local left, top = odd(base.x + 20), odd(base.y) - 1

local south, north = -math.huge, math.huge
for _, line in ipairs(options.lines) do south, north = math.max(south, line.from), math.min(north, line.to) end
local area = {{left - 6, top + north - 6}, {left + PITCH * #options.lines + 6, top + south + 6}}
surface.request_to_generate_chunks({(area[1][1] + area[2][1]) / 2, (area[1][2] + area[2][2]) / 2},
    math.ceil(math.max(area[2][1] - area[1][1], area[2][2] - area[1][2]) / 64) + 1)
surface.force_generate_chunk_requests()
for _, other in pairs(surface.find_entities_filtered({area = area})) do
    if other.valid and other.type ~= "character" then other.destroy() end
end
local tiles = {}
for x = math.floor(area[1][1]), math.ceil(area[2][1]) do
    for y = math.floor(area[1][2]), math.ceil(area[2][2]) do table.insert(tiles, {name = "refined-concrete", position = {x, y}}) end
end
surface.set_tiles(tiles)
surface.create_global_electric_network()
local power = surface.create_entity({name = "electric-energy-interface", position = {base.x - 6, base.y}, force = "player"})
power.electric_buffer_size, power.power_production, power.energy = 1e10, 1e8, 1e10

local function round(value) return math.floor(value * 1e6 + 0.5) / 1e6 end

local function build(name, x, y, extra)
    local parameters = {name = name, position = {x, y}, force = "player"}
    for key, value in pairs(extra or {}) do parameters[key] = value end
    return assert(surface.create_entity(parameters), "could not build " .. name)
end

local function slots(inventory)
    local out = {}
    for slot = 1, #inventory do
        local stack = inventory[slot]
        out[slot] = stack.valid_for_read and (stack.name .. ":" .. stack.count) or ""
    end
    return (table.concat(out, "|"):gsub("|+$", ""))
end

local lines = {}
for index, spec in ipairs(options.lines) do
    local x = left + PITCH * (index - 1)
    local line = {spec = spec, x = x, trains = {}, inserters = {}, signals = {}, log = {}}
    local rails = {}
    for y = spec.to + 1, spec.from - 1, 2 do rails[y] = build("straight-rail", x, top + y, {direction = defines.direction.north}) end
    for _, stop in ipairs(spec.stops) do
        local entity = build("train-stop", x + 2, top + stop.y, {direction = defines.direction.north})
        entity.backer_name = spec.name .. " " .. stop.name
        if stop.limit then entity.trains_limit = stop.limit end
        assert(entity.connected_rail, "the stop has a rail")
    end
    for number, signal in ipairs(spec.signals or {}) do
        -- the place of a signal that lets a train leave this rail to the north
        local rail_end = rails[signal.y + 1].get_rail_end(defines.rail_direction.front)
        local place = rail_end.out_signal_location
        local entity = build("rail-signal", place.position.x, place.position.y, {direction = place.direction})
        line.signals[number] = {entity = entity}
        if signal.closed then
            local combinator = build("constant-combinator", place.position.x + 1, place.position.y)
            combinator.get_control_behavior().get_section(1).set_slot(1, {value = {type = "virtual", name = "signal-A", quality = "normal"}, min = 1})
            local id = defines.wire_connector_id.circuit_green
            combinator.get_wire_connector(id, true).connect_to(entity.get_wire_connector(id, true), false)
            local behavior = entity.get_or_create_control_behavior()
            behavior.close_signal = true
            behavior.circuit_condition = {first_signal = {type = "virtual", name = "signal-A"}, comparator = ">", constant = 0}
            line.signals[number].combinator = combinator
        end
    end
    for number, train in ipairs(spec.trains) do
        local locomotive = build("locomotive", x, top + train.front + 3, {direction = defines.direction.north})
        locomotive.get_fuel_inventory().insert({name = "rocket-fuel", count = 10})
        local wagon = build("cargo-wagon", x, top + train.front + 10, {direction = defines.direction.north})
        local inventory = wagon.get_inventory(defines.inventory.cargo_wagon)
        for _, filter in ipairs(train.filters or {}) do assert(inventory.set_filter(filter[1], filter[2])) end
        for _, content in ipairs(train.cargo or {}) do assert(inventory[content[1]].set_stack({name = content[2], count = content[3]})) end
        assert(#locomotive.train.carriages == 2, "locomotive and wagon are one train")
        line.trains[number] = {spec = train, locomotive = locomotive, wagon = wagon, inventory = inventory}
    end
    for number, train in ipairs(line.trains) do
        local records = {}
        for _, record in ipairs(train.spec.records) do
            table.insert(records, {station = spec.name .. " " .. record.station,
                wait_conditions = {{type = "time", compare_type = "or", ticks = record.ticks}}})
        end
        local lua_train = train.locomotive.train
        if #records > 0 then lua_train.schedule = {current = 1, records = records} end
        lua_train.manual_mode = train.spec.manual or false
        train.id = lua_train.id
    end
    for number, inserter in ipairs(spec.inserters) do
        local fills = inserter.side == "in"
        local entity = build(inserter.name, x + (fills and -1.5 or 1.5), top + inserter.y,
            {direction = defines.direction.west, quality = inserter.quality or "normal"})
        local chest = build("steel-chest", x + (fills and -2.5 or 2.5), top + inserter.y)
        for _, content in ipairs(inserter.chest or {}) do assert(chest.insert({name = content[1], count = content[2]}) == content[2]) end
        if inserter.filters then
            entity.use_filters = true
            for slot, item in ipairs(inserter.filters) do entity.set_filter(slot, item) end
        end
        line.inserters[number] = {entity = entity, chest = chest, inventory = chest.get_inventory(defines.inventory.chest)}
    end
    lines[index] = line
end

local function target(line, entity)
    if not entity then return "" end
    for number, train in ipairs(line.trains) do
        if entity == train.wagon then return "wagon" .. number end
        if entity == train.locomotive then return "locomotive" .. number end
    end
    return entity.name
end

local columns_of, started = {}, game.tick
local events = {}
script.on_event(defines.events.on_train_changed_state, function(event)
    for index, line in ipairs(lines) do
        for number, train in ipairs(line.trains) do
            if train.id == event.train.id then
                table.insert(events, {line = line.spec.name, train = number, tick = game.tick - started,
                    from = info.state[tostring(event.old_state)], to = info.state[tostring(event.train.state)]})
            end
        end
    end
end)

local ACTIONS = {
    manual = function(line, action) line.trains[action.train].locomotive.train.manual_mode = action.value end,
    speed = function(line, action) line.trains[action.train].locomotive.train.speed = action.value end,
    open = function(line, action) line.signals[action.value].combinator.get_control_behavior().enabled = false end,
}

local function changed(holder, now)
    if holder.last == now then return "=" end
    holder.last = now
    return now
end

script.on_nth_tick(1, function()
    local t = game.tick - started
    for _, line in ipairs(lines) do
        for _, action in ipairs(line.spec.actions or {}) do if action.t == t then ACTIONS[action.act](line, action) end end
        local row, columns = {t}, {"t"}
        local function add(name, value)
            table.insert(row, value)
            if #line.log == 0 then table.insert(columns, name) end
        end
        for number, train in ipairs(line.trains) do
            local key, lua_train = "train" .. number .. ".", train.locomotive.train
            add(key .. "state", lua_train.state)
            add(key .. "speed", round(lua_train.speed))
            add(key .. "station", lua_train.station and lua_train.station.backer_name:sub(#line.spec.name + 2) or "")
            add(key .. "wagon_y", round(train.wagon.position.y - top))
            add(key .. "slots", changed(train, slots(train.inventory)))
        end
        for number, inserter in ipairs(line.inserters) do
            local key, entity = "inserter" .. number .. ".", inserter.entity
            local hand, at = entity.held_stack, entity.held_stack_position
            add(key .. "status", entity.status)
            add(key .. "hand", hand.valid_for_read and (hand.name .. ":" .. hand.count) or "")
            add(key .. "hand_x", round(at.x - entity.position.x))
            add(key .. "hand_y", round(at.y - entity.position.y))
            add(key .. "pickup", target(line, entity.pickup_target))
            add(key .. "drop", target(line, entity.drop_target))
            add(key .. "chest", inserter.inventory.get_item_count())
        end
        if #line.log == 0 then columns_of[line.spec.name] = columns end
        table.insert(line.log, row)
    end
    if t >= options.ticks then
        script.on_nth_tick(1, nil)
        script.on_event(defines.events.on_train_changed_state, nil)
        info.started = started
        local out = {info = info, columns = columns_of, lines = {}, events = events}
        for _, line in ipairs(lines) do out.lines[line.spec.name] = line.log end
        helpers.write_file("trains-probe.json", helpers.table_to_json(out), false)
    end
end)
