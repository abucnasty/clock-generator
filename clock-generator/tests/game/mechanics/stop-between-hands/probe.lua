-- One gear machine between two chests on a clock. Logs the machine and both hands in every tick in which they changed,
-- and empties the plate chest for each stop of options.stops
local entities, surface, _, settle = ...
local machine = capture.find_one(entities, function(e) return e.type == "assembling-machine" end, "machine")
-- by place: an inserter has no targets yet in the tick it is built
local function beside(kind, left, label)
    return capture.find_one(entities, function(e) return e.type == kind and (e.position.x < machine.position.x) == left end, label)
end
local plate_inserter, gear_inserter = beside("inserter", true, "plate inserter"), beside("inserter", false, "gear inserter")
local supply = beside("infinity-container", true, "plate chest")
local clock = steady.clock(entities)
assert(machine.get_module_inventory().insert{name = "speed-module", count = 1} == 1, "module")

local function hand(e) return e.held_stack.valid_for_read and e.held_stack.count or 0 end
local input, output = machine.get_inventory(defines.inventory.crafter_input), machine.get_output_inventory()
local chest = supply.get_inventory(defines.inventory.chest)
local function supply_plates(count)
    supply.set_infinity_container_filter(1, {name = "iron-plate", count = count, mode = "exactly", index = 1})
    if count == 0 then chest.clear() else chest.insert{name = "iron-plate", count = count} end
end

local log = {
    info = {version = helpers.game_version, speed = machine.crafting_speed, quality = machine.quality.name,
        capacities = {plates = plate_inserter.inserter_target_pickup_count, gears = gear_inserter.inserter_target_pickup_count}},
    columns = {"tick", "cycle", "clock", "plates", "gears", "plate_hand", "gear_hand", "crafts", "chest"},
    rows = {}, stops = {}, finished = false,
}
for i in ipairs(options.stops) do log.stops[i] = {} end
local started, cycle, last_clock, last_state = game.tick, 0, nil, nil

local function finish()
    script.on_nth_tick(1, nil)
    helpers.write_file("stop-between-hands.json", helpers.table_to_json(log), false)
    settle.finish()
end

script.on_nth_tick(1, function()
    local tick = game.tick - started
    if tick < 1 then return end
    local ok, problem = pcall(function()
        local count = capture.clock_value(clock)
        if last_clock and count < last_clock then cycle = cycle + 1 end
        last_clock = count
        local state = {input.get_item_count("iron-plate"), output.get_item_count(), hand(plate_inserter), hand(gear_inserter), machine.products_finished, chest.get_item_count()}
        local key = table.concat(state, ",")
        if key ~= last_state then table.insert(log.rows, {tick, cycle, count, table.unpack(state)}) end
        last_state = key
        for i, stop in ipairs(options.stops) do
            if cycle == stop.from_cycle and count == stop.from_clock then supply_plates(0) log.stops[i].off = tick end
            if cycle == stop.to_cycle and count == stop.to_clock then supply_plates(200) log.stops[i].on = tick end
        end
    end)
    if not ok then log.problem = tostring(problem) finish() return end
    if cycle >= options.cycles then log.finished = true finish() end
end)
