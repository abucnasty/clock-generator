import {readFile} from "node:fs/promises";
import path from "node:path";
import {describe, expect, it} from "vitest";
import {LuaFactory} from "wasmoon";
import {judgeBaseline} from "./run-judgement";

// A clock of 324 ticks whose final machine finishes 48 batches of 12 products a cycle (576: 6,400 a minute). A minute is 11 cycles
// and 36 ticks, so the trailing minute is 6,336 and the batches of the last 36 ticks: 4 of them (6,384) where the clock stands at
// 1 to 4, 6 of them (6,408) where it stands at 5, and never more than 6. The batches of a cycle, at these ticks of it:
const PERIOD = 324;
const OFFSETS = [4, 4, 13, 20, 26, 33, 40, 46, 53, 59, 66, 73, 79, 86, 93, 99, 106, 113, 119, 126, 132, 139, 146, 152, 159, 166,
    172, 179, 185, 192, 199, 205, 212, 219, 225, 232, 239, 245, 252, 258, 265, 272, 278, 285, 293, 301, 309, 317];
const FULL = OFFSETS.map(() => 12);
// one product less in the batch at tick 13: 575 a cycle, at most 72 in 36 ticks, so at most 6,325 + 72 = 6,397 a minute
const SHORT = OFFSETS.map((_, k) => k === 2 ? 11 : 12);

function made(sizes: number[], t: number) {
    const per_cycle = sizes.reduce((sum, size) => sum + size, 0);
    const within = OFFSETS.reduce((sum, offset, k) => offset <= t % PERIOD ? sum + sizes[k] : sum, 0);
    return Math.floor(t / PERIOD) * per_cycle + within;
}

// helpers/lua/steady.lua run tick by tick in Lua against a stub of the game: one final machine with a constant output stock of
// 5, the clock standing at (tick mod 324) + 1, and no disturbance
async function runSteady(sizes: number[]) {
    const factory = new LuaFactory();
    await factory.mountFile("steady.lua", await readFile(path.join(__dirname, "lua/steady.lua")));
    const lua = await factory.createEngine();
    try {
        return lua.doStringSync(`
            local offsets, sizes, period = {${OFFSETS.join(", ")}}, {${sizes.join(", ")}}, ${PERIOD}
            local per_cycle, within = 0, {}
            for at = 0, period - 1 do within[at] = 0 end
            for k, offset in ipairs(offsets) do
                per_cycle = per_cycle + sizes[k]
                for at = offset, period - 1 do within[at] = within[at] + sizes[k] end
            end
            local handler
            game = {tick = 0}
            script = {on_nth_tick = function(_, f) handler = f end}
            helpers = {write_file = function() end, table_to_json = function() return "" end}
            capture = {clock_value = function() return game.tick % period + 1 end}
            local output = {get_item_count = function() return 5 end}
            local machine = {products_finished = 0, get_output_inventory = function() return output end}
            local report = {}
            dofile("steady.lua").run({
                finals = {{entity = machine, worth = 1, unit_number = 1, recipe = "r", item = "i"}},
                clock = {}, expected = 6400, steady_bound = 14000, report = report, output = "run.json",
            })
            while handler ~= nil and game.tick < 20000 do
                game.tick = game.tick + 1
                machine.products_finished = (game.tick // period) * per_cycle + within[game.tick % period]
                handler()
            end
            return report.protocol
        `) as Parameters<typeof judgeBaseline>[0];
    } finally {
        lua.global.close();
    }
}

describe("steady.lua: steady state at any place of the clock", () => {
    it("has the trailing minute below the target where the clock stands at 1 and above it where it stands at 5", () => {
        const trailing = (t: number) => made(FULL, t) - made(FULL, t - 3600);
        expect([0, 1, 2, 3].map(offset => trailing(30 * PERIOD + offset))).toEqual([6384, 6384, 6384, 6384]);
        expect(trailing(30 * PERIOD + 4)).toBe(6408);
        expect(Math.max(...Array.from({length: PERIOD}, (_, offset) => made(SHORT, 30 * PERIOD + offset) - made(SHORT, 30 * PERIOD + offset - 3600)))).toBe(6397);
    });

    it("meets steady state where the clock stands at 37, and the baseline holds the target", async () => {
        const protocol = await runSteady(FULL);
        // the first tick with 11 cycles of trailing minutes before it (3,600 + 3,564) and 6 batches in its last 36 ticks
        expect(protocol.steady).toBe(7164);
        expect(protocol.result).toBe("holds");
        expect(protocol.ended).toBe(10764);
        expect(judgeBaseline(protocol, 6400 / 60).baseline).toMatchObject({meets: true,
            measured: {ticks: 3564, items: 6336, stock_start: 5, stock_end: 5, net: 6336}});
    });

    it("meets no steady state where the clock makes one product a cycle less than the target", async () => {
        const protocol = await runSteady(SHORT);
        expect(protocol.steady).toBeUndefined();
        expect(protocol.result).toBe("no steady state within 14000 ticks");
    });
});
