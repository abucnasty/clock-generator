-- The productivity module chain (PRODUCTIVITY_MODULE_80_CHEST_CHAIN) on a clock from the staged start, read in every tick from the first.
-- It changes nothing in the build but the belt stack size, as the other probes of this build do. No warm-up, no steady state, no loss.
-- The four foundries take only fluid, so they fill to their output block while the coal belt fills, before the clock exists. They are left
-- so: the simulator's start has them full too, and every other machine empty.
-- options: item, period, last_tick, stack_size, inserters / machines / chests ({id, dx, dy} from the machine that makes the item)
-- Tick 0 is the tick the inserters and the clock are built in. Row t is the state the update of tick t starts from.
-- The output is JSON lines: the header, then the rows of one window cycle at a time, so a run that stops early keeps what it read.
local entities, surface, _, settle = ...
local OUTPUT = "chest-chain-long-run.jsonl"
local started = game.tick

local anchor = capture.find_one(entities, function(e)
    return e.type == "assembling-machine" and e.get_recipe() and e.get_recipe().name == options.item
end, "machine making " .. options.item)

local function at(spec, types, what)
    local found = capture.find_one(entities, function(e)
        return types[e.type] and math.abs(e.position.x - anchor.position.x - spec.dx) < 0.01
            and math.abs(e.position.y - anchor.position.y - spec.dy) < 0.01
    end, what .. " " .. spec.id)
    return found
end

local inserters, machines, chests = {}, {}, {}
for i, spec in ipairs(options.inserters) do inserters[i] = at(spec, {inserter = true}, "inserter") end
for i, spec in ipairs(options.machines) do machines[i] = at(spec, {["assembling-machine"] = true, furnace = true}, "machine") end
for i, spec in ipairs(options.chests) do chests[i] = at(spec, {container = true}, "chest") end
local feeder = capture.find_one(entities, function(e)
    return e.type == "inserter" and e.pickup_position and #surface.find_entities_filtered{position = e.pickup_position, name = "infinity-chest"} == 1
end, "inserter that brings the coal")
local clock = steady.clock(entities)
local coal_belt = capture.find_one(surface.find_entities_filtered{position = inserters[1].pickup_position,
    type = {"transport-belt", "underground-belt"}}, function() return true end, "belt under the coal pickup")

local force = anchor.force
local stack_before = force.belt_stack_size_bonus
force.belt_stack_size_bonus = options.stack_size - 1
assert(force.belt_stack_size_bonus == options.stack_size - 1, "belt stack size")
assert(surface.has_global_electric_network, "the save's surface has no global electric network")

local NO_POWER = {[defines.entity_status.no_power] = true, [defines.entity_status.low_power] = true}
local powered = {}
for _, e in pairs(entities) do
    if e.valid and (e.type == "inserter" or e.type == "beacon" or e.type == "assembling-machine" or e.type == "furnace") then table.insert(powered, e) end
end

-- the columns of a row, in order: a name and how it is read
local columns, readers = {}, {}
local function column(name, read) table.insert(columns, name) table.insert(readers, read) end
local function hand(e) return function() return e.held_stack.valid_for_read and e.held_stack.count or 0 end end
column("tick", function() return game.tick - started end)
column("clock", function() return capture.clock_value(clock) end)
-- bit i - 1 is set while the circuit lets inserter i work
column("enabled", function()
    local mask = 0
    for i, e in ipairs(inserters) do
        local control = e.get_control_behavior()
        if control and not control.disabled then mask = mask + 2 ^ (i - 1) end
    end
    return string.format("%d", mask)
end)
column("without_power", function()
    local count = 0
    for _, e in ipairs(powered) do if NO_POWER[e.status] or e.energy <= 0 then count = count + 1 end end
    return count
end)
column("coal_on_belt", function()
    local count = 0
    for lane = 1, coal_belt.get_max_transport_line_index() do count = count + coal_belt.get_transport_line(lane).get_item_count("coal") end
    return count
end)
column("feeder_hand", hand(feeder))
for i, e in ipairs(inserters) do column("hand_" .. options.inserters[i].id, hand(e)) end
for i, e in ipairs(chests) do
    local inventory = e.get_inventory(defines.inventory.chest)
    column("chest_" .. options.chests[i].id, function() return inventory.get_item_count() end)
end
-- what a machine holds in tick 0
local function state_of(e)
    local fluids = {}
    for name, amount in pairs(e.get_fluid_contents()) do fluids[name] = amount end
    return {status = e.status, finished = e.products_finished, input = e.get_inventory(defines.inventory.crafter_input).get_item_count(),
        output = e.get_output_inventory().get_item_count(), progress = e.crafting_progress, bonus = e.bonus_progress, fluids = fluids}
end
local info = {}
for i, e in ipairs(machines) do
    local only_fluid = true
    for _, ingredient in ipairs(e.get_recipe().ingredients) do only_fluid = only_fluid and ingredient.type == "fluid" end
    info[i] = {id = options.machines[i].id, unit = e.unit_number, recipe = e.get_recipe().name, speed = e.crafting_speed,
        productivity = e.productivity_bonus, only_fluid = only_fluid, at_start = state_of(e)}
end
for i, e in ipairs(machines) do
    local prefix, recipe = "machine_" .. options.machines[i].id .. "_", assert(e.get_recipe(), "machine without a recipe")
    local input, output = e.get_inventory(defines.inventory.crafter_input), e.get_output_inventory()
    column(prefix .. "status", function() return e.status end)
    column(prefix .. "finished", function() return e.products_finished end)
    column(prefix .. "output", function() return output.get_item_count() end)
    for _, ingredient in ipairs(recipe.ingredients) do
        if ingredient.type == "item" then
            column(prefix .. "input_" .. ingredient.name, function() return input.get_item_count(ingredient.name) end)
        else
            column(prefix .. "fluid_" .. ingredient.name, function()
                return string.format("%.1f", e.get_fluid_count(ingredient.name))
            end)
        end
    end
    if options.machines[i].id == options.watched then
        column(prefix .. "progress", function() return string.format("%.6f", e.crafting_progress) end)
        column(prefix .. "bonus", function() return string.format("%.6f", e.bonus_progress) end)
    end
end

local status_names = {}
for name, value in pairs(defines.entity_status) do status_names[tostring(value)] = name end
local hands, stock = {}, 0
for i, e in ipairs(inserters) do
    hands[i] = {id = options.inserters[i].id, unit = e.unit_number, capacity = e.inserter_target_pickup_count}
    stock = stock + hand(e)()
end
for _, e in ipairs(chests) do stock = stock + e.get_inventory(defines.inventory.chest).get_item_count() end
helpers.write_file(OUTPUT, helpers.table_to_json{
    columns = columns, period = options.period, last_tick = options.last_tick, started = started, clock_at_start = capture.clock_value(clock),
    stock_at_start = stock, game_version = helpers.game_version, machines = info, inserters = hands, powered = #powered,
    stack_size_before = stack_before + 1, stack_size = options.stack_size, status_names = status_names,
} .. "\n", false)

local buffer = {}
local function flush()
    if #buffer > 0 then helpers.write_file(OUTPUT, table.concat(buffer, "\n") .. "\n", true) end
    buffer = {}
end
local ended
-- ends the settle: the harness then makes its own two samples, and a few ticks later the game is paused, so no tick runs on uncounted
local function finish(t, reason)
    flush()
    helpers.write_file(OUTPUT, helpers.table_to_json{ended = t, reason = reason} .. "\n", true)
    ended = t
    settle.finish()
end
script.on_nth_tick(1, function()
    local t = game.tick - started
    if t < 1 then return end
    if ended then
        if t >= ended + 6 then
            script.on_nth_tick(1, nil)
            helpers.write_file(OUTPUT, helpers.table_to_json{paused = t} .. "\n", true)
            game.tick_paused = true
        end
        return
    end
    local ok, problem = pcall(function()
        local row = {}
        for i, read in ipairs(readers) do row[i] = read() end
        table.insert(buffer, "[" .. table.concat(row, ",") .. "]")
        -- an entity has no power in the tick it is built in. In the first window cycle a build without power ends the run; later it is only logged
        if t >= 3 and t <= options.period and row[4] > 0 then error("entities without power: " .. row[4]) end
        if t % options.period == 0 then flush() end
    end)
    if not ok then finish(t, "error: " .. tostring(problem))
    elseif t >= options.last_tick then finish(t, "complete") end
end)
