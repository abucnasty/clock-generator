import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { LuaFactory } from "wasmoon";

const DESCRIBE = "scripts/describe";
const RECORDER = path.resolve(__dirname, "../../../clock-generator-recorder");

it("exports the hand the game uses for each inserter, and warns where a larger stack size is set on it", async () => {
    const factory = new LuaFactory();
    for (const file of fs.readdirSync(path.join(RECORDER, DESCRIBE))) {
        await factory.mountFile(`__clock-generator-recorder__/${DESCRIBE}/${file}`, fs.readFileSync(path.join(RECORDER, DESCRIBE, file), "utf8"));
    }
    const lua = await factory.createEngine();
    try {
        const exported = lua.doStringSync(`
            defines = {direction = {north = 0, east = 4, south = 8, west = 12}}
            local extraction = require("__clock-generator-recorder__.scripts.describe.extraction")
            local export = require("__clock-generator-recorder__.scripts.describe.export")
            local function inserter(unit_number, override)
                return {
                    valid = true, type = "inserter", name = "stack-inserter", unit_number = unit_number,
                    prototype = {}, quality = {name = "normal"}, use_filters = false, direction = 0,
                    position = {x = 0.5, y = 0.5}, pickup_position = {x = 0.5, y = -0.5}, drop_position = {x = 0.5, y = 1.7},
                    surface = {find_entities_filtered = function() return {} end},
                    inserter_stack_size_override = override, inserter_target_pickup_count = 5,
                }
            end
            local result = extraction.extract_all_entities({inserter(1, 5), inserter(2, 16)})
            -- the export takes only an inserter with a known entity at both ends
            result.unit_number_to_id[9] = 1
            for _, row in ipairs(result.inserters) do
                row.source, row.sink = {type = "machine", unit_number = 9}, {type = "machine", unit_number = 9}
            end
            return export.to_table(result)
        `);
        expect(exported.inserters.map((row: { stack_size: number }) => row.stack_size)).toEqual([5, 5]);
        expect(exported.stack_size_warnings).toEqual([{ inserter_id: 2, override: 16, stack_size: 5 }]);
    } finally {
        lua.global.close();
    }
});
