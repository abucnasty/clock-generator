import path from "node:path";
import {expect, test} from "vitest";
import {LuaFactory} from "wasmoon";
import {composeProbeSource} from "../helpers/probe-source";
import {HAND, PERIOD, cyclesOf, enableDelay, missesOf, parseLongRun, setupProblems, type WindowTicks} from "./productivity-module-80-chest-chain-long-run";

/**
 * The composed probe on a stub of the game: two inserters (2 puts out the modules, 8 is let work at clock ticks 5 to 9), the module
 * machine, one chest. Inserter 2 takes its hand at tick 3 of a cycle and puts it down at tick 12, but for the cycles in `missed`.
 */
async function probed({cycles, missed = [], unpowered = false}: {cycles: number; missed?: number[]; unpowered?: boolean}) {
    const factory = new LuaFactory();
    const place = (id: number, dx: number) => ({id, dx, dy: 0});
    await factory.mountFile("long-run.lua", composeProbeSource(path.join(__dirname, "productivity-module-80-chest-chain-long-run-probe.lua")));
    const lua = await factory.createEngine();
    try {
        lua.global.set("host_options", {item: "productivity-module", period: PERIOD, last_tick: cycles * PERIOD + 1, stack_size: 4, watched: 3,
            inserters: [place(2, 2), place(8, -2)], machines: [place(3, 0)], chests: [place(3, -3)]});
        lua.global.set("missed_cycles", Object.fromEntries(missed.map(cycle => [String(cycle), true])));
        return lua.doStringSync(`
            local text, handler, settled = {}, nil, nil
            local function encode(value)
                if type(value) == "table" then
                    local parts = {}
                    if #value > 0 then
                        for _, v in ipairs(value) do parts[#parts + 1] = encode(v) end
                        return "[" .. table.concat(parts, ",") .. "]"
                    end
                    for k, v in pairs(value) do parts[#parts + 1] = string.format("%q", tostring(k)) .. ":" .. encode(v) end
                    return "{" .. table.concat(parts, ",") .. "}"
                end
                if type(value) == "string" then return string.format("%q", value) end
                return tostring(value)
            end
            local function list(from)
                local to = {}
                for k = 1, #from do to[k] = from[k] end
                return to
            end
            game = {tick = 1000, tick_paused = false}
            script = {on_nth_tick = function(_, callback) handler = callback end}
            helpers = {
                game_version = "stub", table_to_json = encode,
                write_file = function(_, line, append) if not append then text = {} end text[#text + 1] = line end,
                json_to_table = function()
                    local o = host_options
                    return {item = o.item, period = o.period, last_tick = o.last_tick, stack_size = o.stack_size, watched = o.watched,
                        inserters = list(o.inserters), machines = list(o.machines), chests = list(o.chests)}
                end,
            }
            defines = {inventory = {chest = 1, crafter_input = 2}, wire_connector_id = {combinator_output_green = 1},
                entity_status = {working = 1, no_power = 2, low_power = 3}}
            local function elapsed() return game.tick - 1000 end
            local entities, force = {}, {belt_stack_size_bonus = 3}
            local function entity(kind, x, api)
                api.type, api.valid, api.unit_number, api.position, api.force = kind, true, #entities + 1, {x = 100 + x, y = 50}, force
                api.status = api.status or 1
                api.energy = ${unpowered ? 0 : 1000}
                entities[#entities + 1] = setmetatable(api, {__index = function(_, key) error(kind .. " has no " .. key) end})
                return api
            end
            local function inventory(count) return {get_item_count = function() return count end} end
            local function hand(count) return {valid_for_read = count() > 0, count = count()} end
            local function arm(x, count, open)
                local e = entity("inserter", x, {inserter_target_pickup_count = 16, pickup_position = {x = x, y = 1},
                    get_control_behavior = function() return {disabled = not open()} end})
                rawset(e, "held_stack", nil)
                setmetatable(e, {__index = function(_, key)
                    if key == "held_stack" then return hand(count) end
                    error("inserter has no " .. key)
                end})
            end
            -- what the updates before this tick did
            local function of_cycle() return (elapsed() - 1) % 72 end
            local function cycle() return (elapsed() - 1) // 72 + 1 end
            local function held()
                if elapsed() < 1 then return 0 end
                if missed_cycles[tostring(cycle() - 1)] and of_cycle() < 12 then return 16 end
                if missed_cycles[tostring(cycle())] and of_cycle() >= 3 then return 16 end
                return of_cycle() >= 3 and of_cycle() < 12 and 16 or 0
            end
            local function clock() return elapsed() < 1 and 0 or (elapsed() - 1) % 72 + 1 end
            local function window(first, last) return function() local at = clock() % 72 return at >= first and at <= last end end
            arm(2, held, window(0, 0))
            arm(-2, function() return 0 end, window(5, 9))
            local function machine_input() return inventory(0) end
            entity("assembling-machine", 0, {
                crafting_speed = 135, productivity_bonus = 0.5, products_finished = 0, crafting_progress = 0.25, bonus_progress = 0.5,
                get_recipe = function() return {name = "productivity-module", ingredients = {
                    {type = "item", name = "advanced-circuit"}, {type = "fluid", name = "molten-iron"}}} end,
                get_inventory = machine_input, get_output_inventory = function() return inventory(0) end,
                get_fluid = function(index) if index == 2 then return {name = "molten-iron", amount = 90} end end,
            })
            entity("container", -3, {get_inventory = function() return inventory(0) end})
            entity("beacon", 9, {})
            entity("inserter", 20, {pickup_position = {x = 20, y = 7}, held_stack = {valid_for_read = false}})
            entity("decider-combinator", 30, {combinator_description = "Clock for the stub",
                get_circuit_network = function() return {get_signal = clock} end})
            local line = {get_item_count = function() return 8 end}
            local belt = {valid = true, get_max_transport_line_index = function() return 2 end, get_transport_line = function() return line end}
            local surface = {has_global_electric_network = true, find_entities_filtered = function(filter)
                if filter.name == "infinity-chest" then return filter.position.y == 7 and {belt} or {} end
                return {belt}
            end}
            assert(loadfile("long-run.lua"))(entities, surface, nil, {finish = function() settled = elapsed() end})
            while handler and not game.tick_paused do game.tick = game.tick + 1 handler() end
            assert(settled and game.tick_paused, "the probe ends the settle and pauses the game")
            return table.concat(text)
        `) as string;
    } finally {
        lua.global.close();
    }
}

const windows: WindowTicks = new Map([[2, new Set([0])], [8, new Set([5, 6, 7, 8, 9])]]);

test("the probe reads every tick and the judgement counts the hands put down", async () => {
    const run = parseLongRun(await probed({cycles: 14}));
    expect(setupProblems(run, 14 * PERIOD)).toEqual([]);
    expect(enableDelay(run, windows)).toBe(0);
    const cycles = cyclesOf(run);
    expect(cycles.map(({output}) => output)).toEqual(Array.from({length: 14}, () => HAND));
    expect(cycles[0].taken).toEqual({2: HAND, 8: 0});
    expect(missesOf(cycles)).toEqual([]);
});

test("a hand kept for a whole window cycle is one missing hand", async () => {
    const cycles = cyclesOf(parseLongRun(await probed({cycles: 16, missed: [12]})));
    expect(cycles.slice(10, 14).map(({output, output_hand}) => [output, output_hand])).toEqual([[16, 0], [0, 16], [16, 0], [16, 0]]);
    expect(missesOf(cycles)).toEqual([12]);
});

test("a hand over two window cycles is no miss, and one missing hand shared by two is one", () => {
    const of = (outputs: number[]) => outputs.map((output, i) => ({cycle: i + 1, output, taken: {}, output_hand: 0, modules_at_turn: 0}));
    expect(missesOf(of([16, 12, 20, 16]), 1)).toEqual([]);
    expect(missesOf(of([16, 4, 12, 16]), 1)).toEqual([2]);
    expect(missesOf(of([0, 16, 0]), 2)).toEqual([3]);
});

test("a build without power ends the run in its third tick", async () => {
    const run = parseLongRun(await probed({cycles: 14, unpowered: true}));
    expect(run.ended).toBe(3);
    expect(run.reason).toContain("entities without power");
});
