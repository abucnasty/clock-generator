-- Inserters dropping a full hand from a chest onto turbo belts, one scenario each, side by side, logged every tick: the tick each stack lands,
-- where on which lane, and what the lane held. Nothing is read from settings: the log is the contents of every belt
-- piece's transport lines (position, count, item, unique id), the hand and the inserter's status.
--
-- A scenario (see cases.ts): {name, approach, direction, inserter, quality, traffic?, queue?}.
-- The line runs in `direction` for 8 tile slots 0..7 (u along the travel, v to the right of it). Its pieces are belts, or, for the
-- underground approaches, an entrance in slot 0, tunnel slots 1 and 2 and an exit in slot 3, then belts to slot 7.
-- `traffic` puts copper stacks on both lanes at the start of the line from tick 1 on, while the chest is still empty: {ticks, period, phase, stop, ahead?}.
-- `ahead`, one number a tick of `ticks`: how many 1/256 tile further along the line that stack is put, for a place between two steps of the belt.
-- How many stacks were asked for and how many had room is kept a lane (`traffic_asked`, `traffic_placed`).
-- A position in a transport line is the distance to the end of its piece (it falls as items move on; a belt piece is 1 long).
-- `queue` puts that many copper stacks on each lane at the end of a dead-end line before the chest is filled.
-- More options of a scenario, absent in the stack, kind and validation runs: `go` its own fill tick (its stream and its log move with it), `build` the tick
-- it is built (else before the first tick), `tunnel` the free slots between the underground ends (else 2), `lead` belts before slot 0, `source`
-- a machine in place of the chest (its output slot is filled), `fill` stacks at a quarter tile on every line when it is built, `gate` the
-- sink empties the last piece only every so many ticks, `whole` every line of every piece is logged, and `joins`: for each pair of
-- neighbouring lines whether the game holds them as one line, a row each time that changes. For a line watched for long: `items` in the source
-- (else 64), `ticks` logged (else the run's) and `brief`, a row only in the ticks the hand changes and no stacks.
-- The bend approaches turn the line in slot 3 (`bend-right-...` to the right, `bend-left-...` to the left) and run three belts on; the `end` ones stop at the
-- bend. `side` (left, right or both): a side belt of four pieces runs onto the line in slot `side_slot` (3 when absent) from that side, `side_traffic` is its stream
-- (as `traffic`, on both its lanes); its pieces come after the line's own, each with the side it belongs to. `drop_slot` moves an inserter beside the line.
-- `lane`: of the line only this lane is logged and of a side belt only its last piece, but an iron stack always, wherever it is.
-- `dead_end`: a straight line without a sink. `backlog`: that many copper stacks stand on the lane `lane` from the end of the line backwards, over as many
-- pieces as they need, when it is built. `take` = {first, gaps, counts, at?}: from tick `first` on (counted as `traffic` is) `counts[k]` stacks of that lane are
-- removed, then `gaps[k]` ticks pass: each time those furthest along, or the first ones not past `at` (1/256 tile from the line's start). Every one is
-- logged in `taken` ({tick, place, way it was removed}); a stack put down in the same tick is left alone. `consumer` = {name, quality?, hand?, slot, from}: an inserter beside slot `slot`, across from the
-- chest's one, that takes from the line into a chest from tick `from` on. `one_lane`: the stream runs on lane `lane` only.
-- The `over` and `behind` bends are for an inserter that reaches two slots and drops on the outer lane of a bend that flows on: the line turns back in slot 4, or
-- has turned the other way in slot 2, which leaves the tile two slots from the bend free.
-- `onto` = {way, gap?, entity?, puts?}: the bend's line ends after the bend (and `gap` straight belts) and runs from the side onto a belt that runs
-- `along` with the line's first belts or `against` them: three belts before the join and three after it, or with `entity` an underground entrance or
-- exit at the join. Its pieces come after the line's own, in the order of its travel, and the sink is its last one. Its lane next to the bend is the near one.
-- `puts` = {{tick, ahead, lane, slot?}, ...}: copper stacks put on the start of the line (or of its piece in `slot`), and with `onto.puts` = {{tick, ahead}, ...} on the near lane, at ticks
-- after `go`. Those that found no room are in `refused`. `drain` = {free, ticks}: the sink is emptied every tick before tick `free` after `go`, then only at `ticks`.
-- `second` = {slot, items, every}: an inserter like the scenario's own, on the same side, that drops onto the line in slot `slot`. `items` copper plates come into its chest
-- at `go` and then every `every` ticks.
-- `belt_stack`: the belt stack size of this scenario alone, whose entities belong to a force of their own with the same bonuses otherwise.
-- `path` = {pieces, ends, touches} in place of an approach: one line of any pieces, with any number of hands and side belts. `pieces`: words along the travel,
-- "b" a belt, "L" and "R" a turn to the left and right, "i<n>" an underground entrance with n free tiles behind it, "o" an exit. `ends`: "loader" (into a
-- chest that voids), "onto" and "onto-entrance" (from the side onto another belt or an underground entrance, whose hood then shuts one lane), "splitter-left" or "splitter-right" (its input on that side) or "sink" (the last belt is
-- emptied after every sample). A touch = {kind, piece, lane, at, every, inline?}: a `drop` is a hand of its own beside the line, across from the lane it
-- drops on, or `inline` in the tunnel beside the piece: its chest gets one hand at tick `at` after `go` and again every `every` ticks. A `side` is a side
-- belt of three pieces onto the lane: a stack is put on its start at `at` and every `every` ticks, on the lane that the hood of an underground end lets
-- pass, or on both, the second 8 ticks later. A stack is logged only when it is first seen and in each tick it has come onto another line. The log of `joins` then has only the two lanes of the line, with the loader or the splitter's input line last. Every
-- hand's change is in `held`: {tick, touch, count}. These lines lie in rows of their own below the others.
-- The chest is filled at tick `go`; the inserter picks up in the tick after. A line that flows ends in a sink: the last
-- piece's lanes are emptied after every sample.
local entities, surface = ...
local base
for _, entity in pairs(entities) do if entity.valid then base = entity.position end end
local force = game.forces["player"]
local function research()
    local result = {}
    for name, technology in pairs(force.technologies) do result[name] = {researched = technology.researched, level = technology.level} end
    return helpers.table_to_json(result)
end
local research_before = research()
for key, value in pairs(options.force or {}) do force[key] = value end
assert(research() == research_before, "research changed")

local DIRECTIONS = {north = defines.direction.north, east = defines.direction.east, south = defines.direction.south, west = defines.direction.west}
local FRAMES = {north = {u = {0, -1}, v = {1, 0}}, east = {u = {1, 0}, v = {0, 1}}, south = {u = {0, 1}, v = {-1, 0}}, west = {u = {-1, 0}, v = {0, -1}}}
-- the force of a scenario: the player's, or one with another belt stack size
local FORCES = {}
local function force_of(spec)
    if not spec.belt_stack then return force end
    local made = FORCES[spec.belt_stack]
    if not made then
        made = game.create_force("belt-stack-" .. spec.belt_stack)
        made.inserter_stack_size_bonus = force.inserter_stack_size_bonus
        made.bulk_inserter_capacity_bonus = force.bulk_inserter_capacity_bonus
        made.belt_stack_size_bonus = spec.belt_stack - 1
        FORCES[spec.belt_stack] = made
    end
    return made
end
local SLOTS = 8
local GO = options.go

-- approach: where the inserter stands, in slots along the line (iu) and to the right (iv), the unit step (du, dv) of its swing from
-- its pickup to its drop, which piece layout, whether the line flows on to a sink, and the slot its drop lands in (the log keeps the
-- pieces from the slot before it to three after it). The offsets are for an inserter that reaches one slot.
local APPROACHES = {
    left = {iu = 3, iv = -1, du = 0, dv = 1, layout = "belts", flows = true, drop_slot = 3},
    right = {iu = 3, iv = 1, du = 0, dv = -1, layout = "belts", flows = true, drop_slot = 3},
    back = {iu = -1, iv = 0, du = 1, dv = 0, layout = "belts", flows = true, drop_slot = 0},
    front = {iu = 8, iv = 0, du = -1, dv = 0, layout = "belts", flows = false, drop_slot = 7},
    ["entrance-left"] = {iu = 0, iv = -1, du = 0, dv = 1, layout = "underground", flows = true, drop_slot = 0},
    ["entrance-right"] = {iu = 0, iv = 1, du = 0, dv = -1, layout = "underground", flows = true, drop_slot = 0},
    ["exit-left"] = {iu = 3, iv = -1, du = 0, dv = 1, layout = "underground", flows = true, drop_slot = 3},
    ["exit-right"] = {iu = 3, iv = 1, du = 0, dv = -1, layout = "underground", flows = true, drop_slot = 3},
    ["entrance-from-upstream"] = {iu = -1, iv = 0, du = 1, dv = 0, layout = "underground", flows = true, drop_slot = 0},
    ["entrance-from-downstream"] = {iu = 1, iv = 0, du = -1, dv = 0, layout = "underground", flows = true, drop_slot = 0},
    ["exit-from-upstream"] = {iu = 2, iv = 0, du = 1, dv = 0, layout = "underground", flows = true, drop_slot = 3},
    ["exit-from-downstream"] = {iu = 4, iv = 0, du = -1, dv = 0, layout = "underground", flows = false, drop_slot = 3},
    -- a bend from the two sides no belt is on, and from in front of one that ends the line; `pole`: the side of the pole
    ["bend-right-beside"] = {iu = 3, iv = -1, du = 0, dv = 1, layout = "bend", turn = 1, flows = true, drop_slot = 3},
    ["bend-right-facing"] = {iu = 4, iv = 0, du = -1, dv = 0, layout = "bend", turn = 1, flows = true, drop_slot = 3, pole = -1},
    ["bend-right-end-front"] = {iu = 3, iv = 1, du = 0, dv = -1, layout = "bend", turn = 1, ends = true, flows = false, drop_slot = 3},
    ["bend-right-end-beside"] = {iu = 3, iv = -1, du = 0, dv = 1, layout = "bend", turn = 1, ends = true, flows = false, drop_slot = 3},
    ["bend-right-end-facing"] = {iu = 4, iv = 0, du = -1, dv = 0, layout = "bend", turn = 1, ends = true, flows = false, drop_slot = 3, pole = -1},
    ["bend-left-beside"] = {iu = 3, iv = 1, du = 0, dv = -1, layout = "bend", turn = -1, flows = true, drop_slot = 3},
    ["bend-left-facing"] = {iu = 4, iv = 0, du = -1, dv = 0, layout = "bend", turn = -1, flows = true, drop_slot = 3, pole = 1},
    ["bend-left-end-front"] = {iu = 3, iv = -1, du = 0, dv = 1, layout = "bend", turn = -1, ends = true, flows = false, drop_slot = 3},
    ["bend-left-end-beside"] = {iu = 3, iv = 1, du = 0, dv = -1, layout = "bend", turn = -1, ends = true, flows = false, drop_slot = 3},
    ["bend-left-end-facing"] = {iu = 4, iv = 0, du = -1, dv = 0, layout = "bend", turn = -1, ends = true, flows = false, drop_slot = 3, pole = 1},
    ["bend-right-over"] = {iu = 3, iv = 1, du = 0, dv = -1, layout = "jog", jog = "after", turn = 1, flows = true, drop_slot = 3},
    ["bend-right-behind"] = {iu = 2, iv = 0, du = 1, dv = 0, layout = "jog", jog = "before", turn = 1, flows = true, drop_slot = 3, pole = 1},
    ["bend-left-over"] = {iu = 3, iv = -1, du = 0, dv = 1, layout = "jog", jog = "after", turn = -1, flows = true, drop_slot = 3},
    ["bend-left-behind"] = {iu = 2, iv = 0, du = 1, dv = 0, layout = "jog", jog = "before", turn = -1, flows = true, drop_slot = 3, pole = -1},
}
-- the underground line: entrance, two tunnel slots, exit, and belts after it unless the exit ends the line
local function pieces_of(scenario)
    local spec = APPROACHES[scenario.approach]
    local result = {}
    local exit = (scenario.tunnel or 2) + 1
    for u = -(scenario.lead or 0), -1 do result[#result + 1] = {u = u, kind = "transport-belt"} end
    if spec.layout == "belts" then
        for u = 0, SLOTS - 1 do result[#result + 1] = {u = u, kind = "transport-belt"} end
    elseif spec.layout == "bend" then
        for u = 0, 2 do result[#result + 1] = {u = u, kind = "transport-belt"} end
        -- after the bend a slot is a tile further to the side the line turns to
        for u = 3, spec.ends and 3 or 6 do result[#result + 1] = {u = u, kind = "transport-belt", at = {3, (u - 3) * spec.turn}, turn = spec.turn} end
    elseif spec.layout == "jog" then
        local t = spec.turn
        local tiles = spec.jog == "after" and {{0, 0, 0}, {1, 0, 0}, {2, 0, 0}, {3, 0, t}, {3, t, 0}, {4, t, 0}, {5, t, 0}, {6, t, 0}}
            or {{2, -2 * t, t}, {2, -t, t}, {2, 0, 0}, {3, 0, t}, {3, t, t}, {3, 2 * t, t}, {3, 3 * t, t}}
        for k, tile in ipairs(tiles) do
            if not scenario.onto or k <= 4 then result[#result + 1] = {u = k - 1, kind = "transport-belt", at = {tile[1], tile[2]}, turn = tile[3]} end
        end
    else
        result[#result + 1] = {u = 0, kind = "underground-belt", io = "input"}
        result[#result + 1] = {u = exit, kind = "underground-belt", io = "output"}
        if spec.flows then for u = exit + 1, exit + SLOTS - 4 do result[#result + 1] = {u = u, kind = "transport-belt"} end end
    end
    if scenario.onto then
        local onto, t = scenario.onto, spec.turn
        local gap, step = onto.gap or 0, onto.way == "along" and 1 or -1
        if spec.layout == "bend" then while result[#result].u > 3 do result[#result] = nil end end
        for k = 1, gap do result[#result + 1] = {u = 3 + k, kind = "transport-belt", at = {3, k * t}, turn = t} end
        -- places along the receiving belt from the join
        local tiles = {-3, -2, -1, 0, 1, 2, 3}
        if onto.entity == "entrance" then tiles = {-3, -2, -1, 0, 3, 4} elseif onto.entity == "exit" then tiles = {-4, -3, 0, 1, 2, 3} end
        for _, k in ipairs(tiles) do
            local io = nil
            if onto.entity == "entrance" then io = (k == 0 and "input") or (k == 3 and "output") or nil
            elseif onto.entity == "exit" then io = (k == -3 and "input") or (k == 0 and "output") or nil end
            result[#result + 1] = {u = 20 + k, kind = io and "underground-belt" or "transport-belt", io = io, at = {3 + k * step, (1 + gap) * t},
                turn = step == 1 and 0 or 2, onto = true}
        end
    end
    for _, side in ipairs(({left = {-1}, right = {1}, both = {-1, 1}})[scenario.side] or {}) do
        for k = 4, 1, -1 do result[#result + 1] = {u = 10 - k, kind = "transport-belt", at = {scenario.side_slot or 3, k * side}, turn = -side, side = side} end
    end
    return result
end

local info = {scenarios = {}, status = {}, go = GO, ticks = options.ticks, slots = SLOTS}
info.force = {inserter_stack_size_bonus = force.inserter_stack_size_bonus,
    bulk_inserter_capacity_bonus = force.bulk_inserter_capacity_bonus, belt_stack_size_bonus = force.belt_stack_size_bonus}
info.research_unchanged = research() == research_before
info.factorio = script.active_mods.base
for key, value in pairs(defines.entity_status) do info.status[tostring(value)] = key end

-- the cells: east and west lines in short wide cells, north and south lines in tall narrow ones
local ZONE = {east = {w = 18, h = 12}, west = {w = 18, h = 12}, north = {w = 12, h = 18}, south = {w = 12, h = 18}}
local PER_ROW = 14
-- a line of the kind `path`: its first piece lies this far from the corner of its cell
local PATHS = {w = 92, h = 26, x = 16, y = 14, per_row = 2, count = 0}
local cursor = {ew = {x = 0, y = 0, row_h = 0}, ns = {x = 0, y = 0, row_h = 0}}
local zone_y0 = {ew = 0}
-- count the rows the east-west zone needs, so the north-south zone starts below it
local ew_count, ns_count = 0, 0
for _, spec in ipairs(options.scenarios) do if not spec.path then
    if spec.direction == "east" or spec.direction == "west" then ew_count = ew_count + 1 else ns_count = ns_count + 1 end
end end
zone_y0.ns = math.ceil(ew_count / PER_ROW) * 12 + 4
PATHS.y0 = zone_y0.ns + math.ceil(ns_count / math.floor(PER_ROW * 18 / 12)) * 18 + 4
local function cell_of(spec)
    if spec.path then
        local n = PATHS.count
        PATHS.count = n + 1
        return base.x + 14 + (n % PATHS.per_row + 0.5) * PATHS.w, base.y + 14 + PATHS.y0 + (math.floor(n / PATHS.per_row) + 0.5) * PATHS.h
    end
    local ns = spec.direction == "north" or spec.direction == "south"
    local zone = ns and "ns" or "ew"
    local c = cursor[zone]
    local size = ZONE[spec.direction]
    if c.x + size.w > PER_ROW * 18 then c.x = 0; c.y = c.y + c.row_h; c.row_h = 0 end
    local x, y = c.x, c.y
    c.x = c.x + size.w
    c.row_h = math.max(c.row_h, size.h)
    return base.x + 14 + x + size.w / 2, base.y + 14 + (zone == "ns" and zone_y0.ns or 0) + y + size.h / 2
end

-- make the ground the same everywhere, generated and buildable
local min_x, min_y, max_x, max_y = math.huge, math.huge, -math.huge, -math.huge
local cells = {}
for index, spec in ipairs(options.scenarios) do
    local cx, cy = cell_of(spec)
    cells[index] = {cx, cy}
    local size = spec.path and PATHS or ZONE[spec.direction]
    min_x, min_y = math.min(min_x, cx - size.w / 2), math.min(min_y, cy - size.h / 2)
    max_x, max_y = math.max(max_x, cx + size.w / 2), math.max(max_y, cy + size.h / 2)
end
surface.request_to_generate_chunks({(min_x + max_x) / 2, (min_y + max_y) / 2}, math.ceil(math.max(max_x - min_x, max_y - min_y) / 64) + 1)
surface.force_generate_chunk_requests()
for _, other in pairs(surface.find_entities_filtered({area = {{min_x - 2, min_y - 2}, {max_x + 2, max_y + 2}}})) do
    if other.valid and other.type ~= "character" and not (other.position.x == base.x and other.position.y == base.y) then
        other.destroy()
    end
end
local tiles = {}
for x = math.floor(min_x) - 2, math.ceil(max_x) + 2 do
    for y = math.floor(min_y) - 2, math.ceil(max_y) + 2 do tiles[#tiles + 1] = {name = "refined-concrete", position = {x, y}} end
end
surface.set_tiles(tiles)

local runs = {}
local STEPS = {[0] = {0, -1}, [4] = {1, 0}, [8] = {0, 1}, [12] = {-1, 0}}
local function power_source(params)
    local source = assert(surface.create_entity(params), "power")
    source.electric_buffer_size, source.power_production, source.energy = 1e10, 1e7, 1e10
end
local function build_path(index, spec)
    local path, run_force = spec.path, force_of(spec)
    local size = PATHS
    local x, y = math.floor(cells[index][1] - size.w / 2 + size.x) + 0.5, math.floor(cells[index][2] - size.h / 2 + size.y) + 0.5
    local first_y, heading = y, 4
    local run = {spec = spec, pieces = {}, log = {}, approach = {flows = path.ends == "sink", drop_slot = 0}, seen = {}, next_seq = 0, lanes = {{}, {}}, joins = {}, touches = {}, on_line = {}, held = {}, refused = {}, stack = run_force.belt_stack_size_bonus + 1}
    local function place(name, px, py, direction, more)
        local params = {name = name, position = {px, py}, direction = direction, force = run_force}
        for key, value in pairs(more or {}) do params[key] = value end
        return assert(surface.create_entity(params), "could not build " .. name .. " at " .. px .. "," .. py .. " in " .. spec.name)
    end
    local function piece_of(entity, u, more)
        local piece = {entity = entity, u = u, kind = string.gsub(entity.name, "^turbo%-", ""), lines = entity.get_max_transport_line_index()}
        for key, value in pairs(more or {}) do piece[key] = value end
        run.pieces[#run.pieces + 1] = piece
        return piece
    end
    local function line_up(entity, first)
        for lane = 1, 2 do table.insert(run.lanes[lane], entity.get_transport_line(first + lane)) end
    end
    local at = {}
    for u, word in ipairs(path.pieces) do
        local kind, hidden = string.sub(word, 1, 1), tonumber(string.sub(word, 2))
        if kind == "R" then heading = (heading + 4) % 16 elseif kind == "L" then heading = (heading + 12) % 16 end
        at[u] = {x = x, y = y, heading = heading}
        local entity
        if kind == "i" or kind == "o" then
            entity = place("turbo-underground-belt", x, y, heading, {type = kind == "i" and "input" or "output"})
            piece_of(entity, u, {io = kind == "i" and "input" or "output"})
        else
            entity = place("turbo-transport-belt", x, y, heading)
            piece_of(entity, u)
        end
        run.last = run.pieces[#run.pieces]
        line_up(entity, 0)
        if kind == "i" then line_up(entity, 2) end
        local way = (hidden or 0) + 1
        x, y = x + way * STEPS[heading][1], y + way * STEPS[heading][2]
    end
    -- x, y is now the tile after the line. A loader that takes what `feeder` brings, into a chest that voids it: one without its chest would jam the line, so
    -- the run stops while it is built
    local function loader_at(lx, ly, towards, feeder)
        local step = STEPS[towards]
        local chest = place("infinity-chest", lx + 2 * step[1], ly + 2 * step[2])
        chest.remove_unfiltered_items = true
        local loader = place("turbo-loader", lx + 0.5 * step[1], ly + 0.5 * step[2], towards, {type = "input"})
        loader.update_connections()
        assert(loader.loader_container == chest, "a loader of " .. spec.name .. " does not load into its chest")
        local fed = false
        for _, output in pairs(feeder.belt_neighbours.outputs) do if output == loader then fed = true end end
        assert(fed, "a line of " .. spec.name .. " does not run into its loader")
        return loader
    end
    if path.ends == "loader" then
        local loader = loader_at(x, y, heading, run.last.entity)
        piece_of(loader, #path.pieces + 1)
        line_up(loader, 0)
    elseif path.ends == "onto" or path.ends == "onto-entrance" then
        -- east, or south where the line itself runs east or west
        local across = heading % 8 == 0 and 4 or 8
        local step = STEPS[across]
        if path.ends == "onto-entrance" then
            piece_of(place("turbo-underground-belt", x, y, across, {type = "input"}), 200, {io = "input", onto = true})
            piece_of(place("turbo-underground-belt", x + 3 * step[1], y + 3 * step[2], across, {type = "output"}), 201, {io = "output", onto = true})
        else for k = -1, 1 do piece_of(place("turbo-transport-belt", x + k * step[1], y + k * step[2], across), 200 + k, {onto = true}) end end
        local clear = path.ends == "onto-entrance" and 4 or 2
        loader_at(x + clear * step[1], y + clear * step[2], across, run.pieces[#run.pieces].entity)
    elseif path.ends ~= "sink" then
        local step, right = STEPS[heading], STEPS[(heading + 4) % 16]
        local other = path.ends == "splitter-left" and 1 or -1
        local splitter = place("turbo-splitter", x + 0.5 * other * right[1], y + 0.5 * other * right[2], heading)
        piece_of(splitter, #path.pieces + 1).lines = 4
        line_up(splitter, other == 1 and 0 or 2)
        for side = 0, other, other do loader_at(x + step[1] + side * right[1], y + step[2] + side * right[2], heading, splitter) end
    end
    local poles = {}
    for number, touch in ipairs(path.touches) do
        local spot = at[touch.piece]
        local step, right = STEPS[spot.heading], STEPS[(spot.heading + 4) % 16]
        local entry = {spec = touch}
        if touch.kind == "side" then
            -- the right lane is loaded from the right
            local side = touch.lane == 2 and 1 or -1
            local towards = (spot.heading + (side == 1 and 12 or 4)) % 16
            for k = 3, 1, -1 do
                local entity = place("turbo-transport-belt", spot.x + side * k * right[1], spot.y + side * k * right[2], towards)
                piece_of(entity, 100 + number, {side = side})
                entry.start = entry.start or entity
            end
            -- a side belt from the right has its right lane downstream, one from the left its left lane
            local downstream, word = touch.lane, string.sub(path.pieces[touch.piece], 1, 1)
            entry.lanes = word == "o" and {downstream} or word == "i" and {3 - downstream} or {downstream, 3 - downstream}
        else
            local out, reach = right, touch.lane == 2 and -1 or 1
            -- in line: an inserter in the tunnel, after an entrance or before an exit
            if touch.inline then out, reach = step, string.sub(path.pieces[touch.piece], 1, 1) == "i" and 1 or -1 end
            local ix, iy = spot.x + reach * out[1], spot.y + reach * out[2]
            entry.chest = place("steel-chest", ix + reach * out[1], iy + reach * out[2])
            local pickup
            for direction, unit in pairs(STEPS) do if unit[1] == reach * out[1] and unit[2] == reach * out[2] then pickup = direction end end
            entry.inserter = place(spec.inserter, ix, iy, pickup, {quality = spec.quality})
            entry.inserter.inserter_stack_size_override = spec.hand
            entry.count = 0
            local near = false
            for _, pole in ipairs(poles) do if math.abs(pole - ix) < 8 then near = true end end
            if not near then
                poles[#poles + 1] = ix
                place("substation", ix + 0.5, first_y - 7.5, nil, {quality = "legendary"})
                power_source({name = "electric-energy-interface", position = {ix + 0.5, first_y - 10.5}, force = run_force})
            end
        end
        run.touches[number] = entry
    end
    local pieces = {}
    for k, p in ipairs(run.pieces) do
        local lengths = {}
        for n = 1, p.lines do lengths[n] = p.entity.get_transport_line(n).line_length end
        pieces[k] = {u = p.u, kind = p.kind, io = p.io, side = p.side, onto = p.onto, lines = p.lines, lengths = lengths}
    end
    local info_entry = {name = spec.name, approach = spec.approach, direction = spec.direction, inserter = spec.inserter, quality = spec.quality or "normal",
        flows = true, pieces = pieces, path = path, go = spec.go or GO, built = 0, belt_stack = run.stack}
    -- what the game says of the line once it has settled: tunnel lengths, turns, power and what each hand takes from and drops on
    run.settled = function()
        local lines, shapes, hands = {}, {}, {}
        for lane = 1, 2 do lines[lane] = {} for k, line in ipairs(run.lanes[lane]) do lines[lane][k] = math.floor(line.line_length * 256 + 0.5) end end
        for k, p in ipairs(run.pieces) do shapes[k] = p.kind == "transport-belt" and p.entity.belt_shape or "none" end
        for number, touch in ipairs(run.touches) do if touch.inserter then
            local target = touch.inserter.drop_target
            local spot = at[touch.spec.piece]
            hands[#hands + 1] = {touch = number, pickup = touch.inserter.pickup_target and touch.inserter.pickup_target.name or "none",
                on_piece = target ~= nil and target.position.x == spot.x and target.position.y == spot.y, energy = touch.inserter.energy > 0}
        end end
        info_entry.lane_lengths, info_entry.shapes, info_entry.hands = lines, shapes, hands
    end
    info.scenarios[index], runs[index] = info_entry, run
end
-- what the script does for a line of the kind `path` in the tick `since` after its `go`, before the sample
local function feed(run, since)
    if since == 1 then run.settled() end
    for number, touch in ipairs(run.touches) do
        local spec = touch.spec
        if touch.chest then
            if since >= spec.at and (since - spec.at) % spec.every == 0 then
                if touch.chest.insert({name = "iron-plate", count = run.spec.hand}) ~= run.spec.hand then table.insert(run.refused, {since, number, 0}) end
            end
        else
            for k, lane in ipairs(touch.lanes) do
                local at = spec.at + 8 * (k - 1)
                if since >= at and (since - at) % spec.every == 0 then
                    local line = touch.start.get_transport_line(lane)
                    if not line.insert_at(line.line_length - 1 / 256, {name = "copper-plate", count = run.stack}, run.stack) then table.insert(run.refused, {since, number, lane}) end
                end
            end
        end
    end
end
local function build(index, spec)
    local approach = {}
    for key, value in pairs(assert(APPROACHES[spec.approach], "unknown approach " .. spec.approach)) do approach[key] = value end
    if approach.layout == "underground" and approach.drop_slot == 3 then
        approach.iu, approach.drop_slot = approach.iu + (spec.tunnel or 2) - 2, (spec.tunnel or 2) + 1
    end
    if spec.dead_end then
        assert(approach.layout == "belts", "only a straight line ends without a sink")
        approach.flows = false
    end
    if spec.drain then approach.flows = true end
    if spec.onto and approach.jog == "before" then approach.pole = -approach.pole end
    if spec.drop_slot then
        assert(approach.iv ~= 0 and approach.layout == "belts", "only an inserter beside the line has a slot of its own")
        approach.iu, approach.drop_slot = spec.drop_slot, spec.drop_slot
    end
    local frame = FRAMES[spec.direction]
    local cx, cy = cells[index][1], cells[index][2]
    -- the origin is the middle of slot 0; the middle of the line (slot 3.5) is the cell's middle
    local ox, oy = cx - 3.5 * frame.u[1] - 0.0, cy - 3.5 * frame.u[2]
    ox, oy = math.floor(ox) + 0.5, math.floor(oy) + 0.5
    local function at(u, v) return {ox + u * frame.u[1] + v * frame.v[1], oy + u * frame.u[2] + v * frame.v[2]} end
    local run = {spec = spec, pieces = {}, log = {}, approach = approach, seen = {}, next_seq = 0, asked = {0, 0}, placed = {0, 0}}
    local travel, owner = DIRECTIONS[spec.direction], force_of(spec)
    run.stack, run.refused = owner.belt_stack_size_bonus + 1, {}
    -- the lane of the receiving belt on the bend's side: its left one where the belt runs on to the right of the way the bend faces out
    if spec.onto then run.near = ((approach.turn == 1) == (spec.onto.way == "along")) and 1 or 2 end
    for _, piece in ipairs(pieces_of(spec)) do
        local params = {name = "turbo-" .. piece.kind, position = piece.at and at(piece.at[1], piece.at[2]) or at(piece.u, 0), force = owner,
            direction = (travel + 4 * (piece.turn or 0)) % 16}
        if piece.io then params.type = piece.io end
        local entity = assert(surface.create_entity(params), "could not build " .. params.name .. " in " .. spec.name)
        run.pieces[#run.pieces + 1] = {entity = entity, u = piece.u, kind = piece.kind, io = piece.io, side = piece.side, onto = piece.onto, lines = entity.get_max_transport_line_index()}
    end
    local reach = (spec.inserter == "long-handed-inserter") and 2 or 1
    local iu, iv = approach.iu, approach.iv
    -- the inserter stands `reach` slots from the line on the side it swings to; the offsets above are for reach 1
    if approach.iv ~= 0 then iv = approach.iv * reach elseif approach.du == 1 then iu = approach.iu - (reach - 1) else iu = approach.iu + (reach - 1) end
    local pickup_dir
    do
        local x = -approach.du * frame.u[1] - approach.dv * frame.v[1]
        local y = -approach.du * frame.u[2] - approach.dv * frame.v[2]
        pickup_dir = (x == 1 and "east") or (x == -1 and "west") or (y == 1 and "south") or "north"
    end
    -- a machine of three tiles stands one tile further back, so the inserter takes from its near edge
    local back = reach + (spec.source and 1 or 0)
    run.chest = assert(surface.create_entity({name = spec.source or "steel-chest", position = at(iu - approach.du * back, iv - approach.dv * back), force = owner}),
        "could not build the source of " .. spec.name)
    local inserter_params = {name = spec.inserter, position = at(iu, iv), force = owner, direction = DIRECTIONS[pickup_dir]}
    if spec.quality then inserter_params.quality = spec.quality end
    run.inserter = assert(surface.create_entity(inserter_params), "could not build the inserter of " .. spec.name)
    if spec.hand then run.inserter.inserter_stack_size_override = spec.hand end
    -- the pole stands beside the inserter, the power source three tiles beyond it
    local pole_u, pole_v
    if approach.du == 0 then pole_u, pole_v = iu + 1, iv else pole_u, pole_v = iu, iv + (approach.pole or 1) end
    -- a side belt takes the usual place of the pole
    if spec.side and approach.du == 0 and pole_u == (spec.side_slot or 3) then pole_u = iu - 1 end
    if spec.side and approach.du == 1 then pole_u = iu - 1 end
    if spec.side and approach.du == -1 then pole_v = iv + (spec.side == "right" and -1 or 1) end
    assert(surface.create_entity({name = "small-electric-pole", position = at(pole_u, pole_v), force = owner}), "pole of " .. spec.name)
    local iface = assert(surface.create_entity({name = "electric-energy-interface", position = at(pole_u + (spec.onto and 1 or 0), pole_v + ((pole_v >= 0 or spec.source) and 3 or -3)), force = owner}), "power of " .. spec.name)
    iface.electric_buffer_size = 1e10
    iface.power_production = 1e7
    iface.energy = 1e10
    for _, piece in ipairs(run.pieces) do if not piece.side then run.last = piece end end
    if spec.joins then
        -- the lines of each lane from the start on: an underground entrance has its tunnel line after its own, an exit's own line comes after that
        run.lanes, run.joins = {{}, {}}, {}
        for lane = 1, 2 do
            for _, piece in ipairs(run.pieces) do if not piece.side and not piece.onto then
                table.insert(run.lanes[lane], piece.entity.get_transport_line(lane))
                if piece.io == "input" then table.insert(run.lanes[lane], piece.entity.get_transport_line(lane + 2)) end
            end end
        end
        if spec.onto then
            local lines = {}
            for _, piece in ipairs(run.pieces) do if piece.onto then
                table.insert(lines, piece.entity.get_transport_line(run.near))
                if piece.io == "input" then table.insert(lines, piece.entity.get_transport_line(run.near + 2)) end
            end end
            table.insert(run.lanes, lines)
        end
        -- then each side belt's lanes, the line it runs onto last
        for _, side in ipairs({-1, 1}) do
            if spec.side == "both" or spec.side == (side == 1 and "right" or "left") then for lane = 1, 2 do
                local lines, onto = {}, nil
                for _, piece in ipairs(run.pieces) do
                    if piece.side == side then table.insert(lines, piece.entity.get_transport_line(lane)) end
                    if not piece.side and piece.u == (spec.side_slot or 3) then onto = piece.entity.get_transport_line(side == 1 and 2 or 1) end
                end
                table.insert(lines, onto)
                table.insert(run.lanes, lines)
            end end
        end
    end
    if spec.fill then
        run.filled = 0
        for _, piece in ipairs(run.pieces) do for line_index = 1, piece.io == "output" and 2 or piece.lines do
            local line = piece.entity.get_transport_line(line_index)
            for at_end = 0, line.line_length - 0.25, 0.25 do
                if line.insert_at(at_end, {name = "copper-plate", count = run.stack}, run.stack) then run.filled = run.filled + 1 end
            end
        end end
    end
    if spec.backlog then
        local left = spec.backlog
        for index = #run.pieces, 1, -1 do
            local line = run.pieces[index].entity.get_transport_line(spec.lane)
            for k = 0, 3 do if left > 0 then
                assert(line.insert_at(k * 0.25, {name = "copper-plate", count = run.stack}, run.stack), "backlog of " .. spec.name)
                left = left - 1
            end end
        end
        assert(left == 0, "the line is too short for the backlog of " .. spec.name)
    end
    if spec.take then run.taken, run.take_at, run.take_index = {}, spec.take.first, 1 end
    if spec.consumer then
        local side, slot = -approach.iv, spec.consumer.slot
        assert(side ~= 0, "a consumer stands across from an inserter beside the line")
        local toward = side == 1 and -1 or 1
        local x, y = toward * frame.v[1], toward * frame.v[2]
        local params = {name = spec.consumer.name, position = at(slot, side), force = owner,
            direction = DIRECTIONS[(x == 1 and "east") or (x == -1 and "west") or (y == 1 and "south") or "north"]}
        if spec.consumer.quality then params.quality = spec.consumer.quality end
        run.consumer = assert(surface.create_entity(params), "could not build the consumer of " .. spec.name)
        if spec.consumer.hand then run.consumer.inserter_stack_size_override = spec.consumer.hand end
        run.consumer.disabled_by_script = true
        assert(surface.create_entity({name = "steel-chest", position = at(slot, 2 * side), force = owner}), "chest of the consumer of " .. spec.name)
        assert(surface.create_entity({name = "small-electric-pole", position = at(slot - 1, side), force = owner}), "pole of the consumer of " .. spec.name)
        local power = assert(surface.create_entity({name = "electric-energy-interface", position = at(slot - 1, 4 * side), force = owner}), "power of the consumer of " .. spec.name)
        power.electric_buffer_size = 1e10
        power.power_production = 1e7
        power.energy = 1e10
    end
    if spec.second then
        local slot, side = spec.second.slot, approach.iv
        assert(side ~= 0 and reach == 1, "a second inserter stands beside the line, one slot away")
        run.second = assert(surface.create_entity({name = spec.inserter, position = at(slot, side), force = owner, direction = DIRECTIONS[pickup_dir], quality = spec.quality}),
            "could not build the second inserter of " .. spec.name)
        if spec.hand then run.second.inserter_stack_size_override = spec.hand end
        run.second_chest = assert(surface.create_entity({name = "steel-chest", position = at(slot, 2 * side), force = owner}), "chest of the second inserter of " .. spec.name)
        assert(surface.create_entity({name = "small-electric-pole", position = at(slot - 1, side), force = owner}), "pole of the second inserter of " .. spec.name)
        local power = assert(surface.create_entity({name = "electric-energy-interface", position = at(slot - 1, 4 * side), force = owner}), "power of the second inserter of " .. spec.name)
        power.electric_buffer_size = 1e10
        power.power_production = 1e7
        power.energy = 1e10
    end
    local queue_placed
    if spec.queue then
        queue_placed = {}
        for _, line_index in ipairs({1, 2}) do
            local line = run.last.entity.get_transport_line(line_index)
            -- positions are the distance to the end of the piece: the first stack stands at the end, the next a quarter tile before it;
            -- a short piece (an underground end) takes fewer, and the count placed is logged
            queue_placed[line_index] = 0
            for k = 0, spec.queue - 1 do
                if not line.insert_at(k * 0.25, {name = "copper-plate", count = run.stack}, run.stack) then break end
                queue_placed[line_index] = k + 1
            end
        end
    end
    info.scenarios[index] = {name = spec.name, approach = spec.approach, direction = spec.direction, inserter = spec.inserter,
        quality = spec.quality or "normal", traffic = spec.traffic, queue = spec.queue, queue_placed = queue_placed, flows = approach.flows,
        pieces = (function() local l = {} for _, p in ipairs(run.pieces) do l[#l + 1] = {u = p.u, kind = p.kind, io = p.io, side = p.side, onto = p.onto, lines = p.lines, length = p.entity.get_transport_line(1).line_length,
            lengths = spec.whole and (function() local n = {} for k = 1, p.lines do n[k] = p.entity.get_transport_line(k).line_length end return n end)() or nil} end return l end)()}
    if spec.whole then
        local entry = info.scenarios[index]
        entry.lane, entry.drop_slot = spec.lane, spec.lane and approach.drop_slot
        entry.go, entry.built, entry.tunnel, entry.lead, entry.source, entry.gate, entry.filled = spec.go or GO, spec.build or 0, spec.tunnel, spec.lead, spec.source, spec.gate, run.filled
    end
    if spec.onto then
        local entry = info.scenarios[index]
        entry.onto, entry.near = {way = spec.onto.way, gap = spec.onto.gap, entity = spec.onto.entity}, run.near
    end
    if spec.dead_end then
        local entry = info.scenarios[index]
        entry.dead_end, entry.backlog, entry.take, entry.consumer = true, spec.backlog, spec.take, spec.consumer
    end
    if spec.side or approach.layout == "bend" or approach.layout == "jog" then
        local entry = info.scenarios[index]
        entry.side, entry.side_slot, entry.side_traffic, entry.ends = spec.side, spec.side and (spec.side_slot or 3), spec.side_traffic, approach.ends
        entry.shapes = function() local l = {} for k, p in ipairs(run.pieces) do l[k] = p.kind == "transport-belt" and p.entity.belt_shape or "none" end return l end
    end
    run.origin = {x = ox, y = oy}
    runs[index] = run
end
local last_tick = GO + options.ticks
for index, spec in ipairs(options.scenarios) do
    runs[index], info.scenarios[index] = false, false
    last_tick = math.max(last_tick, (spec.go or GO) + (spec.ticks or options.ticks))
    if spec.path then build_path(index, spec) elseif not spec.build then build(index, spec) end
end

-- Each stack is four whole numbers: piece * 8 + line, a number for its unique id (in order of first sight), its position along
-- the line in 1/256 tile, and count * 2 plus 0 for iron, 1 for copper.
local function spec_logs_all(spec) return spec.onto or spec.puts end
local function stacks_of(run)
    local rows = {}
    for piece_index, piece in ipairs(run.pieces) do
        if run.spec.whole or piece.u >= run.approach.drop_slot - 1 and piece.u <= run.approach.drop_slot + 3 then
        for line_index = 1, piece.lines do
            for _, detailed in pairs(piece.entity.get_transport_line(line_index).get_detailed_contents()) do
                local seq = run.seen[detailed.unique_id]
                if not seq then run.next_seq = run.next_seq + 1; seq = run.next_seq; run.seen[detailed.unique_id] = seq end
                -- of a line of the kind `path` a stack is logged when it is first seen and in each tick it has come onto another line
                local moved_on = not run.touches or run.on_line[seq] ~= piece_index * 8 + line_index
                if run.touches then run.on_line[seq] = piece_index * 8 + line_index end
                local wanted = not run.spec.lane or detailed.stack.name == "iron-plate"
                if spec_logs_all(run.spec) then wanted = true elseif piece.side then wanted = wanted or piece.u == 9 else wanted = wanted or line_index == run.spec.lane end
                if wanted and moved_on then
                    rows[#rows + 1] = {piece_index * 8 + line_index, seq, math.floor(detailed.position * 256 + 0.5),
                        detailed.stack.count * 2 + (detailed.stack.name == "iron-plate" and 0 or 1)}
                end
            end
        end
        end
    end
    return rows
end

-- Removes the stack with this id from a line. There is no call for one stack: it is cleared through the line's contents, else through the line's
-- index at the same number. The way that worked is logged, or that none did or that another stack went with it: a game is not stopped for it.
local function place_in(line, id)
    for index, detailed in pairs(line.get_detailed_contents()) do if detailed.unique_id == id then return index, detailed end end
end
local function remove_stack(line, id)
    local before, index, detailed = #line, place_in(line, id)
    local way = "stack"
    detailed.stack.clear()
    if place_in(line, id) then way = "index"; line[index].clear() end
    if place_in(line, id) then return "failed" end
    return #line == before - 1 and way or "several"
end
local function take_stacks(run, t)
    local take, lane = run.spec.take, run.spec.lane
    for _ = 1, take.counts[run.take_index] do
        local best, best_line, best_place
        for index, piece in ipairs(run.pieces) do
            local line = piece.entity.get_transport_line(lane)
            for _, detailed in pairs(line.get_detailed_contents()) do
                local place = index * 256 - math.floor(detailed.position * 256 + 0.5)
                if run.seen[detailed.unique_id] and place <= (take.at or math.huge) and (not best or place > best_place) then best, best_line, best_place = detailed.unique_id, line, place end
            end
        end
        if not best then table.insert(run.taken, {t, -1, "none"}) break end
        table.insert(run.taken, {t, best_place, remove_stack(best_line, best)})
    end
    run.take_at = run.take_at + take.gaps[run.take_index]
    run.take_index = run.take_index + 1
end

-- one digit a pair of neighbouring lines, lane 1 then lane 2: 1 when both are parts of one line of the game
local function joins_of(run)
    local digits = {}
    for lane = 1, #run.lanes do
        for k = 2, #run.lanes[lane] do digits[#digits + 1] = run.lanes[lane][k - 1].line_equals(run.lanes[lane][k]) and "1" or "0" end
        digits[#digits + 1] = lane < #run.lanes and " " or ""
    end
    return table.concat(digits)
end

local started = game.tick
script.on_nth_tick(1, function()
    local t = game.tick - started
    for index, spec in ipairs(options.scenarios) do if spec.build == t then build(index, spec) end end
    for _, run in ipairs(runs) do if run and run.touches then feed(run, t - (run.spec.go or GO)) end end
    for index, run in ipairs(runs) do if run and not run.touches then
        local spec, inserter = run.spec, run.inserter
        local go = spec.go or GO
        if t == go + 1 then
            local entry, frame = info.scenarios[index], FRAMES[spec.direction]
            entry.allow_custom_vectors = prototypes.entity[inserter.name].allow_custom_vectors
            entry.pickup = inserter.pickup_target and inserter.pickup_target.name or "none"
            entry.drop_target = inserter.drop_target and inserter.drop_target.name or "none"
            local rx, ry = inserter.drop_position.x - run.origin.x, inserter.drop_position.y - run.origin.y
            entry.drop = {u = rx * frame.u[1] + ry * frame.u[2], v = rx * frame.v[1] + ry * frame.v[2]}
            entry.hand_capacity = inserter.inserter_stack_size_override or -1
            if entry.shapes then entry.shapes = entry.shapes() end
        end
        local side_traffic = spec.side_traffic
        if side_traffic and t - (go - GO) >= 1 and t - (go - GO) <= side_traffic.stop then
            local phase = (t - (go - GO) - side_traffic.phase) % side_traffic.period
            for tick_index, tick_in_period in ipairs(side_traffic.ticks) do if phase == tick_in_period then
                local stack, first = run.stack, {}
                for _, piece in ipairs(run.pieces) do if piece.side and not first[piece.side] then
                    first[piece.side] = true
                    for line_index = 1, 2 do
                        local line = piece.entity.get_transport_line(line_index)
                        run.side_asked = (run.side_asked or 0) + 1
                        if line.insert_at(line.line_length - (1 + (side_traffic.ahead and side_traffic.ahead[tick_index] or 0)) / 256, {name = "copper-plate", count = stack}, stack) then
                            run.side_placed = (run.side_placed or 0) + 1
                        end
                    end
                end end
            end end
        end
        -- scripted traffic and the chest are set before the sample of the tick
        local traffic = spec.traffic
        local since = t - (go - GO)
        if traffic and since >= 1 and since <= traffic.stop then
            local phase = (since - traffic.phase) % traffic.period
            for tick_index, tick_in_period in ipairs(traffic.ticks) do
                if phase == tick_in_period then
                    local stack = run.stack
                    local ahead = traffic.ahead and traffic.ahead[tick_index] or 0
                    -- a position is the distance to the end of the piece: the start of its first piece is its line length
                    for line_index = spec.one_lane and spec.lane or 1, spec.one_lane and spec.lane or 2 do
                        local line = run.pieces[1].entity.get_transport_line(line_index)
                        run.asked[line_index] = run.asked[line_index] + 1
                        if line.insert_at(line.line_length - (1 + ahead) / 256, {name = "copper-plate", count = stack}, stack) then
                            run.placed[line_index] = run.placed[line_index] + 1
                        end
                    end
                end
            end
        end
        local function put_on(list, first, lane_of)
            for _, put in ipairs(list or {}) do if put[1] == since then
                local piece = first
                if put[4] then for _, other in ipairs(run.pieces) do if other.u == put[4] and not other.side and not other.onto then piece = other end end end
                local line = piece.entity.get_transport_line(lane_of or put[3])
                if not line.insert_at(line.line_length - (1 + put[2]) / 256, {name = "copper-plate", count = run.stack}, run.stack) then
                    table.insert(run.refused, {since, lane_of and "onto" or "line", put[2], lane_of or put[3]})
                end
            end end
        end
        put_on(spec.puts, run.pieces[1])
        if spec.onto and spec.onto.puts then
            for _, piece in ipairs(run.pieces) do if piece.onto then put_on(spec.onto.puts, piece, run.near) break end end
        end
        if spec.take and since == run.take_at and spec.take.counts[run.take_index] then take_stacks(run, t) end
        if spec.consumer and since == spec.consumer.from then run.consumer.disabled_by_script = false end
        if spec.second and t >= go and (t - go) % spec.second.every == 0 then
            assert(run.second_chest.insert({name = "copper-plate", count = spec.second.items}) == spec.second.items, "chest of the second inserter of " .. spec.name)
        end
        if t == go and spec.items ~= 0 then
            local source = spec.source and run.chest.get_output_inventory() or run.chest
            assert(source.insert({name = spec.item or "iron-plate", count = spec.items or 64}) == (spec.items or 64), "chest of " .. spec.name)
        end
    end end
    for _, run in ipairs(runs) do
        local go = run and run.spec.go or GO
        if run and run.joins then
            local joins = joins_of(run)
            if joins ~= run.joined then run.joined = joins; table.insert(run.joins, {t, joins}) end
        end
        if run and run.touches then
            for number, touch in ipairs(run.touches) do if touch.inserter then
                local held = touch.inserter.held_stack
                local count = held.valid_for_read and held.count or 0
                if count ~= touch.count then touch.count = count; table.insert(run.held, {t, number, count}) end
            end end
            if t >= go - 2 and t <= go + (run.spec.ticks or options.ticks) then table.insert(run.log, {t, 0, -1, stacks_of(run)}) end
        elseif run and t >= go - 2 and t <= go + (run.spec.ticks or options.ticks) then
            local held = run.inserter.held_stack
            local count = held.valid_for_read and held.count or 0
            if not run.spec.brief then table.insert(run.log, {t, count, run.inserter.status or -1, stacks_of(run)})
            elseif count ~= run.held then run.held = count; table.insert(run.log, {t, count, run.inserter.status or -1, {}}) end
        end
    end
    for _, run in ipairs(runs) do
        local drain, open = run and run.spec.drain, true
        if drain and t - (run.spec.go or GO) >= drain.free then
            open = false
            for _, tick in ipairs(drain.ticks) do if t - (run.spec.go or GO) == tick then open = true end end
        end
        if run and open and run.approach.flows and (not run.spec.gate or t % run.spec.gate == 0) then
            for line_index = 1, run.last.lines do run.last.entity.get_transport_line(line_index).clear() end
        end
    end
    if t >= last_tick then
        script.on_nth_tick(1, nil)
        for index, run in ipairs(runs) do
            if run.spec.traffic then info.scenarios[index].traffic_asked, info.scenarios[index].traffic_placed = run.asked, run.placed end
            if run.spec.side_traffic then info.scenarios[index].side_asked, info.scenarios[index].side_placed = run.side_asked, run.side_placed or 0 end
            if run.joins then info.scenarios[index].joins = run.joins end
            if run.touches then info.scenarios[index].held, info.scenarios[index].refused = run.held, run.refused end
            if run.taken then info.scenarios[index].taken = run.taken end
            if run.spec.onto or run.spec.puts then info.scenarios[index].refused, info.scenarios[index].belt_stack = run.refused, run.stack end
        end
        local out = {info = info, columns = {"t", "held", "status", "stacks"},
            stack_columns = {"piece*8+line", "id", "position in 1/256 tile along the line", "count*2+item (0 iron, 1 copper)"}, runs = {}}
        for _, run in ipairs(runs) do out.runs[run.spec.name] = run.log end
        helpers.write_file("belt-drop-timing.json", helpers.table_to_json(out), false)
    end
end)
