import path from "node:path";
import {expect, test} from "vitest";
import {decompressed} from "../../../committed-data.cjs";
import {long_run_fixture, parseLongRun} from "../../builds/productivity-module-80-chest-chain-long-run";
import {columnsOf, longRunOf} from "./columns";

test.each(["selected", "control"])("a long run kept by column is the same run: the %s clock", name => {
    const run = parseLongRun(decompressed(path.join(long_run_fixture, `${name}-clock.jsonl.zst`)));
    const read = longRunOf(JSON.parse(JSON.stringify(columnsOf(run))));
    // as text: a comparison value by value of two million numbers takes long
    expect(JSON.stringify(read.rows) === JSON.stringify(run.rows)).toBe(true);
    expect({...read, rows: []}).toEqual({...run, rows: []});
});

test("a row that lacks a column is refused", () => {
    const run = {header: {columns: ["tick", "clock"]}, rows: [[1, 1], [2]], ended: 2, reason: "complete"} as unknown as Parameters<typeof columnsOf>[0];
    expect(() => columnsOf(run)).toThrow("A row does not hold the 2 columns of the header");
});
