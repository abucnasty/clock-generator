"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { deflateSync, inflateSync } = require("node:zlib");
const { fileHash, read, write } = require("./prepare.cjs");
const { VERSION, BUILD, SETUP,
    WITNESS_CIRCUIT_TICKS, WITNESS_RELEASE_COUNTER, witnessLaunch, rotateClock } = require("./protocol.cjs");
const fixture = require("../../src/import/fixtures/fluid-rate/iron.json");
const reference = require("../fluid-capacity/reference.json").chains.find(chain => chain.name === "iron");

const hashes = {
    "sweep-67": {
        clock: "d7ec3a87aeeea3b4d552b925781cee5b4e5af987f35b4e941e4188db3d549d50",
        config: "fa3cb0d92c501bfdf9045d31edf13b9a45daff8d0ffb76705082e3a5d27accd5",
        scaffold: "96cc981031f05eee6ad2efeaa9a96c6349c712b9c979d3f22d0954e7eeadc3ed",
    },
    "over-limit": {
        clock: "b3eb0bee543cfaa6355934823b8de53a81f721b1a038d4d482636cf80a005eee",
        config: "9f08cc045a9e7f426a178ba775cd1fbd8fe403c1188a69eae108015da6e06214",
        scaffold: "a244a6e46e16bc31fe97d6da509aa156490d750f120c0eb90c78a18bb249cba5",
    },
    "hand-6": {
        clock: "aefc85962fbde81720685c9999cdb115217d2ac6da046d6a0638ffb85525721b",
        config: "499bce75faa9f8efc377162e9064fe2dadba1d03fe5ac62f5cf956dcf646f04c",
        scaffold: "09ae32d93fd27b221f80abb08364a287b3d21b956e3841efe878d93562072532",
    },
    "sweep-208": {
        clock: "ab3a5c343daeaf33e33d96f2b5996a900e080585961caf9d140c43362e47ac68",
        config: "2c97db0bf6275932194babf0a6a6110340f718ac825843d21d59413dec6ed3ad",
        scaffold: "23c777dfd62aadc2a0a3df99dacbf9b277d85f1c9ebb87b5d80ec3141a75ae81",
    },
};

function decode(encoded) {
    assert(encoded.startsWith("0"), "Expected a Factorio blueprint string");
    return JSON.parse(inflateSync(Buffer.from(encoded.slice(1), "base64")));
}

function prepare(input, output, launch) {
    const { cells: plannedCells, observation_ticks, clock_head } = witnessLaunch(launch);
    const expected = {
        port: connectedPort(30), melter_port: connectedPort(10),
        members: reference.segment.storage.map(({ entity_number, volume }) => ({ entity_number, capacity: volume })),
        capacity: reference.segment.volume, links: reference.segment.links, melter_capacity: 2250, caster_capacity: 220,
    };
    let research;
    const cells = plannedCells.map(cell => {
        const prefix = path.join(input, cell.export);
        const files = { clock: prefix + "-clock.json", config: prefix + ".json", scaffold: prefix + ".scaffold" };
        for (const [role, file] of Object.entries(files)) {
            assert.equal(fileHash(file), hashes[cell.id][role], `Pinned ${cell.id} ${role}`);
        }
        const config = read(files.config), exported = read(files.clock);
        assert.deepEqual(config.setpoint.item, { name: "molten-iron", quality: "normal" });
        assert.equal(config.setpoint.copies, 1);
        assert.equal(config.setpoint.items_per_second, cell.target);
        assert.equal(exported.selected.items_per_second, cell.target);
        assert.equal(exported.window_cycle_ticks, cell.period);
        assert.equal(exported.counted_ticks, cell.period);
        assert.equal(exported.subtick, null);
        const ore = config.inserters.find(arm => arm.id === 1);
        assert.deepEqual([ore.prototype, ore.stack_size], [cell.prototype, cell.hand]);
        const calcite = config.inserters.find(arm => arm.id === 2);
        const calciteHand = cell.calcite_hand ?? 1;
        assert.deepEqual([calcite.prototype, calcite.stack_size], ["bulk-inserter", calciteHand]);
        research ??= config.research.bonuses;
        assert.deepEqual(config.research.bonuses, research);

        const blueprint = decode(fs.readFileSync(files.scaffold, "utf8").trim()).blueprint;
        const expectedBlueprint = structuredClone(fixture.blueprint);
        Object.assign(expectedBlueprint.entities.find(entity => entity.entity_number === 40),
            { name: cell.prototype, override_stack_size: cell.hand });
        expectedBlueprint.entities.find(entity => entity.entity_number === 42).override_stack_size = calciteHand;
        assert.deepEqual(blueprint, expectedBlueprint, "Witness scaffold must preserve the iron chain");
        // Keep the plate hand at 5 when the ore arm needs a higher force bonus.
        blueprint.entities.find(entity => entity.entity_number === 44).override_stack_size = 5;
        assert.deepEqual(exported.schedule.inserter_combinators.flatMap(combinator => combinator.inserter_ids).sort(), [1, 2]);

        const wrapper = decode(exported.blueprint);
        const wired = wrapper.blueprint.entities.flatMap(entity => entity.tags?.clock_generator_inserters ?? []);
        assert.deepEqual(wired.sort(), [1, 2], "Blueprint tags must wire the two feed arms");
        wrapper.blueprint = rotateClock(wrapper.blueprint, cell.period, cell.offset + WITNESS_RELEASE_COUNTER);
        const clock = "0" + deflateSync(JSON.stringify(wrapper)).toString("base64");
        return { ...cell, blueprint, clock };
    });
    const plan = {
        mode: "witness", launch, metal: "iron", version: VERSION, build: BUILD, clock_head,
        setup_ticks: SETUP, circuit_ticks: WITNESS_CIRCUIT_TICKS, release_counter: WITNESS_RELEASE_COUNTER,
        observation_ticks, expected, research, scheduled: [1, 2],
        blueprint: fixture.blueprint, cells,
    };
    const argument = JSON.stringify(plan);
    assert(!argument.includes("]====]"), "Lua delimiter in recording inputs");
    const probe = fs.readFileSync(path.join(__dirname, "probe.lua"), "utf8");
    fs.mkdirSync(output);
    write(path.join(output, "plan.json"), plan);
    write(path.join(output, "input-hashes.json"), Object.fromEntries(plannedCells.map(({ id }) => [id, hashes[id]])));
    fs.writeFileSync(path.join(output, "probe.generated.lua"), `local plan = helpers.json_to_table([====[${argument}]====])\n${probe}`, { flag: "wx" });
}

function connectedPort(id) {
    const { position, direction } = reference.machines.find(machine => machine.entity_number === id).box.ports
        .find(port => port.connected_to === 20);
    return { position, direction };
}

if (require.main === module) {
    const [input, output, launch] = process.argv.slice(2);
    assert(input && output && launch, "Usage: node prepare-witness.cjs <witness export directory> <fresh output directory> <sweep-67|over-limit|hand-6|sweep-208>");
    prepare(input, output, launch);
}
