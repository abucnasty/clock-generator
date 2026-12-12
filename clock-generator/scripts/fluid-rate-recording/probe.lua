-- The generated clock is built and wired at tick zero of each copy.
-- Each inter-tick transition compares two reads from the same on_nth_tick phase.
local TRACE = "fluid-rate.ndjson"
local lines = {}
local started = false
local function flush()
    if #lines == 0 then return end
    helpers.write_file(TRACE, table.concat(lines, "\n") .. "\n", started)
    started = true
    lines = {}
end
local function emit(row)
    lines[#lines + 1] = helpers.table_to_json(row)
    if #lines >= 120 then flush() end
end

local ids = {ore = 40, calcite = 42, plate = 44, ore_chest = 41, calcite_chest = 43, sink = 45}
local arm_ids = {ids.ore, ids.calcite, ids.plate}
local endpoints = {
    [ids.ore] = {ids.ore_chest, 10}, [ids.calcite] = {ids.calcite_chest, 10}, [ids.plate] = {30, ids.sink},
}
local stack_sizes = {5, 1, 5}
local status_names = {}
for name, code in pairs(defines.entity_status) do status_names[code] = name end
local ore, plate, fluid = plan.metal .. "-ore", plan.metal .. "-plate", "molten-" .. plan.metal
local function molten(amount)
    return {name = fluid, amount = amount, temperature = prototypes.fluid[fluid].default_temperature}
end

local function place_copy(name, cell)
    local blueprint = cell and cell.blueprint or plan.blueprint
    local surface = game.create_surface("fluid-rate-" .. name,
        name == "draw" and {width = 128, height = 224} or {width = 96, height = 64})
    surface.generate_with_lab_tiles = true
    surface.request_to_generate_chunks({0, 0}, 2)
    surface.force_generate_chunk_requests()
    local force = game.create_force("fluid-rate-" .. name)
    for _, key in ipairs{"bulk_inserter_capacity_bonus", "inserter_stack_size_bonus", "belt_stack_size_bonus", "mining_drill_productivity_bonus"} do
        force[key] = cell and cell.arm_research[key] or plan.research[key]
    end
    local function place(def)
        return assert(surface.create_entity{
            name = def.name, position = def.position, direction = def.direction or defines.direction.north,
            mirror = def.mirror or false, force = force, quality = def.quality or "normal",
        }, name .. ": failed to place " .. def.name)
    end
    if blueprint.tiles then surface.set_tiles(blueprint.tiles, true, false, false, false) end
    local entities, numbers = {}, {}
    local function place_fixture_entity(def)
        local entity = cell and def.recipe
            and place{name = def.name, position = def.position, mirror = def.mirror, quality = def.quality} or place(def)
        entities[def.entity_number] = entity
        numbers[entity.unit_number] = def.entity_number
        if def.recipe then
            force.recipes[def.recipe].enabled = true
            entity.set_recipe(def.recipe, "normal")
            -- Foundries are placed facing north until a recipe opens their fluid boxes.
            entity.direction = def.direction or defines.direction.north
            entity.disabled_by_script = true
        elseif entity.type == "inserter" then
            local arm_name = name .. ": inserter #" .. def.entity_number
            local pair = assert(endpoints[def.entity_number], arm_name .. " has no fixture endpoints")
            local pickup = assert(entities[pair[1]], arm_name .. " is missing its pickup entity")
            local drop = assert(entities[pair[2]], arm_name .. " is missing its drop entity")
            -- Bind targets before the script gate prevents the arm's first update.
            entity.pickup_target = pickup
            entity.drop_target = drop
            entity.inserter_stack_size_override = def.override_stack_size or 0
            entity.disabled_by_script = true
            assert(entity.pickup_target == pickup and entity.drop_target == drop,
                arm_name .. " did not retain its pickup and drop targets")
        elseif def.infinity_settings and def.entity_number ~= ids.sink then
            for _, filter in ipairs(def.infinity_settings.filters) do
                entity.set_infinity_container_filter(filter.index, {name = filter.name, count = filter.count, mode = filter.mode})
            end
        end
    end
    -- Place the endpoints first so the arms can bind them during placement.
    local function is_arm(def)
        if cell then return endpoints[def.entity_number] ~= nil end
        return def.name == "bulk-inserter"
    end
    for _, def in ipairs(blueprint.entities) do
        if not is_arm(def) then place_fixture_entity(def) end
    end
    for _, def in ipairs(blueprint.entities) do
        if is_arm(def) then place_fixture_entity(def) end
    end
    -- Keep the fixture's sink chest and endpoint. Retain plates so its inventory independently verifies deliveries.
    entities[ids.sink].remove_unfiltered_items = false
    local left = place{name = "substation", position = {x = -5, y = 1}}
    local right = place{name = "substation", position = {x = 8, y = 1}}
    local power = place{name = "electric-energy-interface", position = {x = 8.5, y = -5.5}}
    power.electric_buffer_size = 10000000
    power.power_production = 10000000
    power.power_usage = 0
    power.energy = power.electric_buffer_size
    return {name = name, cell = cell, surface = surface, force = force, place = place, entities = entities, numbers = numbers, pole = right, left = left, power = power,
        melter = entities[10], caster = entities[30], pipe = entities[20], last_arm = {}}
end

local function install_clock(copy)
    local inventory = game.create_inventory(1)
    local stack = inventory[1]
    assert(stack.import_stack(copy.cell and copy.cell.clock or plan.clock) >= 0 and stack.is_blueprint_setup(), "cannot import the pinned clock blueprint")
    local ghosts = stack.build_blueprint{
        surface = copy.surface, force = copy.force, position = {x = 5, y = 7}, build_mode = defines.build_mode.forced,
    }
    local total = #stack.get_blueprint_entities()
    inventory.destroy()
    assert(#ghosts == total, "clock blueprint did not place all ghosts")
    local wired, combinators = {}, {}
    copy.gates = {}
    for _, ghost in ipairs(ghosts) do
        local tags = ghost.tags or {}
        local _, entity = ghost.revive{raise_revive = true}
        assert(entity, "clock ghost did not revive")
        combinators[#combinators + 1] = entity
        if string.sub(entity.combinator_description or "", 1, 9) == "Clock for" then
            assert(not copy.counter, "multiple counters in exported blueprint")
            copy.counter = entity
        end
        for _, id in ipairs(tags.clock_generator_inserters or {}) do
            assert(not wired[id], "export wires an arm twice")
            local arm = assert(copy.entities[arm_ids[id]], "unknown inserter in clock export")
            local wire = entity.get_wire_connector(defines.wire_connector_id.combinator_output_green, true)
            local connector = arm.get_wire_connector(defines.wire_connector_id.circuit_green, true)
            assert(wire.connect_to(connector, false, defines.wire_origin.player), "clock-to-inserter wire failed")
            local behavior = arm.get_or_create_control_behavior()
            behavior.circuit_enable_disable = true
            behavior.circuit_condition = {first_signal = {type = "virtual", name = "signal-anything"}, comparator = ">", constant = 0}
            wired[id] = true
            copy.gates[id] = entity
        end
    end
    assert(copy.counter, "exported clock counter is missing")
    assert(wired[1] and wired[2] and not wired[3], "clock-to-arm wiring differs from export schedule")
    local network = copy.pole.electric_network_id
    assert(network and copy.left.electric_network_id == network and copy.power.electric_network_id == network, "fixture poles are split")
    for _, entity in ipairs(combinators) do
        if entity.type ~= "constant-combinator" then
            assert(entity.electric_network_id == network, "clock combinator has no fixture power")
        end
    end
    copy.wired = game.tick
end

local function get_segment(entity)
    if not entity.has_fluid_segment(1) then return nil end
    return entity.get_fluid_segment_id(1)
end

local function direction(port)
    local dx = port.target_position.x - port.position.x
    local dy = port.target_position.y - port.position.y
    if dx == 0 and dy < 0 then return defines.direction.north end
    if dx > 0 and dy == 0 then return defines.direction.east end
    if dx == 0 and dy > 0 then return defines.direction.south end
    if dx < 0 and dy == 0 then return defines.direction.west end
    error("connected surface port has no cardinal direction")
end

local function topology(copy)
    local segments, links = {}, {}
    local function read_ports(entity, id)
        local row = {live_ports = 0, capacity = entity.get_fluid_capacity(1)}
        for _, port in ipairs(entity.get_fluid_box_pipe_connections(1) or {}) do
            if port.target then
                local target = assert(copy.numbers[port.target.unit_number], "fluid link leaves the fixture")
                local kind = port.connection_type == "normal" and "surface" or port.connection_type
                if id < target then links[#links + 1] = {id, target, kind} end
                row.live_ports = row.live_ports + 1
                if id == 10 or id == 30 then
                    assert(kind == "surface", "foundry port is not a surface port")
                    row.position, row.direction = port.position, direction(port)
                    row.segment = get_segment(port.target)
                    row.target, row.flow = target, port.flow_direction
                end
            end
        end
        return row
    end
    local melter, caster = read_ports(copy.melter, 10), read_ports(copy.caster, 30)
    for number, entity in pairs(copy.entities) do
        if entity.type == "pipe" or entity.type == "pipe-to-ground" or entity.type == "storage-tank" then
            read_ports(entity, number)
            local segment_id = assert(get_segment(entity), "storage is missing a native segment")
            local result = segments[segment_id] or {id = segment_id, capacity = entity.get_fluid_segment_capacity(1), members = {}}
            segments[segment_id] = result
            result.members[#result.members + 1] = {entity_number = number, capacity = entity.get_fluid_capacity(1)}
        end
    end
    local rows = {}
    for _, segment in pairs(segments) do
        table.sort(segment.members, function(a, b) return a.entity_number < b.entity_number end)
        rows[#rows + 1] = segment
    end
    table.sort(rows, function(a, b) return a.id < b.id end)
    table.sort(links, function(a, b) return a[1] < b[1] or a[1] == b[1] and a[2] < b[2] end)
    return {melter = melter, caster = caster, segments = rows, links = links}
end

local function verify_fixture(copy, layout)
    local blueprint = copy.cell and copy.cell.blueprint or plan.blueprint
    local network = copy.pole.electric_network_id
    local read = { research = {}, machines = {}, arms = {}}
    for _, key in ipairs{"bulk_inserter_capacity_bonus", "inserter_stack_size_bonus", "belt_stack_size_bonus", "mining_drill_productivity_bonus"} do
        read.research[key] = copy.force[key]
        local expected = copy.cell and copy.cell.arm_research[key] or plan.research[key]
        assert(read.research[key] == expected, "fixture research differs")
    end
    for _, def in ipairs(blueprint.entities) do
        if def.recipe then
            local entity = copy.entities[def.entity_number]
            local recipe, quality = entity.get_recipe()
            local row = { recipe = recipe.name, quality = entity.quality.name, recipe_quality = quality and quality.name or "normal",
                speed = entity.crafting_speed, productivity = entity.productivity_bonus, direction = entity.direction,
                mirror = entity.mirroring, network = entity.electric_network_id, energy = entity.energy }
            assert(row.recipe == def.recipe and row.recipe_quality == "normal" and row.quality == "normal"
                and row.speed == 4 and row.productivity == 0.5 and row.network == network and row.energy > 0
                and row.direction == (def.direction or defines.direction.north) and row.mirror == (def.mirror or false), "foundry profile differs")
            assert(recipe.productivity_bonus == 0, "unexpected recipe research")
            read.machines[#read.machines + 1] = row
        end
    end
    for i, id in ipairs(arm_ids) do
        local arm = copy.entities[id]
        local source = arm.pickup_target and copy.numbers[arm.pickup_target.unit_number]
        local target = arm.drop_target and copy.numbers[arm.drop_target.unit_number]
        local row = {source = source, target = target, hand = arm.inserter_target_pickup_count, network = arm.electric_network_id,
            energy = arm.energy, quality = arm.quality.name}
        local hand = i == 1 and copy.cell and copy.cell.hand or stack_sizes[i]
        if i == 2 and copy.cell then hand = copy.cell.calcite_hand or hand end
        if copy.cell then
            row.prototype = arm.name
            assert(row.prototype == (i == 1 and copy.cell.prototype or "bulk-inserter"), "inserter prototype differs: #" .. id)
        end
        assert(source == endpoints[id][1] and target == endpoints[id][2] and row.hand == hand
            and row.network == network and row.energy > 0 and row.quality == "normal", "inserter profile differs: #" .. id)
        read.arms[i] = row
    end
    layout.verified, layout.hardware, layout.clock = true, read, {scheduled = plan.scheduled, start_offset = copy.cell and copy.cell.offset}
end

local function read_fluid(value)
    return {amount = value and value.amount or 0, fluid = value and value.name or ""}
end

local function box(entity)
    return read_fluid(entity.get_fluid(1))
end

local function segment(copy)
    local value = read_fluid(copy.pipe.get_fluid_segment_fluid(1))
    value.id = get_segment(copy.pipe)
    return value
end

local function powered(entity)
    return entity.electric_network_id ~= nil and entity.energy > 0
end

local function machine(entity)
    local input = entity.get_inventory(defines.inventory.crafter_input)
    local output = entity.get_output_inventory()
    return {box = box(entity), ore = input.get_item_count(ore), calcite = input.get_item_count("calcite"),
        plates = output.get_item_count(plate), in_craft = entity.is_crafting(), progress = entity.crafting_progress, disabled = entity.disabled_by_script,
        bonus = entity.bonus_progress, finished = entity.products_finished, status = status_names[entity.status], powered = powered(entity)}
end

local function arm_state(arm, last)
    local hand = arm.held_stack
    local position, pickup, drop = arm.held_stack_position, arm.pickup_position, arm.drop_position
    local phase = last and last.phase or "rest"
    if position.x == pickup.x and position.y == pickup.y then phase = "pickup"
    elseif position.x == drop.x and position.y == drop.y then phase = "drop"
    elseif last and (position.x ~= last.x or position.y ~= last.y) then
        local dx, dy = drop.x - pickup.x, drop.y - pickup.y
        phase = (position.x - last.x) * dx + (position.y - last.y) * dy >= 0 and "toward-drop" or "toward-pickup"
    end
    return {x = position.x, y = position.y, phase = phase, state = status_names[arm.status],
        item = hand.valid_for_read and hand.name or "", count = hand.valid_for_read and hand.count or 0, gate = not arm.disabled_by_control_behavior,
        powered = powered(arm)}
end

local function place_thresholds(copy)
    copy.surface.request_to_generate_chunks({0, 64}, 2)
    copy.surface.force_generate_chunk_requests()
    local cells = {}
    for i, def in ipairs(plan.threshold_cells) do
        local x, y = -40 + ((i - 1) % 6) * 16, 17 + math.floor((i - 1) / 6) * 16
        local function place(name, dx, dy, direction, quality)
            return copy.place{name = name, position = {x = x + dx, y = y + dy}, direction = direction, quality = quality}
        end
        local melter = place("foundry", 0.5, 0.5, defines.direction.north)
        local recipe = plan.metal .. "-ore-melting"
        copy.force.recipes[recipe].enabled = true
        melter.set_recipe(recipe, "normal")
        melter.direction = defines.direction.north
        melter.disabled_by_script = true
        local pole = place("substation", 0, -5)
        local cell = {def = def, melter = melter, pole = pole, chests = {}, arms = {}, last_arm = {}}
        cells[i] = cell
        if def.pipe then cell.pipe = place("pipe", -0.5, -2.5) end
        if def.fast then
            local beacon = place("beacon", 4.5, 0.5, defines.direction.north, "legendary")
            assert(beacon.get_module_inventory().insert{name = "speed-module-3", quality = "normal", count = 2} == 2,
                def.id .. ": could not install beacon modules")
            local modules = melter.get_module_inventory()
            assert(modules.insert{name = "speed-module-3", quality = "legendary", count = 2} == 2
                and modules.insert{name = "speed-module-2", quality = "legendary", count = 2} == 2,
                def.id .. ": could not install foundry modules")
            cell.beacon = beacon
        end
        if def.feed == "arms" then
            for j, feed in ipairs{{dx = -0.5, item = ore, stock = 50, hand = 5}, {dx = 1.5, item = "calcite", stock = 10, hand = 1}} do
                local chest = place("infinity-chest", feed.dx, 4.5)
                chest.set_infinity_container_filter(1, {name = feed.item, count = feed.stock, mode = "exactly"})
                local arm = place("bulk-inserter", feed.dx, 3.5, defines.direction.south)
                arm.pickup_target = chest
                arm.drop_target = melter
                arm.inserter_stack_size_override = feed.hand
                arm.disabled_by_script = true
                cell.chests[j], cell.arms[j] = chest, arm
            end
        end
    end
    return cells
end

local function threshold_layout(cell, network)
    local melter = cell.melter
    local ports, connected_pipe = 0, false
    for _, port in ipairs(melter.get_fluid_box_pipe_connections(1) or {}) do
        if port.target then
            ports = ports + 1
            connected_pipe = connected_pipe or port.target == cell.pipe
        end
    end
    local feeders_verified = true
    for i, arm in ipairs(cell.arms) do
        feeders_verified = feeders_verified and arm.pickup_target == cell.chests[i] and arm.drop_target == melter
            and arm.inserter_target_pickup_count == stack_sizes[i] and arm.direction == defines.direction.south
            and arm.electric_network_id == network and powered(arm)
    end
    local beacons = melter.get_beacons() or {}
    if cell.beacon then
        assert(#beacons == 1 and beacons[1] == cell.beacon and powered(cell.beacon)
            and cell.beacon.electric_network_id == network, cell.def.id .. ": speed beacon does not affect its foundry")
    end
    return {speed = melter.crafting_speed, productivity = melter.productivity_bonus,
        quality = melter.quality.name, recipe = melter.get_recipe().name,
        direction = melter.direction, live_ports = ports, connected_pipe = connected_pipe, capacity = melter.get_fluid_capacity(1),
        powered = powered(melter) and melter.electric_network_id == network and cell.pole.electric_network_id == network,
        feeders_verified = feeders_verified, beacons = #beacons}
end

local function threshold_sample(cell, offset, network)
    local def, melter = cell.def, cell.melter
    local row = {}
    local box_amount
    local function pipe()
        local value = read_fluid(cell.pipe.get_fluid_segment_fluid(1))
        value.id = get_segment(cell.pipe)
        value.capacity = cell.pipe.get_fluid_segment_capacity(1)
        return value
    end
    local function stock_craft()
        local input = melter.get_inventory(defines.inventory.crafter_input)
        local function read()
            return {ore = input.get_item_count(ore), calcite = input.get_item_count("calcite")}
        end
        local before = read()
        assert(input.insert{name = ore, count = 50} == 50, def.id .. ": could not stock ore")
        assert(input.insert{name = "calcite", count = 1} == 1, def.id .. ": could not stock calcite")
        return {before = before, after = read()}
    end
    if offset == 0 then
        row.layout = threshold_layout(cell, network)
        if def.feed == "stock" then stock_craft() end
        if not def.seed_craft then box_amount = def.amount end
    end
    if cell.pipe then
        local before = pipe()
        if offset == 0 then
            cell.pipe.set_fluid_segment_fluid(1, molten(before.capacity))
            row.pipe_write = {requested = before.capacity, before = before, after = pipe()}
        end
        row.pipe = pipe()
    end
    for _, step in ipairs(def.release or {}) do
        if offset == step.at then box_amount = step.amount end
    end
    if def.seed_craft and not cell.seeded and melter.products_finished == def.seed_craft - 1
        and melter.is_crafting() and melter.crafting_progress >= 0.5 and melter.crafting_progress < 1 then
        box_amount, cell.seeded = def.amount, true
    end
    if def.seed_craft == 2 and not cell.restocked and melter.products_finished == 0
        and melter.is_crafting() and melter.crafting_progress >= 0.5 then
        row.solid_write, cell.restocked = stock_craft(), true
    end
    if offset == def.drain_at then
        local before = box(melter)
        if before.amount > 0 then melter.remove_fluid(1, before.amount) end
        row.box_write = {requested = 0, before = before, after = box(melter)}
    elseif box_amount then
        local before = box(melter)
        melter.set_fluid(1, molten(box_amount))
        row.box_write = {requested = box_amount, before = before, after = box(melter)}
    end
    if offset == (def.pipe and 2 or 0) then
        melter.disabled_by_script = false
        for _, arm in ipairs(cell.arms) do arm.disabled_by_script = false end
    end
    row.machine = machine(melter)
    if def.feed == "arms" then
        row.arms, row.supply = {}, {}
        for i, arm in ipairs(cell.arms) do
            row.arms[i] = arm_state(arm, cell.last_arm[i])
            row.supply[i] = cell.chests[i].get_inventory(defines.inventory.chest).get_item_count(i == 1 and ore or "calcite")
        end
        cell.last_arm = row.arms
    end
    emit{kind = "threshold", cell = def.id, tick = game.tick, data = row}
    if offset == def.ticks then
        melter.disabled_by_script = true
        for _, arm in ipairs(cell.arms) do arm.disabled_by_script = true end
    end
end

local function read_counter(copy)
    return copy.counter.get_signal({type = "virtual", name = "signal-clock"}, defines.wire_connector_id.combinator_output_green)
end

local function sample(copy)
    local arms = {}
    for i, id in ipairs(arm_ids) do
        local arm = arm_state(copy.entities[id], copy.last_arm[i])
        if copy.cell and copy.gates[i] then
            local signal = {type = "item", name = i == 1 and ore or "calcite"}
            arm.gate = copy.gates[i].get_signal(signal, defines.wire_connector_id.combinator_output_green) > 0
        end
        arms[i] = arm
    end
    copy.last_arm = arms
    local sink = copy.entities[ids.sink].get_inventory(defines.inventory.chest)
    local left = copy.entities[ids.ore_chest].get_inventory(defines.inventory.chest)
    local right = copy.entities[ids.calcite_chest].get_inventory(defines.inventory.chest)
    local period = copy.cell and copy.cell.period or plan.period
    local counter = read_counter(copy)
    local delivered, available
    if copy.cell then
        local sink_stock = sink.get_item_count(plate)
        delivered = (copy.plates_drained or 0) + sink_stock
        local sink_space = sink.get_insertable_count(plate)
        -- Keep the plate arm free over long witness runs. Count each drain in the delivery ledger.
        if sink_space < 2 * stack_sizes[3] then
            assert(sink.remove{name = plate, count = sink_stock} == sink_stock, "could not drain witness plate sink")
            copy.plates_drained = delivered
            sink_space = sink.get_insertable_count(plate)
        end
        available = sink_space >= stack_sizes[3]
    else
        delivered = sink.get_item_count(plate)
        available = sink.can_insert{name = plate, count = stack_sizes[3]}
    end
    emit{kind = "sample", copy = copy.name, data = {
        tick = game.tick, phase = (game.tick - copy.wired) % period, counter = counter,
        melter = machine(copy.melter), caster = machine(copy.caster), segment = segment(copy), arms = arms,
        sink = delivered, sink_available = available,
        supply = {left.get_item_count(ore), right.get_item_count("calcite")},
    }}
end

local function fluid_calibration(request, observe, seed, remove)
    local before = observe().amount
    seed(molten(request))
    local after = observe().amount
    local removed = remove(after)
    return {requested = request, before = before, after = after, removed = removed and removed.amount or 0, closing = observe().amount}
end

local function calibrate(copy)
    local result = {}
    result.segment = fluid_calibration(50.125, function() return segment(copy) end,
        function(value) copy.pipe.set_fluid_segment_fluid(1, value) end,
        function(amount) return copy.pipe.remove_fluid_segment_fluid(1, amount) end)
    for name, request in pairs{melter = 500.125, caster = 20.125} do
        local entity = copy[name]
        result[name] = fluid_calibration(request, function() return box(entity) end,
            function(value) entity.set_fluid(1, value) end, function(amount) return entity.remove_fluid(1, amount) end)
    end
    local function solid(inventory, item)
        local before = inventory.get_item_count(item)
        local added = inventory.insert{name = item, count = 5}
        return {requested = 5, before = before, added = added, after = inventory.get_item_count(item)}
    end
    local input = copy.melter.get_inventory(defines.inventory.crafter_input)
    result.ore, result.calcite = solid(input, ore), solid(input, "calcite")
    result.plate = solid(copy.caster.get_output_inventory(), plate)
    emit{kind = "calibration", data = result}
end

local function start(copy)
    local layout = topology(copy)
    emit{kind = "layout", copy = copy.name, data = layout}
    local observed, expected = layout.caster, plan.expected.port
    assert(observed.live_ports == 1 and observed.position.x == expected.position.x and observed.position.y == expected.position.y
        and observed.direction == expected.direction, "caster-port: fixture differs from static import")
    assert(#layout.segments == 1 and #layout.segments[1].members == #plan.expected.members
        and observed.segment == layout.segments[1].id, "caster-port: segment differs from static import")
    for i, member in ipairs(layout.segments[1].members) do
        assert(member.entity_number == plan.expected.members[i].entity_number, "caster-port: segment membership differs")
    end
    verify_fixture(copy, layout)
    local before = segment(copy).amount
    local cut = copy.name
    if cut == "supply" then
        for _, id in ipairs{ids.ore_chest, ids.calcite_chest} do
            copy.entities[id].set_infinity_container_filter(1, nil)
            copy.entities[id].get_inventory(defines.inventory.chest).clear()
        end
        copy.pipe.set_fluid_segment_fluid(1, molten(40))
    elseif cut == "draw" then
        assert(box(copy.melter).amount == 0, "draw: melter box must open empty")
        copy.caster.set_fluid(1, molten(layout.caster.capacity))
        copy.pipe.set_fluid_segment_fluid(1, molten(layout.segments[1].capacity - 10))
    end
    if copy.cell then
        layout.clock.installed_tick = copy.wired
        copy.wired = game.tick
    else
        install_clock(copy)
    end
    copy.melter.disabled_by_script = false
    copy.caster.disabled_by_script = cut == "draw"
    for _, id in ipairs(arm_ids) do copy.entities[id].disabled_by_script = false end
    emit{kind = "wired", copy = copy.name, tick = copy.wired, before = before, opening = segment(copy).amount, data = layout}
    sample(copy)
end

local function attempt(action)
    local ok, failure = xpcall(action, debug.traceback)
    if not ok then
        emit{kind = "stop", tick = game.tick, reason = failure}
        script.on_nth_tick(1, nil)
        flush()
    end
end

local function record_witness()
    local calibration = place_copy("calibration")
    local copies = {}
    for _, cell in ipairs(plan.cells) do copies[#copies + 1] = place_copy(cell.id, cell) end
    local circuit_start = game.tick + plan.setup_ticks
    local released
    script.on_nth_tick(1, function()
        attempt(function()
            if game.tick < circuit_start then return end
            if game.tick == circuit_start then
                calibrate(calibration)
                for _, copy in ipairs(copies) do install_clock(copy) end
                return
            end
            if not released then
                for _, copy in ipairs(copies) do
                    if read_counter(copy) ~= plan.release_counter then
                        assert(game.tick < circuit_start + plan.circuit_ticks, "witness clocks did not reach the release count together")
                        return
                    end
                end
                released = game.tick
                for _, copy in ipairs(copies) do start(copy) end
                return
            end
            local offset = game.tick - released
            for _, copy in ipairs(copies) do
                if offset <= copy.cell.ticks then sample(copy) end
            end
            if offset == plan.observation_ticks then
                emit{kind = "end", tick = game.tick}
                flush()
                script.on_nth_tick(1, nil)
            end
        end)
    end)
end

attempt(function()
    emit{kind = "header", tick = game.tick, mods = script.active_mods}
    if plan.mode == "witness" then
        record_witness()
        return
    end
    local healthy, supply, draw, calibration = place_copy("healthy"), place_copy("supply"), place_copy("draw"), place_copy("calibration")
    local thresholds = place_thresholds(draw)
    local function sample_thresholds(offset)
        local network = draw.pole.electric_network_id
        for _, cell in ipairs(thresholds) do
            if offset <= cell.def.ticks then threshold_sample(cell, offset, network) end
        end
    end
    local placed = game.tick
    script.on_nth_tick(1, function()
        attempt(function()
            local offset = game.tick - placed
            if offset < plan.setup_ticks then return end
            if offset == plan.setup_ticks then
                calibrate(calibration)
                start(healthy)
            elseif offset <= plan.setup_ticks + plan.healthy_ticks then
                sample(healthy)
                if offset == plan.setup_ticks + plan.healthy_ticks then
                    start(supply)
                    start(draw)
                    sample_thresholds(0)
                end
            else
                sample(supply)
                sample(draw)
                sample_thresholds(offset - plan.setup_ticks - plan.healthy_ticks)
                if offset == plan.setup_ticks + plan.healthy_ticks + plan.control_ticks then
                    emit{kind = "end", tick = game.tick}
                    flush()
                    script.on_nth_tick(1, nil)
                end
            end
        end)
    end)
end)
