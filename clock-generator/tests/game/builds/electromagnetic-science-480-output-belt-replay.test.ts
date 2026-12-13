import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { expect, test } from "vitest";
import { JoinModel } from "../../../src/entities/belt/join/join-model";
import { inputsOf } from "../mechanics/belt-join/recording";
import { EM480, em480Fixture } from "./electromagnetic-science-480-clock-fixtures";
import { EM480_REPLAY, type Em480Replay, replayLayout, replayRows } from "./electromagnetic-science-480-output-belt-replay";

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

test("reads the belt log without shifting positions or collapsing stacks", async () => {
    const {mapping, config} = await em480Fixture();
    const layout = replayLayout(config);
    expect(replayRows("0|\n1|1,2,2,19;1,1,1,128;1,1,3,64\n", mapping.belts, layout)).toEqual([
        [], [0, 64, 0, 128, 1, 19],
    ]);
    expect(() => replayRows("0|\n0|\n", mapping.belts, layout)).toThrow("Missing or repeated output belt tick 1");
});

const recording = path.join(__dirname, EM480_REPLAY);
test.skipIf(!fs.existsSync(recording))("replays every stack from empty belts against the Factorio 2.1.24 recording", async () => {
    const {config, graph} = await em480Fixture();
    const layout = replayLayout(config);
    const fixture = JSON.parse(zlib.zstdDecompressSync(fs.readFileSync(recording)).toString("utf8")) as Em480Replay;
    expect(fixture).toMatchObject(layout);
    expect(fixture.rows).toHaveLength(EM480.stagedTicks + 1);
    expect(fixture.rows[0]).toEqual([]);
    expect(fixture.put_ons.length).toBeGreaterThan(0);
    const drops = new Set(graph.drops.map(drop => drop.line));
    for (const [tick, line, position, time] of fixture.put_ons) {
        if (tick <= 0 || tick > EM480.stagedTicks || !drops.has(line) || position < 0 || time !== "after-movement") {
            throw new Error(`Unexpected put-on at tick ${tick} on ${line}, position ${position}, timing ${time}`);
        }
    }
    const output = new JoinModel({
        lines: graph.lines.map(({id, length, feeds, end}) => ({id, length, feeds, end})),
        side_loads: graph.side_loads.map(({sender, receiver, side, onto}) => ({sender, receiver, lane: side, entity: onto})),
    });
    const index = new Map(layout.lines.map((line, i) => [line.id, i]));
    const inputs = inputsOf(fixture.put_ons.map(([tick, line, position]) => [tick, line, position, 1]), []);
    for (const [t, game] of fixture.rows.entries()) {
        output.tick(inputs.get(t) ?? {});
        const model = output.stacks().map(stack => [index.get(stack.line)!, stack.position])
            .sort((a, b) => a[0] - b[0] || a[1] - b[1]).flat();
        if (model.length !== game.length || model.some((value, i) => value !== game[i])) {
            const named = (row: number[]) => row.flatMap((value, i) => i % 2 === 0 ? [`${layout.lines[value].id}@${row[i + 1]}`] : []);
            expect(named(model), `tick ${t}`).toEqual(named(game));
        }
    }
});
