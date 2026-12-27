import path from "path";
import {expect, test} from "vitest";
import {ConfigSchema} from "../../../../src/config";
import {decompressed, writeCommitted} from "../../../committed-data.cjs";
import {joinCells} from "./join-cells";

const CELLS = joinCells();

test("each cell is a config that the generator takes, with its lines", () => {
    expect(CELLS.map(({run}) => run).filter(run => run === "joins-turbo")).toHaveLength(45);
    expect(CELLS).toHaveLength(82);
    for (const {name, config} of CELLS) expect(ConfigSchema.safeParse(config).error?.issues, name).toBeUndefined();
});

/**
 * The core's test (build/output_belt_join_cells_tests.rs) runs these cells and sets its hands against the recordings. Write the file again:
 *
 *   JOIN_CELLS_WRITE=1 npm test -- tests/game/mechanics/belt-drop-timing/join-cells.test.ts
 */
test("the core's file has these cells", () => {
    const file = path.join(__dirname, "join-cells.json.zst"), text = `[\n${CELLS.map(cell => JSON.stringify(cell)).join(",\n")}\n]\n`;
    if (process.env.JOIN_CELLS_WRITE === "1") writeCommitted(file, text);
    expect(decompressed(file) === text, "run this file with JOIN_CELLS_WRITE=1").toBe(true);
});
