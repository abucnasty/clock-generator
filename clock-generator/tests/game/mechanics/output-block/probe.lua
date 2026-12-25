-- Machines whose recipe has several item products, one product left in the output: does an inserter still bring
-- ingredients (options.trials), and does a craft whose product has no room start (options.crafts)?
--
-- A trial scenario: {name, entity, recipe, ingredient, modules, hands, stocks, bumps, outputs}. One machine that the
-- script keeps from crafting, a steel chest and an inserter, as in ../insertion-limit/probe.lua, whose layout, order and
-- timing this keeps: `hands`, `stocks` and `bumps` make the trials of that probe. `outputs` is a list of
-- {product = count}: a trial each, from an empty machine and a full chest, with these products in its output.
-- A craft scenario: {name, entity, recipe, modules, inputs, output, refill, feeds, takers}. A machine that crafts.
--   inputs, output  what the script puts in the machine at the start
--   bonus           the productivity bar at the start
--   refill          {name, below, to}: the script tops the ingredient up, so no inserter is needed for it
--   feeds           {item, inserter}: an inserter from an infinity chest into the machine
--   takers          {item, inserter, from}: a filtered inserter out of the machine into a voiding chest, kept still by
--                   the script until tick `from`
--   removes         products the script takes out of the output in every tick, after it logged them: they always have room
--   ticks           the log has a row for every tick up to this one, with the productivity bar in its last column
-- Without `ticks` a craft scenario's log has a row for every tick in which anything but the progress changed.
local entities, surface = ...
local base
for _, entity in pairs(entities) do if entity.valid then base = entity.position end end

local force = game.forces["player"]
local info = {trials = {}, crafts = {}, status = {}, version = script.active_mods.base,
    force = {inserter_stack_size_bonus = force.inserter_stack_size_bonus, bulk_inserter_capacity_bonus = force.bulk_inserter_capacity_bonus}}
for key, value in pairs(defines.entity_status) do info.status[tostring(value)] = key end

local function clear(area)
    for _, other in pairs(surface.find_entities_filtered({area = area})) do
        if other.valid and other.type ~= "character" then other.destroy() end
    end
end

local function counts(inventory, names)
    local out = {}
    for i, name in ipairs(names) do out[i] = inventory.get_item_count(name) end
    return out
end

local function machine_at(spec, index, top)
    local ex, ey = base.x + 10 + (index % 8) * 13, base.y + top + math.floor(index / 8) * 12
    local box = prototypes.entity[spec.entity].collision_box
    local width = math.floor(box.right_bottom.x - box.left_top.x + 0.5)
    local height = math.floor(box.right_bottom.y - box.left_top.y + 0.5)
    local ox = width % 2 == 1 and math.floor(ex) + 0.5 or math.floor(ex)
    local oy = height % 2 == 1 and math.floor(ey) + 0.5 or math.floor(ey)
    if width < box.right_bottom.x - box.left_top.x then width = width + 1 end
    clear({{ox - 6, oy - 6}, {ox + 6, oy + 6}})
    force.recipes[spec.recipe].enabled = true
    local entity = surface.create_entity({name = spec.entity, position = {ox, oy}, force = "player",
        direction = defines.direction.north, recipe = spec.recipe})
    assert(entity, "could not build " .. spec.entity)
    if not entity.get_recipe() then entity.set_recipe(spec.recipe) end
    assert(entity.get_recipe() and entity.get_recipe().name == spec.recipe, "no recipe on " .. spec.name)
    if spec.modules then entity.get_module_inventory().insert(spec.modules) end
    local run = {spec = spec, entity = entity, ox = ox, oy = oy, half = width / 2, ingredients = {}, products = {}}
    local prototype = entity.get_recipe().prototype
    for _, it in ipairs(prototype.ingredients) do table.insert(run.ingredients, it.name) end
    for _, it in ipairs(prototype.products) do table.insert(run.products, it.name) end
    run.input = entity.get_inventory(defines.inventory.crafter_input)
    run.output = entity.get_inventory(defines.inventory.crafter_output)
    local facts = {name = spec.name, entity = spec.entity, recipe = spec.recipe, crafting_speed = entity.crafting_speed,
        productivity_bonus = entity.productivity_bonus, energy_required = prototype.energy, ingredients = prototype.ingredients, products = prototype.products}
    return run, facts
end

local function power(x, y)
    local source = surface.create_entity({name = "electric-energy-interface", position = {x, y}, force = "player"})
    source.electric_buffer_size = 1e10
    source.power_production = 1e7
    source.energy = 1e10
end

local function put(inventory, items, what)
    for name, count in pairs(items or {}) do
        if count > 0 then assert(inventory.insert({name = name, count = count}) == count, "no room for " .. count .. " " .. name .. " in " .. what) end
    end
end

-- ---- trials -------------------------------------------------------------------------------------------------------
local trial_runs = {}
for index, spec in ipairs(options.trials) do
    local run, facts = machine_at(spec, index - 1, 14)
    run.source = surface.create_entity({name = "steel-chest", position = {run.ox - run.half - 1.5, run.oy}, force = "player"})
    run.inserter = surface.create_entity({name = "inserter", position = {run.ox - run.half - 0.5, run.oy}, force = "player", direction = defines.direction.west})
    power(run.ox - run.half - 0.5, run.oy + 3)
    surface.create_entity({name = "small-electric-pole", position = {run.ox - run.half - 0.5, run.oy + 1}, force = "player"})
    run.entity.disabled_by_script = true
    run.trials, run.results, run.current, run.phase = {}, {}, 0, "idle"
    for _, n in ipairs(spec.hands or {}) do
        for _, s0 in ipairs(spec.stocks) do table.insert(run.trials, {n = n, s0 = s0}) end
        for _, bump in ipairs(spec.bumps or {}) do table.insert(run.trials, {n = n, s0 = 0, bump = bump}) end
    end
    for _, output in ipairs(spec.outputs or {}) do table.insert(run.trials, {n = 0, s0 = 0, output = output}) end
    facts.ingredient = spec.ingredient
    trial_runs[index], info.trials[index] = run, facts
end

local function set_stock(run, stock)
    run.input.clear()
    if stock > 0 then run.input.insert({name = run.spec.ingredient, count = stock}) end
end

local function end_trial(run, trial, stock, hand, dropped, waited)
    local result = {n = trial.n, s0 = trial.s0, bump = trial.bump, held = run.held_seen or 0, after = stock, dropped = dropped, ticks = waited}
    if not dropped then result.hand = hand end
    if trial.output then
        result.output, result.products, result.status = trial.output, counts(run.output, run.products), run.entity.status
        result.inserter_status = run.inserter.status
    end
    table.insert(run.results, result)
    if not dropped then run.inserter.held_stack.clear() end
    run.source.get_inventory(defines.inventory.chest).clear()
    set_stock(run, 0)
    run.output.clear()
    run.phase = "idle"
end

local function step_trials(run, t)
    local held = run.inserter.held_stack
    local hand = held.valid_for_read and held.count or 0
    local stock = run.input.get_item_count(run.spec.ingredient)
    local trial = run.trials[run.current]
    if run.phase == "observe" then
        local waited = t - run.armed_at
        if hand > 0 then run.held_seen = math.max(run.held_seen or 0, hand) end
        if hand > 0 and trial.bump and not run.bumped then
            run.bumped = true
            set_stock(run, trial.bump)
            stock = trial.bump
        end
        if run.held_seen and hand == 0 and waited > 1 then
            end_trial(run, trial, stock, hand, true, waited)
        elseif waited >= options.timeout then
            end_trial(run, trial, stock, hand, false, waited)
        end
    end
    if run.phase == "idle" and run.current < #run.trials and hand == 0 and run.inserter.status == defines.entity_status.waiting_for_source_items then
        run.current = run.current + 1
        local next_trial = run.trials[run.current]
        set_stock(run, next_trial.s0)
        put(run.output, next_trial.output, run.spec.name)
        run.source.get_inventory(defines.inventory.chest).insert({name = run.spec.ingredient, count = next_trial.n == 0 and 10000 or next_trial.n})
        run.phase, run.armed_at, run.held_seen, run.bumped = "observe", t, nil, nil
    end
    return run.phase == "observe" or run.current < #run.trials
end

-- ---- crafts -------------------------------------------------------------------------------------------------------
local craft_runs = {}
local crafts_top = 14 + 12 * math.ceil(#options.trials / 8) + 4
for index, spec in ipairs(options.crafts) do
    local run, facts = machine_at(spec, index - 1, crafts_top)
    power(run.ox + 3, run.oy + 4)
    surface.create_entity({name = "substation", position = {run.ox - 2, run.oy + 4}, force = "player"})
    run.arms = {}
    facts.columns = {"t", "progress", "finished", "status"}
    for _, name in ipairs(run.ingredients) do table.insert(facts.columns, "in:" .. name) end
    for _, name in ipairs(run.products) do table.insert(facts.columns, "out:" .. name) end
    local function arm(it, row, side, kind)
        local x, y = run.ox + side * (run.half + 0.5), run.oy - 1 + row
        local inserter = surface.create_entity({name = it.inserter, position = {x, y}, force = "player", direction = defines.direction.west})
        local chest = surface.create_entity({name = "infinity-chest", position = {x + side, y}, force = "player"})
        if kind == "feed" then
            chest.set_infinity_container_filter(1, {index = 1, name = it.item, count = 200, mode = "exactly"})
        else
            chest.remove_unfiltered_items = true
            inserter.use_filters = true
            inserter.set_filter(1, it.item)
            if (it.from or 0) > 0 then inserter.disabled_by_script = true end
        end
        table.insert(run.arms, {entity = inserter, from = it.from or 0})
        table.insert(facts.columns, kind .. ":" .. it.item)
        table.insert(facts.columns, kind .. "_status:" .. it.item)
    end
    for row, it in ipairs(spec.feeds or {}) do arm(it, row - 1, -1, "feed") end
    for row, it in ipairs(spec.takers or {}) do arm(it, row - 1, 1, "take") end
    put(run.output, spec.output, spec.name)
    put(run.input, spec.inputs, spec.name)
    if spec.bonus then run.entity.bonus_progress = spec.bonus end
    if spec.ticks then
        table.insert(facts.columns, "bonus")
        -- the save has research for some recipes: the modules alone give the bonus
        force.recipes[spec.recipe].productivity_bonus = 0
        facts.recipe_productivity = force.recipes[spec.recipe].productivity_bonus
    end
    run.log = {}
    craft_runs[index], info.crafts[index] = run, facts
end

local function step_crafts(run, t)
    if run.spec.ticks and t > run.spec.ticks then return end
    for _, it in ipairs(run.arms) do
        if it.from > 0 and t == it.from then it.entity.disabled_by_script = false end
    end
    local entity = run.entity
    local row = {t, entity.crafting_progress, entity.products_finished, entity.status}
    for _, count in ipairs(counts(run.input, run.ingredients)) do table.insert(row, count) end
    for _, count in ipairs(counts(run.output, run.products)) do table.insert(row, count) end
    for _, it in ipairs(run.arms) do
        local held = it.entity.held_stack
        table.insert(row, held.valid_for_read and held.count or 0)
        table.insert(row, it.entity.status)
    end
    if run.spec.ticks then table.insert(row, entity.bonus_progress) end
    local last = run.last
    local changed = last == nil or run.spec.ticks ~= nil or (row[2] >= 1) ~= (last[2] >= 1)
    for i = 3, #row do if changed or row[i] ~= last[i] then changed = true break end end
    if changed then table.insert(run.log, row) end
    run.last = row
    for _, name in ipairs(run.spec.removes or {}) do
        local count = run.output.get_item_count(name)
        if count > 0 then run.output.remove({name = name, count = count}) end
    end
    local refill = run.spec.refill
    if refill and run.input.get_item_count(refill.name) < refill.below then
        run.input.insert({name = refill.name, count = refill.to - run.input.get_item_count(refill.name)})
    end
end

local started = game.tick
script.on_nth_tick(1, function()
    local t = game.tick - started
    local live = false
    for _, run in ipairs(trial_runs) do if step_trials(run, t) then live = true end end
    if t <= options.craft_ticks then
        for _, run in ipairs(craft_runs) do step_crafts(run, t) end
        live = true
    end
    if not live or t >= options.max_ticks then
        script.on_nth_tick(1, nil)
        local out = {info = info, trials = {}, crafts = {}, finished = not live, ticks = t}
        for _, run in ipairs(trial_runs) do out.trials[run.spec.name] = run.results end
        for _, run in ipairs(craft_runs) do out.crafts[run.spec.name] = run.log end
        helpers.write_file("output-block.json", helpers.table_to_json(out), false)
    end
end)
