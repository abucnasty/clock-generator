"use strict";

const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { CLOCK_HEAD, CONTROL, HEALTHY, SETUP, PERIOD, TARGET, COUNTS, VERSION, BUILD } = require("./protocol.cjs");
const { cells: threshold_cells } = require("./threshold-plan.cjs");
const { compareImport } = require("../fluid-capacity/judge.cjs");
const reference = require("../fluid-capacity/reference.json");

const engine = path.resolve(__dirname, "../..");
const data = require("../../resources/data-filtered.json");
const hashes = {
    iron: {
        config: "9f08cc045a9e7f426a178ba775cd1fbd8fe403c1188a69eae108015da6e06214",
        clock: "f3179640dbb9ce31c402a943dbac1ad70a491289c94c80a2e7c2561ac495fc14",
        prediction: "ec88b99a491e1b11701777ef923a10d63cc4bd0084fba39dfe01451b97cffbe3",
    },
    copper: {
        config: "732000fced80d00eff460c9a396a163776b4ac1d9011f7525e0064189a59aed5",
        clock: "ec413dc89508fc284f48d150cd2888cc845b385970ab8d32758eecbc49579f19",
        prediction: "9d5d66e22ce98c479ffe9e9be6ab34caa48726ac6a2c217446ba3e9b79c8bed1",
    },
};

const sha256 = data => createHash("sha256").update(data).digest("hex");
const fileHash = file => sha256(fs.readFileSync(file));
const read = file => JSON.parse(fs.readFileSync(file, "utf8"));
const write = (file, data) => fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\n", { flag: "wx" });

function timingOf(config, clock, prediction, metal) {
    const { recordSimulationTimeline } = require("../../dist/crafting/run-log/record-timeline");
    const native = prediction.stability_check.as_built;
    const timeline = recordSimulationTimeline({
        config, mode: "clock", window_cycle_ticks: PERIOD,
        terminal_swing_count: 0, windows: clock.clock_windows, settle_ticks: native.clock_tick_at_first_judged,
    });
    assert(timeline.end_tick === PERIOD && !timeline.truncated && timeline.copies === 1,
        "Model timing must cover the complete period for one copy");
    const caster = timeline.events.filter(event => event.entity_id === "machine:2");
    const starts = caster.filter(event => event.kind === "craft-start").map(event => event.tick);
    assert.equal(starts.length, COUNTS.caster_starts, "Model caster starts in the selected period");
    const output = caster.filter(event => event.kind === "produce" && event.item === `${metal}-plate`)
        .map(event => ({ tick: event.tick, plates: event.amount }));
    assert.equal(output.reduce((total, event) => total + event.plates, 0), COUNTS.plates, "Model plate payouts in the selected period");
    const melter_starts = timeline.events.filter(event => event.entity_id === "machine:1" && event.kind === "craft-start")
        .map(event => event.tick);
    assert.equal(melter_starts.length, COUNTS.melter_starts, "Model melter starts in the selected period");
    return { starts, output, melter_starts };
}

async function prepare(metal, input, output) {
    assert(Object.hasOwn(hashes, metal), "Expected iron or copper");
    const files = Object.fromEntries(Object.entries({ config: "", clock: "-clock", prediction: "-prediction" })
        .map(([role, suffix]) => [role, path.join(input, metal + suffix + ".json")]));
    for (const [role, file] of Object.entries(files)) assert.equal(fileHash(file), hashes[metal][role], `Pinned ${metal} ${role}`);
    const clock = read(files.clock), prediction = read(files.prediction);
    assert.equal(clock.window_cycle_ticks, PERIOD);
    assert.equal(clock.selected.items_per_second, TARGET);
    assert.equal(clock.selected.verdict, "stable");
    assert.equal(clock.selected.id, prediction.selected);
    assert.deepEqual(clock.clock_windows, prediction.windows);
    assert.equal(prediction.check.fluid_balance.period_ticks, PERIOD);
    const { FactorioDataService, encodeBlueprintFileBrowser, importBlueprint } = require("../../dist/browser");
    const { loadConfigFromFile } = require("../../dist/config/loader");
    require("../../dist/data/factorio-data-file");
    FactorioDataService.initialize(data);
    const config = await loadConfigFromFile(files.config);
    assert.deepEqual(config.setpoint.item, { name: `molten-${metal}`, quality: "normal" });
    assert.equal(config.setpoint.copies, 1);
    const source = require(path.join(engine, "src/import/fixtures/fluid-rate", metal + ".json"));
    const fixture = reference.chains.find(item => item.name === metal);
    const imported = importBlueprint(encodeBlueprintFileBrowser(source), { research: read(files.config).research, answers: {} }, data);
    assert.equal(imported.kind, "build");
    compareImport(reference, fixture, imported.fluid_topology);
    const topology = imported.fluid_topology;
    const [segment] = topology.segments;
    const connected = ({ boxes: [box] }) => {
        const { position, direction } = box.ports.find(port => topology.connections.some(link => [link.a, link.b].includes(port.id)));
        return { position, direction };
    };
    const checkedMachine = (id, capacity) => {
        const box = prediction.check.fluid_topology.machines.find(machine => machine.machine_id === id).boxes[0];
        assert.equal(box.capacity.volume, capacity, "Pinned clock prediction recipe box volume");
        return capacity;
    };
    const expected = {
        port: connected(topology.machines.find(machine => machine.entity_number === 30)),
        melter_port: connected(topology.machines.find(machine => machine.entity_number === 10)),
        members: segment.storage.map(member => ({ entity_number: member.entity_number, capacity: member.capacity.volume })),
        capacity: segment.capacity.volume,
        melter_capacity: checkedMachine(1, 2250), caster_capacity: checkedMachine(2, 220),
        links: fixture.segment.links,
        ...timingOf(config, clock, prediction, metal),
    };
    const plan = {
        metal, period: PERIOD, target: TARGET, version: VERSION, build: BUILD, clock_head: CLOCK_HEAD,
        healthy_ticks: HEALTHY, control_ticks: CONTROL, setup_ticks: SETUP,
        clock: clock.blueprint, blueprint: source.blueprint,
        research: read(files.config).research.bonuses,
        scheduled: clock.schedule.inserter_combinators.flatMap(combinator => combinator.inserter_ids).sort(),
        expected, threshold_cells,
    };
    assert(threshold_cells.every(cell => cell.ticks <= plan.control_ticks), "Threshold cells must fit inside the draw control");
    assert.deepEqual(plan.scheduled, [1, 2], "Export wires the two feed arms. The plate arm is free.");
    const probe = fs.readFileSync(path.join(__dirname, "probe.lua"), "utf8");
    const argument = JSON.stringify(plan);
    assert(!argument.includes("]====]"), "Lua delimiter in recording inputs");
    fs.mkdirSync(output);
    write(path.join(output, "plan.json"), plan);
    write(path.join(output, "static-import.json"), topology);
    write(path.join(output, "input-hashes.json"), hashes[metal]);
    fs.copyFileSync(files.clock, path.join(output, "clock.json"), fs.constants.COPYFILE_EXCL);
    fs.copyFileSync(files.prediction, path.join(output, "prediction.json"), fs.constants.COPYFILE_EXCL);
    fs.writeFileSync(path.join(output, "probe.generated.lua"), `local plan = helpers.json_to_table([====[${argument}]====])\n${probe}`, { flag: "wx" });
}

if (require.main === module) {
    const [metal, input, output] = process.argv.slice(2);
    assert(metal && input && output, "Usage: node prepare.cjs <iron|copper> <clock evidence directory> <fresh output directory>");
    prepare(metal, input, output).catch(error => {
        console.error(error.stack);
        process.exitCode = 1;
    });
}

module.exports = { engine, fileHash, read, write };
