local entities, _, _, settle = ...
local item = "advanced-circuit"
local report = {samples = {}, plants = {}, arms = {}, pickup = {}}
local clock = steady.clock(entities)
local finals = steady.final_machines(entities, {item}, item)

local function plant(recipe)
    -- find_one can return the assertion message as a second value. Keep only the entity.
    local found = capture.find_one(entities, function(entity)
        local selected = entity.type == "assembling-machine" and entity.get_recipe()
        return selected and selected.name == recipe
    end, recipe .. " plant")
    return found
end

local plants = {plant("electronic-circuit"), plant(item)}
local power = capture.find_one(entities, function(entity) return entity.type == "electric-energy-interface" end, "fixture power")
power.electric_buffer_size = 1e10
power.power_production = 1e8
power.energy = 1e10

local function arm_for(ingredient, machine, endpoint)
    local found = capture.find_one(entities, function(entity)
        if entity.type ~= "inserter" or entity[endpoint] ~= machine then return false end
        local filter = entity.get_filter(1)
        return filter and filter.name == ingredient
    end, ingredient .. " arm on " .. endpoint)
    return found
end

local function hand_count(arm)
    local held = arm.held_stack
    return held.valid_for_read and held.count or 0
end

local terminal = arm_for(item, plants[2], "pickup_target")
local sink = terminal.drop_target
assert(sink and sink.valid and sink.type == "infinity-container" and sink.remove_unfiltered_items,
    "output must drop to a void chest")
local watched = {}
for _, spec in ipairs(options.inputs) do
    local machine = assert(plants[spec.machine], "missing machine for input arm " .. spec.id)
    local arm = arm_for(spec.item, machine, "drop_target")
    local source = arm.pickup_target
    local source_type = spec.id == 7 and "logistic-container" or "infinity-container"
    assert(source and source.valid and source.type == source_type, "unexpected source for input arm " .. spec.id)
    if spec.id == 7 then assert(source.name == "buffer-chest", "input arm 7 must take from the buffer chest") end
    local id = tostring(spec.id)
    report.pickup[id] = arm.pickup_position
    watched[id] = {
        arm = arm,
        control = assert(arm.get_control_behavior(), "input arm has no circuit control"),
        item = spec.item,
        product = spec.product,
        source = assert(source.get_inventory(defines.inventory.chest), "missing source inventory for arm " .. id),
        output = assert(machine.get_output_inventory(), "missing output inventory for arm " .. id),
        ingredient = assert(machine.get_inventory(defines.inventory.crafter_input), "missing ingredient inventory for arm " .. id),
    }
end

-- The bridge holds two slots. Its only incoming arm filters electronic circuits.
local buffer = watched["7"].source
assert(buffer.supports_bar(), "the buffer inventory must support a slot limit")
buffer.set_bar(3)

local function describe_fixture()
    report.bufferSlots = buffer.get_bar() - 1
    for i, machine in ipairs(plants) do
        assert(machine.valid and machine.type == "assembling-machine", "expected a live crafting plant")
        local recipe = assert(machine.get_recipe(), "missing recipe for plant " .. i)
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
