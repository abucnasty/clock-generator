-- Recyclers whose output is full or nearly full: do they craft, when do they stop, and does an inserter bring more?
--
-- A cell: {name, item, quality, modules, input, output, disabled, feed, taker, target, clear_at}. One recycler, its own power.
--   item      what it recycles, put in its input at the start (`input` of it)
--   output    {product = count}, put in each product's own result slot at the start
--   disabled  the script keeps it from crafting
--   feed      an inserter that brings `item` from an infinity chest
--   taker     {item, inserter, from}: a filtered inserter out of the recycler into a voiding chest, kept still until tick `from`
--   target    a steel chest at the result spot, its slots filled with wood
--   bare      nothing lies at the result spot. Else, without a target, an item lies there: a recycler puts one item on bare
--             ground, and none while something lies there
--   clear_at  the tick in which the script empties the output, the chest at the result spot, or the bare ground there
-- The log has a row for every tick in which anything but the progress changed.
local entities, surface = ...
local base
for _, entity in pairs(entities) do if entity.valid then base = entity.position end end

local info = {cells = {}, status = {}, version = script.active_mods.base}
for key, value in pairs(defines.entity_status) do info.status[tostring(value)] = key end

local function build(entity)
    entity.force = "player"
    local built = surface.create_entity(entity)
    assert(built, "could not build " .. entity.name)
    return built
end

local cells = {}
for index, spec in ipairs(options.cells) do
    local x = math.floor(base.x) + 10 + ((index - 1) % options.columns) * 12
    local y = math.floor(base.y) + 14 + math.floor((index - 1) / options.columns) * 12
    for _, other in pairs(surface.find_entities_filtered({area = {{x - 6, y - 6}, {x + 6, y + 6}}})) do
        if other.valid and other.type ~= "character" then other.destroy() end
    end
    local power = build({name = "electric-energy-interface", position = {x + 4, y + 4}})
    power.electric_buffer_size, power.power_production, power.energy = 1e10, 1e7, 1e10
    build({name = "substation", position = {x - 3, y + 4}})
    local machine = build({name = "recycler", position = {x, y}, direction = defines.direction.north, quality = spec.quality or "normal"})
    if spec.modules then machine.get_module_inventory().insert(spec.modules) end
    if spec.disabled then machine.disabled_by_script = true end
    local recipe = prototypes.recipe[spec.item .. "-recycling"]
    local cell = {spec = spec, machine = machine, products = {}, arms = {}, log = {},
        input = machine.get_inventory(defines.inventory.crafter_input), output = machine.get_inventory(defines.inventory.crafter_output)}
    local columns = {"t", "progress", "finished", "status", "in"}
    for slot, it in ipairs(recipe.products) do
        cell.products[slot] = it.name
        table.insert(columns, "out:" .. it.name)
        local count = spec.output and spec.output[it.name] or 0
        if count > 0 then assert(cell.output[slot].set_stack({name = it.name, count = count}), "no room in slot " .. slot) end
    end
    if (spec.input or 0) > 0 then assert(cell.input.insert({name = spec.item, count = spec.input}) == spec.input, "the input did not take " .. spec.input) end
    if spec.target then
        local chest = build({name = "steel-chest", position = {x - 0.5, y - 2.5}})
        cell.chest = chest.get_inventory(defines.inventory.chest)
        cell.chest.insert({name = "wood", count = 100 * #cell.chest})
        for _, name in ipairs(cell.products) do table.insert(columns, "chest:" .. name) end
    else
        local spot = machine.drop_position
        cell.spot = {{spot.x - 0.5, spot.y - 0.5}, {spot.x + 0.5, spot.y + 0.5}}
        if not spec.bare then build({name = "item-on-ground", position = spot, stack = {name = "wood", count = 1}}) end
        for _, name in ipairs(cell.products) do table.insert(columns, "ground:" .. name) end
    end
    local function arm(kind, it, side)
        local inserter = build({name = it.inserter, position = {x + side * 1.5, y + 0.5}, direction = defines.direction.west})
        local chest = build({name = "infinity-chest", position = {x + side * 2.5, y + 0.5}})
        if kind == "feed" then
            chest.set_infinity_container_filter(1, {index = 1, name = spec.item, count = 200, mode = "exactly"})
        else
            chest.remove_unfiltered_items = true
            inserter.use_filters = true
            inserter.set_filter(1, it.item)
            inserter.disabled_by_script = true
        end
        table.insert(cell.arms, {entity = inserter, from = it.from})
        table.insert(columns, kind)
        table.insert(columns, kind .. "_status")
    end
    if spec.feed then arm("feed", spec.feed, -1) end
    if spec.taker then arm("taker", spec.taker, 1) end
    cells[index] = cell
    info.cells[index] = {name = spec.name, columns = columns, recipe = recipe.name, energy_required = recipe.energy,
        ingredients = recipe.ingredients, products = recipe.products, crafting_speed = machine.crafting_speed}
end

local function on_ground(cell, name)
    local count = 0
    for _, it in pairs(surface.find_entities_filtered({type = "item-entity", area = cell.spot})) do
        if it.stack.name == name then count = count + it.stack.count end
    end
    return count
end

local function step(cell, t)
    for _, it in ipairs(cell.arms) do if it.from == t then it.entity.disabled_by_script = false end end
    local machine = cell.machine
    local row = {t, machine.crafting_progress, machine.products_finished, machine.status, cell.input.get_item_count(cell.spec.item)}
    -- by slot, so that a product in another slot than its own would show
    for slot, name in ipairs(cell.products) do
        local stack = cell.output[slot]
        assert(not stack.valid_for_read or stack.name == name, "slot " .. slot .. " of " .. cell.spec.name)
        table.insert(row, stack.valid_for_read and stack.count or 0)
    end
    if cell.chest then for _, name in ipairs(cell.products) do table.insert(row, cell.chest.get_item_count(name)) end
    else for _, name in ipairs(cell.products) do table.insert(row, on_ground(cell, name)) end end
    for _, it in ipairs(cell.arms) do
        local held = it.entity.held_stack
        table.insert(row, held.valid_for_read and held.count or 0)
        table.insert(row, it.entity.status)
    end
    local last = cell.last
    local changed = last == nil or (row[2] >= 1) ~= (last[2] >= 1)
    for i = 3, #row do if changed or row[i] ~= last[i] then changed = true break end end
    if changed then table.insert(cell.log, row) end
    cell.last = row
    -- after the reading, so the next row shows what the machine did with it
    if cell.spec.clear_at == t then
        if cell.spec.bare then
            for _, it in pairs(surface.find_entities_filtered({type = "item-entity", area = cell.spot})) do it.destroy() end
        else
            (cell.chest or cell.output).clear()
        end
    end
end

local started = game.tick
script.on_nth_tick(1, function()
    local t = game.tick - started
    for _, cell in ipairs(cells) do step(cell, t) end
    if t >= options.ticks then
        script.on_nth_tick(1, nil)
        local logs = {}
        for _, cell in ipairs(cells) do logs[cell.spec.name] = cell.log end
        helpers.write_file("recycler-stop.json", helpers.table_to_json({info = info, logs = logs}), false)
    end
end)
