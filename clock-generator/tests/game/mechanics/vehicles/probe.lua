-- Cars, tanks and standing cargo wagons beside inserters and loaders, and vehicles that ride on belts. options.cells lists small
-- builds, set up side by side beside the build (the idle assembler the recorder needs). Places in a cell are given and logged
-- from its own origin. A cell: {name, parts}; a part: {id, kind, ...}, with a name of the game's where the kind has several:
--   wagon     {x, y, open, filters, contents}: a cargo wagon without a locomotive on a short track; open: only so many slots before
--             the red bar; filters {slot, item}
--   vehicle   {name, x, y, orientation, contents, fuel, ammo, early}: a car or a tank; early: it holds its contents from the first row on
--   drill     {name, x, y, item, modules, productivity}: it mines its item from the first row on and drops to its east side; the productivity is
--             the whole force's
--   chest     {x, y, contents}: a steel chest; its contents are {item, count}, all others {slot, item, count}
--   inserter  {name, x, y, quality}: takes from its west side and drops to its east side
--   loader    {name, x, y, type}: "input" fills what lies east of it, "output" empties what lies west of it; both run east
--   belt      {name, tiles = {{x, y}, ...}, direction, feed, drain}: feed {item, stack}: the script keeps the back of the first
--             tile full on both lanes; drain: it takes away what reaches the last tile
-- Contents, fuel and ammunition are put in before the row of tick options.start is read, when the power has long been on, and
-- belts are fed from then on. Every tick of options.ticks gives each cell a row, read before the game updates the entities of
-- its tick; "ground" counts the items lying on the ground of the cell. A value is given in the ticks it changed, "=" in the others.
local entities, surface = ...
local base
for _, entity in pairs(entities) do if entity.valid then base = entity.position end end

local PITCH = 12
local force = game.forces["player"]
local info = {status = {}, version = script.active_mods["base"], prototypes = {}, cells = {},
    inserter_stack_size_bonus = force.inserter_stack_size_bonus, bulk_inserter_capacity_bonus = force.bulk_inserter_capacity_bonus,
    belt_stack_size_bonus = force.belt_stack_size_bonus}
for key, value in pairs(defines.entity_status) do info.status[tostring(value)] = key end

-- rails lie on odd coordinates
local function odd(value) return 2 * math.floor(value / 2) + 1 end
local left, top = odd(base.x + 20), odd(base.y) - 1

local REACH = 26
local area = {{left - 8, top - REACH}, {left + PITCH * #options.cells + 8, top + REACH}}
surface.request_to_generate_chunks({(area[1][1] + area[2][1]) / 2, (area[1][2] + area[2][2]) / 2},
    math.ceil(math.max(area[2][1] - area[1][1], area[2][2] - area[1][2]) / 64) + 1)
surface.force_generate_chunk_requests()
for _, other in pairs(surface.find_entities_filtered({area = area})) do
    if other.valid and other.type ~= "character" then other.destroy() end
end
local tiles = {}
for x = math.floor(area[1][1]), math.ceil(area[2][1]) do
    for y = math.floor(area[1][2]), math.ceil(area[2][2]) do table.insert(tiles, {name = "refined-concrete", position = {x, y}}) end
end
surface.set_tiles(tiles)
surface.create_global_electric_network()
local power = surface.create_entity({name = "electric-energy-interface", position = {base.x - 6, base.y}, force = "player"})
power.electric_buffer_size, power.power_production, power.energy = 1e10, 1e8, 1e10

local function round(value) return math.floor(value * 1e6 + 0.5) / 1e6 end

local function slots(inventory)
    local out = {}
    for slot = 1, #inventory do
        local stack = inventory[slot]
        out[slot] = stack.valid_for_read and (stack.name .. ":" .. stack.count) or ""
    end
    return (table.concat(out, "|"):gsub("|+$", ""))
end

local function set_slots(inventory, contents)
    for _, content in ipairs(contents or {}) do
        assert(inventory[content[1]].set_stack({name = content[2], count = content[3]}), "no " .. content[2] .. " in slot " .. content[1])
    end
end

-- a belt lane's stacks from its front, "item:count@position" in 1/256 tile
local function line_text(line)
    local out = {}
    for _, at in ipairs(line.get_detailed_contents()) do
        table.insert(out, at.stack.name .. ":" .. at.stack.count .. "@" .. math.floor(at.position * 256 + 0.5))
    end
    return table.concat(out, "|")
end

-- which of the run's items each slot of a car's own inventories takes, asked of the game
local ASKED = {"coal", "wood", "solid-fuel", "rocket-fuel", "nuclear-fuel", "uranium-fuel-cell", "iron-plate", "firearm-magazine",
    "piercing-rounds-magazine", "uranium-rounds-magazine", "cannon-shell", "explosive-cannon-shell", "flamethrower-ammo", "shotgun-shell", "rocket"}
local function accepted(inventory)
    local out = {}
    for slot = 1, #inventory do
        local names = {}
        for _, name in ipairs(ASKED) do if inventory[slot].can_set_stack({name = name, count = 1}) then table.insert(names, name) end end
        out[slot] = table.concat(names, ",")
    end
    return out
end

local MAKE = {}

function MAKE.wagon(part, build)
    for y = part.y - 9, part.y + 9, 2 do build("straight-rail", part.x, y - (part.y + 1) % 2 + 1, {direction = defines.direction.north}) end
    local entity = build("cargo-wagon", part.x, part.y, {direction = defines.direction.north})
    local inventory = entity.get_inventory(defines.inventory.cargo_wagon)
    info.prototypes["cargo-wagon"] = {slots = #inventory, supports_bar = inventory.supports_bar()}
    for _, filter in ipairs(part.filters or {}) do assert(inventory.set_filter(filter[1], filter[2])) end
    if part.open then inventory.set_bar(part.open + 1) end
    return {entity = entity, start = function() set_slots(inventory, part.contents) end,
        read = function(add) add("slots", slots(inventory)) end,
        about = function(place) return {x = entity.position.x - place.x, y = entity.position.y - place.y, bar = inventory.get_bar(), manual_mode = entity.train.manual_mode, state = entity.train.state} end}
end

function MAKE.vehicle(part, build)
    local entity = build(part.name, part.x, part.y, {direction = defines.direction.north})
    if part.orientation then entity.orientation = part.orientation end
    local trunk, fuel, ammo = entity.get_inventory(defines.inventory.car_trunk), entity.get_fuel_inventory(), entity.get_inventory(defines.inventory.car_ammo)
    if not info.prototypes[part.name] then
        info.prototypes[part.name] = {slots = #trunk, supports_bar = trunk.supports_bar(), fuel = accepted(fuel), ammo = accepted(ammo),
            box = entity.prototype.collision_box, burnt_result_slots = entity.burner.burnt_result_inventory and #entity.burner.burnt_result_inventory or 0}
    end
    local function put_in() set_slots(trunk, part.contents) set_slots(fuel, part.fuel) set_slots(ammo, part.ammo) end
    if part.early then put_in() end
    return {entity = entity, start = not part.early and put_in or nil,
        read = function(add, place)
            add("x", round(entity.position.x - place.x))
            add("y", round(entity.position.y - place.y))
            add("orientation", round(entity.orientation))
            add("trunk", slots(trunk))
            add("fuel", slots(fuel))
            add("ammo", slots(ammo))
            local burning = entity.burner.currently_burning
            add("burning", burning and burning.name.name or "")
        end}
end

function MAKE.chest(part, build)
    local entity = build("steel-chest", part.x, part.y)
    local inventory = entity.get_inventory(defines.inventory.chest)
    return {entity = entity,
        start = function()
            for _, content in ipairs(part.contents or {}) do assert(inventory.insert({name = content[1], count = content[2]}) == content[2], "the chest is too small") end
        end,
        read = function(add) add("slots", slots(inventory)) end}
end

local function target(cell, entity)
    if not entity then return "" end
    for _, part in ipairs(cell.parts) do
        for _, own in ipairs(part.entities or {part.entity}) do if own == entity then return part.id end end
    end
    return entity.name
end

function MAKE.inserter(part, build)
    local entity = build(part.name, part.x, part.y, {direction = defines.direction.west, quality = part.quality or "normal"})
    return {entity = entity, read = function(add, _, cell)
        local hand, at = entity.held_stack, entity.held_stack_position
        add("status", info.status[tostring(entity.status)] or tostring(entity.status))
        add("hand", hand.valid_for_read and (hand.name .. ":" .. hand.count) or "")
        add("hand_x", round(at.x - entity.position.x))
        add("hand_y", round(at.y - entity.position.y))
        add("pickup", target(cell, entity.pickup_target))
        add("drop", target(cell, entity.drop_target))
    end}
end

function MAKE.drill(part, build)
    force.mining_drill_productivity_bonus = part.productivity
    for x = part.x - 2, part.x + 2 do for y = part.y - 2, part.y + 2 do build(part.item, x, y, {amount = 1000000, force = "neutral"}) end end
    local entity = build(part.name, part.x, part.y, {direction = defines.direction.east})
    for _, module in ipairs(part.modules) do assert(entity.get_module_inventory().insert({name = module, count = 1}) == 1, "no room for a module") end
    return {entity = entity,
        read = function(add, _, cell)
            add("status", info.status[tostring(entity.status)] or tostring(entity.status))
            add("progress", round(entity.mining_progress))
            add("drop", target(cell, entity.drop_target))
        end,
        about = function(place) return {x = entity.position.x - place.x, y = entity.position.y - place.y, speed_bonus = entity.speed_bonus,
            productivity_bonus = entity.productivity_bonus, drop_x = entity.drop_position.x - place.x, drop_y = entity.drop_position.y - place.y} end}
end

function MAKE.loader(part, build)
    local entity = build(part.name, part.x, part.y, {direction = defines.direction.east, type = part.type})
    local prototype = entity.prototype
    info.prototypes[part.name] = {speed = prototype.belt_speed, max_belt_stack_size = prototype.loader_max_belt_stack_size,
        wait_for_full_stack = prototype.loader_wait_for_full_stack, lines = entity.get_max_transport_line_index()}
    return {entity = entity,
        read = function(add, _, cell)
            add("container", target(cell, entity.loader_container))
            for index = 1, entity.get_max_transport_line_index() do add("line" .. index, line_text(entity.get_transport_line(index))) end
        end,
        about = function(place) return {type = entity.loader_type, direction = entity.direction, x = entity.position.x - place.x, y = entity.position.y - place.y} end}
end

function MAKE.belt(part, build)
    local run, fed, drained = {}, 0, 0
    for index, tile in ipairs(part.tiles) do run[index] = build(part.name, tile[1], tile[2], {direction = defines.direction[part.direction]}) end
    return {entities = run,
        tick = function()
            if part.feed then
                for index = 1, 2 do
                    local line = run[1].get_transport_line(index)
                    if line.can_insert_at_back() and line.insert_at_back({name = part.feed.item, count = part.feed.stack}, part.feed.stack) then fed = fed + part.feed.stack end
                end
            end
            if part.drain then
                for index = 1, 2 do
                    local line = run[#run].get_transport_line(index)
                    drained = drained + line.get_item_count()
                    line.clear()
                end
            end
        end,
        read = function(add)
            local on_it = {}
            for _, belt in ipairs(run) do
                for index = 1, 2 do
                    for _, content in pairs(belt.get_transport_line(index).get_contents()) do on_it[content.name] = (on_it[content.name] or 0) + content.count end
                end
            end
            local names, out = {}, {}
            for name in pairs(on_it) do table.insert(names, name) end
            table.sort(names)
            for _, name in ipairs(names) do table.insert(out, name .. ":" .. on_it[name]) end
            add("items", table.concat(out, "|"))
            if part.feed then add("fed", fed) end
            if part.drain then add("drained", drained) end
        end}
end

local cells = {}
for index, spec in ipairs(options.cells) do
    local cell = {name = spec.name, place = {x = left + PITCH * (index - 1), y = top}, parts = {}, log = {}, last = {}}
    local function build(name, x, y, extra)
        local parameters = {name = name, position = {cell.place.x + x, cell.place.y + y}, force = "player"}
        for key, value in pairs(extra or {}) do parameters[key] = value end
        return assert(surface.create_entity(parameters), "could not build " .. name .. " of " .. spec.name)
    end
    for number, part in ipairs(spec.parts) do
        local made = MAKE[part.kind](part, build)
        made.id = part.id
        cell.parts[number] = made
    end
    cell.area = {{cell.place.x - PITCH / 2, top - REACH}, {cell.place.x + PITCH / 2, top + REACH}}
    info.cells[spec.name] = {}
    for _, part in ipairs(cell.parts) do if part.about then info.cells[spec.name][part.id] = part.about(cell.place) end end
    cells[index] = cell
end

local columns_of, started = {}, game.tick
script.on_nth_tick(1, function()
    local t = game.tick - started
    for _, cell in ipairs(cells) do
        local row, columns = {t}, {"t"}
        for _, part in ipairs(cell.parts) do
            if t == options.start and part.start then part.start() end
            if t >= options.start and part.tick then part.tick() end
        end
        for _, part in ipairs(cell.parts) do
            part.read(function(name, value)
                local key = part.id .. "." .. name
                table.insert(row, cell.last[key] == value and "=" or value)
                cell.last[key] = value
                if #cell.log == 0 then table.insert(columns, key) end
            end, cell.place, cell)
        end
        -- an inserter without a target drops an item on the ground
        local ground = 0
        for _, item in ipairs(surface.find_entities_filtered({type = "item-entity", area = cell.area})) do ground = ground + item.stack.count end
        table.insert(row, cell.last.ground == ground and "=" or ground)
        cell.last.ground = ground
        if #cell.log == 0 then table.insert(columns, "ground") end
        if #cell.log == 0 then columns_of[cell.name] = columns end
        table.insert(cell.log, row)
    end
    if t >= options.ticks then
        script.on_nth_tick(1, nil)
        local out = {info = info, columns = columns_of, cells = {}}
        for _, cell in ipairs(cells) do out.cells[cell.name] = cell.log end
        helpers.write_file("vehicles-probe.json", helpers.table_to_json(out), false)
    end
end)
