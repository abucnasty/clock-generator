-- Run the checked-out sampler against stub Factorio inventories.
local probe = "probe.lua"
local file = assert(io.open(probe))
local source = file:read("*a")
file:close()

local rows = {}
local sample = assert(load(source .. "\nreturn sample", "@" .. probe, "t", setmetatable({
    plan = {metal = "iron", period = 7200},
    game = {tick = 120},
    defines = {entity_status = {}, inventory = {}, wire_connector_id = {}},
    helpers = {table_to_json = function(row)
        rows[#rows + 1] = row.data
        return ""
    end},
    xpcall = function() return true end, -- Suppress startup only inside the loaded probe.
}, {__index = _G})))()

local empty = {get_item_count = function() return 0 end}
local machine = {
    get_inventory = function() return empty end,
    get_output_inventory = function() return empty end,
    get_fluid = function() end,
    is_crafting = function() return false end,
}
local arm = {
    held_stack = {},
    held_stack_position = {x = 0, y = 0},
    pickup_position = {x = 0, y = 0},
    drop_position = {x = 0, y = 1},
}

local function make_copy(cell)
    local state = {stock = 0, space_reads = {}, can_insert_reads = 0}
    local sink = {
        get_item_count = function() return state.stock end,
        get_insertable_count = function()
            local space = 4800 - state.stock
            table.insert(state.space_reads, space)
            return space
        end,
        can_insert = function()
            state.can_insert_reads = state.can_insert_reads + 1
            return state.stock < 4800 -- Factorio accepts partial fits.
        end,
        remove = function(items)
            local removed = math.min(items.count, state.stock)
            state.stock = state.stock - removed
            return removed
        end,
    }
    return {
        entities = {[40] = arm, [42] = arm, [44] = arm,
            [41] = machine, [43] = machine, [45] = {get_inventory = function() return sink end}},
        counter = {get_signal = function() return 8 end},
        pipe = {get_fluid_segment_fluid = function() end, has_fluid_segment = function() return false end},
        melter = machine, caster = machine, gates = {}, last_arm = {}, wired = 120, cell = cell,
    }, state
end

local checks = 0
local function check(condition, message)
    assert(condition, message)
    checks = checks + 1
end

local witness, sink = make_copy({period = 22500})
sink.stock = 4800
sample(witness)
check(sink.stock == 0 and rows[1].sink == 4800 and rows[1].sink_available, "drain a full witness sink")

sink.stock = 4790
sample(witness)
check(sink.stock == 4790 and rows[2].sink == 9590 and rows[2].sink_available, "keep a witness sink with ten spaces")

sink.stock = 4798
local before = #sink.space_reads
sample(witness)
check(sink.stock == 0 and rows[3].sink == 9598 and rows[3].sink_available, "drain a witness sink with two spaces left")
check(#sink.space_reads == before + 2 and sink.space_reads[before + 1] == 2
    and sink.space_reads[before + 2] == 4800 and sink.can_insert_reads == 0, "recheck witness space after draining")

sink.stock = 4791
sample(witness)
check(sink.stock == 0 and rows[4].sink == 14389 and rows[4].sink_available, "drain a witness sink with nine spaces left")

sink.stock = 4
sample(witness)
check(sink.stock == 4 and rows[5].sink == 14393, "count new drops after repeated drains")

local ordinary, ordinary_sink = make_copy()
ordinary_sink.stock = 4798
sample(ordinary)
check(ordinary_sink.stock == 4798 and rows[6].sink == 4798 and rows[6].sink_available
    and ordinary_sink.can_insert_reads == 1 and #ordinary_sink.space_reads == 0, "accept a partial fit in an ordinary sink")

return checks
