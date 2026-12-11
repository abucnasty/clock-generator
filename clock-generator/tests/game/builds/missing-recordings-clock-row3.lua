-- Both losses run on the same played build. Judge a minute of whole cycles after each recovery.
local entities, surface, _, settle = ...
local opened = game.tick
local belt, front, assembler, cable, output
local belts, feeders = {}, {}
for _, entity in pairs(entities) do
    if entity.type == "assembling-machine" then assembler = entity end
    if entity.name == "turbo-transport-belt" then table.insert(belts, entity) end
end
assert(#belts == 8 and assembler, "row 3 scaffold")
table.sort(belts, function(a, b) return a.position.x < b.position.x end)
belt = belts[8]
for i, tile in ipairs(belts) do
    assert(tile.belt_shape == "straight" and tile.direction == defines.direction.east
        and tile.position.x == belts[1].position.x + i - 1 and tile.position.y == belt.position.y, "row 3 straight belt")
end
for _, entity in pairs(entities) do
    if entity.type == "inserter" then
        if entity.drop_target == assembler then
            if entity.pickup_target == belt then front = entity else cable = entity end
        elseif entity.pickup_target == assembler then output = entity
        elseif entity.drop_target == belts[1] then table.insert(feeders, entity) end
    end
end
assert(not next(belt.belt_neighbours.outputs), "row 3 terminal belt continues")
assert(front and cable and output and #feeders == 2, "row 3 arms")
assert(front.position.x == belt.position.x + 1 and front.position.y == belt.position.y
    and front.direction == defines.direction.west and not front.mirroring, "row 3 front arm position and flip")
local cable_source, sink = assert(cable.pickup_target), assert(output.drop_target)
assert(cable_source.name == "infinity-chest" and sink.name == "infinity-chest" and sink.remove_unfiltered_items, "row 3 chests")

local report = {game_version = script.active_mods.base, stages = {}, drops = {}, supply = {rows = {}, minimum = {}},
    opening = {tick = opened, shape = belt.belt_shape, mirrored = front.mirroring, surface = surface.name,
        belt = {unit = belt.unit_number, x = belt.position.x, y = belt.position.y}, arm = front.unit_number,
        centre = {x = front.position.x + 1, y = front.position.y}}}
local arms = {front = front, cable = cable, output = output}
local hands = {front = 0, cable = 0, output = 0}
local opening_lanes = pickup.lanes(belt)
local played_save_speed
for lane, row in ipairs(opening_lanes) do
    local line = belt.get_transport_line(lane)
    assert(#row.stacks > 0, "row 3 opening lane is empty")
    for _, at in ipairs({0.25, 0.5, 0.75}) do
        assert(not line.can_insert_at(line.line_length * at), "row 3 opening lane has a gap")
    end
    for _, stack in ipairs(row.stacks) do
        assert(stack.item == "iron-plate" and stack.count == 4, "row 3 opening stack")
    end
end
report.opening.lanes = opening_lanes

local function observe()
    local t = game.tick - opened
    if played_save_speed then
        game.speed = played_save_speed
        played_save_speed = nil
    end
    if t == 1 then
        assert(helpers.table_to_json(pickup.lanes(belt)) == helpers.table_to_json(opening_lanes), "row 3 opening lanes moved")
        report.opening.standing = true
    end
    for _, feeder in ipairs(feeders) do
        assert(feeder.active and feeder.pickup_target and feeder.pickup_target.get_item_count("iron-plate") > 0, "row 3 iron feeder stopped")
    end
    local stock = {}
    for lane = 1, 2 do
        stock[lane] = belt.get_transport_line(lane).get_item_count("iron-plate")
        report.supply.minimum[lane] = math.min(report.supply.minimum[lane] or stock[lane], stock[lane])
    end
    if t % 60 == 0 then table.insert(report.supply.rows, {tick = t, plates = stock}) end
    for name, arm in pairs(arms) do
        local stack = arm.held_stack
        local held = stack.valid_for_read and stack.count or 0
        if hands[name] > 0 and held == 0 then table.insert(report.drops, {tick = t, arm = name, count = hands[name]}) end
        hands[name] = held
    end
end
observe()

local cable_filter = assert(cable_source.get_infinity_container_filter(1))
assert(cable_filter.name == "copper-cable", "row 3 cable filter")
local junk = {}
for name, prototype in pairs(prototypes.item) do
    if not prototype.hidden and prototype.stack_size > 1 and name ~= options.item then table.insert(junk, name) end
end
table.sort(junk)
local slots = #sink.get_inventory(defines.inventory.chest)
local block = {
    kind = "block",
    start = function()
        sink.remove_unfiltered_items = false
        for slot = 1, slots do
            local name = junk[slot]
            sink.set_infinity_container_filter(slot, {name = name, count = prototypes.item[name].stack_size, mode = "at-least"})
        end
    end,
    release = function()
        for _ = 1, slots do sink.set_infinity_container_filter(1, nil) end
        sink.remove_unfiltered_items = true
    end,
}
local cut = {
    kind = "cut copper-cable",
    start = function()
        cable_source.set_infinity_container_filter(1, nil)
        cable_source.remove_item{name = "copper-cable", count = 1000000}
    end,
    release = function() cable_source.set_infinity_container_filter(1, cable_filter) end,
}

local finals = steady.final_machines(entities, options.recipes, options.item)
assert(#finals == 1, "row 3 final machine")
local clock = steady.clock(entities)
local losses = {block, cut}
local function write()
    helpers.write_file("row3-clock.json", helpers.table_to_json(report), false)
end
local function run_stage(index)
    local offset = game.tick - opened
    local stage = {offset = offset}
    report.stages[index] = stage
    local cap = options.cap - offset
    steady.run{
        finals = finals, clock = clock, window = 3600, expected = 120, baseline = 3600,
        cap = cap, tail = 3600, disturbances = {losses[index]},
        report = stage, output = "row3-protocol-" .. index .. ".json",
        each_tick = function(t)
            observe()
            if index == 1 and stage.protocol.steady and t == stage.protocol.steady + 1 then
                report.played_save = {name = "row3-baseline.zip", tick = game.tick, baseline_tick = t}
                played_save_speed = game.speed
                game.speed = 1
                game.server_save("row3-baseline")
            end
        end,
        done = function()
            if index == 1 and stage.protocol.result == "holds" and options.cap - (game.tick - opened) > 3600 then
                run_stage(2)
            else
                report.ended = game.tick - opened
                write()
                settle.record_samples(math.min(options.ticks, report.ended + 1))
            end
        end,
    }
end
run_stage(1)
