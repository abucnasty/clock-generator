-- Mining drills dropping onto a turbo belt, one cell a scenario of cases.ts, each on its own force, far apart on a surface of lab
-- tiles. Everything is built in the first handler call, so row 0 is the empty build and row k is what the game holds after its k-th
-- update. A cell's belt runs in `direction`; u is the tile along the travel (the first is 1), v the tile to the right of it.
-- Logged every tick: each drill's bars, status and ore, and every stack on both lanes with its tile, id, place and count. A place is the
-- distance to the end of its tile in 1/256 of a tile: it falls as the stack moves on.
-- What a cell does to its belt it does after the row is logged, so it shows in the next row:
--   open    in these updates the end of the belt is emptied: its last two tiles, or with drain "end" only a stack that stands at the very end
--   feed    puts single items on the right lane at the start of the belt
--   frozen  in these updates a circuit condition holds every belt of the cell
local _, _ = ...
local DIRECTIONS = {north = defines.direction.north, east = defines.direction.east, south = defines.direction.south, west = defines.direction.west}
local FRAMES = {north = {u = {0, -1}, v = {1, 0}}, east = {u = {1, 0}, v = {0, 1}}, south = {u = {0, 1}, v = {-1, 0}}, west = {u = {-1, 0}, v = {0, -1}}}
-- where the drill stands, as the step from the belt's tile to the drill
local SIDES = {left = {0, -1}, right = {0, 1}, behind = {-1, 0}, ahead = {1, 0}}
local SIZES = {["electric-mining-drill"] = 3, ["big-mining-drill"] = 5}
local WIDTH, HEIGHT, COLUMNS = 64, 64, 6

local lab, cells = nil, {}
local info = {factorio = script.active_mods.base, status = {}, cells = {}}
for key, value in pairs(defines.entity_status) do info.status[tostring(value)] = key end

local function within(ranges, update)
    for _, range in ipairs(ranges or {}) do if update >= range[1] and update <= range[2] then return true end end
    return false
end

local function build(index, spec)
    local force = game.create_force("drill-belt-" .. index)
    force.belt_stack_size_bonus = spec.capacity - 1
    force.mining_drill_productivity_bonus = spec.productivity
    local frame, travel = FRAMES[spec.direction], DIRECTIONS[spec.direction]
    local ox, oy = ((index - 1) % COLUMNS) * WIDTH + 0.5, math.floor((index - 1) / COLUMNS) * HEIGHT + 0.5
    local function at(u, v) return {x = ox + u * frame.u[1] + v * frame.v[1], y = oy + u * frame.u[2] + v * frame.v[2]} end
    local function create(params)
        params.force = params.force or force
        return assert(lab.create_entity(params), "could not build " .. params.name .. " in " .. spec.name)
    end
    local cell = {spec = spec, belts = {}, drills = {}, ores = {}, lines = {}, at = at}
    for u = 1, spec.tiles do
        cell.belts[u] = create({name = "turbo-transport-belt", position = at(u, 0), direction = travel})
    end
    for i, placed in ipairs(spec.drills) do
        local size, side = SIZES[placed.type], SIDES[placed.side]
        local reach = (size + 1) / 2
        local function off(distance, across)
            return at(placed.tile + side[1] * distance + math.abs(side[2]) * across, side[2] * distance + math.abs(side[1]) * across)
        end
        local centre = off(reach, 0)
        local ores = {}
        for dx = -1, 1 do for dy = -1, 1 do
            ores[#ores + 1] = create({name = spec.ore, position = {centre.x + dx, centre.y + dy}, amount = spec.ore_amount, force = "neutral"})
        end end
        local facing
        for name, vector in pairs(FRAMES) do
            local tile = off(0, 0)
            if (tile.x - centre.x) == vector.u[1] * reach and (tile.y - centre.y) == vector.u[2] * reach then facing = name end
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
        create({name = "substation", position = off(back + 1, 0.5)})
        if i == 1 then
            local power = create({name = "electric-energy-interface", position = off(back + 3, 0.5)})
            power.electric_buffer_size = 1e12
            power.power_production = 1e11
            power.energy = 1e12
        end
        cell.drills[i], cell.ores[i] = drill, ores
    end
    if spec.frozen then
        local combinator = create({name = "constant-combinator", position = at(1, -2)})
        cell.gate = combinator.get_or_create_control_behavior()
        local section = cell.gate.get_section(1) or cell.gate.add_section()
        section.set_slot(1, {value = {type = "virtual", name = "signal-A", quality = "normal"}, min = 1})
        local previous = combinator
        for _, belt in ipairs(cell.belts) do
            previous.get_wire_connector(defines.wire_connector_id.circuit_red, true)
                .connect_to(belt.get_wire_connector(defines.wire_connector_id.circuit_red, true))
            local behavior = belt.get_or_create_control_behavior()
            behavior.circuit_enable_disable = true
            behavior.circuit_condition = {first_signal = {type = "virtual", name = "signal-A"}, comparator = ">", constant = 0}
            previous = belt
        end
    end
    for u, belt in ipairs(cell.belts) do
        assert(belt.belt_shape == "straight" and belt.get_transport_line(1).line_length == 1, "a straight tile")
        cell.lines[u] = {belt.get_transport_line(1), belt.get_transport_line(2)}
    end
    info.cells[index] = {name = spec.name, capacity = force.belt_stack_size_bonus + 1, productivity = force.mining_drill_productivity_bonus, drills = {}}
    return cell
end

local function row_of(cell, t)
    local drills, lanes = {}, {}
    for i, drill in ipairs(cell.drills) do
        local ore = 0
        for _, resource in ipairs(cell.ores[i]) do if resource.valid then ore = ore + resource.amount end end
        drills[i] = string.format("[%.17g,%.17g,%d,%.17g]", drill.mining_progress, drill.bonus_mining_progress, drill.status, ore)
    end
    for lane = 1, 2 do
        local stacks = {}
        for u, lines in ipairs(cell.lines) do
            for _, stack in ipairs(lines[lane].get_detailed_contents()) do
                assert(stack.stack.name == cell.spec.ore, "another item on the belt")
                stacks[#stacks + 1] = string.format("%d,%d,%.10g,%d", u, stack.unique_id, stack.position * 256, stack.stack.count)
            end
        end
        lanes[lane] = "[" .. table.concat(stacks, ",") .. "]"
    end
    return string.format("[%d,[%s],[%s]", t, table.concat(drills, ","), table.concat(lanes, ","))
end

-- the cell's own hand on its belt before update t + 1; returns the items it took off the end and the items it put on at the start
local function act(cell, t)
    local spec, update, took, put = cell.spec, t + 1, 0, 0
    if within(spec.open, update) then
        for lane = 1, 2 do
            if spec.drain == "end" then
                local line = cell.lines[spec.tiles][lane]
                for _, stack in ipairs(line.get_detailed_contents()) do
                    if stack.position == 0 then
                        took = took + line.remove_item({name = spec.ore, count = stack.stack.count})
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
        if line.can_insert_at_back() and line.insert_at_back({name = spec.ore, count = 1}, 1) then put = 1 end
    end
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
            local row = row_of(cell, t)
            local took, put = act(cell, t)
            table.insert(cell.log, string.format("%s,%d,%d]", row, took, put))
            if #cell.log == 300 or t == cell.spec.ticks then
                helpers.write_file("drill-belt/" .. cell.spec.name .. ".rows", table.concat(cell.log, "\n") .. "\n", true)
                cell.log = {}
            end
        end
        if t == cell.spec.ticks then
            for i, drill in ipairs(cell.drills) do
                local origin, frame = cell.at(0, 0), FRAMES[cell.spec.direction]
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
