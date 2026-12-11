-- Record the sample's output belt and the moving hands independently of the stock recorder.
local entities, _, _, settle = ...
local finals = steady.final_machines(entities, options.recipes, options.item)
assert(#finals == 1, "expected one assembler making the sample's item")
local machine = finals[1].entity
local bounds = machine.bounding_box
local function at_machine(position)
    return position.x >= bounds.left_top.x and position.x <= bounds.right_bottom.x
        and position.y >= bounds.left_top.y and position.y <= bounds.right_bottom.y
end
local function is_output(entity)
    return entity.type == "inserter" and at_machine(entity.pickup_position)
end
local output = capture.find_one(entities, is_output, "output inserter")
local belt = capture.find_one(output.surface.find_entities_filtered{
    position = output.drop_position, type = "transport-belt",
}, function() return true end, "output belt at the drop")
local lines = {belt.get_transport_line(1), belt.get_transport_line(2)}
local arms = {output}
for _, entity in pairs(entities) do
    if entity.valid and entity.type == "inserter" and at_machine(entity.drop_position) then
        table.insert(arms, entity)
    end
end
table.sort(arms, function(a, b) return a.unit_number < b.unit_number end)

local clock = steady.clock(entities)
local report = {
    probe_start_tick = game.tick,
    surface = output.surface.name,
    machine_unit = machine.unit_number,
    drop_tile = belt.position,
    output_unit = output.unit_number,
    arm_units = {},
    samples = {},
}
for _, arm in ipairs(arms) do table.insert(report.arm_units, arm.unit_number) end

local previous, previous_at_drop = {}, {}
local cumulative = {0, 0}
local function observe(tick)
    local lanes, present, at_drop = {}, {}, {}
    for index, line in ipairs(lines) do
        local items, stationary_at_drop, largest_stack = 0, 0, 0
        for _, detail in pairs(line.get_detailed_contents()) do
            local stack = detail.stack
            if stack.name == options.item then
                local id = assert(detail.unique_id, "transport-line stack has no id")
                if not previous[id] then
                    cumulative[index] = cumulative[index] + stack.count
                end
                present[id] = true
                items = items + stack.count
                largest_stack = math.max(largest_stack, stack.count)
                local position = line.get_line_item_position(detail.position)
                if math.abs(position.x - belt.position.x) < 0.5 then
                    at_drop[id] = detail.position
                    if previous_at_drop[id] == detail.position then
                        stationary_at_drop = stationary_at_drop + stack.count
                    end
                end
            end
        end
        lanes[index] = {
            entered = cumulative[index], stock = items, largest_stack = largest_stack,
            stationary_at_drop = stationary_at_drop,
        }
    end
    previous, previous_at_drop = present, at_drop
    local hands = {}
    for index, arm in ipairs(arms) do hands[index] = arm.held_stack_position end
    table.insert(report.samples, {t = tick, clock = capture.clock_value(clock), hands = hands, lanes = lanes})
end

-- The output belt starts empty and has one inserter feeding it. A stack's first appearance on
-- either drop line counts it once, independent of the arm's hand and of when the loader drains it.
observe(0)
local saved = false
local run_speed = nil
steady.run{
    finals = finals, clock = clock, window = options.window, expected = options.expected,
    -- Leave a full minute of whole cycles even when the probe's steady tick falls mid-cycle.
    baseline = (math.ceil(options.window / options.cycle) + 1) * options.cycle,
    cap = options.cap, disturbances = {}, report = report, output = options.output,
    each_tick = function(tick)
        if tick > 0 then observe(tick) end
        if run_speed then
            game.speed = run_speed
            run_speed = nil
        end
        if options.save and report.protocol.steady and not saved then
            saved = true
            -- the save opens at speed 1 for a screenshot client to keep up; the run's speed returns next tick
            run_speed = game.speed
            game.speed = 1
            game.server_save("sample-scaffold")
        end
    end,
    done = function()
        settle.record_samples(math.min(options.ticks, report.protocol.ended + 1))
    end,
}
