"use strict";

const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");

function same(actual, expected, context) {
    assert(isDeepStrictEqual(actual, expected),
        `${context}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

function fields(actual, expected, keys, context) {
    for (const key of keys) same(actual[key], expected[key], `${context} ${key}`);
}

function list(value) {
    // Factorio's table_to_json emits {} for an empty Lua table.
    assert(Array.isArray(value) || isDeepStrictEqual(value, {}), "Expected a list from the capacity probe");
    return Array.isArray(value) ? value : [];
}

const placement = ["prototype", "quality", "position", "direction", "mirror"];
const profile = [...placement, "recipe", "recipe_quality", "crafting_speed", "productivity"];
const cardinal = { 0: [0, -1], 4: [1, 0], 8: [0, 1], 12: [-1, 0] };
const order = values => [...values].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
const boxId = (entity, index) => `${entity}:${index}`;
const portEntity = id => Number(id.split(":")[0]);

function checkCapacity(value, context) {
    assert(Number.isFinite(value) && value > 0, `${context}: missing box capacity or nonpositive reading (${value})`);
}

function inspectStorage(entity, expected, context) {
    fields(entity, expected, ["prototype", "quality"], context);
    const boxes = list(entity.boxes);
    same(boxes.map(box => box.index), [expected.index], `${context} storage indexes`);
    const [box] = boxes;
    checkCapacity(box.capacity, context);
    same(box.capacity, expected.volume, `${context} storage capacity`);
    assert(Number.isInteger(box.segment_id) && box.segment_id > 0, `${context}: missing runtime segment ID`);
    return box;
}

function checkLinks(box, expected, context) {
    const ports = list(box.ports).filter(p => p.target != null);
    same(order(ports.map(p => [p.target, p.target_index, p.kind])), order(expected), `${context} pipe connections`);
    same(order(list(box.neighbours).map(n => [n.entity_number, n.index])),
        order(expected.map(([entity, index]) => [entity, index])), `${context} neighbours`);
}

function checkMachine(entity, expected, chain, segmentId, context) {
    fields(entity, expected, profile, context);
    assert(Number.isFinite(entity.raw_productivity), `${context}: missing raw productivity bonus`);
    same(entity.solids, 0, `${context} solid inventory`);
    const boxes = list(entity.boxes);
    const index = expected.box.index;
    same(boxes.map(box => box.index), [index], `${context} active storage indexes`);
    const [box] = boxes;
    const boxContext = `${chain.name} ${boxId(entity.entity_number, index)} (${expected.recipe}, ${context})`;
    checkCapacity(box.capacity, boxContext);
    if (box.filter != null) same(box.filter, chain.fluid, `${boxContext} fluid filter`);
    if (box.segment_id != null) {
        same(box.segment_id, segmentId, `${boxContext} attached segment ID`);
        same(box.segment_capacity, chain.segment.volume, `${boxContext} attached segment capacity`);
    }
    const ports = list(box.ports);
    same(ports.length, expected.box.ports.length, `${boxContext} active port count`);
    for (const port of expected.box.ports) {
        const [dx, dy] = cardinal[port.direction];
        const { x, y } = port.position;
        const matches = ports.filter(p => isDeepStrictEqual(p.position, port.position)
            && isDeepStrictEqual(p.target_position, { x: x + dx, y: y + dy }));
        same(matches.length, 1, `${boxContext} port at (${x}, ${y}) facing ${port.direction}`);
        const [seen] = matches;
        same(seen.kind, "surface", `${boxContext} port kind`);
        same(seen.flow, expected.box.role, `${boxContext} port role`);
        same(seen.target ?? null, port.connected_to, `${boxContext} port target`);
        if (port.connected_to != null) {
            same(seen.segment_id, segmentId, `${boxContext} segment ID through #${seen.target}`);
            same(seen.segment_capacity, chain.segment.volume, `${boxContext} segment capacity through #${seen.target}`);
        }
    }
    return box;
}

function inspectChain(chain, observed, control, offset) {
    const label = `${chain.name} at +${offset} ticks`;
    const { machines, segment } = chain;
    const entities = list(observed.entities);
    const expectedEntities = [...machines, ...segment.storage, control];
    same(order(entities.map(e => e.entity_number)), order(expectedEntities.map(e => e.entity_number)), `${label} entities`);
    const get = number => entities.find(e => e.entity_number === number);
    const indexOf = (number) => {
        const entity = expectedEntities.find(e => e.entity_number === number);
        return entity.box?.index ?? entity.index;
    };
    for (const entity of entities) assert(Number.isInteger(entity.unit) && entity.unit > 0, `${label}: missing unit number`);
    const total = segment.storage.reduce((sum, row) => sum + row.volume, 0);
    const segmentContext = `${label} ${segment.id}`;
    same(segment.volume, total, `${segmentContext} sum of distinct storage members`);
    const storage = segment.storage.map(row => {
        const entity = get(row.entity_number);
        const context = `${label} #${row.entity_number}`;
        fields(entity, row, ["position", "direction"], context);
        return inspectStorage(entity, row, context);
    });
    const segmentId = storage[0].segment_id;
    for (const box of storage) {
        same(box.segment_id, segmentId, `${segmentContext} endpoint ID`);
        same(box.segment_capacity, total, `${segmentContext} endpoint volume`);
    }
    const boxes = machines.map(machine => checkMachine(get(machine.entity_number), machine, chain, segmentId,
        `${label} #${machine.entity_number}`));
    const controlEntity = get(control.entity_number);
    same(controlEntity.position, control.position, `${label} control position`);
    const controlBox = inspectStorage(controlEntity, control, `${label} control #${control.entity_number}`);
    same(controlBox.segment_capacity, control.volume, `${label} control segment volume`);
    for (const [i, entity] of expectedEntities.entries()) {
        const number = entity.entity_number;
        const links = segment.links.filter(([a, b]) => a === number || b === number).map(([a, b, kind]) => {
            const peer = a === number ? b : a;
            return [peer, indexOf(peer), kind];
        });
        checkLinks([...boxes, ...storage, controlBox][i], links, `${label} ${boxId(number, indexOf(number))}`);
    }
    return {
        capacities: boxes.map(box => box.capacity),
        rawProductivity: machines.map(machine => get(machine.entity_number).raw_productivity),
        segments: [segmentId, controlBox.segment_id],
        units: Object.fromEntries(entities.map(entity => [entity.entity_number, entity.unit])),
    };
}

function resolveCapacities(reference, capture) {
    for (const mod of ["base", "space-age", "quality"]) {
        same(capture.mods?.[mod], reference.game_version, `${mod} version`);
    }
    same(capture.game_build, reference.game_build, "Factorio build");
    const snapshots = list(capture.snapshots);
    same(snapshots.map(row => row.offset), [0, reference.settled_after], "Snapshot offsets");
    assert(Number.isInteger(snapshots[0].tick), "Missing placement tick");
    assert(reference.settled_after > 0 && reference.settled_after <= 120, "Settle window must be at most 120 ticks");
    const readings = snapshots.map(snapshot => {
        same(snapshot.tick - snapshots[0].tick, snapshot.offset, "Observed tick offset");
        same(order(list(snapshot.chains).map(row => row.name)), order(reference.chains.map(c => c.name)), "Observed chains");
        const chains = reference.chains.map(chain => inspectChain(chain,
            snapshot.chains.find(row => row.name === chain.name), reference.control, snapshot.offset));
        for (const key of ["segments", "units"]) {
            const values = chains.flatMap(chain => Object.values(chain[key]));
            same(new Set(values).size, values.length, `Distinct chain and control ${key} at +${snapshot.offset} ticks`);
        }
        return chains;
    });
    const ticks = snapshots.map(row => row.tick);
    const provenance = (reading, entityNumber) => ({ unit_number: reading.units[entityNumber], read_ticks: ticks });
    const chains = reference.chains.map((chain, i) => {
        const [initial, settled] = readings.map(reading => reading[i]);
        same(initial.units, settled.units, `${chain.name} unit identities at both ticks`);
        return {
            ...chain,
            machines: chain.machines.map((machine, j) => {
                const capacity = initial.capacities[j];
                const rawProductivity = initial.rawProductivity[j];
                const boxContext = `${chain.name} ${machine.recipe} ${boxId(machine.entity_number, machine.box.index)}`;
                same(settled.capacities[j], capacity, `${boxContext} settled box capacity`);
                same(settled.rawProductivity[j], rawProductivity, `${boxContext} settled raw productivity bonus`);
                return {
                    ...machine,
                    raw_productivity: rawProductivity,
                    box: { ...machine.box, volume: capacity, provenance: provenance(initial, machine.entity_number) },
                };
            }),
            segment: {
                ...chain.segment,
                storage: chain.segment.storage.map(member => ({
                    ...member, provenance: provenance(initial, member.entity_number),
                })),
            },
        };
    });
    return {
        ...reference,
        sources: {
            ...reference.sources,
            recipe_box_capacities: "LuaEntity.get_fluid_capacity at both ticks in the trace, with the exact recipe and port profile",
            raw_productivity: "LuaEntity.productivity_bonus at both ticks in the trace, as a fraction",
            live_segment_confirmation: "LuaEntity.get_fluid_segment_id and get_fluid_segment_capacity on each storage member and through each foundry's connected port",
        },
        observed_ticks: ticks,
        chains,
        control: {
            ...reference.control,
            provenance_by_chain: Object.fromEntries(chains.map((chain, i) =>
                [chain.name, provenance(readings[0][i], reference.control.entity_number)])),
        },
    };
}

function compareImport(reference, chain, topology) {
    const { segment, fluid, machines } = chain;
    const label = `${chain.name} import`;
    fields(topology, { prototype_version: reference.game_version, prototype_build: reference.game_build,
        blueprint_version: `${reference.game_version}.0` }, ["prototype_version", "prototype_build", "blueprint_version"], label);
    same(topology.systems, [{ id: segment.system, fluid, segments: [segment.id] }], `${label} systems`);
    same(topology.segments.length, 1, `${label} segment count`);
    const [imported] = topology.segments;
    fields(imported, { id: segment.id, system: segment.system, fluid }, ["id", "system", "fluid"], label);
    const known = volume => ({ kind: "known", source: "prototype", volume });
    same(imported.capacity, known(segment.volume), `${label} segment capacity`);
    same(imported.storage, segment.storage.map(({ entity_number, prototype, quality, index, volume }) =>
        ({ id: boxId(entity_number, index), entity_number, prototype, quality, capacity: known(volume) })), `${label} segment storage`);
    same(imported.boxes, machines.map(m => boxId(m.entity_number, m.box.index)), `${label} attached boxes`);
    same(topology.diagnostics, machines.map(m => ({ reason: "machine-capacity-unknown",
        entity_number: m.entity_number, box: boxId(m.entity_number, m.box.index) })), `${label} diagnostics`);
    same(topology.machines.map(m => m.entity_number), machines.map(m => m.entity_number), `${label} machine numbers`);
    const links = topology.connections.map(({ a, b, kind, segment: id }) => {
        same(id, segment.id, `${label} connection segment`);
        const [left, right] = [portEntity(a), portEntity(b)].sort((x, y) => x - y);
        return [left, right, kind];
    });
    same(order(links), order(segment.links), `${label} connections`);
    for (const [i, expected] of machines.entries()) {
        const machine = topology.machines[i];
        const context = `${label} #${expected.entity_number}`;
        fields(machine, expected, profile, context);
        same(machine.boxes.length, 1, `${context} active box count`);
        const [box] = machine.boxes;
        fields(box, { ...expected.box, fluid, system: segment.system, segments: [segment.id] },
            ["index", "role", "fluid", "system", "segments"], context);
        same(box.amount, expected.box.recipe_amount, `${context} fluid per craft`);
        same(box.multiplier, expected.box.recipe_multiplier, `${context} recipe volume multiplier`);
        same(box.prototype_volumes, expected.box.prototype_port_volumes, `${context} prototype port volumes`);
        same(box.capacity, { kind: "unresolved", reason: "effective-machine-volume" }, `${context} static recipe-box capacity`);
        same(box.live_ports, expected.box.ports.filter(port => port.connected_to != null).length, `${context} live port count`);
        const ports = box.ports.map(port => {
            const edge = topology.connections.find(({ a, b }) => a === port.id || b === port.id);
            return { position: port.position, direction: port.direction,
                connected_to: edge ? portEntity(edge.a === port.id ? edge.b : edge.a) : null };
        });
        same(order(ports), order(expected.box.ports), `${context} active port layout`);
    }
}

module.exports = { compareImport, resolveCapacities };
