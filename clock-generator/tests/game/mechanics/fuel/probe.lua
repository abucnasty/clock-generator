-- Burner machines and drills, one scenario per entity: options.scenarios lists them, and the probe builds each on its own
-- spot beside the build (the idle assembler the recorder needs), then logs every tick for options.ticks ticks what the
-- game holds of the burner: the energy buffer (burner.heat, entity.energy), the burning item's remaining energy
-- (burner.remaining_burning_fuel), the fuel slot, the craft or mining progress, the status and the output.
-- A scenario: {name, entity, fuel, count, remaining_mj, mode, ...}
--   mode "idle"   nothing to work on
--   mode "work"   supplied for the whole run (ingredients topped up, output taken away)
--   mode "runout" as work with `count` fuel items and `remaining_mj` burning; options below add the fuel back
--   mode "passive" is left alone: a furnace at `at_drop_of` (the number of an earlier drill scenario) stands where that
--                 drill drops, and the drill has no chest (`no_chest`)
--   mode "feed"   an inserter from a chest of `fuel` into the machine's fuel slot (power from a pole's interface)
--   gap: the tick at which the probe stops giving work and gap_end the tick it resumes. gap_mode "ingredients" takes the
--   ingredients away, "output" fills the output so the machine is blocked (a drill's chest is filled), "disabled" sets
--   the entity inactive. refuel: ticks at which `refuel_count` fuel items are inserted. productivity: false puts the
--   force's mining drill productivity at 0 (the save's research makes a drill mine many items a tick).
-- options.detail logs more a tick, for the runs with modules, spoiling fuel, other fuels and circuits; the runs without it
-- write the rows they always did. The columns are in DETAIL below. A detailed scenario may also have:
--   modules: a list of module names or {name, quality}; beacons: {count, quality, modules}, around the machine
--   fuel_quality, fuel_spoiled: the quality and the spoiled share (0 to 1) of the fuel in the slot at the start
--   burning: another item than `fuel` that burns at the start; chest: a list of {name, count, quality} for a feed's chest
--   circuit: the machine is wired to a constant combinator and works while signal A is above 0
--   actions: a list of {t, act, ...}, done before the row of tick t is read:
--     insert {name, count, quality, spoiled}  items into the fuel slot
--     spoil_slot {ticks} | spoil_hand {ticks} | spoil_chest {ticks}  the stack there spoils that many ticks later
--     signal {on}  signal A on the wire or not
-- options.pitch {x, y, per_row} sets the scenarios' spots (beacons need more room); options.global_power powers the surface
-- without poles; options.prototypes adds what the prototypes of the burners and of their fuels say to the log.
local entities, surface = ...
local base
for _, entity in pairs(entities) do if entity.valid then base = entity.position end end

local PREP = {ore = "iron-ore", plate = "iron-plate"}

local function clear(area)
    for _, other in pairs(surface.find_entities_filtered({area = area})) do
        if other.valid and other.type ~= "character" then other.destroy() end
    end
end

local rows, runs = {}, {}
local info = {scenarios = {}, status = {}}
local first_force = game.forces["player"]
for key, value in pairs(options.force or {}) do first_force[key] = value end
info.force = {inserter_stack_size_bonus = first_force.inserter_stack_size_bonus,
    bulk_inserter_capacity_bonus = first_force.bulk_inserter_capacity_bonus}
if options.scenarios[1] and options.productivity == false then first_force.mining_drill_productivity_bonus = 0 end
for key, value in pairs(defines.entity_status) do info.status[tostring(value)] = key end

--- a value to a step: the game's sums carry noise far below what any check reads, and the log is kept
local function round(value, scale) return math.floor(value * scale + 0.5) / scale end
local energy_gap = 0

--- a value as the double it is: 17 digits read back the same number
local function exact(value) return string.format("%.17g", value) end

local pitch = options.pitch or {x = 9, y = 12, per_row = 10}
if options.global_power then
    surface.create_global_electric_network()
    local source = surface.create_entity({name = "electric-energy-interface", position = {base.x - 6, base.y}, force = "player"})
    source.electric_buffer_size, source.power_production, source.energy = 1e10, 1e8, 1e10
end

local function item_count(inventory, name) return inventory and inventory.get_item_count(name) or 0 end

--- where the beacons stand, as offsets from the machine: a ring of 12 whose supply areas all reach it
local RING = {{-5, -5}, {-2, -5}, {1, -5}, {5, -5}, {5, -2}, {5, 1}, {5, 5}, {2, 5}, {-1, 5}, {-5, 5}, {-5, 2}, {-5, -1}}

local function put_modules(inventory, modules)
    for _, module in ipairs(modules) do
        local stack = type(module) == "string" and {name = module, count = 1} or {name = module.name, quality = module.quality, count = 1}
        assert(inventory.insert(stack) == 1, "no room for " .. stack.name)
    end
end

--- a detailed scenario's modules, beacons and wire
local function equip(run)
    local spec, entity = run.spec, run.entity
    if spec.modules then put_modules(entity.get_module_inventory(), spec.modules) end
    if spec.beacons then
        run.beacons = {}
        for k = 1, spec.beacons.count do
            local beacon = surface.create_entity({name = "beacon", position = {run.ox + RING[k][1], run.oy + RING[k][2]}, force = "player",
                quality = spec.beacons.quality})
            put_modules(beacon.get_module_inventory(), spec.beacons.modules)
            run.beacons[k] = beacon
        end
    end
    if spec.circuit then
        local red = defines.wire_connector_id.circuit_red
        run.combinator = surface.create_entity({name = "constant-combinator", position = {run.ox + 3.5, run.oy + 3.5}, force = "player"})
        local section = run.combinator.get_control_behavior().get_section(1)
        section.set_slot(1, {value = {type = "virtual", name = "signal-A", quality = "normal"}, min = 1})
        run.section = section
        run.wired = run.combinator.get_wire_connector(red, true).connect_to(entity.get_wire_connector(red, true), false, defines.wire_origin.player)
        local control = entity.get_or_create_control_behavior()
        control.circuit_enable_disable = true
        control.circuit_condition = {first_signal = {type = "virtual", name = "signal-A"}, comparator = ">", constant = 0}
    end
end

local function build(spec, index, runs)
    local ex = base.x + 10 + (index % pitch.per_row) * pitch.x
    local ey = base.y + 14 + math.floor(index / pitch.per_row) * pitch.y
    local proto = prototypes.entity[spec.entity]
    local width = proto.collision_box.right_bottom.x - proto.collision_box.left_top.x
    local odd = math.floor(width + 0.5) % 2 == 1
    local ox = odd and (math.floor(ex) + 0.5) or math.floor(ex)
    local oy = odd and (math.floor(ey) + 0.5) or math.floor(ey)
    if spec.at_drop_of then
        -- stands where the drill of an earlier scenario drops: a furnace whose box holds the drop position
        local drop = runs[spec.at_drop_of].entity.drop_position
        ox, oy = math.floor(drop.x) + 1, math.floor(drop.y) + 1
    else
        local reach = math.max(6, math.min(pitch.x, pitch.y) / 2)
        clear({{ox - reach, oy - reach}, {ox + reach, oy + reach}})
    end
    local run = {spec = spec, ox = ox, oy = oy}
    if spec.entity == "burner-mining-drill" then
        for dx = -3, 3 do for dy = -3, 3 do
            surface.create_entity({name = PREP.ore, position = {ox + dx, oy + dy}, amount = 1000000})
        end end
    end
    local direction = spec.entity == "burner-mining-drill" and defines.direction.east or defines.direction.north
    local entity = surface.create_entity({name = spec.entity, position = {ox, oy}, force = "player", direction = direction,
        recipe = spec.recipe})
    run.entity = entity
    assert(entity, "could not build " .. spec.entity)
    if spec.recipe and entity.type == "assembling-machine" and not entity.get_recipe() then entity.set_recipe(spec.recipe) end
    if spec.entity == "burner-mining-drill" and not spec.no_chest then
        run.chest = surface.create_entity({name = "steel-chest", position = entity.drop_position, force = "player"})
    end
    if spec.mode == "feed" or spec.mode == "feed-idle" then
        local half = width / 2
        run.source = surface.create_entity({name = "steel-chest", position = {ox - half - 1.5, oy}, force = "player"})
        for _, stack in ipairs(spec.chest or {{name = spec.fuel, count = spec.supply or 500}}) do
            run.source.get_inventory(defines.inventory.chest).insert(stack)
        end
        run.inserter = surface.create_entity({name = spec.inserter or "inserter", position = {ox - half - 0.5, oy}, force = "player", direction = defines.direction.west})
        if not options.global_power then
        run.pole = surface.create_entity({name = "electric-energy-interface", position = {ox - half - 0.5, oy + 3}, force = "player"})
        run.pole.electric_buffer_size = 1e10
        run.pole.power_production = 1e7
        run.pole.energy = 1e10
        local pole = surface.create_entity({name = "small-electric-pole", position = {ox - half - 0.5, oy + 1}, force = "player"})
        run.pole_entity = pole
        end
    end
    local burner = entity.burner
    if options.detail then equip(run) end
    if spec.fuel and (spec.count or 0) > 0 then
        entity.get_fuel_inventory().insert({name = spec.fuel, count = spec.count, quality = spec.fuel_quality, spoil_percent = spec.fuel_spoiled})
    end
    if spec.fuel and spec.remaining_mj and spec.remaining_mj > 0 then
        burner.currently_burning = spec.burning or spec.fuel
        burner.remaining_burning_fuel = spec.remaining_mj * 1e6
    end
    if spec.heat_j then burner.heat = spec.heat_j end
    return run
end

local function output_inventory(run)
    local entity = run.entity
    if entity.type == "mining-drill" then return run.chest and run.chest.get_inventory(defines.inventory.chest) or nil end
    return entity.get_inventory(defines.inventory.crafter_output)
end

local function input_inventory(run)
    return run.entity.get_inventory(defines.inventory.crafter_input)
end

--- keeps a machine supplied with what it works on; `blocked` leaves its output alone, `starved` gives no ingredients
local function supply(run, starved, blocked)
    local spec, entity = run.spec, run.entity
    if entity.type == "mining-drill" then
        if not blocked and run.chest then
            local chest = run.chest.get_inventory(defines.inventory.chest)
            local ore = item_count(chest, PREP.ore)
            if ore >= 1000 then chest.remove({name = PREP.ore, count = ore}); run.taken = (run.taken or 0) + ore end
        end
        return
    end
    if not starved then
        local input = input_inventory(run)
        if entity.type == "furnace" then
            if item_count(input, PREP.ore) < 20 then input.insert({name = PREP.ore, count = 30}) end
        elseif spec.recipe == "bioflux" then
            if item_count(input, "yumako-mash") < 60 then input.insert({name = "yumako-mash", count = 60}) end
            if item_count(input, "jelly") < 60 then input.insert({name = "jelly", count = 60}) end
        elseif spec.recipe == "nutrients-from-yumako-mash" then
            if item_count(input, "yumako-mash") < 20 then input.insert({name = "yumako-mash", count = 20}) end
        end
    end
    if not blocked then
        local output = output_inventory(run)
        for _, content in pairs(output.get_contents()) do
            if content.count >= 40 then output.remove({name = content.name, count = content.count, quality = content.quality}); run.taken = (run.taken or 0) + content.count end
        end
    end
end

--- what the machine's gap does on its first tick
local function enter_gap(run)
    local spec, entity = run.spec, run.entity
    if spec.gap_mode == "ingredients" then
        local input = input_inventory(run)
        if input then input.clear() end
    elseif spec.gap_mode == "output" then
        local output = output_inventory(run)
        local item = entity.type == "mining-drill" and PREP.ore or (entity.type == "furnace" and PREP.plate or "biter-egg")
        if spec.entity == "biochamber" then item = spec.recipe == "nutrients-from-yumako-mash" and "nutrients" or "bioflux" end
        output.insert({name = item, count = 100000})
    elseif spec.gap_mode == "disabled" then
        entity.disabled_by_script = true
    end
end

local function leave_gap(run)
    local spec, entity = run.spec, run.entity
    if spec.gap_mode == "output" then output_inventory(run).clear() end
    if spec.gap_mode == "disabled" then entity.disabled_by_script = false end
end

local function progress(entity)
    if entity.type == "mining-drill" then return entity.mining_progress, entity.bonus_mining_progress end
    return entity.crafting_progress, entity.bonus_progress or 0
end

local function output_count(run)
    local total = run.taken or 0
    local output = output_inventory(run)
    if output then for _, content in pairs(output.get_contents()) do total = total + content.count end end
    return total
end

for index, spec in ipairs(options.scenarios) do
    local run = build(spec, index - 1, runs)
    run.log = {}
    run.inserted = {}
    runs[index] = run
    local entity = run.entity
    info.scenarios[index] = {name = spec.name, entity = spec.entity, unit = entity.unit_number, heat_capacity = entity.burner.heat_capacity,
        energy_usage = entity.prototype.get_max_energy_usage(),
        fuel_value = spec.fuel and prototypes.item[spec.fuel].fuel_value or 0,
        stack_size = spec.fuel and prototypes.item[spec.fuel].stack_size or 0,
        crafting_speed = entity.type ~= "mining-drill" and entity.crafting_speed or nil,
        mining_speed = entity.type == "mining-drill" and entity.prototype.mining_speed or nil,
        fuel_slots = #entity.get_fuel_inventory(), effectivity = entity.prototype.burner_prototype.effectivity,
        position = {x = run.ox, y = run.oy}}
    local inventories = {}
    for i = 1, entity.get_max_inventory_index() do
        local inventory = entity.get_inventory(i)
        if inventory then inventories[tostring(i)] = {size = #inventory, name = inventory.name or ""} end
    end
    info.scenarios[index].inventories = inventories
    if run.inserter then
        info.scenarios[index].inserter = {pickup = run.inserter.pickup_target and run.inserter.pickup_target.name or "none",
            drop = run.inserter.drop_target and run.inserter.drop_target.name or "none"}
    end
end

--- what the burners' prototypes and their fuels say; every item that leaves something behind when it is burned
local function read_prototypes()
    local out = {burners = {}, fuels = {}, burnt_results = {}}
    local categories = {}
    for _, name in ipairs({"stone-furnace", "steel-furnace", "burner-mining-drill", "captive-biter-spawner", "biochamber"}) do
        local proto = prototypes.entity[name]
        local fuel_categories = {}
        for category in pairs(proto.burner_prototype.fuel_categories) do
            table.insert(fuel_categories, category)
            categories[category] = true
        end
        out.burners[name] = {fuel_categories = fuel_categories, circuit_wire_distance = proto.get_max_circuit_wire_distance(),
            module_slots = proto.module_inventory_size or 0, allowed_effects = proto.allowed_effects}
    end
    for name, item in pairs(prototypes.item) do
        local listed = item.fuel_categories or {}
        if item.burnt_result then out.burnt_results[name] = {categories = listed, result = item.burnt_result.name} end
        for _, category in pairs(listed) do
            if categories[category] then
                out.fuels[name] = {categories = listed, fuel_value = item.fuel_value, burnt_result = item.burnt_result and item.burnt_result.name or "none",
                    spoil_ticks = item.get_spoil_ticks(), spoil_ticks_legendary = item.get_spoil_ticks("legendary"),
                    spoil_result = item.spoil_result and item.spoil_result.name or "none"}
            end
        end
    end
    return out
end
if options.prototypes then info.prototypes = read_prototypes() end

--- a stack as "name" or "name:quality", nothing for an empty one
local function stack_name(stack)
    if not (stack and stack.valid_for_read) then return "" end
    return stack.quality.name == "normal" and stack.name or (stack.name .. ":" .. stack.quality.name)
end
local function spoiled(stack) return stack and stack.valid_for_read and exact(stack.spoil_percent) or "0" end

--- every inventory of the machine and the feed's chest, as "number:item=count,..." with a bar between them
local function contents(run)
    local parts = {}
    local function add(label, inventory)
        local items = {}
        for k = 1, #inventory do
            local stack = inventory[k]
            if stack.valid_for_read then table.insert(items, stack_name(stack) .. "=" .. stack.count) end
        end
        if #items > 0 then table.insert(parts, label .. ":" .. table.concat(items, ",")) end
    end
    for i = 1, run.entity.get_max_inventory_index() do
        local inventory = run.entity.get_inventory(i)
        if inventory and not (inventory == run.entity.get_module_inventory()) then add(tostring(i), inventory) end
    end
    if run.source then add("chest", run.source.get_inventory(defines.inventory.chest)) end
    return table.concat(parts, "|")
end

--- the columns of options.detail, after the ones of every run: the doubles are texts of 17 digits; `contents` is given in
--- the ticks it changed and "" in the others
local DETAIL = {"heat_capacity", "consumption_bonus", "slot_item", "slot_count", "slot_spoiled", "burning_quality", "hand_item", "hand_spoiled", "contents", "switched_off"}
local function detail(run, row)
    local entity, burner = run.entity, run.entity.burner
    local prog, bonus = progress(entity)
    row[2], row[3], row[6], row[7] = exact(burner.heat), exact(burner.remaining_burning_fuel), exact(prog), exact(bonus)
    local slot = entity.get_fuel_inventory()[1]
    local hand = run.inserter and run.inserter.held_stack
    local now = contents(run)
    local changed = now ~= run.contents
    run.contents = now
    for _, value in ipairs({exact(burner.heat_capacity), exact(entity.consumption_bonus), stack_name(slot), slot.valid_for_read and slot.count or 0,
        spoiled(slot), burner.currently_burning and burner.currently_burning.quality.name or "", stack_name(hand), spoiled(hand),
        changed and now or "", entity.disabled_by_control_behavior and 1 or 0}) do table.insert(row, value) end
end

local ACTIONS = {
    insert = function(run, action)
        local put = run.entity.get_fuel_inventory().insert({name = action.name, count = action.count or 1, quality = action.quality, spoil_percent = action.spoiled})
        table.insert(run.inserted, {t = action.t, name = action.name, put = put})
    end,
    spoil_slot = function(run, action) run.entity.get_fuel_inventory()[1].spoil_tick = game.tick + action.ticks end,
    spoil_hand = function(run, action) if run.inserter.held_stack.valid_for_read then run.inserter.held_stack.spoil_tick = game.tick + action.ticks end end,
    spoil_chest = function(run, action) run.source.get_inventory(defines.inventory.chest)[1].spoil_tick = game.tick + action.ticks end,
    signal = function(run, action) run.section.active = action.on end,
}

local started = game.tick
script.on_nth_tick(1, function()
    local t = game.tick - started
    for index, run in ipairs(runs) do
        local spec, entity = run.spec, run.entity
        local in_gap = spec.gap and t >= spec.gap and t < (spec.gap_end or math.huge)
        if in_gap and not run.in_gap then run.in_gap = true; enter_gap(run) end
        if run.in_gap and not in_gap then run.in_gap = false; leave_gap(run) end
        if spec.mode ~= "idle" and spec.mode ~= "feed-idle" and spec.mode ~= "passive" then
            supply(run, in_gap and spec.gap_mode == "ingredients", in_gap and spec.gap_mode == "output")
        end
        if spec.refuel and spec.refuel[tostring(t)] then
            entity.get_fuel_inventory().insert({name = spec.fuel, count = spec.refuel_count or 1})
        end
        for _, action in ipairs(spec.actions or {}) do if action.t == t then ACTIONS[action.act](run, action) end end
        local burner = entity.burner
        energy_gap = math.max(energy_gap, math.abs(entity.energy - burner.heat))
        local prog, bonus = progress(entity)
        local burning = burner.currently_burning
        table.insert(run.log, {
            t, round(burner.heat, 1e3), round(burner.remaining_burning_fuel, 1e3), item_count(entity.get_fuel_inventory(), spec.fuel or "coal"),
            burning and burning.name.name or "", round(prog, 1e9), round(bonus, 1e9), entity.status or -1, output_count(run),
            (entity.type ~= "mining-drill" and entity.products_finished or 0), run.inserter and run.inserter.status or -1,
            run.inserter and (run.inserter.held_stack.valid_for_read and run.inserter.held_stack.count or 0) or 0,
        })
        if options.detail then detail(run, run.log[#run.log]) end
        if spec.mode == "idle" or spec.mode == "feed-idle" then
            -- ingredients are not given; a feed-idle machine only gets fuel from its inserter
        end
    end
    if t >= options.ticks then
        script.on_nth_tick(1, nil)
        info.energy_gap = energy_gap
        local out = {info = info, columns = {"t", "heat", "remaining", "fuel_count", "burning", "progress", "bonus", "status", "output", "finished", "inserter_status", "hand"}, runs = {}}
        if options.detail then for _, column in ipairs(DETAIL) do table.insert(out.columns, column) end end
        for index, run in ipairs(runs) do
            out.runs[run.spec.name] = run.log
            if options.detail then
                -- read at the end: the effects of beacons and modules are not there yet when the machine is built
                local entity, scenario = run.entity, info.scenarios[index]
                scenario.crafting_speed = entity.type ~= "mining-drill" and entity.crafting_speed or nil
                scenario.effects = entity.effects
                scenario.productivity_bonus = entity.productivity_bonus
                scenario.wired = run.wired
                scenario.inserted = run.inserted
                scenario.working_beacons = run.beacons and entity.beacons_count or 0
            end
            -- items lying on the ground around a machine at the end: where products go that do not fit
            local ground = {}
            for _, item in pairs(surface.find_entities_filtered({type = "item-entity", position = run.entity.position, radius = 6})) do
                ground[item.stack.name] = (ground[item.stack.name] or 0) + item.stack.count
            end
            info.scenarios[index].ground_items = ground
        end
        helpers.write_file("fuel-probe.json", helpers.table_to_json(out), false)
    end
end)
