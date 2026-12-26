-- Agricultural science (AGRICULTURAL_SCIENCE_250, five copies) from the staged start, with its clock stopped and started again by its own
-- Clock lock, read in every tick from the first. The probe switches the lock and, where asked, puts eggs into the egg machines, as a
-- player's hand would; it changes nothing else.
-- options: item, egg, period, copies, copy_dx, stack_size, machines ({id, dx, dy} from the science machine of the copy), inserters (the same, with from: the
--   machine it takes from, none for a belt, and into: the machine it puts into, none for a chest), belts (ids of the inserters whose belt is read), egg_machines (ids), stop = {cycle, count, off} or none, more_stops = more of these or none, cure = {after, eggs_after, eggs, dark} or none, last_tick,
--   look_every = ticks from one look at what spoils to the next, or none
-- Tick 0 is the tick the inserters and the clock are built in. Row t is the state the update of tick t starts from; what the probe does in
-- tick t it does after it has read row t.
-- stop: the lock goes on in the tick the clock reads `count` in its `cycle`-th cycle, and off `off` ticks later.
-- more_stops: the same again, the cycles counted from the restart before.
-- cure: `after` ticks after that the lock goes on again, `eggs_after` ticks later each egg machine gets `eggs`, `dark` ticks after it went on the lock goes off.
-- The output is JSON lines: the header, a row a tick, and a line for each thing done.
local entities, surface, _, settle = ...
local OUTPUT = "clock-stop.jsonl"
local started = game.tick

local anchors = {}
for _, e in pairs(entities) do
    if e.valid and e.type == "assembling-machine" and e.get_recipe() and e.get_recipe().name == options.item then table.insert(anchors, e) end
end
table.sort(anchors, function(a, b) return a.position.x < b.position.x end)
assert(#anchors == options.copies, "machines making " .. options.item .. ": " .. #anchors)
for i = 2, #anchors do
    assert(math.abs(anchors[i].position.x - anchors[i - 1].position.x - options.copy_dx) < 0.01 and anchors[i].position.y == anchors[1].position.y, "the copies are not in one row")
end

local function at(anchor, spec, kind)
    return capture.find_one(entities, function(e)
        return e.type == kind and math.abs(e.position.x - anchor.position.x - spec.dx) < 0.01 and math.abs(e.position.y - anchor.position.y - spec.dy) < 0.01
    end, kind .. " " .. spec.id)
end
local function within(position, machine) return math.abs(position.x - machine.position.x) <= 1.5 and math.abs(position.y - machine.position.y) <= 1.5 end
local function belts_at(position) return surface.find_entities_filtered{position = position, type = {"transport-belt", "underground-belt", "splitter"}} end
-- An inserter of a copy, told by what it takes from and puts into, as the harness tells them. It stands where the job has it, except where a belt that
-- weaves moves one a tile up or down: then it is the one in its column, a tile off, that does the same
local function inserter_of(anchor, spec, machine_of)
    local function same_work(e)
        if spec.into and not within(e.drop_position, machine_of[spec.into]) then return false end
        if spec.from then return within(e.pickup_position, machine_of[spec.from]) end
        return #belts_at(e.pickup_position) == 1
    end
    local found, best
    for _, e in pairs(entities) do
        if e.valid and e.type == "inserter" and math.abs(e.position.x - anchor.position.x - spec.dx) < 0.01 then
            local off = math.abs(e.position.y - anchor.position.y - spec.dy)
            if off < 1.01 and same_work(e) then
                assert(not (best and math.abs(best - off) < 0.01), "two inserters could be inserter " .. spec.id)
                if not best or off < best then found, best = e, off end
            end
        end
    end
    return assert(found, "missing inserter " .. spec.id)
end
local clock = steady.clock(entities)
local lock = capture.find_one(entities, function(e)
    if e.type ~= "constant-combinator" then return false end
    for _, section in pairs(e.get_control_behavior().sections) do
        for _, filter in pairs(section.filters) do if filter.value and filter.value.name == "signal-lock" then return true end end
    end
    return false
end, "Clock lock")
local lock_control = lock.get_control_behavior()
assert(not lock_control.enabled, "the Clock lock is on at the start")
assert(anchors[1].force.belt_stack_size_bonus == options.stack_size - 1, "belt stack size " .. anchors[1].force.belt_stack_size_bonus + 1)
assert(surface.has_global_electric_network, "the save's surface has no global electric network")

-- the columns of a row, in order: a name and how it is read
local columns, readers = {}, {}
local function column(name, read) table.insert(columns, name) table.insert(readers, read) end
local NO_POWER = {[defines.entity_status.no_power] = true, [defines.entity_status.low_power] = true}
local powered = {}
for _, e in pairs(entities) do if e.valid and (e.type == "inserter" or e.type == "beacon") then table.insert(powered, e) end end
column("tick", function() return game.tick - started end)
column("clock", function() return capture.clock_value(clock) end)
column("lock", function() return lock_control.enabled and 1 or 0 end)
column("without_power", function()
    local count = 0
    for _, e in ipairs(powered) do if NO_POWER[e.status] or e.energy <= 0 then count = count + 1 end end
    return count
end)
local info, egg_machines, egg_hands, taken = {}, {}, {}, {}
-- What spoils, read only where look_every asks for it. A reading that fails gives -1 or a line that says so, and the run goes on
local stores = {}
-- the place spoiled ingredients go to. Its name differs between versions of the game; the header says for each machine which inventories are read
local function trash_of(machine)
    if not options.look_every then return nil end
    for _, name in ipairs({"crafter_trash", "assembling_machine_trash"}) do
        local found, trash = pcall(function() return machine.get_inventory(defines.inventory[name]) end)
        if found and trash then return trash end
    end
end
local function spoiled(copy, hands)
    local read, count = pcall(function()
        local sum = 0
        for _, store in ipairs(stores) do
            if store.copy == copy then for _, inventory in pairs(store.kept) do sum = sum + inventory.get_item_count("spoilage") end end
        end
        for _, hand in ipairs(hands) do
            local held = hand.held_stack
            if held.valid_for_read and held.name == "spoilage" then sum = sum + held.count end
        end
        return sum
    end)
    return read and count or -1
end
for c, anchor in ipairs(anchors) do
    local p, hands, machines, machine_of = "c" .. c .. "_", {}, {}, {}
    for i, spec in ipairs(options.machines) do machines[i] = at(anchor, spec, "assembling-machine") machine_of[spec.id] = machines[i] end
    for i, spec in ipairs(options.inserters) do
        hands[i] = inserter_of(anchor, spec, machine_of)
        assert(not taken[hands[i].unit_number], "one inserter found twice: " .. spec.id)
        taken[hands[i].unit_number] = true
    end
    -- bit id - 1 is set while the circuit lets inserter id work
    column(p .. "enabled", function()
        local mask = 0
        for i, e in ipairs(hands) do
            local control = e.get_control_behavior()
            if control and not control.disabled then mask = mask + 2 ^ (options.inserters[i].id - 1) end
        end
        return string.format("%d", mask)
    end)
    local copy = {copy = c, x = anchor.position.x, inserters = {}, machines = {}}
    for i, e in ipairs(hands) do
        column(p .. "hand_" .. options.inserters[i].id, function() local held = e.held_stack return held.valid_for_read and held.count or 0 end)
        copy.inserters[i] = {id = options.inserters[i].id, unit = e.unit_number, dx = e.position.x - anchor.position.x, dy = e.position.y - anchor.position.y, capacity = e.inserter_target_pickup_count, circuit = e.get_control_behavior() ~= nil, condition = e.get_control_behavior() ~= nil and e.get_control_behavior().circuit_enable_disable}
        table.insert(egg_hands, {copy = c, id = options.inserters[i].id, entity = e})
    end
    for _, id in ipairs(options.belts) do
        for i, spec in ipairs(options.inserters) do
            if spec.id == id then
                local belt = capture.find_one(belts_at(hands[i].pickup_position), function() return true end, "belt under inserter " .. id)
                column(p .. "belt_" .. id, function()
                    local count = 0
                    for line = 1, belt.get_max_transport_line_index() do count = count + belt.get_transport_line(line).get_item_count() end
                    return count
                end)
            end
        end
    end
    for i, e in ipairs(machines) do
        local id, recipe = options.machines[i].id, assert(e.get_recipe(), "machine without a recipe")
        local m = p .. "m" .. id .. "_"
        local input, output, fuel = e.get_inventory(defines.inventory.crafter_input), e.get_output_inventory(), e.get_fuel_inventory()
        column(m .. "status", function() return e.status end)
        column(m .. "finished", function() return e.products_finished end)
        column(m .. "progress", function() return string.format("%.6f", e.crafting_progress) end)
        column(m .. "bonus", function() return string.format("%.6f", e.bonus_progress) end)
        column(m .. "fuel", function() return fuel.get_item_count() end)
        local fluids = {}
        for _, ingredient in ipairs(recipe.ingredients) do
            if ingredient.type == "fluid" then
                fluids[ingredient.name] = {needs = ingredient.amount, holds = e.get_fluid_count(ingredient.name)}
                column(m .. "fluid_" .. ingredient.name, function() return string.format("%.1f", e.get_fluid_count(ingredient.name)) end)
            else
                column(m .. "in_" .. ingredient.name, function() return input.get_item_count(ingredient.name) end)
            end
        end
        column(m .. "out", function() return output.get_item_count() end)
        copy.machines[i] = {id = id, unit = e.unit_number, recipe = recipe.name, speed = e.crafting_speed, productivity = e.productivity_bonus,
            at_start = {finished = e.products_finished, input = input.get_item_count(), eggs = input.get_item_count(options.egg), output = output.get_item_count(), fuel = fuel.get_item_count(), fluids = fluids,
                progress = e.crafting_progress, bonus = e.bonus_progress}}
        local trash = trash_of(e)
        table.insert(stores, {copy = c, id = id, kept = {input = input, output = output, fuel = fuel, trash = trash}})
        if options.look_every then copy.machines[i].trash_read = trash ~= nil end
        for _, wanted in ipairs(options.egg_machines) do if wanted == id then table.insert(egg_machines, {copy = c, id = id, entity = e}) end end
    end
    if options.look_every then column(p .. "spoiled", function() return spoiled(c, hands) end) end
    info[c] = copy
end

local status_names = {}
for name, value in pairs(defines.entity_status) do status_names[tostring(value)] = name end
helpers.write_file(OUTPUT, helpers.table_to_json{
    columns = columns, period = options.period, last_tick = options.last_tick, started = started, clock_at_start = capture.clock_value(clock), game_version = helpers.game_version,
    copies = info, powered = #powered, stack_size = anchors[1].force.belt_stack_size_bonus + 1, stop = options.stop, cure = options.cure, status_names = status_names,
} .. "\n", false)

local buffer, did = {}, {}
local function flush()
    if #buffer > 0 then helpers.write_file(OUTPUT, table.concat(buffer, "\n") .. "\n", true) end
    buffer = {}
end
local function done(t, what, more)
    local line = more or {}
    line.did, line.at = what, t
    table.insert(buffer, helpers.table_to_json(line))
    did[what] = t
end
-- what each machine holds: copy, machine, inventory, item, count, and the tick (as in the rows) in which the first of them spoils, 0 for never
local function look(t)
    local read, found = pcall(function()
        local held = {}
        for _, store in ipairs(stores) do
            for name, inventory in pairs(store.kept) do
                for slot = 1, #inventory do
                    local stack = inventory[slot]
                    if stack.valid_for_read then
                        table.insert(held, {store.copy, store.id, name, stack.name, stack.count, stack.spoil_tick > 0 and stack.spoil_tick - started or 0})
                    end
                end
            end
        end
        return held
    end)
    done(t, "look", read and {held = found} or {problem = tostring(found)})
end
local cycle, last_clock = 0, 0
local stops, place, switched_on = {options.stop}, 1, nil
for _, stop in ipairs(options.more_stops or {}) do table.insert(stops, stop) end
local function act(t)
    local stop, cure, now = stops[place], options.cure, capture.clock_value(clock)
    if options.look_every and t % options.look_every == 0 then look(t) end
    if not stop then return end
    if place > 1 then
        -- under the lock the clock stands at 1, so the cycle of the restart is the first that is counted
        if now == 1 and last_clock ~= 1 then cycle = cycle + 1 end
        last_clock = now
        if not switched_on then
            if cycle == stop.cycle and now == stop.count then lock_control.enabled = true switched_on = t done(t, "lock_on", {count = now, stop = place}) end
        elseif t == switched_on + stop.off then
            lock_control.enabled = false done(t, "lock_off", {stop = place})
            if stops[place + 1] then place, switched_on, cycle = place + 1, nil, 1 end
        end
        return
    end
    if not did.lock_on then
        if now == 1 and last_clock ~= 1 then cycle = cycle + 1 end
        last_clock = now
        if cycle == stop.cycle and now == stop.count then lock_control.enabled = true done(t, "lock_on", {count = now}) end
        return
    end
    if not did.lock_off then
        if t == did.lock_on + stop.off then lock_control.enabled = false done(t, "lock_off")
            if stops[2] then place, cycle, last_clock = 2, 1, 1 end
        end
        return
    end
    if not cure then return end
    local from = did.lock_off + cure.after
    if t == from then lock_control.enabled = true done(t, "lock_on_again") end
    if t == from + cure.eggs_after then
        local inserted = {}
        for i, m in ipairs(egg_machines) do inserted[i] = {copy = m.copy, id = m.id, eggs = m.entity.insert{name = options.egg, count = cure.eggs}} end
        done(t, "eggs", {inserted = inserted})
    end
    if t == from + cure.dark then lock_control.enabled = false done(t, "lock_off_again") end
end
local ended
-- ends the settle: the harness then makes its own two samples, and a few ticks later the game is paused, so no tick runs on uncounted
local function finish(t, reason)
    local spoil = {}
    for _, h in ipairs(egg_hands) do
        local held = h.entity.held_stack
        if held.valid_for_read and held.name == options.egg then table.insert(spoil, {copy = h.copy, id = h.id, count = held.count, spoil = held.spoil_percent}) end
    end
    flush()
    helpers.write_file(OUTPUT, helpers.table_to_json{ended = t, reason = reason, eggs_in_hands = spoil} .. "\n", true)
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
        act(t)
        if #buffer >= options.period then flush() end
    end)
    if not ok then finish(t, "error: " .. tostring(problem))
    elseif t >= options.last_tick then finish(t, "complete") end
end)
