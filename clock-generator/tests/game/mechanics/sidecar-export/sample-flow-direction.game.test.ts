import { REPOSITORY_ROOT } from "../../helpers/fixture-paths";
import { config_paths } from "../../../../src/config/config-paths";
import fs from "fs";
import os from "os";
import path from "path";
import { expect, test } from "vitest";
import { recordInFactorio } from "../../../../src/harness/factorio-harness";

// Factorio permits require only while parsing control.lua. Load the same sources of the recorder's describing Lua into test-local closures.
const modules = ["types", "helpers", "pickup-supply", "drop-merge", "suggested-target", "extraction", "export"];
const capture_modules = `local capture_modules, require = {}, nil
require = function(name) return assert(capture_modules[name], name) end
` + modules.map(name => {
    const source = fs.readFileSync(path.join(REPOSITORY_ROOT, `clock-generator-recorder/scripts/describe/${name}.lua`), "utf8");
    return `capture_modules["__clock-generator-recorder__.scripts.describe.${name}"] = (function()\n${source}\nend)() or true\n`;
}).join("");

// the scaffold's entities, kept to the types of the tool's filters, exported as the Sidecar exports them
const EXPORT = `
local entities, surface = ...
local extraction = require("__clock-generator-recorder__.scripts.describe.extraction")
local export = require("__clock-generator-recorder__.scripts.describe.export")
local filters = {}
for _, type in ipairs({"assembling-machine", "furnace", "mining-drill", "lab", "inserter", "transport-belt", "underground-belt", "splitter", "linked-belt", "loader", "loader-1x1", "container", "logistic-container", "infinity-container", "linked-container", "car", "cargo-wagon", "rocket-silo"}) do filters[type] = true end
local selected = {}
for _, entity in pairs(entities) do if entity.valid and filters[entity.type] then table.insert(selected, entity) end end
helpers.write_file("sample-flow.json", helpers.table_to_json(export.to_table(extraction.extract_all_entities(selected, game.forces.player))), false)
`;

interface ExportedBelt { flow_direction?: number; lanes: { ingredient: string }[] }

/**
 * Builds of one copy whose belt turns between the piece an inserter picks up from and the run past the copies: the
 * pickup piece faces south and the belt then goes east into an underground entrance. Without a copy spacing the export
 * states no flow for that belt. `items`: the items of the belt's lanes.
 */
const SAMPLES: { name: string; scaffold: string; items: string[] }[] = [
    { name: "advanced circuit, coal", scaffold: path.join(path.dirname(config_paths.ADVANCED_CIRCUIT_240), "advanced-circuit.scaffold"), items: ["coal", "coal"] },
    { name: "inserter crafting, one copy, circuits", scaffold: config_paths.INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK.replace(/\.json$/, ".scaffold"),
        items: ["electronic-circuit", "electronic-circuit"] },
];

for (const sample of SAMPLES) {
    test(`Sidecar states no flow for a belt of one copy that turns past its pickup: ${sample.name}`, async context => {
        const factorio = process.env.FACTORIO_PATH;
        const save = process.env.FACTORIO_HARNESS_SAVE;
        context.skip(!factorio || !save || !fs.existsSync(save), "Factorio harness is not configured");
        const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "sidecar-sample-flow-"));
        try {
            await recordInFactorio({
                factorio: factorio!, save: save!,
                blueprint: fs.readFileSync(sample.scaffold, "utf8").trim(),
                out: path.join(scratch, "capture.json"), ticks: 60, warmup_ticks: 600, settle_ticks: 0,
                seed: [], unclocked: true, game_speed: 1000, watch: false, timeout_seconds: 300, log() {},
                work_dir: scratch, lua: capture_modules + EXPORT,
            });
            const exported = JSON.parse(fs.readFileSync(path.join(scratch, "script-output", "sample-flow.json"), "utf8")) as { belts: ExportedBelt[] };
            const belts = exported.belts.filter(belt => belt.lanes.map(lane => lane.ingredient).join("|") === sample.items.join("|"));
            expect(belts.map(belt => belt.flow_direction ?? null)).toEqual([null]);
        } finally {
            fs.rmSync(scratch, { recursive: true, force: true });
        }
    }, 600_000);
}
