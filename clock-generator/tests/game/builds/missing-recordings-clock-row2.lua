local entities, surface, _, settle = ...
local opened = game.tick
local function one(name)
    return capture.find_one(entities, function(entity) return entity.name == name end, name)
end
local drill, furnace = one("big-mining-drill"), one("electric-furnace")
local stone, output, sink = one("stack-inserter"), one("fast-inserter"), one("infinity-chest")
local belts = {}
for _, entity in pairs(entities) do
    if entity.name == "turbo-transport-belt" then table.insert(belts, entity) end
end
table.sort(belts, function(a, b) return a.position.x < b.position.x end)
assert(#belts == 6, "six belt tiles")
local result, terminal = belts[2], belts[6]
for i, belt in ipairs(belts) do
    assert(belt.belt_shape == "straight" and belt.direction == defines.direction.east
        and belt.position.y == result.position.y and belt.position.x == result.position.x + i - 2, "straight eastbound belt")
end
assert(not next(terminal.belt_neighbours.outputs), "belt continues beyond tile 6")
assert(drill.drop_target == result and drill.direction == defines.direction.north
    and drill.quality.name == "normal" and not drill.mirroring, "big drill feeds tile 2")
local force = drill.force
assert(drill.mining_target and drill.mining_target.name == "stone", "drill mining target is stone")
assert(force.mining_drill_productivity_bonus == 0, "force mining productivity bonus is zero")
assert(drill.productivity_bonus == 0, "drill productivity bonus is zero")
assert(stone.pickup_target == terminal and stone.drop_target == furnace and stone.direction == defines.direction.north
    and stone.position.x == terminal.position.x and stone.position.y == terminal.position.y + 1
    and stone.quality.name == "legendary" and stone.inserter_stack_size_override == 16, "terminal stack inserter")
assert(output.pickup_target == furnace and output.drop_target == sink and output.inserter_stack_size_override == 1
    and output.quality.name == "normal" and sink.remove_unfiltered_items, "brick output")
assert(stone.inserter_target_pickup_count == 16 and output.inserter_target_pickup_count == 1, "effective hands are 16 stone and 1 brick")
assert(stone.get_control_behavior().circuit_enable_disable and output.get_control_behavior().circuit_enable_disable, "both arms have circuit control")
assert(force.belt_stack_size_bonus == 3, "force belt stack size bonus is three")
local input = assert(furnace.get_inventory(defines.inventory.crafter_input))
local bricks = assert(furnace.get_output_inventory())
local chest = assert(sink.get_inventory(defines.inventory.chest))
local clock = steady.clock(entities)
local function held(arm)
    local stack = arm.held_stack
    return stack.valid_for_read and stack.count or 0
end
assert(input.is_empty() and bricks.is_empty() and chest.is_empty() and held(stone) == 0 and held(output) == 0, "opening inventories and hands")
assert(drill.energy > 0 and drill.status == defines.entity_status.waiting_for_space_in_destination, "opening drill refusal")
local function belt_snapshot()
    local snapshot = {}
    for i, belt in ipairs(belts) do snapshot[i] = pickup.lanes(belt) end
    return snapshot
end
local opening_lanes = belt_snapshot()
for i, tile in ipairs(opening_lanes) do
    assert(#tile[1].stacks == 0, "left lane is empty")
    local right = tile[2].stacks
    if i >= 2 then
        assert(#right >= 3, "standing queue from result to terminal")
        for _, stack in ipairs(right) do assert(stack.item == "stone" and stack.count == 4, "stone stacks of four") end
    else
        assert(#right == 0, "no upstream supply")
    end
end

local report = {game_version = script.active_mods.base, trace = {}, opening = {
    tick = opened, surface = surface.name, centre = {x = result.position.x + 2, y = result.position.y + 2},
    stone_arm = stone.unit_number, output_arm = output.unit_number, drill = drill.unit_number, furnace = furnace.unit_number,
    result = result.unit_number, terminal = terminal.unit_number, lanes = opening_lanes,
    force = {mining = force.mining_drill_productivity_bonus, belt = force.belt_stack_size_bonus,
        inserter = force.inserter_stack_size_bonus, bulk_inserter = force.bulk_inserter_capacity_bonus},
}, cut = {}, block = {}}
local function lane_count(tile)
    return belts[tile].get_transport_line(2).get_item_count("stone")
end
local function right_stock()
    local stock = 0
    for tile = 2, 6 do stock = stock + lane_count(tile) end
    return stock
end
local function signal(arm, item)
    return arm.get_signal({type = "item", name = item}, defines.wire_connector_id.circuit_red,
        defines.wire_connector_id.circuit_green)
end
local function arm_row(arm, item, old)
    local count, at = held(arm), arm.held_stack_position
    if count > 0 then assert(arm.held_stack.name == item, "unexpected held item") end
    local behavior = arm.get_control_behavior()
    return {held = count, x = at.x, y = at.y, enabled = not behavior.disabled, signal = signal(arm, item),
        pickup = math.max(count - old, 0), drop = math.max(old - count, 0), status = arm.status, energy = arm.energy}
end
local old_stone, old_output, old_stock = 0, 0, right_stock()
local function observe(t)
    if t == 1 then
        assert(helpers.table_to_json(belt_snapshot()) == helpers.table_to_json(opening_lanes), "opening belt moved")
        report.opening.standing = true
    end
    local recipe = furnace.get_recipe()
    if recipe then assert(recipe.name == "stone-brick", "furnace chose stone brick") end
    local a, b = arm_row(stone, "stone", old_stone), arm_row(output, "stone-brick", old_output)
    local stock = right_stock()
    local placed = stock - old_stock + a.pickup
    assert(placed == 0 or placed == 4, "right-lane placement count")
    table.insert(report.trace, {t = t, phase = capture.clock_value(clock), stone = a, brick = b, stock = stock,
        terminal = lane_count(6), placed = placed, products = furnace.products_finished, input = input.get_item_count("stone"),
        output = bricks.get_item_count("stone-brick"), crafting = furnace.crafting_progress,
        recipe = recipe and recipe.name or false, chest_full = not chest.can_insert{name = "stone-brick", count = 1},
        drill_active = drill.active, drill_refused = drill.status == defines.entity_status.waiting_for_space_in_destination,
        drill_status = drill.status, mining = drill.mining_progress, bonus = drill.bonus_mining_progress,
        powered = drill.energy > 0 and furnace.energy > 0 and a.energy > 0 and b.energy > 0,
        furnace_full = furnace.status == defines.entity_status.full_output})
    old_stone, old_output, old_stock = a.held, b.held, stock
end
observe(0)

local previous_disable
local stone_cut = {
    kind = "cut stone",
    start = function(t)
        previous_disable = drill.disabled_by_script
        report.cut.start_status = drill.status
        report.cut.cleared = right_stock()
        drill.disabled_by_script = true
        for tile = 2, 6 do belts[tile].get_transport_line(2).clear() end
        old_stock = right_stock()
        assert(old_stock == 0 and not drill.active, "cut stopped drill and cleared stone")
    end,
    release = function(t)
        report.cut.release_status = drill.status
        drill.disabled_by_script = previous_disable
    end,
}

local junk = {}
for name, prototype in pairs(prototypes.item) do
    if not prototype.hidden and prototype.stack_size > 1 and name ~= "stone-brick" then table.insert(junk, name) end
end
table.sort(junk)
local output_block = {
    kind = "block",
    start = function()
        report.block.initial = bricks.get_item_count("stone-brick")
        sink.remove_unfiltered_items = false
        for slot = 1, #chest do
            local name = junk[slot]
            sink.set_infinity_container_filter(slot, {name = name, count = prototypes.item[name].stack_size, mode = "at-least"})
        end
        local missing = 100 - report.block.initial
        report.block.prefilled = missing > 0 and bricks.insert{name = "stone-brick", count = missing} or 0
        assert(bricks.get_item_count("stone-brick") == 100, "furnace output prefilled")
    end,
    release = function()
        local excess = bricks.get_item_count("stone-brick") - report.block.initial
        report.block.cleared = excess > 0 and bricks.remove{name = "stone-brick", count = excess} or 0
        for _ = 1, #chest do sink.set_infinity_container_filter(1, nil) end
        sink.remove_unfiltered_items = true
    end,
}
local finals = {{entity = furnace, worth = 1, unit_number = furnace.unit_number, recipe = "stone-brick", item = "stone-brick"}}
steady.run{
    finals = finals, clock = clock, window = 3600, expected = 30, baseline = 3600,
    cap = options.cap, steady_bound = options.steadyBound, recover_bound = options.recoverBound, drop_bound = options.dropBound,
    tail = 3600,
    disturbances = {stone_cut, output_block}, report = report, output = "row2-clock.json",
    each_tick = observe,
    done = function()
        report.ended = game.tick - opened
        report.played_save = {name = "row2-end.zip", tick = game.tick, run_tick = report.ended}
        game.speed = 1
        game.server_save("row2-end")
        settle.record_samples(math.min(options.ticks, report.ended + 1))
    end,
}
