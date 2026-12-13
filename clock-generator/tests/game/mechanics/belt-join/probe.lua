-- The belt join family: copies of six shapes of turbo belts built side by side by this script, fed by script inserts and
-- by a stack inserter, logged every tick: every stack on every transport line of every belt piece of a copy. See README.md.
--
-- options = {ticks, copies = {{name, entities, streams, hands?, ends?, priority?}}} (join.game.test.ts makes it from
-- cases.ts). An entity is {name, x, y, direction?, type?, chest?} in tiles from the copy's top-left corner. A stream is
-- {line = "x,y/n", ticks, spot?}: a stack of 4 inserted on line n of the piece at tile (x, y), at `spot` 1/256 tiles from
-- the line's end (default the line's length less 1/256). The pieces are built in tick 0 and nothing is built, removed or
-- cleared on a belt after that: an end is shut by its chest (it keeps what comes and its slots are filled with wooden
-- chests) and opened by emptying the chest and letting it take again.
--
-- Each tick, in this order: the chest actions and hands, the inserts, then the log. The log (script-output/belt-join/)
-- has a row per copy and tick, "t,copy|piece,line,id,position;...", with a number for each stack's unique id in order of
-- first sight and its position in 1/256 tile; info.json has each copy's pieces (their tile, and their line lengths at the end), each
-- stream's done and failed insert ticks, the hand and chest actions, the force's belt stack size and the research.
-- Piece 6 supplies a force bonus and named inserters. Each refill adds swings * hand items at first, then every
-- period ticks up to the optional periods count. inserters.jsonl samples each arm and its supply every tick.
local entities, surface = ...
local base
for _, entity in pairs(entities) do if entity.valid then base = entity.position end end
local force = game.forces["player"]
local function research()
    local result = {}
    for name, technology in pairs(force.technologies) do result[name] = {technology.researched, technology.level} end
    return helpers.table_to_json(result)
end
local research_before = research()
local PCK = options.belt_stack_size_bonus ~= nil
if PCK then force.belt_stack_size_bonus = options.belt_stack_size_bonus end
local info = {factorio = script.active_mods.base, ticks = options.ticks, copies = {}, problems = {},
    belt_stack_size_bonus = force.belt_stack_size_bonus}
local STACK = force.belt_stack_size_bonus + 1
local BELT_TYPES = {["transport-belt"] = true, ["underground-belt"] = true, ["splitter"] = true, ["loader"] = true}
local LOG, INFO = "belt-join/log.txt", "belt-join/info.json"
local INSERTERS = "belt-join/inserters.jsonl"
local function write_info()
    helpers.write_file(INFO, helpers.table_to_json(info), false)
end
local function key_at(x, y)
    return math.floor(x) .. "," .. math.floor(y)
end
local function tile_of(entity, run)
    if entity and entity.valid then return key_at(entity.position.x - run.ox, entity.position.y - run.oy) end
    return false
end

-- Preserve the placement of legacy copies. The wider Piece 6 cells hold the four-exit chain.
local CELL_W, CELL_H, PER_ROW = 44, 18, 6
if not PCK then CELL_W = 26 end
local rows = math.ceil(#options.copies / PER_ROW)
local x0, y0 = math.floor(base.x) + 8, math.floor(base.y) + 8
local area = {{x0 - 2, y0 - 2}, {x0 + PER_ROW * CELL_W + 2, y0 + rows * CELL_H + 2}}
surface.request_to_generate_chunks({(area[1][1] + area[2][1]) / 2, (area[1][2] + area[2][2]) / 2},
    math.ceil(math.max(area[2][1] - area[1][1], area[2][2] - area[1][2]) / 64) + 1)
surface.force_generate_chunk_requests()
for _, other in pairs(surface.find_entities_filtered({area = area})) do
    if other.valid and other.type ~= "character" and not (other.position.x == base.x and other.position.y == base.y) then other.destroy() end
end
local tiles = {}
for x = area[1][1], area[2][1] do for y = area[1][2], area[2][2] do tiles[#tiles + 1] = {name = "refined-concrete", position = {x, y}} end end
surface.set_tiles(tiles)

local runs = {}
local function build(index, copy)
    local ox, oy = x0 + ((index - 1) % PER_ROW) * CELL_W + 2, y0 + math.floor((index - 1) / PER_ROW) * CELL_H + 2
    local run = {copy = copy, pieces = {}, by_key = {}, chests = {}, seen = {}, next_id = 0, streams = {}, actions = {}}
    local all = {}
    run.ox, run.oy = ox, oy
    for _, spec in ipairs(copy.entities) do
        local params = {name = spec.name, position = {ox + spec.x, oy + spec.y}, force = force, direction = spec.direction}
        if spec.type then params.type = spec.type end
        if spec.quality then params.quality = spec.quality end
        local entity = surface.create_entity(params)
        if not entity then error("could not build " .. spec.name .. " at " .. spec.x .. "," .. spec.y .. " in " .. copy.name) end
        if PCK then all[key_at(spec.x, spec.y)] = entity end
        if entity.type == "splitter" then
            local priority = copy.priority or {"right", "right"}
            entity.splitter_input_priority = priority[1]
            entity.splitter_output_priority = priority[2]
            run.splitter = {entity.splitter_input_priority, entity.splitter_output_priority}
        elseif spec.chest == "end" then
            entity.remove_unfiltered_items = true
            run.chests[math.floor(spec.x) .. "," .. math.floor(spec.y)] = entity
        elseif spec.chest == "inserter" then
            run.supply = entity
        elseif entity.type == "inserter" then
            run.inserter = entity
        elseif entity.type == "electric-energy-interface" then
            entity.electric_buffer_size = 1e10; entity.power_production = 1e7; entity.energy = 1e10
        end
        if BELT_TYPES[entity.type] then
            -- the piece's top-left tile in the copy
            local key = math.floor(entity.position.x - ox - (entity.tile_width - 1) / 2) .. "," .. math.floor(entity.position.y - oy - (entity.tile_height - 1) / 2)
            local lines = {}
            for i = 1, entity.get_max_transport_line_index() do lines[i] = math.floor(entity.get_transport_line(i).line_length * 256 + 0.5) end
            run.pieces[#run.pieces + 1] = {entity = entity, key = key, lines = lines}
            run.by_key[key] = entity
        end
    end
    for _, s in ipairs(copy.streams) do
        local key, n = string.match(s.line, "^(.-)/(%d+)$")
        local piece = run.by_key[key]
        if not piece then error("no piece at " .. key .. " for a stream of " .. copy.name) end
        local line = piece.get_transport_line(tonumber(n))
        local at = {}
        for _, t in ipairs(s.ticks) do at[t] = true end
        run.streams[#run.streams + 1] = {line = line, name = s.line, at = at, spot = s.spot and s.spot / 256 or (line.line_length - 1 / 256), done = {}, failed = {}}
    end
    if PCK then
        run.arms = {}
        for _, arm in ipairs(copy.inserters) do
            local entity = assert(all[arm.tile], "missing inserter " .. arm.name)
            local supply = assert(all[arm.pickup], "missing supply " .. arm.name)
            if arm.override then entity.inserter_stack_size_override = arm.override end
            local hand = entity.inserter_target_pickup_count
            run.arms[#run.arms + 1] = {spec = arm, entity = entity, supply = supply, hand = hand,
                read = {name = arm.name, hand = hand, quality = entity.quality.name,
                    override = entity.inserter_stack_size_override, refills = {}, unpowered_ticks = {}}}
        end
        run.r085 = copy.name == "pck-r085-loader-void-full" and {loader = all["7,4"], chest = all["8,4"], counts = {}} or nil
    end
    run.hand = not PCK and run.inserter and run.inserter.inserter_target_pickup_count or nil
    run.hands_left = copy.hands and copy.hands.hands or 0
    local pieces = {}
    for _, p in ipairs(run.pieces) do pieces[#pieces + 1] = {key = p.key, name = p.entity.name, lines = p.lines} end
    info.copies[index] = {name = copy.name, pieces = pieces, splitter = run.splitter, hand = run.hand}
    if PCK then info.copies[index].built = #copy.entities end
    run.index = index
    return run
end
if PCK then
    helpers.write_file(INSERTERS, "", false)
    info.research_unchanged = research() == research_before
    write_info()
end
for index, copy in ipairs(options.copies) do
    if PCK then
        local ok, result = pcall(build, index, copy)
        if ok then runs[#runs + 1] = result
        else
            info.copies[index] = {name = copy.name, pieces = {}, built = 0}
            info.problems[#info.problems + 1] = copy.name .. ": " .. tostring(result)
        end
    else
        runs[index] = build(index, copy)
    end
end
info.research_unchanged = research() == research_before
if PCK then write_info() end
helpers.write_file(LOG, "", false)

local function act(run, t)
    for _, e in ipairs(run.copy.ends or {}) do
        if e.t == t then
            for _, tile in ipairs(e.chests) do
                local chest = run.chests[tile[1] .. "," .. tile[2]]
                if not chest then error("no end chest at " .. tile[1] .. "," .. tile[2] .. " in " .. run.copy.name) end
                local inventory = chest.get_inventory(defines.inventory.chest)
                if e.action == "block" then
                    chest.remove_unfiltered_items = false
                    for slot = 1, #inventory do inventory[slot].set_stack({name = "wooden-chest", count = 50}) end
                else
                    inventory.clear()
                    chest.remove_unfiltered_items = true
                end
                run.actions[#run.actions + 1] = {t = t, action = e.action, chest = tile}
            end
        end
    end
    for _, arm in ipairs(run.arms or {}) do
        local spec = arm.spec
        local elapsed = t - spec.first
        if elapsed >= 0 and elapsed % spec.period == 0 and (not spec.periods or elapsed / spec.period < spec.periods) then
            local requested = spec.swings * arm.hand
            local inserted = arm.supply.insert({name = "automation-science-pack", count = requested})
            arm.read.refills[#arm.read.refills + 1] = {t = t, requested = requested, inserted = inserted}
        end
    end
    local hands = run.copy.hands
    if hands and t >= hands.t and run.hands_left > 0 and run.supply.get_item_count() == 0 then
        run.supply.insert({name = "automation-science-pack", count = run.hand})
        run.hands_left = run.hands_left - 1
        run.actions[#run.actions + 1] = {t = t, action = "hand"}
    end
end

local function sample(run, t)
    local parts = {}
    for pi, piece in ipairs(run.pieces) do
        for li = 1, #piece.lines do
            for _, detailed in pairs(piece.entity.get_transport_line(li).get_detailed_contents()) do
                local id = run.seen[detailed.unique_id]
                if not id then run.next_id = run.next_id + 1; id = run.next_id; run.seen[detailed.unique_id] = id end
                parts[#parts + 1] = pi .. "," .. li .. "," .. id .. "," .. math.floor(detailed.position * 256 + 0.5)
            end
        end
    end
    return t .. "," .. run.index .. "|" .. table.concat(parts, ";")
end

local STATUS = {}
if PCK then for name, status in pairs(defines.entity_status) do STATUS[status] = name end end

local function trace(run, t, out)
    if run.r085 then run.r085.counts[#run.r085.counts + 1] = run.r085.chest.get_item_count() end
    for _, arm in ipairs(run.arms) do
        local entity = arm.entity
        local stack = entity.held_stack
        if t >= 120 and (entity.energy <= 0 or entity.status == defines.entity_status.no_power
            or entity.status == defines.entity_status.low_power) then
            local unpowered = arm.read.unpowered_ticks
            unpowered[#unpowered + 1] = t
        end
        out[#out + 1] = helpers.table_to_json({t = t, copy = run.copy.name, inserter = arm.spec.name,
            held_stack = {count = stack.valid_for_read and stack.count or 0}, status = entity.status,
            status_name = STATUS[entity.status], supply = arm.supply.get_item_count()})
    end
end

local function read_r085(r085, run)
    local loader, chest = r085.loader, r085.chest
    local loader_filters, chest_filters = {}, {}
    for slot = 1, loader.filter_slot_count do
        local filter = loader.get_filter(slot)
        if filter then loader_filters[#loader_filters + 1] = filter end
    end
    for slot = 1, #chest.get_inventory(defines.inventory.chest) do
        local filter = chest.get_infinity_container_filter(slot)
        if filter then chest_filters[#chest_filters + 1] = filter end
    end
    local lengths = {}
    for i = 1, loader.get_max_transport_line_index() do
        lengths[i] = math.floor(loader.get_transport_line(i).line_length * 256 + 0.5)
    end
    return {loader_type = loader.loader_type, loader_filters = loader_filters, loader_container = tile_of(loader.loader_container, run),
        chest_filters = chest_filters, remove_unfiltered_items = chest.remove_unfiltered_items,
        loader_line_lengths = lengths, chest_item_counts = r085.counts}
end

local function tick_all(t)
    local out, arms = {}, {}
    for _, run in ipairs(runs) do
        if t <= (run.copy.ticks or options.ticks) then
            act(run, t)
            for _, s in ipairs(run.streams) do
                if s.at[t] then
                    if s.line.insert_at(s.spot, {name = "iron-plate", count = STACK}, STACK) then s.done[#s.done + 1] = t
                    else s.failed[#s.failed + 1] = t end
                end
            end
            out[#out + 1] = sample(run, t)
            if PCK then trace(run, t, arms) end
        end
    end
    if #out > 0 then helpers.write_file(LOG, table.concat(out, "\n") .. "\n", true) end
    if #arms > 0 then helpers.write_file(INSERTERS, table.concat(arms, "\n") .. "\n", true) end
end

local function finish()
    for _, run in ipairs(runs) do
        local own = info.copies[run.index]
        -- The line lengths at the end: in the tick of the build the game still gives an entrance's tunnel line one tile.
        for pi, piece in ipairs(run.pieces) do
            for li = 1, #piece.lines do own.pieces[pi].lines[li] = math.floor(piece.entity.get_transport_line(li).line_length * 256 + 0.5) end
        end
        local streams = {}
        for _, s in ipairs(run.streams) do streams[#streams + 1] = {line = s.name, done = s.done, failed = s.failed} end
        own.streams = streams
        own.actions = run.actions
        if PCK then
            own.inserters = {}
            for _, arm in ipairs(run.arms) do
                local read, entity = arm.read, arm.entity
                read.pickup_target = tile_of(entity.pickup_target, run)
                read.drop_target = tile_of(entity.drop_target, run)
                own.inserters[#own.inserters + 1] = read
            end
            if run.r085 then own.r085 = read_r085(run.r085, run) end
        end
    end
    info.research_unchanged_at_end = research() == research_before
    write_info()
end

local started = game.tick
tick_all(0)
local last_t = 0
script.on_nth_tick(1, function()
    local t = game.tick - started
    -- The handler's first call can fall in the probe's own tick (t 0, done above): each t runs once.
    if t <= last_t then return end
    last_t = t
    if PCK then
        local ok, problem = pcall(tick_all, t)
        if not ok then
            script.on_nth_tick(1, nil)
            info.problems[#info.problems + 1] = "tick " .. t .. ": " .. tostring(problem)
            write_info()
            return
        end
    else tick_all(t) end
    if t >= options.ticks then
        script.on_nth_tick(1, nil)
        if PCK then
            local ok, problem = pcall(finish)
            if not ok then
                info.problems[#info.problems + 1] = "final readback: " .. tostring(problem)
                write_info()
            end
        else finish() end
    end
end)
