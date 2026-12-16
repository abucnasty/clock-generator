local entities, _, _, settle = ...
local item = "advanced-circuit"
local report = {samples = {}, plants = {}, arms = {}, pickup = {}}
local clock = steady.clock(entities)
local finals = steady.final_machines(entities, {item}, item)

local function plant(recipe)
    return capture.find_one(entities, function(entity)
        local selected = entity.type == "assembling-machine" and entity.get_recipe()
        return selected and selected.name == recipe
    end, recipe .. " plant")
end

local plants = {plant("electronic-circuit"), plant(item)}
local power = capture.find_one(entities, function(entity) return entity.name == "electric-energy-interface" end, "fixture power")
power.electric_buffer_size = 1e10
power.power_production = 1e8
power.energy = 1e10

local function arms_for(ingredient, machine, terminal)
    local arms = {}
    for _, arm in ipairs(entities) do
        if arm.valid and arm.type == "inserter" and (terminal and arm.pickup_target or arm.drop_target) == machine then
            local filter = arm.get_filter(1)
            if filter and filter.name == ingredient then table.insert(arms, arm) end
        end
    end
    return arms
end

local function hand_count(arm)
    local held = arm.held_stack
    return held.valid_for_read and held.count or 0
end

local terminal = assert(arms_for(item, plants[2], true)[1], "missing output arm")
assert(terminal.drop_target.name == "infinity-chest" and terminal.drop_target.remove_unfiltered_items, "output must drop to a void chest")
local watched = {}
for _, spec in ipairs(options.inputs) do
    local machine = plants[spec.machine]
    local arm = assert(arms_for(spec.item, machine, false)[1], "missing input arm " .. spec.id)
    local id = tostring(spec.id)
    report.pickup[id] = arm.pickup_position
    watched[id] = {
        arm = arm,
        control = assert(arm.get_control_behavior(), "input arm has no circuit control"),
        item = spec.item,
        product = spec.product,
        source = arm.pickup_target.get_inventory(defines.inventory.chest),
        output = machine.get_output_inventory(),
        ingredient = machine.get_inventory(defines.inventory.crafter_input),
    }
end

-- The bridge holds two slots. Its only incoming arm filters electronic circuits.
watched["7"].source.set_bar(3)

local function describe_fixture()
    local buffer = watched["7"].source
    report.bufferSlots = buffer.get_bar() - 1
    for i, machine in ipairs(plants) do
        local recipe = machine.get_recipe()
        report.plants[i] = {recipe = recipe.name, speed = machine.crafting_speed, productivity = machine.productivity_bonus}
    end
    for _, arm in ipairs(entities) do
        if arm.valid and arm.type == "inserter" then
            table.insert(report.arms, {unit = arm.unit_number, capacity = arm.inserter_target_pickup_count})
        end
    end
end

steady.run{
    finals = finals, clock = clock, window = options.minute, expected = options.expected,
    baseline = options.record_ticks + options.period, steady_bound = options.steady_bound, cap = options.cap,
    report = report, output = "short-period-clock.json", settle = settle,
    each_tick = function(t)
        if t == options.minute then describe_fixture() end
        local settled = report.protocol.steady
        if not settled then return end
        local phase = capture.clock_value(clock)
        if not report.firstTick and phase == 1 then report.firstTick = t end
        if not report.firstTick or t > report.firstTick + options.record_ticks then return end

        local inputs = {}
        for id, input in pairs(watched) do
            inputs[id] = {
                enabled = not input.control.disabled,
                hand = hand_count(input.arm),
                position = input.arm.held_stack_position,
                source = input.source.get_item_count(input.item),
                output = input.output.get_item_count(input.product),
                ingredient = input.ingredient.get_item_count(input.item),
            }
        end
        table.insert(report.samples, {tick = t, phase = phase, terminalHand = hand_count(terminal), inputs = inputs})
    end,
}
