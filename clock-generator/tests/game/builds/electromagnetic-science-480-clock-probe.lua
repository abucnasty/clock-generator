local entities, _, _, settle = ...
local item, mapping = options.item, options.mapping
local force = game.forces.player
local prefix = "em480/"
local info = {
    factorio = script.active_mods.base, mode = options.mode, ticks = options.ticks,
    belt_stack_size_bonus = force.belt_stack_size_bonus, problems = {},
    pieces = {}, arms = {}, plants = {}, fluids = {}, terminal_cycles = {},
}
local function write_info()
    helpers.write_file(prefix .. "info.json", helpers.table_to_json(info), false)
end
local function check(ok, message)
    if not ok then info.problems[#info.problems + 1] = message end
    return ok
end
local function research()
    local rows = {}
    for name, technology in pairs(force.technologies) do
        rows[#rows + 1] = name .. ":" .. technology.level .. ":" .. tostring(technology.researched)
    end
    table.sort(rows)
    return table.concat(rows, "|")
end
local initial_research = research()
local function key(x, y, name) return x .. "," .. y .. "/" .. name end
local anchor, placed = nil, {}
local clock_count = 0
for _, entity in pairs(entities) do
    if entity.valid then
        local p = entity.position
        placed[key(p.x, p.y, entity.name)] = entity
        if entity.name == "electromagnetic-plant"
            and (not anchor or p.x < anchor.x or (p.x == anchor.x and p.y < anchor.y)) then anchor = p end
        if entity.type == "decider-combinator" or entity.type == "arithmetic-combinator"
            or entity.type == "constant-combinator" then clock_count = clock_count + 1 end
    end
end
info.combinators = clock_count
check(info.factorio == "2.1.24", "expected Factorio 2.1.24")
check(info.belt_stack_size_bonus == 3, "expected maximum belt stacks of four")
check(options.mode == "unclocked" and clock_count == 0 or options.mode ~= "unclocked" and clock_count > 0, "unexpected clock combinators")
if not check(anchor, "north-west electromagnetic plant is missing") then write_info(); return end
local function at(spec)
    local entity = placed[key(anchor.x + spec.x, anchor.y + spec.y, spec.name)]
    check(entity ~= nil, "missing entity " .. spec.entity .. " (" .. spec.name .. ")")
    return entity
end
local pieces, terminals, outputs, plants, voids = {}, {}, {}, {}, {}
for piece_index, spec in ipairs(mapping.belts) do
    local entity = at(spec)
    if entity then
        local piece = {entity = entity, lines = {}, index = piece_index}
        pieces[#pieces + 1] = piece
        local lines = {}
        info.pieces[piece_index] = {entity = spec.entity, x = spec.x, y = spec.y, lines = lines}
        for _, expected in ipairs(spec.lines) do
            if check(expected.index <= entity.get_max_transport_line_index(), "missing transport line " .. expected.id) then
                local line = entity.get_transport_line(expected.index)
                local length = math.floor(line.line_length * 256 + 0.5)
                check(length == expected.length, expected.id .. ": expected length " .. expected.length .. ", found " .. length)
                lines[#lines + 1] = {id = expected.id, index = expected.index, length = length}
                local row = {line = line, id = expected.id, index = expected.index}
                piece.lines[#piece.lines + 1] = row
                if expected.terminal then
                    row.terminal = #terminals + 1
                    terminals[row.terminal] = row
                end
            end
        end
    end
end

local function powered(entity)
    return entity.energy > 0 and entity.status ~= defines.entity_status.low_power and entity.status ~= defines.entity_status.no_power
end
for _, spec in ipairs(mapping.inserters) do
    local entity = at(spec)
    if entity then
        info.arms[#info.arms + 1] = {id = spec.id, role = spec.role, unit = entity.unit_number}
        if options.mode ~= "staged" then check(powered(entity), "inserter " .. spec.id .. " has low power") end
        if spec.role == "output" then outputs[#outputs + 1] = {id = spec.id, entity = entity, line = spec.line} end
    end
end
for _, spec in ipairs(mapping.machines) do
    local entity = at(spec)
    if entity then
        plants[#plants + 1] = entity
        local speed, productivity = entity.crafting_speed, entity.productivity_bonus
        local fluids = {}
        for _, pipe in ipairs(mapping.pipes) do fluids[pipe.fluid] = entity.get_fluid_count(pipe.fluid) end
        info.plants[#info.plants + 1] = {id = spec.id, speed = speed, productivity = productivity, fluids = fluids}
        check(math.abs(speed - 109.475) < 1e-6, "unexpected crafting speed for plant " .. spec.id)
        check(math.abs(productivity - 1.75) < 1e-6, "unexpected productivity for plant " .. spec.id)
        check(powered(entity), "plant " .. spec.id .. " has low power")
        if options.mode ~= "staged" then
            for fluid, count in pairs(fluids) do check(count > 0, "plant " .. spec.id .. " lacks " .. fluid) end
        end
    end
end
for _, spec in ipairs(mapping.pipes) do
    local entity = at(spec)
    if entity then
        local count = entity.get_fluid_count(spec.fluid)
        info.fluids[spec.fluid] = count
        check(count > 0, "empty supply pipe for " .. spec.fluid)
    end
end
for _, spec in ipairs(mapping.supplies) do
    local entity = at(spec)
    if entity then check(not entity.get_inventory(defines.inventory.chest).is_empty(), "empty supply chest " .. spec.entity) end
end
for _, spec in ipairs(mapping.voids) do
    local entity = at(spec)
    if entity then
        check(entity.remove_unfiltered_items, "void chest " .. spec.entity .. " keeps items")
        voids[#voids + 1] = entity.get_inventory(defines.inventory.chest)
    end
end

info.terminals = {}
for i, row in ipairs(terminals) do info.terminals[i] = row.id end
info.blocked_wait_hands, info.wait_ticks = 0, 0
info.chest_nonempty_ticks, info.full_output_ticks = 0, 0
info.put_ons, info.terminal_arrivals = {}, {}
check(#outputs == 16 and #pieces == 90 and #terminals == 4, "incomplete output map")
write_info()
if #info.problems ~= 0 then
    if settle then settle.finish() end
    return
end

local status_name = {}
for name, status in pairs(defines.entity_status) do status_name[status] = name end
local function held(entity)
    local stack = entity.held_stack
    return stack.valid_for_read and stack.count or 0
end
local function new_cycle()
    local row = {lanes = {0, 0, 0, 0}, hands = {}, dropped = {}}
    for i = 1, #outputs do row.hands[i], row.dropped[i] = 0, 0 end
    return row
end

local function observe()
    local first = game.tick
    info.started_tick = first
    local last_t = -1
    local cycle = new_cycle()
    local seen, reached, held_before = {}, {}, {}
    local first_drop_at = {}
    local next_id = 0
    local belt_log, arm_log = {}, {}
    local function flush()
        if #belt_log == 0 then return end
        helpers.write_file(prefix .. "output-belt.txt", table.concat(belt_log, "\n") .. "\n", true)
        helpers.write_file(prefix .. "inserters.txt", table.concat(arm_log, "\n") .. "\n", true)
        belt_log, arm_log = {}, {}
    end
    local function sample(t)
        local belt, hands, dropped, added = {}, {}, {}, {}
        for i, arm in ipairs(outputs) do
            local count, status = held(arm.entity), arm.entity.status
            local previous = held_before[i] or count
            local drop = math.max(0, previous - count)
            held_before[i] = count
            dropped[arm.line] = drop
            if t > 0 then
                cycle.dropped[i] = cycle.dropped[i] + drop
                -- A free hand drops at +0, +1, +2 and +4. The status can report waiting during those ticks.
                if drop > 0 and not first_drop_at[i] then first_drop_at[i] = t end
                if first_drop_at[i] then
                    local elapsed = t - first_drop_at[i]
                    if elapsed > 4 then info.wait_ticks = info.wait_ticks + 1 end
                    if elapsed == 5 then info.blocked_wait_hands = info.blocked_wait_hands + 1 end
                end
                if previous > 0 and count == 0 then
                    cycle.hands[i] = cycle.hands[i] + 1
                    first_drop_at[i] = nil
                end
            end
            local stack = arm.entity.held_stack
            local name = stack.valid_for_read and stack.name or ""
            local quality = stack.valid_for_read and stack.quality.name or ""
            hands[#hands + 1] = table.concat({arm.id, count, status_name[status] or status, drop, name, quality}, ",")
        end
        for _, piece in ipairs(pieces) do
            for _, row in ipairs(piece.lines) do
                for _, detail in pairs(row.line.get_detailed_contents()) do
                    local uid = seen[detail.unique_id]
                    local position = math.floor(detail.position * 256 + 0.5)
                    if not uid then
                        next_id = next_id + 1
                        uid = next_id
                        seen[detail.unique_id] = uid
                        if options.mode == "staged" then
                            local stack = detail.stack
                            info.put_ons[#info.put_ons + 1] = {t, row.id, position, uid, stack.count}
                            added[row.id] = (added[row.id] or 0) + stack.count
                            if stack.name ~= item then check(false, "unexpected item on " .. row.id .. " at tick " .. t) end
                        end
                    end
                    belt[#belt + 1] = piece.index .. "," .. row.index .. "," .. uid .. "," .. position
                    if row.terminal and not reached[uid] then
                        reached[uid] = true
                        if t > 0 then
                            local count = detail.stack.count
                            cycle.lanes[row.terminal] = cycle.lanes[row.terminal] + count
                            if options.mode == "staged" then
                                info.terminal_arrivals[#info.terminal_arrivals + 1] = {t, row.id, uid, count}
                            end
                        end
                    end
                end
            end
        end
        if options.mode == "staged" then
            if t == 0 then check(#belt == 0, "output belts were not empty at tick 0") end
            for line, count in pairs(added) do check(count == dropped[line], "unmatched stack on " .. line .. " at tick " .. t) end
            for line, count in pairs(dropped) do check(count == (added[line] or 0), "unmatched hand drop on " .. line .. " at tick " .. t) end
        end
        for _, inventory in ipairs(voids) do
            if not inventory.is_empty() then info.chest_nonempty_ticks = info.chest_nonempty_ticks + 1 end
        end
        for _, plant in ipairs(plants) do
            if plant.status == defines.entity_status.full_output then info.full_output_ticks = info.full_output_ticks + 1 end
        end
        belt_log[#belt_log + 1] = t .. "|" .. table.concat(belt, ";")
        arm_log[#arm_log + 1] = t .. "|" .. table.concat(hands, ";")
        if t > 0 and (t % options.cycle == 0 or t == options.ticks) then
            cycle.tick = t
            info.terminal_cycles[#info.terminal_cycles + 1] = cycle
            cycle = new_cycle()
        end
        if #belt_log >= 32 then flush() end
    end
    local function tick()
        local t = game.tick - first
        if t <= last_t then return end
        last_t = t
        sample(t)
        if t == options.ticks then
            script.on_nth_tick(1, nil)
            flush()
            info.research_unchanged = research() == initial_research
            info.finished_tick = game.tick
            helpers.write_file(prefix .. "terminal-lanes.json", helpers.table_to_json({terminals = info.terminals, cycles = info.terminal_cycles}), false)
            write_info()
        end
    end
    tick()
    script.on_nth_tick(1, tick)
end

if options.mode == "warm" then
    -- steady.run removes its tick handler before calling done and starts the recorder after done returns.
    steady.run{
        finals = steady.final_machines(entities, {item}, item), clock = steady.clock(entities),
        window = 3600, expected = options.rate * 60, baseline = 3600, cap = 18000,
        report = {}, output = prefix .. "steady.json", settle = settle, done = observe,
    }
else
    observe()
end
