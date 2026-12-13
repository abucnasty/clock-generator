import { expect, test } from "vitest";
import { em480Fixture } from "./electromagnetic-science-480-clock-fixtures";
import { replayLayout, replayRows } from "./electromagnetic-science-480-output-belt-replay";

test("maps the scaffold's entities and all modeled transport lines from its north-west plant", async () => {
    const {mapping, graph} = await em480Fixture();
    expect(mapping.entities).toBe(441);
    expect(mapping.machines).toHaveLength(16);
    expect(mapping.machines[0]).toMatchObject({x: 0, y: 0});
    expect(mapping.supplies).toHaveLength(6);
    expect(mapping.voids.map(chest => chest.entity)).toEqual([440, 441]);
    expect(mapping.pipes.map(pipe => [pipe.fluid, pipe.x, pipe.y])).toEqual([
        ["electrolyte", -7.5, -2.5], ["holmium-solution", -7.5, 2.5],
    ]);
    expect(mapping.inserters.filter(arm => arm.role === "feeder").map(arm => arm.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(mapping.inserters.filter(arm => arm.role === "input").map(arm => arm.id)).toEqual(
        Array.from({length: 8}, (_, i) => [9 + 4 * i, 10 + 4 * i]).flat(),
    );
    expect(mapping.inserters.filter(arm => arm.role === "output").map(arm => arm.id)).toEqual(
        Array.from({length: 8}, (_, i) => [11 + 4 * i, 12 + 4 * i]).flat(),
    );
    expect(mapping.belts).toHaveLength(90);
    expect(new Set(mapping.belts.map(belt => `${belt.x},${belt.y}`)).size).toBe(90);
    const lines = mapping.belts.flatMap(belt => belt.lines.map(line => [belt.entity, line.id, line.index, line.length]));
    expect(new Set(lines.map(line => line[1])).size).toBe(212);
    expect(lines).toEqual(graph.lines.map(line => [line.entity, line.id, line.line, line.length]));
    expect(mapping.belts.filter(belt => belt.name === "turbo-loader").map(belt => belt.entity)).toEqual([438, 439]);
    expect(graph.terminal_lanes.map(lane => lane.line)).toEqual(["438/1", "438/2", "439/1", "439/2"]);
});

// The 212-line game capture is held as evidence pending the follow-up on underground exit update order.
// Ticks 0–125 and 713–1,760 match exactly. Four stacks first differ at lone exits on tick 126.
test("reads the belt log without shifting positions or collapsing stacks", async () => {
    const {mapping, config} = await em480Fixture();
    const layout = replayLayout(config);
    expect(replayRows("0|\n1|1,2,2,19;1,1,1,128;1,1,3,64\n", mapping.belts, layout)).toEqual([
        [], [0, 64, 0, 128, 1, 19],
    ]);
    expect(() => replayRows("0|\n0|\n", mapping.belts, layout)).toThrow("Missing or repeated output belt tick 1");
});
