"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { compareImport } = require("./judge.cjs");
const reference = require("./reference.json");
const data = require("../../resources/data-filtered.json");

const engine = path.resolve(__dirname, "../..");
const research = {
    profile: "No research",
    template: "no-research",
    bonuses: { mining_drill_productivity_bonus: 0, inserter_stack_size_bonus: 0,
        bulk_inserter_capacity_bonus: 0, belt_stack_size_bonus: 0, recipes: {} },
};

function verifiedFixtures() {
    const { encodeBlueprintFileBrowser, FactorioDataService, importBlueprint } = require("../../dist/browser");
    FactorioDataService.initialize(data);
    return reference.chains.map(chain => {
        const source = require(path.join(engine, "src/import/fixtures/fluid-rate", chain.name + ".json"));
        const result = importBlueprint(encodeBlueprintFileBrowser(source), { research, answers: {} }, data);
        assert.equal(result.kind, "build", `${chain.name} fixture import`);
        assert(result.fluid_topology, `${chain.name} fixture has no imported fluid topology`);
        compareImport(reference, chain, result.fluid_topology);
        return { name: chain.name, blueprint: source.blueprint, topology: result.fluid_topology };
    });
}

function probeSource(fixtures) {
    const input = JSON.stringify({
        chains: fixtures.map(({ name, blueprint }) => ({ name, blueprint })),
        control: reference.control,
        settled_after: reference.settled_after,
    });
    assert(!input.includes("]====]"), "The fixture contains the Lua string delimiter");
    const probe = fs.readFileSync(path.join(__dirname, "probe.lua"), "utf8");
    return `local fixture = helpers.json_to_table([====[${input}]====])\n${probe}`;
}

if (require.main === module) {
    const [graph, lua] = process.argv.slice(2);
    assert(graph && lua && process.argv.length === 4, "Usage: node fixture.cjs <static-output.json> <composed-probe.lua>");
    const fixtures = verifiedFixtures();
    fs.writeFileSync(graph, JSON.stringify(fixtures, null, 2) + "\n", { flag: "wx" });
    fs.writeFileSync(lua, probeSource(fixtures), { flag: "wx" });
    for (const { name, topology } of fixtures) {
        const [segment] = topology.segments;
        console.log(`${name}: ${segment.id}, ${segment.storage.length} storage members, ${segment.capacity.volume} units, ${topology.machines.length} unresolved recipe boxes`);
    }
}

module.exports = { engine, reference, verifiedFixtures, probeSource };
