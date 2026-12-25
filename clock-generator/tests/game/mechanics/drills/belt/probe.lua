-- Mining drills dropping onto a turbo belt, one cell a scenario of cases.ts, each on its own force, far apart on a surface of lab
-- tiles. Everything is built in the first handler call, so row 0 is the empty build and row k is what the game holds after its k-th
-- update. A cell's belt runs in `direction`; u is the tile along the travel (the first is 1), v the tile to the right of it.
-- Logged every tick: each drill's bars, status and ore, and every stack on both lanes with its tile, id, place and count. A place is the
-- distance to the end of its tile in 1/256 of a tile: it falls as the stack moves on.
-- What a cell does to its belt it does after the row is logged, so it shows in the next row:
--   open    in these updates the end of the belt is emptied: its last two tiles, or with drain "end" only a stack that stands at the very end
--   feed    puts single items on the right lane at the start of the belt, or `at` / 256 tiles from it
--   frozen  in these updates a circuit condition holds every belt of the cell
--   off     in these updates a circuit condition switches the drills off (its signal is taken away; the drills read it later)
-- A cell with belt_after has its drills built first, and its belts before update belt_after + 1 (0: in the same handler call). Its rows
-- end with the item stacks on the ground: [u, v, count] in tiles.
-- A cell with joins also logs, in the info, which neighbouring belts the game holds as one transport line: [update, left lane, right lane] at
-- each change, one digit a pair of belts from the start, 1 for one line.
-- A cell with an arm has a legendary stack inserter left of tile 1 and a chest behind it, and its rows end with an empty list of ground
-- stacks and the arm: [items held, status, u and v of the hand, [ids of the iron plates on the belt]].
local _, _ = ...
local DIRECTIONS = {north = defines.direction.north, east = defines.direction.east, south = defines.direction.south, west = defines.direction.west}
local FRAMES = {north = {u = {0, -1}, v = {1, 0}}, east = {u = {1, 0}, v = {0, 1}}, south = {u = {0, 1}, v = {-1, 0}}, west = {u = {-1, 0}, v = {0, -1}}}
-- where the drill stands, as the step from the belt's tile to the drill
local SIDES = {left = {0, -1}, right = {0, 1}, behind = {-1, 0}, ahead = {1, 0}}
local SIZES = {["burner-mining-drill"] = 2, ["electric-mining-drill"] = 3, ["big-mining-drill"] = 5}
local PLATE = "iron-plate"
local WIDTH, HEIGHT, COLUMNS = 64, 64, 6

local lab, cells = nil, {}
local info = {factorio = script.active_mods.base, status = {}, cells = {}}
for key, value in pairs(defines.entity_status) do info.status[tostring(value)] = key end

local function within(ranges, update)
    for _, range in ipairs(ranges or {}) do if update >= range[1] and update <= range[2] then return true end end
    return false
end

local function condition(entity)
    local behavior = entity.get_or_create_control_behavior()
    behavior.circuit_enable_disable = true
    behavior.circuit_condition = {first_signal = {type = "virtual", name = "signal-A"}, comparator = ">", constant = 0}
end

-- a constant combinator that sends signal-A, wired to the entities one after another; returns its behavior, which switches it
local function gate(combinator, entities)
    local behavior = combinator.get_or_create_control_behavior()
    local section = behavior.get_section(1) or behavior.add_section()
    section.set_slot(1, {value = {type = "virtual", name = "signal-A", quality = "normal"}, min = 1})
    local previous = combinator
    for _, entity in ipairs(entities) do
        previous.get_wire_connector(defines.wire_connector_id.circuit_red, true)
            .connect_to(entity.get_wire_connector(defines.wire_connector_id.circuit_red, true))
        condition(entity)
        previous = entity
    end
    return behavior
end

local function build_belts(cell)
    local spec = cell.spec
    for u = 1, spec.tiles do
        cell.belts[u] = assert(lab.create_entity({name = "turbo-transport-belt", position = cell.at(u, 0), direction = DIRECTIONS[spec.direction],
            force = cell.force}), "could not build a belt in " .. spec.name)
    end
end

local function read_lines(cell)
    for u, belt in ipairs(cell.belts) do
        assert(belt.belt_shape == "straight" and belt.get_transport_line(1).line_length == 1, "a straight tile")
        cell.lines[u] = {belt.get_transport_line(1), belt.get_transport_line(2)}
    end
end

local function log_joins(cell, t)
    local now = {}
    for lane = 1, 2 do
        local digits = {}
        for u = 2, #cell.lines do digits[u - 1] = cell.lines[u - 1][lane].line_equals(cell.lines[u][lane]) and "1" or "0" end
        now[lane] = table.concat(digits)
    end
    local last = cell.joins[#cell.joins]
    if not last or last[2] ~= now[1] or last[3] ~= now[2] then table.insert(cell.joins, {t, now[1], now[2]}) end
end

-- the inserter's direction is the side it picks up from
local function build_arm(cell, create)
    local spec, frame = cell.spec, FRAMES[cell.spec.direction]
    local drops = spec.arm.job == "drops"
    local facing = drops and -1 or 1
    local direction
    for name, vector in pairs(FRAMES) do
        if vector.u[1] == facing * frame.v[1] and vector.u[2] == facing * frame.v[2] then direction = DIRECTIONS[name] end
    end
    local chest = create({name = "steel-chest", position = cell.at(1, -2)})
    local arm = create({name = "stack-inserter", quality = "legendary", position = cell.at(1, -1), direction = direction})
    if drops then
        chest.insert({name = PLATE, count = 4800})
    else
        arm.set_filter(1, spec.ore)
        arm.use_filters = true
    end
    cell.arm, cell.chest = arm, chest
end

local function build(index, spec)
    local force = game.create_force("drill-belt-" .. index)
    force.belt_stack_size_bonus = spec.capacity - 1
    force.mining_drill_productivity_bonus = spec.productivity
    if spec.arm then force.bulk_inserter_capacity_bonus = 11 end
    local frame = FRAMES[spec.direction]
    local ox, oy = ((index - 1) % COLUMNS) * WIDTH + 0.5, math.floor((index - 1) / COLUMNS) * HEIGHT + 0.5
    local function at(u, v) return {x = ox + u * frame.u[1] + v * frame.v[1], y = oy + u * frame.u[2] + v * frame.v[2]} end
    local function create(params)
        params.force = params.force or force
        return assert(lab.create_entity(params), "could not build " .. params.name .. " in " .. spec.name)
    end
    local cell = {spec = spec, belts = {}, drills = {}, ores = {}, lines = {}, at = at, force = force}
    if not spec.belt_after then build_belts(cell) end
    if spec.arm and spec.arm.built == "first" then build_arm(cell, create) end
    local powered = false
    for i, placed in ipairs(spec.drills) do
        local size, side = SIZES[placed.type], SIDES[placed.side]
        local reach = (size + 1) / 2
        local function off(distance, across)
            return at(placed.tile + side[1] * distance + math.abs(side[2]) * across, side[2] * distance + math.abs(side[1]) * across)
        end
        -- a burner drill is 2 tiles wide and drops from the half to the left of its middle, seen along its facing
        local centre, facing = off(reach, 0), nil
        for name, vector in pairs(FRAMES) do
            local tile = off(0, 0)
            if (tile.x - centre.x) == vector.u[1] * reach and (tile.y - centre.y) == vector.u[2] * reach then facing = name end
        end
        if size == 2 then
            local right = FRAMES[facing].v
            centre = {x = centre.x + right[1] / 2, y = centre.y + right[2] / 2}
        end
        local ores, tiles = {}, {}
        if size == 2 then tiles = {{-0.5, -0.5}, {-0.5, 0.5}, {0.5, -0.5}, {0.5, 0.5}} else
            for dx = -1, 1 do for dy = -1, 1 do tiles[#tiles + 1] = {dx, dy} end end
        end
        if placed.on_top then ores = cell.ores[i - 1] else
            for k, tile in ipairs(tiles) do
                local amount = spec.ore_amount
                if spec.ore_amounts then amount = spec.ore_amounts[k] end
                if amount then
                    ores[#ores + 1] = create({name = spec.ore, position = {centre.x + tile[1], centre.y + tile[2]}, amount = amount, force = "neutral"})
                end
            end
        end
        local drill = create({name = placed.type, position = centre, direction = DIRECTIONS[facing]})
        for _, module in ipairs(placed.modules or {}) do
            assert(drill.get_module_inventory().insert({name = module[1], quality = module[2], count = module[3]}) == module[3], "modules of the drill")
        end
        local back = reach + size / 2
        if placed.beacons then
            local modules = {}
            for _, module in ipairs(placed.beacons) do for _ = 1, module[3] do table.insert(modules, module) end end
            for beacon, across in ipairs({-4, -1, 2, 5}) do
                local entity = create({name = "beacon", quality = "legendary", position = off(back + 1.5, across)})
                for slot = 2 * beacon - 1, 2 * beacon do
                    if modules[slot] then entity.get_module_inventory().insert({name = modules[slot][1], quality = modules[slot][2], count = 1}) end
                end
            end
            back = back + 3
        end
        if size == 2 then
            assert(drill.get_fuel_inventory().insert({name = "coal", count = 50}) == 50, "fuel of the drill")
        elseif not placed.on_top then
            create({name = "substation", position = off(back + 1, 0.5)})
        end
        if size ~= 2 and not powered then
            powered = true
            local power = create({name = "electric-energy-interface", position = off(back + 3, 0.5)})
            power.electric_buffer_size = 1e12
            power.power_production = 1e11
            power.energy = 1e12
        end
        cell.drills[i], cell.ores[i] = drill, ores
    end
    if spec.arm and spec.arm.built == "last" then build_arm(cell, create) end
    if spec.belt_after == 0 then build_belts(cell) end
    if spec.frozen then cell.gate = gate(create({name = "constant-combinator", position = at(1, spec.arm and -4 or -2)}), cell.belts) end
    if spec.off then cell.switch = gate(create({name = "constant-combinator", position = at(4, -4)}), cell.drills) end
    read_lines(cell)
    info.cells[index] = {name = spec.name, capacity = force.belt_stack_size_bonus + 1, productivity = force.mining_drill_productivity_bonus, drills = {}}
    if spec.arm and spec.arm.plates then
        -- they stand at 64/256 and 128/256 from the end of the tile and move to the end before the drill's first drop
        info.cells[index].plates = {}
        for i, place in ipairs({0.25, 0.5}) do
            info.cells[index].plates[i] = cell.lines[1][2].insert_at(place, {name = PLATE, count = spec.capacity}, spec.capacity)
        end
    end
    if spec.joins then cell.joins = {}; info.cells[index].joins = cell.joins end
    return cell
end

local function row_of(cell, t)
    local drills, lanes, plates = {}, {}, {}
    for i, drill in ipairs(cell.drills) do
        local ore = 0
        for _, resource in ipairs(cell.ores[i]) do if resource.valid then ore = ore + resource.amount end end
        drills[i] = string.format("[%.17g,%.17g,%d,%.17g]", drill.mining_progress, drill.bonus_mining_progress, drill.status, ore)
    end
    for lane = 1, 2 do
        local stacks = {}
        for u, lines in ipairs(cell.lines) do
            for _, stack in ipairs(lines[lane].get_detailed_contents()) do
                local plate = cell.arm and stack.stack.name == PLATE
                assert(plate or stack.stack.name == cell.spec.ore, "another item on the belt")
                if plate then plates[#plates + 1] = stack.unique_id end
                stacks[#stacks + 1] = string.format("%d,%d,%.10g,%d", u, stack.unique_id, stack.position * 256, stack.stack.count)
            end
        end
        lanes[lane] = "[" .. table.concat(stacks, ",") .. "]"
    end
    local ground = ""
    if cell.spec.belt_after then
        local stacks, origin, frame = {}, cell.at(0, 0), FRAMES[cell.spec.direction]
        for _, item in ipairs(lab.find_entities_filtered({type = "item-entity", position = cell.at(3, 0), radius = 12})) do
            local x, y = item.position.x - origin.x, item.position.y - origin.y
            stacks[#stacks + 1] = string.format("[%.10g,%.10g,%d]", x * frame.u[1] + y * frame.u[2], x * frame.v[1] + y * frame.v[2], item.stack.count)
        end
        ground = ",[" .. table.concat(stacks, ",") .. "]"
    end
    if cell.arm then
        local held, hand, origin, frame = cell.arm.held_stack, cell.arm.held_stack_position, cell.at(0, 0), FRAMES[cell.spec.direction]
        local x, y = hand.x - origin.x, hand.y - origin.y
        ground = string.format(",[],[%d,%d,%.10g,%.10g,[%s]]", held.valid_for_read and held.count or 0, cell.arm.status,
            x * frame.u[1] + y * frame.u[2], x * frame.v[1] + y * frame.v[2], table.concat(plates, ","))
    end
    return string.format("[%d,[%s],[%s]", t, table.concat(drills, ","), table.concat(lanes, ",")), ground
end

-- the cell's own hand on its belt before update t + 1; returns the items it took off the end and the items it put on at the start
local function act(cell, t)
    local spec, update, took, put = cell.spec, t + 1, 0, 0
    if cell.lines[1] and within(spec.open, update) then
        for lane = 1, 2 do
            if spec.drain == "end" then
                local line = cell.lines[spec.tiles][lane]
                for _, stack in ipairs(line.get_detailed_contents()) do
                    if stack.position == 0 then
                        took = took + line.remove_item({name = stack.stack.name, count = stack.stack.count})
                    end
                end
            else
                for u = spec.tiles - 1, spec.tiles do
                    took = took + cell.lines[u][lane].get_item_count()
                    cell.lines[u][lane].clear()
                end
            end
        end
    end
    local feed = spec.feed
    if feed and t % feed.period < feed.length and (t % feed.period) % feed.every == 0 then
        local line = cell.lines[1][2]
        if feed.at then
            if line.insert_at(1 - feed.at / 256, {name = spec.ore, count = 1}, 1) then put = 1 end
        elseif line.can_insert_at_back() and line.insert_at_back({name = spec.ore, count = 1}, 1) then put = 1 end
    end
    if spec.belt_after == t and t > 0 then
        build_belts(cell)
        read_lines(cell)
    end
    if cell.switch then cell.switch.enabled = not within(spec.off, update) end
    if cell.gate then cell.gate.enabled = not within(spec.frozen, update) end
    return took, put
end

local started
script.on_nth_tick(1, function()
    if not started then
        lab = game.create_surface("drill-belt", {width = COLUMNS * WIDTH * 3, height = 2000})
        lab.generate_with_lab_tiles = true
        local rows = math.ceil(#options.scenarios / COLUMNS)
        lab.request_to_generate_chunks({COLUMNS * WIDTH / 2, rows * HEIGHT / 2}, math.ceil(math.max(COLUMNS * WIDTH, rows * HEIGHT) / 64) + 2)
        lab.force_generate_chunk_requests()
        for index, spec in ipairs(options.scenarios) do cells[index] = build(index, spec) end
        started = game.tick
    end
    local t, running = game.tick - started, false
    for index, cell in ipairs(cells) do
        if t <= cell.spec.ticks then
            running = true
            cell.log = cell.log or {}
            local row, ground = row_of(cell, t)
            if cell.joins then log_joins(cell, t) end
            local took, put = act(cell, t)
            table.insert(cell.log, string.format("%s,%d,%d%s]", row, took, put, ground))
            if #cell.log == 300 or t == cell.spec.ticks then
                helpers.write_file("drill-belt/" .. cell.spec.name .. ".rows", table.concat(cell.log, "\n") .. "\n", true)
                cell.log = {}
            end
        end
        if t == cell.spec.ticks then
            local origin, frame = cell.at(0, 0), FRAMES[cell.spec.direction]
            if cell.arm then
                local arm, drop, pickup = cell.arm, cell.arm.drop_position, cell.arm.pickup_position
                info.cells[index].arm = {hand = arm.inserter_target_pickup_count,
                    drop = {u = (drop.x - origin.x) * frame.u[1] + (drop.y - origin.y) * frame.u[2], v = (drop.x - origin.x) * frame.v[1] + (drop.y - origin.y) * frame.v[2]},
                    pickup = {u = (pickup.x - origin.x) * frame.u[1] + (pickup.y - origin.y) * frame.u[2], v = (pickup.x - origin.x) * frame.v[1] + (pickup.y - origin.y) * frame.v[2]},
                    drops_on = arm.drop_target and arm.drop_target.name, takes_from = arm.pickup_target and arm.pickup_target.name}
            end
            for i, drill in ipairs(cell.drills) do
                local x, y = drill.drop_position.x - origin.x, drill.drop_position.y - origin.y
                local target
                for u, belt in ipairs(cell.belts) do if drill.drop_target == belt then target = u end end
                info.cells[index].drills[i] = {type = drill.name, speed_bonus = drill.speed_bonus, productivity_bonus = drill.productivity_bonus,
                    mining_speed = drill.prototype.mining_speed, mining_time = prototypes.entity[cell.spec.ore].mineable_properties.mining_time,
                    drop = {u = x * frame.u[1] + y * frame.u[2], v = x * frame.v[1] + y * frame.v[2]}, target_tile = target}
            end
        end
    end
    if not running then
        script.on_nth_tick(1, nil)
        helpers.write_file("drill-belt/info.json", helpers.table_to_json(info), false)
    end
end)
