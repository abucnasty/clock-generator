-- Labs with one inserter that brings one kind of science pack, many to a game, read in every tick.
-- The probe reads at the start of a tick, before the game updates its entities: a row at t is what the update of tick t - 1 left.
-- What the probe itself changes in tick t, it changes after that row was read.
--
-- options.forces: {name, research = {technology, ...}, levels = {technology = level}, unresearched = {technology, ...}, speed, events}
--   research      the queue the force starts with; a force without it never researches anything
--   speed         laboratory_speed_modifier (2.5 is every bonus the game has)
--   productivity  laboratory_productivity_bonus, 0 without it unless `levels` gives one
--   events        {t, op, ...}: queue (technologies: the whole queue), add (technology), cancel, clear, progress (value).
--                   The log has what was researched before each, and what came of it. The probe never restarts a research
--   circuit       {technology, level, wiring}: the first biolab of the force sets this research by circuit. wiring:
--                   none: on a signal that is always there. The others read the level of the research from the same biolab;
--                   loop: a decider combinator gives the signal while the level reads 0, so while nothing is researched
--                   loop2: the same with an arithmetic combinator behind the decider, which passes the signal on
--                   relay: an arithmetic combinator passes the level on, so the signal is there while something is researched
--   ends          {kind, next, pair, count}: what happens at each tick of options.ends. kind level: the level ends in the update of
--                   that tick; kind change: after that update the probe makes the other technology of the pair the research.
--                   next: same or other, what is queued behind the current research before; count: only the first so many ends
--                   gap: nothing is queued; after so many updates without a research the probe starts it again, or with next = other
--                   the other one; every: only each so many-th end, from the first on
-- options.lead: so many ticks before an end the probe sets the progress and the started packs; 10 without it
-- options.brief: the log leaves out what a long run does not need: the bar of a pack is "-" while the lab holds more packs, `others` is the
--   lowest count of the kinds that are not under test, and the progress of a force has 3 decimals
-- options.clocks: {name = {cycle = {p, q}, window}}: a window cycle of p / q ticks, in which an inserter is enabled for so many ticks
-- options.clock_delay: so many ticks after the position of the clock is in the window, the inserter is enabled
-- options.spoiling: {control}: the pack under test spoils. The log has the tick at which the packs of the lab, the hand and the source spoil
--   (counted like t, 0 for nothing that spoils), what else lies in the slot of the pack, the trash of the lab, and one kind that does not
--   spoil as the control, of normal quality; `others` is the lowest count of the remaining kinds
-- options.technologies: the technologies whose units the log describes
-- options.price: the technology price multiplier, so that a short research lasts for the whole run. With it the probe refuses to start
--   when a force does not research what options.forces says, or when what is left of the level is less than options.units
-- options.cells: {name, force, lab, beacons, modules, hand, source, quality, count, bar, others, mode, trials_from, events}
--   lab           lab: a lab of normal quality, with source chest only; without it a legendary biolab
--   beacons       16 or 14 legendary beacons with two legendary speed modules 3 each, at a lab 12; 0 for none
--   modules       {name, count}: legendary modules in the lab
--   hand          the inserter's stack size (a legendary stack inserter with an override)
--   source        chest (never empty), belt (standing, full), moving (a full belt that runs past), none (no inserter)
--   quality       the quality of the pack under test, normal without it
--   count, bar    packs of the tested kind at the start, and what is left of the started one
--   others        packs of every other kind the research may need, all legendary, put in once
--   others_from   the other kinds come only in this tick
--   mode          run (the lab uses its packs); arm and set: trials from trials_from on, at each count of options.stocks
--                   arm: the inserter waits at an empty chest, the count is set and the chest gets one hand
--                   set: the source is full all the time, the lab holds options.hold packs, then the count is set
--   tests         {count, fall}, one for each tick of options.ends: the update of tick end + fall takes a pack and leaves count
--   clock         {name, opens}: the inserter is enabled by that clock, made of combinators. The probe sets its phase once, at tick 10, so that
--                   the update of tick `opens` (or a whole cycle later) is the first of a window. Not with source moving
--   second        {name, count}: a second kind of pack, on the right lane of the belt; the tested one is on the left lane
--   until         the last tick of the log of this cell
--   bars          with options.brief: the log has the started pack up to this tick
--   spoils        the tick at which the packs spoil that the lab has at the start; source_spoils: the same for those of the chest or belt
--   supply        {count, spoils, again}: a belt that stops in front of the arm gets only so many packs, and is kept full from tick `again` on
--   spoil_hand    from this tick on the first full hand on its way to the lab is made to spoil in the next tick, once
--   spoil_early   that is done in the first row with the full hand, so that it is spoilage two updates before it arrives
--   out           {from, filter}: in tick `from` a bulk inserter is built that takes from the lab into a chest, with a filter on this item or without
--   events        {t, op = "insert", count, quality} or {t, op = "count", count} or {t, op = "bar", bar}
--                   or {t, op = "others"}: every kind that is not under test back to the packs at the start
--                   insert and count take spoils too; {t, op = "spoil", spoils}: sets when the packs in the lab spoil
--                   {t, op = "clear-trash"}: takes everything out of the trash of the lab
-- options.rows: {name, force, lab, quality, modules, beacons, labs, hand, kinds, source, sink, fill, fills, bar, others, until, bars}
--   labs in a row from left to right, a tile apart, with a legendary stack inserter between each two that takes from the left one. The log
--   of a row has for every lab n its status s<n> and its count c<n>:<pack>, for every inserter its status a<n>, its hand h<n> and, with more
--   than one kind, the slot of the held pack k<n>. Inserter n fills lab n, "out" the chest behind the last lab, "top" lab 1 from above
--   lab, quality  biolab or lab; modules as above, in every lab
--   beacons       legendary beacons with two legendary speed modules 3 in a line above and one below the row: 10 reach every biolab, 6
--                   every lab of three tiles; without it none
--   kinds         the packs under test. source belt: a standing, full belt left of lab 1 brings the first two, one on each lane (one kind on
--                   both), a second one above lab 1 the next two, and a fifth kind is only logged; none: no source
--   sink          an inserter takes from the last lab into a chest
--   fill          packs of every kind under test in each lab at the start, with a whole started pack; without it the labs start empty
--   fills         {{pack = count, ...}, ...}: the packs of each lab at the start; bar: what is left of its started packs under test
--   others        legendary packs of every other kind in each lab, put in once
--   until         the last tick of the log of this row; bars: the log has the started pack b<n>:<pack> up to this tick
-- options.full: {name, force, clock, count, until}: a legendary biolab with 16 beacons and four legendary productivity modules 3 that gets all
--   12 kinds, each from a full belt of its own by a legendary stack inserter of its own with a hand of 16
--   clock         kinds: a position for each kind of pack, which moves only while the lab reports that the research uses that kind
--                   shared: the same circuit with one position for all kinds; without it the inserters are always enabled
--   count         {pack = count}: the packs in the lab at the start; without it the lab is empty
-- options.positions: {cycle, window, steps = {pack = step, shared = step}}: a position goes from 0 to cycle, by the step of its pack in a tick at
--   120 seconds and by twice that at 60; an inserter is enabled while the position is below the step of that tick x window
local entities, surface = ...
local PACK = options.pack
local LEGENDARY = "legendary"
local base
for _, entity in pairs(entities) do if entity.valid then base = entity.position end end
base = {x = math.floor(base.x) + 60, y = math.floor(base.y) + 60}

local info = {forces = {}, cells = {}, status = {}, version = helpers.game_version, pressure = surface.get_property("pressure"), packs = {}}
for key, value in pairs(defines.entity_status) do info.status[tostring(value)] = key end
for index, name in ipairs(prototypes.entity["biolab"].lab_inputs) do info.packs[index] = name end

local function number(value) return string.format("%.17g", value) end

-- a log of columns, each a list of values with "xN" behind one that holds for N rows
local function new_log(names)
    local log = {names = names, columns = {}}
    for index = 1, #names do log.columns[index] = {tokens = {}, run = 0} end
    return log
end
local function close_run(column)
    if column.run > 0 then column.tokens[#column.tokens + 1] = column.run > 1 and (column.last .. "x" .. column.run) or column.last end
end
local function add_row(log, row)
    for index, column in ipairs(log.columns) do
        local value = tostring(row[index])
        if column.run > 0 and column.last == value then column.run = column.run + 1
        else close_run(column); column.last = value; column.run = 1 end
    end
end
local function finish_log(log)
    local out, seen = {}, {}
    for index, column in ipairs(log.columns) do
        close_run(column)
        local text = table.concat(column.tokens, " ")
        -- a column equal to an earlier one names it
        if #text > 40 and seen[text] then out[log.names[index]] = "=" .. seen[text]
        else seen[text] = log.names[index]; out[log.names[index]] = text end
    end
    return out
end

---------------------------------------------------------------- the forces
local function queue_text(force)
    local names = {}
    for _, technology in pairs(force.research_queue) do names[#names + 1] = technology.name end
    return #names > 0 and table.concat(names, "+") or "none"
end

if options.price then game.difficulty_settings.technology_price_multiplier = options.price end

local forces = {}
for _, spec in ipairs(options.forces) do
    local force = game.create_force(spec.name)
    force.research_all_technologies()
    force.research_queue = {}
    force.laboratory_speed_modifier = spec.speed or 2.5
    force.laboratory_productivity_bonus = 0
    force.inserter_stack_size_bonus = 3
    force.bulk_inserter_capacity_bonus = 11
    for name, level in pairs(spec.levels or {}) do force.technologies[name].level = level end
    if spec.productivity then force.laboratory_productivity_bonus = spec.productivity end
    for _, name in ipairs(spec.unresearched or {}) do force.technologies[name].researched = false end
    force.research_queue = {}
    if spec.research then force.research_queue = spec.research end
    local units = {}
    for _, name in ipairs(options.technologies) do
        local technology = force.technologies[name]
        units[name] = {seconds = technology.research_unit_energy / 60, count = technology.research_unit_count, level = technology.level,
            packs = #technology.research_unit_ingredients}
    end
    forces[spec.name] = {spec = spec, force = force,
        log = new_log(spec.circuit and spec.circuit.wiring and {"t", "research", "level", "progress", "queue", "read", "set"}
            or {"t", "research", "level", "progress", "queue"}), done = {}}
    info.forces[spec.name] = {speed = force.laboratory_speed_modifier, queue = queue_text(force), technologies = units, applied = {}}
end

---------------------------------------------------------------- the cells
local COLUMNS, ROWS = options.columns, math.ceil(#options.cells / options.columns)
local PITCH_X, PITCH_Y = 17, 21
local function clear_area(area)
    local middle = {(area[1][1] + area[2][1]) / 2, (area[1][2] + area[2][2]) / 2}
    surface.request_to_generate_chunks(middle, math.ceil(math.max(area[2][1] - area[1][1], area[2][2] - area[1][2]) / 64) + 2)
    surface.force_generate_chunk_requests()
    for _, other in pairs(surface.find_entities_filtered({area = area})) do
        if other.valid and other.type ~= "character" then other.destroy() end
    end
    local tiles = {}
    for x = area[1][1], area[2][1] do for y = area[1][2], area[2][2] do tiles[#tiles + 1] = {name = "refined-concrete", position = {x, y}} end end
    surface.set_tiles(tiles)
    for _, other in pairs(surface.find_entities_filtered({area = area})) do
        if other.valid and other.type ~= "character" then other.destroy() end
    end
end
if #options.cells > 0 then clear_area({{base.x - 12, base.y - 14}, {base.x + COLUMNS * PITCH_X + 4, base.y + ROWS * PITCH_Y + 4}}) end

local function place(name, x, y, more)
    local spec = {name = name, position = {x, y}}
    for key, value in pairs(more) do spec[key] = value end
    local entity = surface.create_entity(spec)
    assert(entity, "could not build " .. name .. " at " .. x .. ", " .. y)
    return entity
end

local function slot_of(name)
    for index, pack in ipairs(info.packs) do if pack == name then return index end end
end
local TESTED = slot_of(PACK)

-- t = 0 of the log; the cells are built in that tick
local started = game.tick
local SPOILING = options.spoiling
local SPOIL_TICKS = prototypes.item and prototypes.item[PACK].get_spoil_ticks() or 0
local function spoil_percent(spoils) return spoils and 1 - (started + spoils - game.tick) / SPOIL_TICKS or nil end
local function spoils_of(stack)
    if not stack.valid_for_read or stack.spoil_tick == 0 then return 0 end
    return stack.spoil_tick - started
end

local function set_count(cell, count, quality, spoils)
    if count == 0 then cell.inventory[TESTED].clear()
    else
        cell.inventory[TESTED].set_stack({name = PACK, count = count, quality = quality or cell.quality})
        if spoils then cell.inventory[TESTED].spoil_tick = started + spoils end
    end
end
local function count_of(cell)
    local stack = cell.inventory[TESTED]
    return stack.valid_for_read and stack.name == PACK and stack.count or 0
end
local function fill_chest(cell, count)
    local chest = cell.chest.get_inventory(defines.inventory.chest)
    chest.clear()
    if count > 0 then
        chest.insert({name = PACK, count = count, quality = cell.quality})
        if cell.spec.source_spoils then
            for index = 1, #chest do if chest[index].valid_for_read then chest[index].spoil_tick = started + cell.spec.source_spoils end end
        end
    end
end

local LEVEL, SIGNAL = {type = "virtual", name = "signal-L"}, {type = "virtual", name = "signal-A"}
local WIRE = defines.wire_connector_id

local function connect(from, output, to, input)
    assert(from.get_wire_connector(output, true).connect_to(to.get_wire_connector(input, true), false, defines.wire_origin.player), "no wire")
end

-- what the biolab reads goes to the combinator on red, the signal that sets the research comes back on green
-- the first combinator stands at (cx, cy) from the middle of the lab
local function wire_circuit(cell, circuit, ox, oy, cx, cy)
    local lab, force = cell.lab, cell.force
    local control = lab.get_or_create_control_behavior()
    local more = {force = force, direction = defines.direction.north}
    cx, cy = cx or -2, cy or -3.5
    if not circuit.wiring then
        local constant = place("constant-combinator", ox + cx - 1, oy + cy - 0.5, {force = force})
        constant.get_or_create_control_behavior().get_section(1).set_slot(1, {value = {type = "virtual", name = "signal-A", quality = "normal"}, min = 1})
        connect(constant, WIRE.circuit_red, lab, WIRE.circuit_red)
    else
        local first
        if circuit.wiring == "relay" then
            first = place("arithmetic-combinator", ox + cx, oy + cy, more)
            first.get_or_create_control_behavior().parameters = {first_signal = LEVEL, operation = "*", second_constant = 1, output_signal = SIGNAL}
        else
            first = place("decider-combinator", ox + cx, oy + cy, more)
            first.get_or_create_control_behavior().parameters = {conditions = {{first_signal = LEVEL, comparator = "=", constant = 0}},
                outputs = {{signal = SIGNAL, copy_count_from_input = false, constant = 1}}, else_outputs = {}}
        end
        connect(lab, WIRE.circuit_red, first, WIRE.combinator_input_red)
        local last = first
        if circuit.wiring == "loop2" then
            last = place("arithmetic-combinator", ox + cx + 1, oy + cy, more)
            last.get_or_create_control_behavior().parameters = {first_signal = SIGNAL, operation = "*", second_constant = 1, output_signal = SIGNAL}
            connect(first, WIRE.combinator_output_green, last, WIRE.combinator_input_green)
        end
        connect(last, WIRE.combinator_output_green, lab, WIRE.circuit_green)
        control.read_technology_level = true
        control.technology_level_signal = LEVEL
    end
    control.set_research = true
    control.research_conditions = {{condition = {first_signal = SIGNAL, comparator = ">", constant = 0},
        name = circuit.technology, count = circuit.level}}
    info.forces[cell.spec.force].circuit = {set_research = control.set_research, conditions = control.research_conditions, wiring = circuit.wiring}
    return lab
end

local function signal(letter) return {type = "virtual", name = "signal-" .. letter} end
local function constant_of(entity, letter, count)
    entity.get_or_create_control_behavior().get_section(1).set_slot(1, {value = {type = "virtual", name = "signal-" .. letter, quality = "normal"}, min = count})
end

-- T counts the ticks, X = T x q plus the phase, P = X % p is the position in the window cycle in parts of a tick, E = 1 while P is in the window
local function wire_clock(cell, ox, oy)
    local clock = options.clocks[cell.spec.clock.name]
    local p, q = clock.cycle[1], clock.cycle[2]
    local more = {force = cell.force, direction = defines.direction.north}
    local function arithmetic(dx, first, operation, second, output)
        local entity = place("arithmetic-combinator", ox + dx, oy + 3.5, more)
        entity.get_or_create_control_behavior().parameters = {first_signal = signal(first), operation = operation, second_constant = second, output_signal = signal(output)}
        return entity
    end
    local one = place("constant-combinator", ox - 4, oy + 3, {force = cell.force})
    local phase = place("constant-combinator", ox - 4, oy + 4, {force = cell.force})
    constant_of(one, "T", 1)
    constant_of(phase, "X", 0)
    local counter, times = arithmetic(-3, "T", "+", 0, "T"), arithmetic(-2, "T", "*", q, "X")
    local modulo = arithmetic(-1, "X", "%", p, "P")
    local decider = place("decider-combinator", ox, oy + 3.5, more)
    decider.get_or_create_control_behavior().parameters = {conditions = {{first_signal = signal("P"), comparator = "<", constant = clock.window * q}},
        outputs = {{signal = signal("E"), copy_count_from_input = false, constant = 1}}, else_outputs = {}}
    connect(one, WIRE.circuit_green, counter, WIRE.combinator_input_green)
    connect(counter, WIRE.combinator_output_red, counter, WIRE.combinator_input_red)
    connect(counter, WIRE.combinator_output_green, times, WIRE.combinator_input_green)
    connect(times, WIRE.combinator_output_red, modulo, WIRE.combinator_input_red)
    connect(phase, WIRE.circuit_green, modulo, WIRE.combinator_input_green)
    connect(modulo, WIRE.combinator_output_red, decider, WIRE.combinator_input_red)
    connect(decider, WIRE.combinator_output_red, cell.inserter, WIRE.circuit_red)
    local control = cell.inserter.get_or_create_control_behavior()
    control.circuit_enable_disable = true
    control.circuit_condition = {first_signal = signal("E"), comparator = ">", constant = 0}
    cell.clock = {p = p, q = q, window = clock.window * q, phase = phase, decider = decider, control = control}
end

-- sixteen beacons fill the ring two tiles away from the biolab, twelve the one around a lab; the last two are left out for fourteen
local function ring_of(half)
    local ring, side = {}, half + 3.5
    for step = 0, half < 2 and 2 or 3 do
        ring[#ring + 1] = {-side + 3 * step, -side}
        ring[#ring + 1] = {side, -side + 3 * step}
        ring[#ring + 1] = {side - 3 * step, side}
        ring[#ring + 1] = {-side, side - 3 * step}
    end
    return ring
end

local function build(spec, index)
    local ox = base.x + ((index - 1) % COLUMNS) * PITCH_X + 0.5
    local oy = base.y + math.floor((index - 1) / COLUMNS) * PITCH_Y + 0.5
    local force = forces[spec.force].force
    local cell = {spec = spec, force = force, quality = spec.quality or "normal"}
    local plain = spec.lab == "lab"
    -- the middle of the lab to its side; what stands around a biolab stands one tile nearer at a lab
    local half = plain and 1.5 or 2.5
    assert(not plain or (spec.source == "chest" and not spec.clock and not spec.out), "only a chest at a lab")
    cell.lab = place(spec.lab or "biolab", ox, oy, {force = force, quality = plain and "normal" or LEGENDARY})
    if spec.modules then cell.lab.get_module_inventory().insert({name = spec.modules.name, count = spec.modules.count, quality = LEGENDARY}) end
    local ring = ring_of(half)
    for beacon = 1, spec.beacons do
        local entity = place("beacon", ox + ring[beacon][1], oy + ring[beacon][2], {force = force, quality = LEGENDARY})
        entity.get_module_inventory().insert({name = "speed-module-3", count = 2, quality = LEGENDARY})
    end
    local power = place("electric-energy-interface", ox + half + 1, oy + half + 1, {force = force})
    power.electric_buffer_size = 1e10
    power.power_production = 1e8
    power.energy = 1e10
    place("substation", ox + half + 1, oy - half - 1, {force = force, quality = LEGENDARY})

    if spec.source == "chest" then
        cell.chest = place("steel-chest", ox - half - 1.5, oy, {force = force})
    elseif spec.source == "belt" then
        for y = 2, spec.supply and 0 or -2, -1 do
            local belt = place("turbo-transport-belt", ox - 4, oy + y, {force = force, direction = defines.direction.north})
            if y == 2 then cell.feed = belt end
            if y == 0 then cell.belt = belt end
        end
    elseif spec.source == "moving" then
        local north = defines.direction.north
        cell.feed = place("turbo-transport-belt", ox - 4, oy + 9, {force = force, direction = north})
        place("turbo-underground-belt", ox - 4, oy + 8, {force = force, direction = north, type = "input"})
        place("turbo-underground-belt", ox - 4, oy + 4, {force = force, direction = north, type = "output"})
        for y = 3, -3, -1 do
            local belt = place("turbo-transport-belt", ox - 4, oy + y, {force = force, direction = north})
            if y == 0 then cell.belt = belt end
        end
        place("turbo-underground-belt", ox - 4, oy - 4, {force = force, direction = north, type = "input"})
        place("turbo-underground-belt", ox - 4, oy - 8, {force = force, direction = north, type = "output"})
        cell.drain = place("turbo-transport-belt", ox - 4, oy - 9, {force = force, direction = north})
    end
    if spec.source ~= "none" then
        cell.inserter = place("stack-inserter", ox - half - 0.5, oy, {force = force, quality = LEGENDARY, direction = defines.direction.west})
        cell.inserter.inserter_stack_size_override = spec.hand
    end

    if spec.clock then wire_clock(cell, ox, oy) end
    if spec.out then cell.out_chest = place("steel-chest", ox + 4, oy, {force = force}) end

    cell.inventory = cell.lab.get_inventory(defines.inventory.lab_input)
    local circuit = forces[spec.force].spec.circuit
    if circuit and not forces[spec.force].wired then
        forces[spec.force].wired = wire_circuit(cell, circuit, ox, oy)
    end
    if spec.others and not spec.others_from then
        for slot, name in ipairs(info.packs) do
            if spec.second and name == spec.second.name then
                cell.inventory[slot].set_stack({name = name, count = spec.second.count, quality = cell.quality})
                cell.second = cell.inventory[slot]
            elseif slot ~= TESTED then
                local quality = SPOILING and name == SPOILING.control and "normal" or LEGENDARY
                assert(cell.inventory[slot].set_stack({name = name, count = spec.others, quality = quality}), "no place for " .. name)
            end
        end
    end
    if spec.count then set_count(cell, spec.count, nil, spec.spoils) end
    if spec.bar then cell.lab.set_stored_durability(PACK, {quality = cell.quality, durability = spec.bar}) end
    if cell.chest then fill_chest(cell, 4000) end

    local names = {"t", "status", "count", "bar", "bar_quality"}
    if cell.inserter then for _, name in ipairs({"inserter_status", "hand", "held", "hand_x", "hand_y"}) do names[#names + 1] = name end end
    if cell.chest then names[#names + 1] = "source" end
    if cell.belt then names[#names + 1] = "source_left"; names[#names + 1] = "source_right" end
    if spec.mode ~= "run" then names[#names + 1] = "trial" end
    if spec.clock then for _, name in ipairs({"clock", "signal", "disabled"}) do names[#names + 1] = name end end
    if cell.second then names[#names + 1] = "second"; names[#names + 1] = "second_bar" end
    if SPOILING then
        cell.trash = cell.lab.get_inventory(defines.inventory.lab_trash)
        cell.control = cell.inventory[slot_of(SPOILING.control)]
        for _, name in ipairs({"spoils", "slot", "trash", "control", "control_bar"}) do names[#names + 1] = name end
        if cell.out_chest then for _, name in ipairs({"out_status", "out_held", "out_chest"}) do names[#names + 1] = name end end
        if cell.inserter then names[#names + 1] = "hand_spoils" end
        if cell.chest then names[#names + 1] = "source_spoils" end
        if cell.belt then names[#names + 1] = "source_first"; names[#names + 1] = "source_last" end
    end
    if options.brief or SPOILING then names[#names + 1] = "others"
    elseif spec.others then
        for slot, name in ipairs(info.packs) do
            if slot ~= TESTED then names[#names + 1] = "count:" .. name; names[#names + 1] = "bar:" .. name end
        end
    end
    cell.log = new_log(names)
    cell.trials = {}
    cell.x, cell.y = ox, oy
    info.cells[spec.name] = {force = spec.force, x = ox, y = oy, applied = {}}
    return cell
end

if SPOILING then
    local item = prototypes.item[PACK]
    info.spoiling = {spoil_ticks = SPOIL_TICKS, result = item.spoil_result and item.spoil_result.name, lab_ignores = item.lab_ignores_spoil_percent,
        durability = item.get_durability(), time_modifier = game.difficulty_settings.spoil_time_modifier, control = SPOILING.control}
end

local cells = {}
for index, spec in ipairs(options.cells) do cells[index] = build(spec, index) end

if options.price then
    for index, name in ipairs(prototypes.entity.lab.lab_inputs) do assert(info.packs[index] == name, "a lab has other slots than a biolab") end
    for _, spec in ipairs(options.forces) do
        local research = forces[spec.name].force.current_research
        assert((research and research.name) == (spec.research and spec.research[1]), spec.name .. " researches " .. (research and research.name or "nothing"))
        assert(not research or research.research_unit_count >= options.units, spec.name .. ": the level is too short")
    end
end

---------------------------------------------------------------- what the game says happened to a research
local happened = {}
for _, name in ipairs({"on_research_started", "on_research_finished", "on_research_cancelled", "on_research_queued", "on_research_moved", "on_research_reversed"}) do
    script.on_event(defines.events[name], function(event)
        local research = event.research
        local force = event.force or (type(research) == "userdata" and research.force)
        happened[#happened + 1] = {t = event.tick - started, event = name, force = force and force.name or "?",
            research = type(research) == "userdata" and research.name or "?",
            level = type(research) == "userdata" and research.level or 0, by_script = event.by_script or false}
    end)
end

---------------------------------------------------------------- a tick
local function items_on(line)
    local count = 0
    for _, stack in pairs(line.get_contents()) do count = count + stack.count end
    return count
end

local function position_of(clock) return clock.decider.get_signal(signal("P"), WIRE.combinator_input_red) end

-- once the lab has no whole pack left, the rest of the started one says when it stops
local function bar_text(count, durability) return options.brief and count > 0 and "-" or number(durability) end

local function contents_of(inventory)
    if not inventory then return "none" end
    local names = {}
    for _, item in pairs(inventory.get_contents()) do names[#names + 1] = item.name .. ":" .. item.count end
    return #names > 0 and table.concat(names, "+") or "-"
end

---------------------------------------------------------------- the rows of labs
local rows = {}
local ROW_HEIGHT, SHELF = 13, 300

-- how far the first and the last lab stand from the sides of the ground a row takes
local ROW_SIDE = 9
local function row_width(spec)
    local size = spec.lab == "biolab" and 5 or 3
    return (spec.labs - 1) * (size + 1) + 2 * ROW_SIDE
end

local function build_arm(row, name, x, y, direction, from)
    local arm = place("stack-inserter", x, y, {force = row.force, quality = LEGENDARY, direction = direction})
    arm.inserter_stack_size_override = row.spec.hand
    row.arms[#row.arms + 1] = {name = name, entity = arm, from = from}
end

local function build_row(spec, left, oy)
    local force = forces[spec.force].force
    local size = spec.lab == "biolab" and 5 or 3
    local half, pitch, x1 = (size - 1) / 2, size + 1, left + ROW_SIDE
    local row = {spec = spec, force = force, labs = {}, arms = {}, feeds = {}}
    local slots = {}
    for index, name in ipairs(prototypes.entity[spec.lab].lab_inputs) do slots[name] = index end
    for n = 1, spec.labs do
        local x = x1 + (n - 1) * pitch
        local lab = place(spec.lab, x, oy, {force = force, quality = spec.quality or "normal"})
        if spec.modules then lab.get_module_inventory().insert({name = spec.modules.name, count = spec.modules.count, quality = LEGENDARY}) end
        local inventory = lab.get_inventory(defines.inventory.lab_input)
        local tested, others = {}, {}
        for _, name in ipairs(spec.kinds) do tested[name] = inventory[slots[name]] end
        for name, slot in pairs(slots) do
            if not tested[name] and spec.others then
                assert(inventory[slot].set_stack({name = name, count = spec.others, quality = LEGENDARY}), "no place for " .. name)
                others[#others + 1] = inventory[slot]
            end
        end
        for _, name in ipairs(spec.kinds) do
            local count = spec.fills and (spec.fills[n][name] or 0) or spec.fill or 0
            if count > 0 then
                assert(tested[name].set_stack({name = name, count = count}), "no place for " .. name)
                lab.set_stored_durability(name, {quality = "normal", durability = spec.bar or 1})
            end
        end
        row.labs[n] = {entity = lab, tested = tested, others = others}
    end
    local last = x1 + (spec.labs - 1) * pitch
    if spec.beacons then
        local step, far = spec.lab == "biolab" and 3 or 4, spec.lab == "biolab" and 6 or 4
        for x = x1 - far, last + far, step do
            for side = -1, 1, 2 do
                local beacon = place("beacon", x, oy + side * (half + 2), {force = force, quality = LEGENDARY})
                beacon.get_module_inventory().insert({name = "speed-module-3", count = 2, quality = LEGENDARY})
            end
        end
    end
    -- the line of the substations lies below every row, away from the beacons
    for x = left, left + row_width(spec) - 5, 12 do
        place("substation", x + 0.5, oy + 6.5, {force = force, quality = LEGENDARY})
        local power = place("electric-energy-interface", x + 3.5, oy + 6.5, {force = force})
        power.electric_buffer_size = 1e10
        power.power_production = 1e8
        power.energy = 1e10
    end

    local north, west = defines.direction.north, defines.direction.west
    if spec.source == "belt" then
        for y = 1, -1, -1 do
            local belt = place("turbo-transport-belt", x1 - half - 2, oy + y, {force = force, direction = north})
            if y == 1 then row.feeds[1] = {belt = belt, spec.kinds[1], spec.kinds[2] or spec.kinds[1]} end
            if y == 0 then row.belt = belt end
        end
        build_arm(row, "1", x1 - half - 1, oy, west, "belt")
        if spec.kinds[3] then
            for x = 1, -1, -1 do
                local belt = place("turbo-transport-belt", x1 + x, oy - half - 2, {force = force, direction = west})
                if x == 1 then row.feeds[2] = {belt = belt, spec.kinds[3], spec.kinds[4] or spec.kinds[3]} end
                if x == 0 then row.belt_above = belt end
            end
            build_arm(row, "top", x1, oy - half - 1, north, "belt")
        end
    end
    for n = 2, spec.labs do build_arm(row, tostring(n), x1 + (n - 1) * pitch - half - 1, oy, west, n - 1) end
    if spec.sink then
        row.sink = place("steel-chest", last + half + 2, oy, {force = force})
        build_arm(row, "out", last + half + 1, oy, west, spec.labs)
    end

    local names = {"t"}
    for n in ipairs(row.labs) do
        names[#names + 1] = "s" .. n
        for _, name in ipairs(spec.kinds) do names[#names + 1] = "c" .. n .. ":" .. name end
        if spec.bars then for _, name in ipairs(spec.kinds) do names[#names + 1] = "b" .. n .. ":" .. name end end
    end
    for _, arm in ipairs(row.arms) do
        names[#names + 1] = "a" .. arm.name
        names[#names + 1] = "h" .. arm.name
        if #spec.kinds > 1 then names[#names + 1] = "k" .. arm.name end
    end
    if row.belt then names[#names + 1] = "source_left"; names[#names + 1] = "source_right" end
    if row.belt_above then names[#names + 1] = "above_left"; names[#names + 1] = "above_right" end
    if spec.others then names[#names + 1] = "others" end
    row.slots = slots
    row.log = new_log(names)
    info.rows[spec.name] = {force = spec.force, x = x1, y = oy, arms = {}, labs = {}}
    return row
end

if options.rows then
    info.rows = {}
    local top = base.y + ROWS * PITCH_Y
    local x, y, places, widest = 0, 0, {}, 0
    for index, spec in ipairs(options.rows) do
        if x > 0 and x + row_width(spec) > SHELF then x = 0; y = y + ROW_HEIGHT end
        places[index] = {x, y}
        x = x + row_width(spec) + 2
        widest = math.max(widest, x)
    end
    clear_area({{base.x - 4, top - 8}, {base.x + widest + 4, top + y + ROW_HEIGHT}})
    for index, spec in ipairs(options.rows) do rows[index] = build_row(spec, base.x + places[index][1] + 0.5, top + places[index][2] + 0.5) end
end

local function read_row(row, t)
    local spec, out = row.spec, {t}
    for _, lab in ipairs(row.labs) do
        out[#out + 1] = lab.entity.status or -1
        for _, name in ipairs(spec.kinds) do
            local stack = lab.tested[name]
            out[#out + 1] = stack.valid_for_read and stack.count or 0
        end
        if spec.bars then
            for _, name in ipairs(spec.kinds) do out[#out + 1] = t <= spec.bars and number(lab.entity.get_stored_durability(name).durability) or "-" end
        end
    end
    for _, arm in ipairs(row.arms) do
        local held = arm.entity.held_stack
        local holds = held.valid_for_read
        out[#out + 1] = arm.entity.status or -1
        out[#out + 1] = holds and held.count or 0
        if #spec.kinds > 1 then out[#out + 1] = holds and row.slots[held.name] or 0 end
    end
    for _, belt in ipairs({row.belt or false, row.belt_above or false}) do
        if belt then
            out[#out + 1] = items_on(belt.get_transport_line(1))
            out[#out + 1] = items_on(belt.get_transport_line(2))
        end
    end
    if spec.others then
        -- the lowest count of a kind that is not under test, read every 100 ticks
        if t % 100 == 0 then
            row.lowest = 1000
            for _, lab in ipairs(row.labs) do
                for _, stack in ipairs(lab.others) do row.lowest = math.min(row.lowest, stack.valid_for_read and stack.count or 0) end
            end
        end
        out[#out + 1] = row.lowest
    end
    add_row(row.log, out)
end

-- what each lab and each inserter is and has, and from which lab an inserter takes
local function describe_row(row, t)
    local facts = info.rows[row.spec.name]
    local function name_of(target)
        if not target then return "none" end
        for n, lab in ipairs(row.labs) do if lab.entity == target then return "lab " .. n end end
        return target.name
    end
    for n, lab in ipairs(row.labs) do
        local entity, effects = lab.entity, lab.entity.effects or {}
        facts.labs[t == 5 and n or n + #row.labs] = {t = t, speed = effects.speed, speed_bonus = entity.speed_bonus, beacons = entity.beacons_count,
            base_speed = entity.prototype.get_researching_speed(row.spec.quality or "normal"), drain = entity.prototype.science_pack_drain_rate_percent}
    end
    for index, arm in ipairs(row.arms) do
        facts.arms[index] = {name = arm.name, pickup = name_of(arm.entity.pickup_target), drop = name_of(arm.entity.drop_target),
            hand = arm.entity.inserter_target_pickup_count}
    end
    if row.sink then facts.sink = contents_of(row.sink.get_inventory(defines.inventory.chest)) end
end

local function feed_row(row)
    for _, feed in ipairs(row.feeds) do
        for line = 1, 2 do feed.belt.get_transport_line(line).insert_at_back({name = feed[line], count = 4}, 4) end
    end
end

---------------------------------------------------------------- the labs that get all 12 kinds
local labs = {}
local FULL_ACROSS = 6
local EACH, RED_ONLY, GREEN_ONLY = signal("each"), {red = true, green = false}, {red = false, green = true}
local LAST_PACK = "promethium-science-pack"

-- a wire a player can pull; one that is too long is pulled as well, and counted in the log
local function pull(facts, from, output, to, input)
    local a, b = from.get_wire_connector(output, true), to.get_wire_connector(input, true)
    if not a.connect_to(b, true, defines.wire_origin.player) then
        facts.too_long = facts.too_long + 1
        assert(a.connect_to(b, false, defines.wire_origin.player), "no wire")
    end
end

-- The clock, five combinators and one constant combinator:
--   steps     constant: the step of each kind in a tick at 120 seconds
--   always    decider: each kind of the lab's signal passes its step on
--   again     decider: the same once more while the signal has no promethium, so at 60 seconds
--   position  arithmetic: (its own output + the steps) % cycle, for each kind; without a step it stands still
--   depth     arithmetic: each step x -window
--   gate      decider: 1 for each kind whose position + depth is below 0. A kind without a step has no depth, so it never gets a signal
-- With one position for all kinds the steps are one signal, X, and both deciders ask for anything instead of each kind
local function wire_positions(lab, ox, oy)
    local P, facts, shared = options.positions, lab.facts, lab.spec.clock == "shared"
    local more = {force = lab.force, direction = defines.direction.north}
    facts.too_long = 0
    local clock = {}
    clock.steps = place("constant-combinator", ox - 3, oy + 8, {force = lab.force})
    local section = clock.steps.get_or_create_control_behavior().get_section(1)
    if shared then section.set_slot(1, {value = {type = "virtual", name = "signal-X", quality = "normal"}, min = P.steps.shared})
    else for slot, name in ipairs(info.packs) do section.set_slot(slot, {value = {type = "item", name = name, quality = "normal"}, min = P.steps[name]}) end end
    local asked, passed = shared and signal("anything") or EACH, shared and signal("X") or EACH
    local function step(dx, only_without)
        local entity = place("decider-combinator", ox + dx, oy + 8.5, more)
        local conditions = {{first_signal = asked, first_signal_networks = RED_ONLY, comparator = ">", constant = 0}}
        if only_without then
            conditions[2] = {first_signal = {type = "item", name = LAST_PACK}, first_signal_networks = RED_ONLY, comparator = "=", constant = 0, compare_type = "and"}
        end
        entity.get_or_create_control_behavior().parameters = {conditions = conditions,
            outputs = {{signal = passed, copy_count_from_input = true, networks = GREEN_ONLY}}, else_outputs = {}}
        return entity
    end
    clock.always, clock.again = step(-2, false), step(-1, true)
    local function each(dx, operation, second)
        local entity = place("arithmetic-combinator", ox + dx, oy + 8.5, more)
        entity.get_or_create_control_behavior().parameters = {first_signal = EACH, operation = operation, second_constant = second, output_signal = EACH}
        return entity
    end
    clock.position, clock.depth = each(0, "%", P.cycle), each(1, "*", -P.window)
    clock.gate = place("decider-combinator", ox + 2, oy + 8.5, more)
    clock.gate.get_or_create_control_behavior().parameters = {conditions = {{first_signal = EACH, comparator = "<", constant = 0}},
        outputs = {{signal = EACH, copy_count_from_input = false, constant = 1}}, else_outputs = {}}

    local control = lab.entity.get_or_create_control_behavior()
    control.read_contents = false
    control.read_research_cost = true
    facts.reads = {cost = control.read_research_cost, contents = control.read_contents, level = control.read_technology_level}
    pull(facts, lab.entity, WIRE.circuit_red, clock.always, WIRE.combinator_input_red)
    pull(facts, clock.always, WIRE.combinator_input_red, clock.again, WIRE.combinator_input_red)
    pull(facts, clock.steps, WIRE.circuit_green, clock.always, WIRE.combinator_input_green)
    pull(facts, clock.always, WIRE.combinator_input_green, clock.again, WIRE.combinator_input_green)
    pull(facts, clock.always, WIRE.combinator_output_green, clock.again, WIRE.combinator_output_green)
    pull(facts, clock.again, WIRE.combinator_output_green, clock.position, WIRE.combinator_input_green)
    pull(facts, clock.position, WIRE.combinator_input_green, clock.depth, WIRE.combinator_input_green)
    pull(facts, clock.position, WIRE.combinator_output_red, clock.position, WIRE.combinator_input_red)
    pull(facts, clock.position, WIRE.combinator_output_red, clock.gate, WIRE.combinator_input_red)
    pull(facts, clock.depth, WIRE.combinator_output_green, clock.gate, WIRE.combinator_input_green)
    -- from the gate to the nearest inserter and around the lab
    local from, output = clock.gate, WIRE.combinator_output_red
    for _, arm in ipairs(lab.around) do
        pull(facts, from, output, arm.entity, WIRE.circuit_red)
        from, output = arm.entity, WIRE.circuit_red
        arm.control = arm.entity.get_or_create_control_behavior()
        arm.control.circuit_enable_disable = true
        arm.signal = shared and signal("X") or {type = "item", name = arm.name}
        arm.control.circuit_condition = {first_signal = arm.signal, comparator = ">", constant = 0}
    end
    facts.parameters = {always = clock.always.get_control_behavior().parameters, again = clock.again.get_control_behavior().parameters,
        position = clock.position.get_control_behavior().parameters, depth = clock.depth.get_control_behavior().parameters,
        gate = clock.gate.get_control_behavior().parameters}
    clock.watched = shared and {{key = "shared", signal = signal("X")}} or {}
    if not shared then for _, name in ipairs(info.packs) do clock.watched[#clock.watched + 1] = {key = name, signal = {type = "item", name = name}} end end
    facts.positions, facts.wrong, facts.largest = {}, {}, 0
    lab.clock = clock
end

-- three inserters on each side, two tiles apart, from the south side round to the west: {dx, dy, direction, along}
local SIDES = {{0, 1, "south", "west"}, {1, 0, "east", "south"}, {0, -1, "north", "east"}, {-1, 0, "west", "north"}}
local function build_full(spec, index)
    local ox = base.x + ((index - 1) % FULL_ACROSS) * 18 + 0.5
    local oy = base.y + math.floor((index - 1) / FULL_ACROSS) * 22 + 0.5
    local force = forces[spec.force].force
    local facts = {force = spec.force, x = ox, y = oy, hands = {}}
    info.full[spec.name] = facts
    local lab = {spec = spec, force = force, facts = facts, arms = {}, around = {}}
    lab.entity = place("biolab", ox, oy, {force = force, quality = LEGENDARY})
    lab.entity.get_module_inventory().insert({name = "productivity-module-3", count = 4, quality = LEGENDARY})
    for _, at in ipairs(ring_of(2.5)) do
        local beacon = place("beacon", ox + at[1], oy + at[2], {force = force, quality = LEGENDARY})
        beacon.get_module_inventory().insert({name = "speed-module-3", count = 2, quality = LEGENDARY})
    end
    local power = place("electric-energy-interface", ox + 3.5, oy + 3.5, {force = force})
    power.electric_buffer_size = 1e10
    power.power_production = 1e8
    power.energy = 1e10
    place("substation", ox + 3.5, oy - 3.5, {force = force, quality = LEGENDARY})
    lab.inventory = lab.entity.get_inventory(defines.inventory.lab_input)
    for slot, name in ipairs(info.packs) do
        local side, along = SIDES[math.floor((slot - 1) / 3) + 1], ((slot - 1) % 3 - 1) * 2
        local dx, dy = side[1], side[2]
        local belt = place("turbo-transport-belt", ox + 4 * dx + along * dy, oy + 4 * dy + along * dx, {force = force, direction = defines.direction[side[4]]})
        local entity = place("stack-inserter", ox + 3 * dx + along * dy, oy + 3 * dy + along * dx, {force = force, quality = LEGENDARY, direction = defines.direction[side[3]]})
        entity.inserter_stack_size_override = 16
        lab.arms[slot] = {name = name, entity = entity, belt = belt, slot = lab.inventory[slot]}
        facts.hands[name] = {}
        if spec.count then assert(lab.inventory[slot].set_stack({name = name, count = spec.count[name]}), "no place for " .. name) end
    end
    for _, slot in ipairs({2, 1, 3, 6, 5, 4, 7, 8, 9, 12, 11, 10}) do lab.around[#lab.around + 1] = lab.arms[slot] end
    if spec.clock then wire_positions(lab, ox, oy) end
    local circuit = forces[spec.force].spec.circuit
    if circuit and not forces[spec.force].wired then forces[spec.force].wired = wire_circuit({lab = lab.entity, force = force, spec = spec}, circuit, ox, oy, 3, 8.5) end

    local names = {"t", "status"}
    for _, name in ipairs(info.packs) do names[#names + 1] = "count:" .. name; names[#names + 1] = "hand:" .. name end
    if spec.clock then
        names[#names + 1] = "sensor"
        for _, watched in ipairs(lab.clock.watched) do names[#names + 1] = "signal:" .. watched.key end
        for _, name in ipairs(info.packs) do names[#names + 1] = "disabled:" .. name end
    end
    lab.log = new_log(names)
    return lab
end

-- every signal on a wire of the lab, as type/name/quality:count
local function sensed(entity)
    local names = {}
    for _, read in pairs(entity.get_signals(WIRE.circuit_red) or {}) do
        local id, quality = read.signal, read.signal.quality
        if type(quality) == "userdata" then quality = quality.name end
        names[#names + 1] = (id.type or "item") .. "/" .. id.name .. "/" .. (quality or "normal") .. ":" .. read.count
    end
    table.sort(names)
    return #names > 0 and table.concat(names, "+") or "-"
end

-- each position must be that of the tick before plus the step the combinator read then, in its cycle
local function check_positions(lab, t)
    local clock, facts, cycle = lab.clock, lab.facts, options.positions.cycle
    local sample = t % 500 == 0 and {t = t} or nil
    for _, watched in ipairs(clock.watched) do
        local position = clock.gate.get_signal(watched.signal, WIRE.combinator_input_red)
        local step = clock.position.get_signal(watched.signal, WIRE.combinator_input_green)
        local depth = clock.gate.get_signal(watched.signal, WIRE.combinator_input_green)
        if watched.position and (watched.position + watched.step) % cycle ~= position and #facts.wrong < 20 then
            facts.wrong[#facts.wrong + 1] = {t = t, key = watched.key, was = watched.position, step = watched.step, is = position}
        end
        facts.largest = math.max(facts.largest, math.abs(position), math.abs(position + step), math.abs(depth), math.abs(position + depth))
        watched.position, watched.step = position, step
        if sample then sample[watched.key] = position end
    end
    if sample then facts.positions[#facts.positions + 1] = sample end
end

local function read_full(lab, t)
    local entity = lab.entity
    local row = {t, entity.status or -1}
    for _, arm in ipairs(lab.arms) do
        local held = arm.entity.held_stack
        local count, hand = arm.slot.valid_for_read and arm.slot.count or 0, held.valid_for_read and held.count or 0
        -- what the lab had left, the started pack included, in the row before a hand went in
        if hand == 0 and (arm.hand or 0) > 0 then
            local hands = lab.facts.hands[arm.name]
            hands[#hands + 1] = {t = t, size = arm.hand, left = arm.left}
        end
        arm.hand = hand
        if hand > 0 then arm.left = string.format("%.3f", count + entity.get_stored_durability(arm.name).durability) end
        row[#row + 1] = count
        row[#row + 1] = hand
    end
    if lab.clock then
        row[#row + 1] = sensed(entity)
        for _, watched in ipairs(lab.clock.watched) do row[#row + 1] = lab.around[1].entity.get_signal(watched.signal, WIRE.circuit_red) end
        for _, arm in ipairs(lab.arms) do row[#row + 1] = arm.control.disabled and 1 or 0 end
        check_positions(lab, t)
    end
    add_row(lab.log, row)
end

local function describe_full(lab, t)
    local entity = lab.entity
    local arms = {}
    for index, arm in ipairs(lab.arms) do
        arms[index] = {name = arm.name, hand = arm.entity.inserter_target_pickup_count, pickup = arm.entity.pickup_target and arm.entity.pickup_target.name or "none",
            drop = arm.entity.drop_target == entity, fed = arm.entity.pickup_target == arm.belt}
    end
    lab.facts[t == 5 and "at_start" or "at_end"] = {t = t, speed_bonus = entity.speed_bonus, productivity_bonus = entity.productivity_bonus, beacons = entity.beacons_count,
        base_speed = entity.prototype.get_researching_speed(LEGENDARY), drain = entity.prototype.science_pack_drain_rate_percent,
        force_productivity = lab.force.laboratory_productivity_bonus, arms = arms}
end

local function feed_full(lab)
    for _, arm in ipairs(lab.arms) do
        for line = 1, 2 do arm.belt.get_transport_line(line).insert_at_back({name = arm.name, count = 4}, 4) end
    end
end

local full_problem
if options.full then
    info.full = {}
    clear_area({{base.x - 12, base.y - 12}, {base.x + FULL_ACROSS * 18, base.y + math.ceil(#options.full / FULL_ACROSS) * 22}})
    -- an error while building keeps what is known up to then
    local fine, problem = pcall(function() for index, spec in ipairs(options.full) do labs[index] = build_full(spec, index) end end)
    if not fine then full_problem = tostring(problem) end
end

---------------------------------------------------------------- reading a cell
local function read_cell(cell, t)
    local lab, inserter, spec = cell.lab, cell.inserter, cell.spec
    local stored = lab.get_stored_durability(PACK)
    local quality = stored.quality
    if type(quality) == "userdata" then quality = quality.name end
    local row = {t, lab.status or -1, count_of(cell), spec.bars and t <= spec.bars and number(stored.durability) or bar_text(count_of(cell), stored.durability), quality or "none"}
    if inserter then
        local held, at = inserter.held_stack, inserter.held_stack_position
        row[#row + 1] = inserter.status or -1
        row[#row + 1] = held.valid_for_read and held.count or 0
        row[#row + 1] = held.valid_for_read and (held.name .. ":" .. held.quality.name) or "none"
        row[#row + 1] = string.format("%.5f", at.x - cell.x)
        row[#row + 1] = string.format("%.5f", at.y - cell.y)
    end
    if cell.chest then
        row[#row + 1] = cell.chest.get_inventory(defines.inventory.chest).get_item_count({name = PACK, quality = cell.quality})
    end
    if cell.belt then
        row[#row + 1] = items_on(cell.belt.get_transport_line(1))
        row[#row + 1] = items_on(cell.belt.get_transport_line(2))
    end
    if spec.mode ~= "run" then row[#row + 1] = cell.phase == "observe" and cell.trial or 0 end
    if cell.clock then
        row[#row + 1] = position_of(cell.clock) < cell.clock.window and 1 or 0
        row[#row + 1] = inserter.get_signal(signal("E"), WIRE.circuit_red)
        row[#row + 1] = cell.clock.control.disabled and 1 or 0
    end
    if cell.second then
        local count = cell.second.valid_for_read and cell.second.count or 0
        row[#row + 1] = count
        row[#row + 1] = bar_text(count, lab.get_stored_durability(spec.second.name).durability)
    end
    if SPOILING then
        local stack = cell.inventory[TESTED]
        row[#row + 1] = count_of(cell) > 0 and spoils_of(stack) or 0
        row[#row + 1] = stack.valid_for_read and stack.name ~= PACK and stack.name .. ":" .. stack.count or "-"
        row[#row + 1] = contents_of(cell.trash)
        row[#row + 1] = cell.control.valid_for_read and cell.control.count or 0
        row[#row + 1] = number(lab.get_stored_durability(SPOILING.control).durability)
        if cell.out_chest then
            local held = cell.out and cell.out.held_stack
            row[#row + 1] = cell.out and cell.out.status or -1
            row[#row + 1] = held and held.valid_for_read and held.name .. ":" .. held.count or "-"
            row[#row + 1] = contents_of(cell.out_chest.get_inventory(defines.inventory.chest))
        end
        if inserter then row[#row + 1] = spoils_of(inserter.held_stack) end
        if cell.chest then
            local first = cell.chest.get_inventory(defines.inventory.chest)[1]
            row[#row + 1] = spoils_of(first)
        end
        if cell.belt then
            local first, last = nil, 0
            for line = 1, 2 do
                for _, item in pairs(cell.belt.get_transport_line(line).get_detailed_contents()) do
                    local spoils = spoils_of(item.stack)
                    first = math.min(first or spoils, spoils)
                    last = math.max(last, spoils)
                end
            end
            row[#row + 1] = first or 0
            row[#row + 1] = last
        end
    end
    if options.brief or SPOILING then
        local lowest = 1000
        for slot, name in ipairs(info.packs) do
            if slot ~= TESTED and not (SPOILING and name == SPOILING.control) and not (spec.second and name == spec.second.name) then
                local stack = cell.inventory[slot]
                lowest = math.min(lowest, stack.valid_for_read and stack.count or 0)
            end
        end
        row[#row + 1] = lowest
    elseif spec.others then
        for slot, name in ipairs(info.packs) do
            if slot ~= TESTED then
                local stack = cell.inventory[slot]
                row[#row + 1] = stack.valid_for_read and stack.count or 0
                row[#row + 1] = number(lab.get_stored_durability(name).durability)
            end
        end
    end
    add_row(cell.log, row)
end

local function feed(cell, t)
    local supply = cell.spec.supply
    if cell.feed and supply and t < supply.again then
        for line = 1, 2 do
            local left = supply.count / 2 - (cell.supplied and cell.supplied[line] or 0)
            cell.supplied = cell.supplied or {0, 0}
            if left > 0 and cell.feed.get_transport_line(line).insert_at_back({name = PACK, count = 4, quality = cell.quality,
                spoil_percent = spoil_percent(supply.spoils)}, 4) then cell.supplied[line] = cell.supplied[line] + 4 end
        end
    elseif cell.feed then
        for line = 1, 2 do cell.feed.get_transport_line(line).insert_at_back({name = line == 2 and cell.spec.second and cell.spec.second.name or PACK, count = 4, quality = cell.quality,
            spoil_percent = spoil_percent(cell.spec.source_spoils)}, 4) end
    end
    if cell.drain then for line = 1, 2 do cell.drain.get_transport_line(line).clear() end end
end

local function run_trials(cell, t)
    local spec = cell.spec
    if spec.mode == "run" or t < spec.trials_from or cell.trials_done then return end
    local inserter = cell.inserter
    local held = inserter.held_stack
    local hand, count = held.valid_for_read and held.count or 0, count_of(cell)
    local at = inserter.held_stack_position
    local still = cell.at ~= nil and cell.at.x == at.x and cell.at.y == at.y
    cell.at = at
    if cell.phase == nil then
        cell.phase = "hold"; cell.trial = 0; cell.since = t
        if spec.mode == "arm" then fill_chest(cell, 0) end
        set_count(cell, options.hold)
        return
    end
    if cell.phase == "observe" then
        if hand > 0 and not cell.took then cell.took = {t = t - cell.since, count = count, hand = hand} end
        if (cell.took and hand == 0) or t - cell.since >= options.trial_ticks then
            cell.trials[#cell.trials + 1] = {set = options.stocks[cell.trial], since = cell.since, took = cell.took, after = count, left = hand, ticks = t - cell.since}
            cell.phase = "hold"; cell.since = t
            if spec.mode == "arm" then fill_chest(cell, 0); held.clear() end
            set_count(cell, options.hold)
        end
    elseif t - cell.since >= options.rest_ticks and hand == 0 and still then
        if cell.trial == #options.stocks then cell.trials_done = true; return end
        cell.trial = cell.trial + 1
        cell.took = nil
        cell.phase = "observe"; cell.since = t
        set_count(cell, options.stocks[cell.trial])
        if spec.mode == "arm" then fill_chest(cell, spec.hand) end
    end
end

local function apply_force(run, event, t)
    local force, result = run.force, nil
    local research = force.current_research
    local before = {research = research and research.name or "none", level = research and research.level or 0, progress = number(force.research_progress)}
    if event.op == "queue" then force.research_queue = event.technologies
    elseif event.op == "add" then result = force.add_research(event.technology)
    elseif event.op == "cancel" then force.cancel_current_research()
    elseif event.op == "clear" then force.research_queue = {}
    elseif event.op == "progress" then
        -- the game refuses it without a research
        result = research ~= nil
        if result then force.research_progress = event.value end
    else error("unknown op " .. tostring(event.op)) end
    local applied = info.forces[run.spec.name].applied
    applied[#applied + 1] = {t = t, op = event.op, before = before, result = result, queue = queue_text(force)}
end

local function apply_cell(cell, event, t)
    if event.op == "insert" or event.op == "count" then set_count(cell, event.count, event.quality, event.spoils)
    elseif event.op == "spoil" then
        local stack = cell.inventory[TESTED]
        if stack.valid_for_read and stack.name == PACK then stack.spoil_tick = started + event.spoils end
    elseif event.op == "clear-trash" then cell.trash.clear()
    elseif event.op == "bar" then cell.lab.set_stored_durability(PACK, {quality = event.quality or cell.quality, durability = event.bar})
    elseif event.op == "others" then
        for slot, name in ipairs(info.packs) do
            if slot ~= TESTED and not (cell.spec.second and name == cell.spec.second.name) then
                cell.inventory[slot].set_stack({name = name, count = cell.spec.others, quality = SPOILING and name == SPOILING.control and "normal" or LEGENDARY})
            end
        end
    else error("unknown op " .. tostring(event.op)) end
    local applied = info.cells[cell.spec.name].applied
    applied[#applied + 1] = {t = t, op = event.op, count = event.count, bar = event.bar, spoils = event.spoils,
        set = SPOILING and event.op ~= "others" and {count = count_of(cell), spoils = spoils_of(cell.inventory[TESTED])} or nil}
end

local function spoil_hand(cell, t)
    local held = cell.inserter.held_stack
    if cell.hand_spoiled or t < cell.spec.spoil_hand or not held.valid_for_read or held.count < cell.spec.hand then return end
    if not cell.spec.spoil_early and cell.inserter.held_stack_position.x < cell.x - 3.5 then return end
    held.spoil_tick = game.tick + 1
    cell.hand_spoiled = true
    local applied = info.cells[cell.spec.name].applied
    applied[#applied + 1] = {t = t, op = "spoil-hand", count = held.count, spoils = t + 1, x = cell.inserter.held_stack_position.x - cell.x}
end

local function write_log(t, problem)
    script.on_nth_tick(1, nil)
    local out = {info = info, happened = happened, forces = {}, cells = {}, trials = {}, ticks = t, problem = problem}
    if options.rows then
        out.rows = {}
        for _, row in ipairs(rows) do out.rows[row.spec.name] = finish_log(row.log) end
    end
    if options.full then
        out.full = {}
        for _, lab in ipairs(labs) do out.full[lab.spec.name] = finish_log(lab.log) end
    end
    for name, run in pairs(forces) do out.forces[name] = finish_log(run.log) end
    for _, cell in ipairs(cells) do
        out.cells[cell.spec.name] = finish_log(cell.log)
        if cell.spec.mode ~= "run" then out.trials[cell.spec.name] = cell.trials; info.cells[cell.spec.name].trials_done = cell.trials_done or false end
    end
    helpers.write_file("labs-probe.json", helpers.table_to_json(out), false)
end

---------------------------------------------------------------- the ends of a level and the changes of the research
local LEAD, CLEAR, HOLD = options.lead or 10, 30, 60
local LAST_GAP = 10

local function note(name, kind, entry)
    local applied = info[kind][name].applied
    applied[#applied + 1] = entry
end

local function run_end(run, index, at, t)
    local spec, force = run.spec.ends, run.force
    if spec.count and index > spec.count or spec.every and (index - 1) % spec.every > 0 then return end
    local research = force.current_research
    if t == at - LEAD - 1 then run.progress_before = force.research_progress
        run.last = research and research.name or "none"
        if spec.next and not spec.gap then
            local name = research and research.name or "none"
            local other = name == spec.pair[1] and spec.pair[2] or spec.pair[1]
            local technology = spec.next == "same" and name or other
            local result = research ~= nil and force.add_research(technology)
            note(run.spec.name, "forces", {t = t, op = "add", technology = technology, result = result, queue = queue_text(force)})
        end
    elseif spec.kind == "level" and t == at - LEAD then
        -- progress is a sum of equal steps of all labs: the update of tick at takes it over 1
        local step = force.research_progress - run.progress_before
        local result = research ~= nil and step > 0
        if result then force.research_progress = 1 - (LEAD + 0.5) * step end
        note(run.spec.name, "forces", {t = t, op = "progress", result = result, step = number(step), research = research and research.name or "none",
            level = research and research.level or 0})
    elseif spec.gap and t == at + 1 + spec.gap then
        -- the updates of the ticks at + 1 to at + gap had no research, if the level ended in time
        local result = research == nil and run.last ~= "none"
        if result then
            force.research_queue = {spec.next ~= "other" and run.last or run.last == spec.pair[1] and spec.pair[2] or spec.pair[1]}
        end
        note(run.spec.name, "forces", {t = t, op = "start", from = research and research.name or "none", result = result, queue = queue_text(force)})
    elseif spec.kind == "change" and t == at + 1 then
        local name = research and research.name or "none"
        force.research_queue = {name == spec.pair[1] and spec.pair[2] or spec.pair[1]}
        note(run.spec.name, "forces", {t = t, op = "change", from = name, queue = queue_text(force)})
    end
end

local function run_test(cell, index, at, t)
    local test = cell.spec.tests[index]
    if not test then return end
    local held = cell.inserter.held_stack
    if t == at - HOLD then set_count(cell, options.hold)
    elseif t == at - CLEAR then
        if held.valid_for_read then
            note(cell.spec.name, "cells", {t = t, op = "clear", hand = held.count})
            held.clear()
        end
    elseif t == at - LEAD then
        local research = cell.force.current_research
        if research then
            -- the lab uses its speed times its drain over the time of a unit, a tick
            local use = options.speed * 0.5 / research.research_unit_energy
            local left = (LEAD + test.fall + 0.5) * use
            local whole = math.floor(left)
            set_count(cell, test.count + 1 + whole)
            cell.lab.set_stored_durability(PACK, {quality = cell.quality, durability = left - whole})
        end
        note(cell.spec.name, "cells", {t = t, op = "test", count = test.count, fall = test.fall, set = research ~= nil, hand = held.valid_for_read and held.count or 0})
    end
end

-- the position the decider reads in the row of tick opens - delay is 0
local function set_phase(cell, t)
    local clock, spec = cell.clock, cell.spec.clock
    local before = position_of(clock)
    local phase = ((t + options.clock_delay - spec.opens) * clock.q - before) % clock.p
    constant_of(clock.phase, "X", phase)
    info.cells[cell.spec.name].clock = {t = t, before = before, phase = phase}
end

local function build_out(cell)
    local out = place("bulk-inserter", cell.x + 3, cell.y, {force = cell.force, quality = LEGENDARY, direction = defines.direction.west})
    local filter = cell.spec.out.filter
    if filter then
        out.use_filters = true
        out.inserter_filter_mode = "whitelist"
        out.set_filter(1, filter)
    end
    cell.out = out
    info.cells[cell.spec.name].out = {hand = out.inserter_target_pickup_count, filtered = out.use_filters}
end

local function run_tick(t)
    -- 1: read everything
    for _, run in pairs(forces) do
        local force = run.force
        local research = force.current_research
        local row = {t, research and research.name or "none", research and research.level or 0,
            options.brief and string.format("%.3f", force.research_progress) or number(force.research_progress), queue_text(force)}
        if run.spec.circuit and run.spec.circuit.wiring then
            row[6] = run.wired.get_signal(LEVEL, WIRE.circuit_red)
            row[7] = run.wired.get_signal(SIGNAL, WIRE.circuit_green)
        end
        add_row(run.log, row)
    end
    for _, cell in ipairs(cells) do if not cell.spec["until"] or t <= cell.spec["until"] then read_cell(cell, t) end end
    for _, row in ipairs(rows) do if not row.spec["until"] or t <= row.spec["until"] then read_row(row, t) end end
    if full_problem then error(full_problem) end
    for _, lab in ipairs(labs) do if not lab.spec["until"] or t <= lab.spec["until"] then read_full(lab, t) end end
    if t == 5 or t == options.ticks then
        for _, row in ipairs(rows) do describe_row(row, t) end
        for _, lab in ipairs(labs) do describe_full(lab, t) end
        for _, cell in ipairs(cells) do
            local lab, facts = cell.lab, info.cells[cell.spec.name]
            local effects = lab.effects or {}
            facts[t == 5 and "effects" or "effects_at_end"] = {speed = effects.speed, productivity = effects.productivity, consumption = effects.consumption,
                speed_bonus = lab.speed_bonus, productivity_bonus = lab.productivity_bonus, beacons = lab.beacons_count,
                base_speed = lab.prototype.get_researching_speed(cell.spec.lab == "lab" and "normal" or LEGENDARY), drain = lab.prototype.science_pack_drain_rate_percent}
            if SPOILING then
                local stack = cell.inventory[TESTED]
                facts[t == 5 and "stack" or "stack_at_end"] = {trash_slots = cell.trash and #cell.trash or 0,
                    percent = stack.valid_for_read and number(stack.spoil_percent) or "none", spoils = spoils_of(stack)}
            end
            if cell.inserter then
                facts.pickup = cell.inserter.pickup_target and cell.inserter.pickup_target.name or "none"
                facts.drop = cell.inserter.drop_target and cell.inserter.drop_target.name or "none"
                facts.hand = cell.inserter.inserter_target_pickup_count
            end
        end
    end
    -- 2: change what this tick asks for
    for _, cell in ipairs(cells) do
        if cell.clock and t == 10 then set_phase(cell, t) end
        if cell.clock and (t == 20 or t == options.ticks) then info.cells[cell.spec.name].clock["at_" .. t] = position_of(cell.clock) end
    end
    for _, spec in ipairs(options.forces) do
        for _, event in ipairs(spec.events or {}) do if event.t == t then apply_force(forces[spec.name], event, t) end end
    end
    for index, at in ipairs(options.ends or {}) do
        if t >= at - HOLD and t <= at + 1 + LAST_GAP then
            for _, spec in ipairs(options.forces) do if spec.ends then run_end(forces[spec.name], index, at, t) end end
            for _, cell in ipairs(cells) do if cell.spec.tests then run_test(cell, index, at, t) end end
        end
    end
    for _, cell in ipairs(cells) do
        for _, event in ipairs(cell.spec.events or {}) do if event.t == t then apply_cell(cell, event, t) end end
        if cell.spec.others_from == t then apply_cell(cell, {op = "others"}, t) end
        if cell.spec.spoil_hand then spoil_hand(cell, t) end
        if cell.spec.out and cell.spec.out.from == t then build_out(cell) end
        feed(cell, t)
        run_trials(cell, t)
    end
    for _, row in ipairs(rows) do feed_row(row) end
    for _, lab in ipairs(labs) do feed_full(lab) end
    if t >= options.ticks then write_log(t) end
end

-- an error keeps the log up to its tick and does not end the game
script.on_nth_tick(1, function()
    local t = game.tick - started
    local fine, problem = pcall(run_tick, t)
    if not fine then write_log(t, tostring(problem)) end
end)
