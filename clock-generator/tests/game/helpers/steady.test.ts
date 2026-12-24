import {readFile} from "node:fs/promises";
import path from "node:path";
import {describe, expect, it} from "vitest";
import {LuaFactory} from "wasmoon";
import {judgeBaseline, runHolds} from "./run-judgement";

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

// helpers/lua/steady.lua run tick by tick in Lua against a stub of the game: one final machine and the clock standing at
// (tick mod 324) + 1. `stock` is the machine's output stock, a Lua expression of the tick `t` and of the ticks since the last
// release `since` (nil before one); each of the `losses` stops the machine from its start to its release
async function runSteady(sizes: number[], {stock = "5", losses = 0, cap = 54_000, expected = 6400}: {stock?: string; losses?: number; cap?: number; expected?: number} = {}) {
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
            local cut, released = false, nil
            local output = {get_item_count = function()
                local t, since = game.tick, released and game.tick - released
                return ${stock}
            end}
            local disturbances = {}
            for k = 1, ${losses} do
                disturbances[k] = {kind = "stop", start = function() cut = true end, release = function(t) cut, released = false, t end}
            end
            local machine = {products_finished = 0, get_output_inventory = function() return output end}
            local report = {}
            dofile("steady.lua").run({
                finals = {{entity = machine, worth = 1, unit_number = 1, recipe = "r", item = "i"}},
                clock = {}, expected = ${expected}, steady_bound = 14000, cap = ${cap}, disturbances = disturbances, report = report, output = "run.json",
            })
            local function made(t) return (t // period) * per_cycle + within[t % period] end
            machine.products_finished = made(0)
            while handler ~= nil and game.tick < 60000 do
                game.tick = game.tick + 1
                if not cut then machine.products_finished = machine.products_finished + made(game.tick) - made(game.tick - 1) end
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

// The output stock climbs through the baseline (32, 48, 64) and the loss empties it: at the tick of the recovery, 3,600 ticks or
// more after the release, it is back at 25 and still climbing, as in the runs of #691. The clock makes 6,400 a minute against a
// target of 6,300: a stock that climbs keeps some of what is made
describe("steady.lua: the output stock a loss leaves below the baseline's lowest (#691)", () => {
    const BASELINE = "since == nil and (t < 8000 and 32 or t < 9000 and 48 or 64)";
    const judged = async (after: string, options: {losses?: number; cap?: number} = {}) => {
        const protocol = await runSteady(FULL, {stock: `${BASELINE} or ${after}`, losses: 1, expected: 6300, ...options});
        const {baseline, stock} = judgeBaseline(protocol, 6300 / 60);
        const disturbances = protocol.disturbances as {kind: string; start: number; recovered?: number}[];
        return {protocol, stock, recovered: disturbances[disturbances.length - 1]?.recovered,
            holds: runHolds({result: protocol.result!, baseline, disturbances, stock})};
    };

    it("goes on until a stock that is still climbing back has settled, and holds", async () => {
        const {protocol, stock, recovered, holds} = await judged("math.min(69, 5 + since // 180)");
        expect(protocol.tail).toEqual({from: recovered, ticks: 14_400});
        expect(stock?.after?.stock[0]).toBeLessThan(32);
        expect(stock).toMatchObject({lowest: 32, end: 69, holds: true, after: {settled: {last: 69, falling: false}}});
        expect(stock!.after!.settled!.lowest).toBeGreaterThanOrEqual(32);
        expect(holds).toBe(true);
    });

    it("fails a stock that drains, and one that settles below the baseline's lowest", async () => {
        const drains = await judged("math.max(0, 28 - since // 1000)");
        expect(drains.stock).toMatchObject({lowest: 32, holds: false, after: {settled: {falling: true}}});
        expect(drains.holds).toBe(false);
        const lower = await judged("25");
        expect(lower.stock).toMatchObject({lowest: 32, end: 25, holds: false, after: {settled: {lowest: 25, falling: false}}});
        expect(lower.holds).toBe(false);
    });

    it("fails a stock that climbs back above the baseline's lowest and then drains", async () => {
        const {stock, holds} = await judged("since < 9000 and 5 + since // 180 or 55 - (since - 9000) // 1000");
        expect(stock).toMatchObject({lowest: 32, holds: false, after: {settled: {falling: true}}});
        expect(stock!.after!.settled!.lowest).toBeGreaterThan(32);
        expect(holds).toBe(false);
    });

    it("ends at the recovery, as before, where the stock is no lower than the baseline's lowest", async () => {
        const {protocol, stock, recovered, holds} = await judged("32");
        expect(protocol.tail).toBeUndefined();
        expect(protocol.ended).toBe(recovered);
        expect(stock).toEqual({lowest: 32, end: 32, holds: true});
        expect(holds).toBe(true);
    });

    it("ends at the recovery and fails where the cap leaves no room to go on", async () => {
        const {protocol, stock, recovered, holds} = await judged("math.min(69, 5 + since // 180)", {cap: 25_000});
        expect(protocol).toMatchObject({result: "holds", ended: recovered});
        expect(protocol.tail).toBeUndefined();
        expect(stock).toMatchObject({lowest: 32, holds: false});
        expect(holds).toBe(false);
    });

    it("does not go on after a run with no disturbance", async () => {
        const protocol = await runSteady(FULL, {stock: "t < 10760 and 32 or 25"});
        expect(protocol.tail).toBeUndefined();
        expect(protocol.ended).toBe(10_764);
    });
});
