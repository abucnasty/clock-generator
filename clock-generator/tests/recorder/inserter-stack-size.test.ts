import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { LuaFactory } from "wasmoon";

const DESCRIBE = "scripts/describe";
const RECORDER = path.resolve(__dirname, "../../../clock-generator-recorder");

it("exports the hand the game uses for an inserter whose stack size override is above what research allows", async () => {
    const factory = new LuaFactory();
    for (const file of fs.readdirSync(path.join(RECORDER, DESCRIBE))) {
        await factory.mountFile(`__clock-generator-recorder__/${DESCRIBE}/${file}`, fs.readFileSync(path.join(RECORDER, DESCRIBE, file), "utf8"));
    }
    const lua = await factory.createEngine();
    try {
        const stack_size = lua.doStringSync(`
            defines = {direction = {north = 0, east = 4, south = 8, west = 12}}
            local extraction = require("__clock-generator-recorder__.scripts.describe.extraction")
            local inserter = {
                valid = true, type = "inserter", name = "stack-inserter", unit_number = 1,
                prototype = {}, quality = {name = "normal"}, use_filters = false,
                position = {x = 0.5, y = 0.5}, pickup_position = {x = 0.5, y = -0.5}, drop_position = {x = 0.5, y = 1.7},
                surface = {find_entities_filtered = function() return {} end},
                inserter_stack_size_override = 16, inserter_target_pickup_count = 5,
            }
            local inserters = extraction.extract_all_entities({inserter}).inserters
            assert(#inserters == 1, "the inserter is not in the export")
            return inserters[1].stack_size
        `);
        expect(stack_size).toBe(5);
    } finally {
        lua.global.close();
    }
});
