import fs from "node:fs";
import path from "node:path";
import {inflateSync} from "node:zlib";
import {expect, test} from "vitest";
import {LuaFactory} from "wasmoon";
import {readCommittedJson} from "../../committed-data.cjs";
import {composeProbeSource} from "../helpers/probe-source";
import {HAND, PERIOD, cyclesOf, delayOf, enableDelay, missesOf, parseLongRun, setupProblems, ticksWithoutCoal, type WindowTicks} from "./productivity-module-80-chest-chain-long-run";

/**
 * The composed probe on a stub of the game: three inserters (2 puts out the modules, 8 is let work at clock ticks 5 to 9, 1 never), the module
 * machine among the build's nine, one chest. The four foundries run and hold plates or cables before the clock is there, as they do in the
 * game, where they need only fluid. The clock stands still for `late` ticks, then counts from 1, and works the inserters 3 ticks later. Inserter 2 takes its hand at tick 3 of a cycle and puts it down at tick 12, but for the cycles in `missed`.
 */
async function probed({cycles, missed = [], unpowered = false, late = 0}: {cycles: number; missed?: number[]; unpowered?: boolean; late?: number}) {
    const factory = new LuaFactory();
    const place = (id: number, dx: number) => ({id, dx, dy: 0});
    await factory.mountFile("long-run.lua", composeProbeSource(path.join(__dirname, "productivity-module-80-chest-chain-long-run-probe.lua")));
    const lua = await factory.createEngine();
    try {
        lua.global.set("host_options", {item: "productivity-module", period: PERIOD, last_tick: cycles * PERIOD + 1, stack_size: 4, watched: 3,
            inserters: [place(2, 2), place(8, -2), place(1, 5)], machines: Array.from({length: 9}, (_, i) => place(i + 1, 10 * (i - 2))), chests: [place(3, -3)]});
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
            local function clock_at(t) return t < 1 + ${late} and 0 or (t - 1 - ${late}) % 72 + 1 end
            local function clock() return clock_at(elapsed()) end
            local function window(first, last) return function()
                local value = clock_at(elapsed() - 3)
                return value > 0 and value - 1 >= first and value - 1 <= last
            end end
            arm(2, held, window(0, 0))
            arm(-2, function() return 0 end, window(5, 9))
            arm(5, function() return 0 end, function() return false end)
            for id = 1, 9 do
                local foundry = id == 4 or id >= 7
                local made = foundry and (id == 4 or id == 8) and 200 or foundry and 100 or 0
                local ingredients = {{type = "fluid", name = "molten-iron"}}
                if not foundry then table.insert(ingredients, 1, {type = "item", name = "advanced-circuit"}) end
                entity("assembling-machine", 10 * (id - 3), {
                    crafting_speed = 135, productivity_bonus = 0.5, products_finished = made,
                    crafting_progress = foundry and 0.25 or 0, bonus_progress = foundry and 0.5 or 0,
                    get_recipe = function() return {name = id == 3 and "productivity-module" or (id == 4 or id == 8) and "casting-copper-cable" or foundry and "casting-iron" or "recipe-" .. id, ingredients = ingredients} end,
                    get_inventory = function() return inventory(0) end,
                    get_output_inventory = function() return inventory(made) end,
                    get_fluid_count = function(name) return name == "molten-iron" and 90 or 0 end,
                    get_fluid_contents = function() return {["molten-iron"] = 90} end,
                })
            end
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

const windows: WindowTicks = new Map([[2, new Set([0])], [8, new Set([5, 6, 7, 8, 9])], [1, new Set()]]);

test("the probe reads every tick and the judgement counts the hands put down", async () => {
    const run = parseLongRun(await probed({cycles: 14}));
    expect(setupProblems(run, 14 * PERIOD)).toEqual([]);
    expect(enableDelay(run, windows)).toBe(3);
    expect(run.header.machines.map(({only_fluid, at_start}) => [only_fluid, at_start.output]))
        .toEqual([0, 0, 0, 200, 0, 0, 100, 200, 100].map(output => [output > 0, output]));
    // a foundry that is not full, or another machine that is not empty, is not the start the simulator has
    const machines = run.header.machines.map(machine => ({...machine, at_start: {...machine.at_start, output: 40}}));
    expect(setupProblems({...run, header: {...run.header, machines}}, 14 * PERIOD)).toHaveLength(9);
    const cycles = cyclesOf(run);
    expect(cycles.map(({output}) => output)).toEqual(Array.from({length: 14}, () => HAND));
    expect(cycles[0].taken).toEqual({1: 0, 2: HAND, 8: 0});
    expect(missesOf(cycles)).toEqual({misses: [], short: 0});
});

test("a clock that stands still in its first ticks is read all the same", async () => {
    const run = parseLongRun(await probed({cycles: 12, late: 4}));
    expect(setupProblems(run, 12 * PERIOD)).toEqual([]);
    expect(enableDelay(run, windows)).toBe(3);
    // the windows a tick to the side are not this clock's at any delay a circuit has, or not at the same one
    expect(enableDelay(run, new Map([[2, new Set([1])], [8, windows.get(8)!], [1, new Set()]]))).toBeUndefined();
});

test("the count of the clock and the delay are those of a recorded game", () => {
    const folder = path.join(__dirname, "fixtures", "lpd-short-period");
    const {samples}: {samples: {phase: number; inputs: Record<string, {enabled: boolean}>}[]} = readCommittedJson(path.join(folder, "game-recording.json.zst"));
    const text = fs.readFileSync(path.join(folder, "two-stage-short-clock.blueprint.txt"), "utf8").trim();
    const {blueprint} = JSON.parse(inflateSync(Buffer.from(text.slice(1), "base64")).toString()) as {blueprint: {entities: {entity_number: number;
        control_behavior?: {decider_conditions?: {conditions: {constant: number}[]}}}[]}};
    // the decider of inserters 4 and 7, and that of inserter 1: pairs of the first and the last value of the clock each window holds
    const windowOf = (decider: number) => {
        const {conditions} = blueprint.entities.find(it => it.entity_number === decider)!.control_behavior!.decider_conditions!;
        return new Set(Array.from({length: conditions.length / 2}, (_, i) => [conditions[2 * i].constant, conditions[2 * i + 1].constant])
            .flatMap(([first, last]) => Array.from({length: last - first + 1}, (_, k) => first + k - 1)));
    };
    const works = (id: number) => (row: number) => samples[row].inputs[id].enabled;
    expect(delayOf(samples.map(({phase}) => phase), [{works: works(4), window: windowOf(5)}, {works: works(7), window: windowOf(5)}, {works: works(1), window: windowOf(6)}])).toBe(3);
});

test("a hand kept for a whole window cycle is one missing hand", async () => {
    const cycles = cyclesOf(parseLongRun(await probed({cycles: 16, missed: [12]})));
    expect(cycles.slice(10, 14).map(({output, output_hand}) => [output, output_hand])).toEqual([[16, 0], [0, 16], [16, 0], [16, 0]]);
    expect(missesOf(cycles)).toEqual({misses: [12], short: HAND});
});

test("a hand over two window cycles is no miss, and one missing hand shared by two is one", () => {
    const of = (outputs: number[]) => missesOf(outputs.map((output, i) => ({cycle: i + 1, output})), 1);
    expect(of([16, 12, 20, 16])).toEqual({misses: [], short: 0});
    expect(of([20, 12, 16])).toEqual({misses: [], short: 0});
    expect(of([16, 4, 12, 16])).toEqual({misses: [2], short: HAND});
    expect(of([16, 12, 4, 16, 0, 16])).toEqual({misses: [2, 5], short: 2 * HAND});
    expect(of([20, 12, 0, 16])).toEqual({misses: [3], short: HAND});
    // no whole hand: named by what is short, not as a miss
    expect(of([16, 15, 16])).toEqual({misses: [], short: 1});
    expect(of([16, 16, 12])).toEqual({misses: [], short: 4});
});

test("a belt the hand has just emptied is no lack of coal, a hand that waits for more is", () => {
    // the first turn of the coal inserter in the game: the last coal fills the hand
    expect(ticksWithoutCoal([8, 4, 4, 0, 0, 0, 4, 8], [0, 4, 8, 12, 16, 16, 16, 0])).toEqual([]);
    expect(ticksWithoutCoal([8, 4, 0, 0, 0, 4, 4, 0], [0, 4, 8, 8, 8, 8, 12, 16])).toEqual([3, 4, 5]);
    expect(ticksWithoutCoal([0, 0, 4, 4], [0, 0, 0, 4])).toEqual([1, 2]);
});

test("a build without coal is a setup problem", async () => {
    const run = parseLongRun(await probed({cycles: 12})), coal = run.header.columns.indexOf("coal_on_belt");
    const rows = run.rows.map((row, i) => row.map((value, column) => column === coal && i >= 100 && i < 105 ? 0 : value));
    expect(setupProblems({...run, rows}, 12 * PERIOD)).toEqual(["5 ticks in which the coal inserter had no coal to take"]);
});

test("a build without power ends the run in its third tick", async () => {
    const run = parseLongRun(await probed({cycles: 14, unpowered: true}));
    expect(run.ended).toBe(3);
    expect(run.reason).toContain("entities without power");
});
