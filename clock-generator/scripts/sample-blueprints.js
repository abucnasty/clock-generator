// node scripts/sample-blueprints.js [<sample>...]
// Writes the blueprint of a sample's own build, beside the sample: <sample>-build.blueprint with every copy and nothing that only
// tests need, and <sample>-build.answers with what the import needs besides it. Without a <sample>, all of SAMPLES.
// Run `npm run compile` first.
//
// It starts from a blueprint that holds the build among the supplies of a test (`from`): the sample's scaffold, or its blueprint of
// all copies. Left out are the infinity chests that fill a belt or empty one, with their inserters and loaders, infinity pipes, circuits,
// lamps, power poles, belts that lead neither to nor from an inserter of the build, and beacons that reach no machine of it. An
// infinity chest that an inserter of the build takes from or drops into stays, since the sample lists it too, and so does a supply
// that the sample itself lists. Each belt keeps its shape: a cut that would change one stops the script. The entities stand where
// the sample's positions are, except in a blueprint that holds the build `turned`. A sample with a row that states none is paired with the
// blueprint by what its rows are and what joins them (tests/import/sample-rows.mts), and the entities stay where they are.
//
// Where `from` holds fewer copies than the sample, `step` lays the others beside the first. `join` says what changes where two copies
// meet when they share belts, and `last` what there is of a last copy that is only a part of one. `outlet` names where the inserters
// and chests stand that take an exported item away: they stay, since the import asks an export's rate only where it sees them.
//
// `ends_before` names where belts lead on to machines that are left out: they end before it.
//
// A lane's item is what the test's supplies put on it, and where they put nothing that of the sample's belt. A lane that the sample
// leaves empty and a loader fills with the other lane's item stays empty. An ore and an export's rate are the sample's. The setpoint
// is the whole build's, so it has one copy. A question that the sample does not answer stops the script.
const fs = require("fs"), path = require("path");
const { ROOT, dist } = require("./lib");
const { decodeBlueprintFileBrowser, encodeBlueprintFileBrowser } = dist("blueprints/serde-browser.js");
const { importBlueprint } = dist("import/index.js");
const { geometryDataOf, speedDataOf, worldDataOf } = dist("import/assemble-data.js");
const { decodeBlueprint } = dist("import/decode.js");
const { geometryOf } = dist("import/geometry.js");
const { speedsOf } = dist("import/speeds.js");
const { worldOf } = dist("import/world.js");
const { pairRows } = require("../tests/import/sample-rows.mts");

const FOLDER = path.join(ROOT, "resources", "config-samples");
const DATA = JSON.parse(fs.readFileSync(path.join(ROOT, "resources", "data-filtered.json"), "utf8"));
const ALL_RESEARCH = JSON.parse(fs.readFileSync(path.join(ROOT, "src", "import", "fixtures", "parts", "all-research.json"), "utf8"));
/** All research with the mining productivity, in percent, that the sample's drill has. A drill onto a belt is read only with none. */
const withMining = mining_drill_productivity_bonus => ({
    profile: `All research, mining productivity ${mining_drill_productivity_bonus} %`, template: null, bonuses: { ...ALL_RESEARCH.bonuses, mining_drill_productivity_bonus },
});
/** Three copies in a row, 22 tiles apart: the packs' belts, the circuits and the coal run on from copy to copy */
const ADVANCED_CIRCUITS = {
    from: "/resources/config-samples/intermediates/advanced-circuit/advanced-circuit.scaffold", title: "Advanced circuits", step: { x: 22, y: 0 }, join: {
        without_before: [[-531, -160, -528, -140]],
        without_after: [[-510, -154, -506, -145]],
        add: [
            { name: "turbo-underground-belt", direction: 4, type: "output", from: { x: -509.5, y: -157.5 } },
            { name: "turbo-transport-belt", direction: 4, from: { x: -508.5, y: -157.5 }, to: { x: -506.5, y: -157.5 } },
            { name: "turbo-underground-belt", direction: 4, type: "output", from: { x: -509.5, y: -141.5 } },
            { name: "turbo-transport-belt", direction: 4, from: { x: -508.5, y: -141.5 }, to: { x: -506.5, y: -141.5 } },
            { name: "turbo-transport-belt", direction: 4, from: { x: -509.5, y: -153.5 }, to: { x: -505.5, y: -153.5 } },
            { name: "turbo-underground-belt", direction: 4, type: "input", from: { x: -504.5, y: -153.5 } },
            { name: "turbo-transport-belt", direction: 4, from: { x: -509.5, y: -145.5 }, to: { x: -505.5, y: -145.5 } },
            { name: "turbo-underground-belt", direction: 4, type: "input", from: { x: -504.5, y: -145.5 } },
            { name: "turbo-underground-belt", direction: 4, type: "output", from: { x: -509.5, y: -146.5 } },
            { name: "turbo-transport-belt", from: { x: -508.5, y: -146.5 }, to: { x: -508.5, y: -151.5 } },
            { name: "turbo-transport-belt", direction: 4, from: { x: -508.5, y: -152.5 } },
            { name: "turbo-underground-belt", direction: 4, type: "input", from: { x: -507.5, y: -152.5 } },
        ],
    },
};
/** All research with the productivity, in percent, that the sample's rocket silo has */
const withRocketParts = productivity_bonus => ({
    profile: `All research, rocket part productivity ${productivity_bonus} %`, template: null,
    bonuses: { ...ALL_RESEARCH.bonuses, recipes: { ...ALL_RESEARCH.bonuses.recipes, "rocket-part": { productivity_bonus } } },
});
/** Where a sample's place lies in a blueprint that holds it turned over a diagonal */
const overDiagonal = ({ x, y }) => ({ x: -y, y: -x });

const SAMPLES = {
    "intermediates/advanced-circuit/advanced-circuit-230": ADVANCED_CIRCUITS,
    "intermediates/advanced-circuit/advanced-circuit-240": ADVANCED_CIRCUITS,
    "gleba/iron-bacteria/iron-bacteria-380-cultivation": { from: ".scaffold", title: "Iron bacteria" },
    "gleba/rocket-fuel/rocket-fuel-60": { from: ".scaffold", title: "Rocket fuel" },
    "intermediates/accumulator/accumulator-320": { from: ".scaffold", title: "Accumulators" },
    "intermediates/copper-cable/copper-cable-fast": { from: ".scaffold", title: "Copper cables" },
    "intermediates/electric-furnace/electric-furnace-20": { from: ".scaffold", title: "Electric furnaces", step: { x: 23, y: 0 }, research: withMining(79990), join: {
        add: [
            { name: "turbo-underground-belt", direction: 4, type: "input", from: { x: 720.5, y: -330.5 } },
            { name: "turbo-underground-belt", direction: 4, type: "output", from: { x: 729.5, y: -330.5 } },
            { name: "turbo-transport-belt", direction: 4, from: { x: 730.5, y: -330.5 }, to: { x: 731.5, y: -330.5 } },
            { name: "turbo-transport-belt", direction: 4, from: { x: 730.5, y: -336.5 }, to: { x: 732.5, y: -336.5 } },
            { name: "turbo-underground-belt", direction: 4, type: "input", from: { x: 733.5, y: -336.5 } },
        ],
    } },
    "intermediates/electronic-circuit/electronic-circuit-2-belt-chest": { from: ".scaffold", title: "Electronic circuits" },
    "intermediates/electronic-circuit/electronic-circuit-2-front-straight-end": { from: ".scaffold", title: "Electronic circuits" },
    "intermediates/electronic-circuit/electronic-circuit-long-handed": { from: ".scaffold", title: "Electronic circuits" },
    "intermediates/flying-robot-frame/flying-robot-frame-80": { from: ".scaffold", title: "Flying robot frames" },
    "intermediates/inserter-crafting/inserter-crafting-240-shared-signal-clock": { from: "/tests/game/builds/inserter-crafting-240-shared-signal-clock-three-copies.scaffold", title: "Inserters", ends_before: [[-602, 257, -584, 260], [-602, 271, -584, 277]] },
    "intermediates/iron-gear-wheel/iron-gear-wheel-bulk": { from: ".scaffold", title: "Iron gear wheels" },
    "intermediates/lds/lds-240": { from: ".scaffold", title: "Low density structures" },
    "intermediates/processing-unit/processing-unit-15-chest-fed": { from: ".scaffold", title: "Processing units" },
    "intermediates/processing-unit/processing-unit-80-circuit-export": { from: ".scaffold", title: "Processing units", outlet: [[-421, -679, -419, -674]] },
    "recycling/iron-ore/iron-ore-voider-400-exact-speed": { from: ".scaffold", title: "Iron ore voider" },
    "recycling/iron-ore/iron-ore-voider-400-overbeaconed": { from: ".scaffold", title: "Iron ore voider" },
    "science/automation/automation-120-foundries-feed-belt-to-assembler": { from: ".scaffold", title: "Automation science packs", step: { x: 0, y: 16 } },
    "science/logistic/logistic-240-direct-insert": { from: ".scaffold", title: "Logistic science packs", step: { x: 21, y: 0 }, join: {
        add: [
            { name: "turbo-transport-belt", direction: 4, from: { x: -300.5, y: 319.5 }, to: { x: -295.5, y: 319.5 } },
            { name: "turbo-transport-belt", direction: 4, from: { x: -300.5, y: 335.5 }, to: { x: -295.5, y: 335.5 } },
            { name: "turbo-transport-belt", direction: 4, from: { x: -295.5, y: 320.5 }, to: { x: -289.5, y: 320.5 } },
            { name: "turbo-underground-belt", direction: 4, type: "input", from: { x: -288.5, y: 320.5 } },
            { name: "turbo-underground-belt", direction: 4, type: "output", from: { x: -284.5, y: 320.5 } },
            { name: "turbo-transport-belt", direction: 4, from: { x: -295.5, y: 334.5 }, to: { x: -289.5, y: 334.5 } },
            { name: "turbo-underground-belt", direction: 4, type: "input", from: { x: -288.5, y: 334.5 } },
            { name: "turbo-underground-belt", direction: 4, type: "output", from: { x: -284.5, y: 334.5 } },
        ],
    } },
    "science/utility/utility-120-processing-unit-and-lds-on-one-belt": { from: "-seven-copies.blueprint", title: "Utility science packs" },
    "science/utility/utility-480-lds-foundry-chain": { from: ".scaffold", title: "Utility science packs", step: { x: 25, y: 0 }, join: {
        without_before: [[-736, -404, -729, -390], [-736, -387, -729, -372], [-735, -389, -734, -388], [-729, -389, -728, -386]],
        without_after: [[-708, -400, -706, -398], [-703, -399, -702, -398], [-708, -377, -706, -375], [-703, -377, -702, -376], [-706, -389, -705, -386]],
        add: [
            { name: "turbo-transport-belt", direction: 4, from: { x: -705.5, y: -393.5 }, to: { x: -704.5, y: -393.5 } },
            { name: "turbo-transport-belt", direction: 4, from: { x: -705.5, y: -381.5 }, to: { x: -704.5, y: -381.5 } },
            { name: "turbo-transport-belt", from: { x: -707.5, y: -399.5 }, to: { x: -707.5, y: -403.5 } },
            { name: "turbo-transport-belt", direction: 8, from: { x: -707.5, y: -375.5 }, to: { x: -707.5, y: -371.5 } },
            { name: "turbo-underground-belt", direction: 4, type: "output", from: { x: -709.5, y: -388.5 } },
            { like: { x: -705.5, y: -387.5 }, at: { x: -706.5, y: -387.5 } },
        ],
    }, last: [[-736, -404, -715, -372], [-715, -400, -714, -399], [-715, -376, -714, -375]] },
    "smelting/iron-plate/iron-plate-80-car-chest": { from: ".scaffold", title: "Iron plates", research: withMining(79990) },
    "smelting/lithium-plate/lithium-plate-80-silo-chest": { from: ".scaffold", title: "Lithium plates", research: withRocketParts(10) },
    "smelting/steel-plate/steel-plate-26-wagon-chest": { from: ".scaffold", title: "Steel plates", research: withMining(79990) },
    "intermediates/grenade/grenade-240-fills-belt-exactly": { from: "-full-build.blueprint", title: "Grenades", research: withMining(80010) },
    "intermediates/productivity-module/productivity-module-80-chest-chain": { from: ".scaffold", title: "Productivity modules", step: { x: 0, y: 40 } },
    "science/agricultural/agricultural-250": { from: ".scaffold", title: "Agricultural science packs" },
    "science/automation/automation-240": { from: ".scaffold", title: "Automation science packs" },
    "science/chemical/chemical-240-shared-foundry": { from: ".scaffold", title: "Chemical science packs" },
    "science/electromagnetic/electromagnetic-240-recycler-belt-fed": { from: "-five-copies.blueprint", title: "Electromagnetic science packs" },
    "science/electromagnetic/electromagnetic-330": { from: ".scaffold", title: "Electromagnetic science packs" },
    "science/electromagnetic/electromagnetic-480": { from: ".scaffold", title: "Electromagnetic science packs" },
    "science/logistic/logistic-240": { from: ".scaffold", title: "Logistic science packs" },
    "science/metallurgic/metallurgic-45": { from: ".scaffold", title: "Metallurgic science packs" },
    "science/military/military-240": { from: ".scaffold", title: "Military science packs" },
    "science/production/production-120-two-belts": { from: "-seven-copies.blueprint", title: "Production science packs", research: withMining(79990) },
    "science/utility/utility-120": { from: "-seven-copies.blueprint", title: "Utility science packs" },
    "science/utility/utility-320-metered-takers": { from: ".scaffold", title: "Utility science packs", step: { x: 0, y: 40 }, turned: overDiagonal },
    "smelting/stone-brick/stone-brick-120-drill-direct-insert": { from: ".scaffold", title: "Stone bricks", step: { x: 0, y: 20 }, research: withMining(80010) },
    "smelting/stone-brick/stone-brick-half-drill-belt": { from: ".scaffold", title: "Stone bricks", research: withMining(0) },
};

const NOT_OF_A_BUILD = /^(infinity-pipe|small-lamp|display-panel|.*-combinator|.*electric-pole|.*loader|substation)$/;
const shifted = ({ x, y }, by, times = 1) => ({ x: x + by.x * times, y: y + by.y * times });
const placeOf = ({ x, y }) => `${x},${y}`;
const rowsOf = (config, list) => (list === "drills" ? config.drills?.configs : config[list]) ?? [];

const inside = ({ x, y }, [left, top, right, bottom]) => x > left && x < right && y > top && y < bottom;
const within = (place, areas = []) => areas.some(area => inside(place, area));

/** The tiles of a straight run of belts, both ends included */
function runOf({ name, direction, from, to = from, type }) {
    const steps = Math.max(Math.abs(to.x - from.x), Math.abs(to.y - from.y)), sign = { x: Math.sign(to.x - from.x), y: Math.sign(to.y - from.y) };
    return Array.from({ length: steps + 1 }, (_, at) => ({ name, position: shifted(from, sign, at), ...(direction && { direction }), ...(type && { type }) }));
}

/**
 * The copies of a build beside each other, `step` apart. An entity that a copy shares with the one before it, a beacon or a belt,
 * stands once. All places are those of the first copy: `join` says what changes where two copies meet, and `last` what is there
 * of a last copy that is only a part of one.
 */
function laidOut(own, copies, step, { without_before = [], without_after = [], add = [] } = {}, last) {
    const placed = new Map();
    for (let copy = 0; copy < copies; copy++) {
        const part = copy + 1 > copies;
        const here = own.filter(({ name, position }) => (copy === 0 || !within(position, without_before)) && (copy + 1 >= copies || !within(position, without_after))
            && (!part || name === "beacon" || within(position, last)));
        const joint = copy + 1 < copies ? add.flatMap(it => it.like ? { ...own.find(({ position }) => placeOf(position) === placeOf(it.like)), entity_number: undefined, position: it.at } : runOf(it)) : [];
        for (const entity of [...here, ...joint]) {
            const position = shifted(entity.position, step, copy), key = `${entity.name} ${placeOf(position)}`;
            if (!placed.has(key)) placed.set(key, { ...entity, position, copy });
        }
    }
    return [...placed.values()];
}

/** The sample's machines, drills, inserters and chests of every copy, each at its place */
function everyCopy(config, step, turned) {
    const copies = Array.from({ length: config.setpoint.copies }, (_, copy) => copy);
    return Object.fromEntries(["machines", "drills", "inserters", "chests"].map(list => [list, copies.flatMap(copy =>
        rowsOf(config, list).map(row => ({ ...row, position: shifted(turned(row.position), step, copy) })))]));
}

/** How far the sample's places lie from the blueprint's: the first shift that lays every machine on one of its kind */
function shiftOf(machines, entities) {
    const at = new Set(entities.map(({ name, position }) => `${name} ${placeOf(position)}`));
    const [first] = machines;
    for (const { name, position } of entities) {
        if (name !== first.prototype) continue;
        const by = { x: position.x - first.position.x, y: position.y - first.position.y };
        if (machines.every(({ prototype, position: place }) => at.has(`${prototype} ${placeOf(shifted(place, by))}`))) return by;
    }
    throw new Error("the blueprint does not hold the sample's machines");
}

const readWorld = text => {
    const { entities } = decodeBlueprint(text);
    const world = worldOf(entities, worldDataOf(DATA));
    return { entities, world, geometry: geometryOf(world, entities, geometryDataOf(DATA)) };
};

/** The entity numbers of the build itself */
function buildEntities(text, entities, own, outlet) {
    const { entities: read, world, geometry } = readWorld(text);
    const by_number = new Map(entities.map(entity => [entity.entity_number, entity]));
    const isInfinityChest = end => end !== null && by_number.get(end.entity_number).name === "infinity-chest";
    const isBelt = end => end?.target === "belt";
    const kept = new Set();
    const other_machines = new Set(entities.filter(entity => world.entity(entity.entity_number)?.kind === "machine" && !own.machines.has(placeOf(entity.position)) && !own.chests.has(placeOf(entity.position))).map(entity => entity.entity_number));
    const isSupply = (source, sink) => (isInfinityChest(source) && isBelt(sink)) || (isBelt(source) && isInfinityChest(sink));
    const ends = geometry.ends.filter(({ inserter, source, sink }) => (!isSupply(source, sink) || own.inserters.has(placeOf(by_number.get(inserter).position)) || within(by_number.get(inserter).position, outlet))
        && ![source, sink].some(end => end !== null && other_machines.has(end.entity_number)));
    const reached = [];
    for (const { inserter, source, sink } of ends) {
        kept.add(inserter);
        for (const end of [source, sink]) if (isBelt(end)) reached.push(end.entity_number); else if (end !== null) kept.add(end.entity_number);
    }
    // where the belts that an inserter reaches lead to, and then all that leads into them: an empty piece behind a side load keeps
    // the belt there straight, and without it the belt would bend and leave the items on their lane
    let belts = new Set(reached);
    for (const next of ["outputs", "inputs"]) {
        const open = [...belts];
        belts = new Set();
        while (open.length > 0) {
            const number = open.pop(), piece = world.piece(number);
            if (belts.has(number)) continue;
            belts.add(number);
            open.push(...piece[next], ...(piece.partner === null ? [] : [piece.partner]));
        }
    }
    belts.forEach(number => kept.add(number));
    // a beacon that reaches no machine of the build belongs to a row that is left out
    for (const { entity_number, beacons } of speedsOf(read, world, speedDataOf(DATA)).rows) if (!other_machines.has(entity_number)) beacons.forEach(beacon => kept.add(beacon));
    const chests = new Set(entities.filter(({ name }) => name.endsWith("chest")).map(entity => entity.entity_number));
    return entities.filter(entity => {
        const { entity_number, name } = entity;
        if (NOT_OF_A_BUILD.test(name) || other_machines.has(entity_number)) return false;
        const placed_by_reach = name === "beacon" || chests.has(entity_number) || world.piece(entity_number) !== undefined || name.endsWith("inserter");
        return !placed_by_reach || kept.has(entity_number);
    });
}

function beaconsThatReach(text) {
    const { entities, world } = readWorld(text);
    return new Set(speedsOf(entities, world, speedDataOf(DATA)).rows.flatMap(({ beacons }) => beacons));
}

/** Stops where a belt of the build has another shape, or loads another belt of the build otherwise, than in the blueprint it was taken from */
function checkShapes(source, built, placed) {
    const before = readWorld(source).world, after = readWorld(built).world;
    placed.forEach(({ entity_number, copy }, index) => {
        const was = before.piece(entity_number), is = after.piece(index + 1);
        if (was === undefined) return;
        const numberIn = new Map(placed.flatMap((entity, at) => entity.copy === copy && entity.entity_number !== undefined ? [[entity.entity_number, at + 1]] : []));
        const loads = was.side_loads.filter(({ receiver }) => numberIn.has(receiver)).map(load => ({ ...load, receiver: numberIn.get(load.receiver) }));
        if (was.shape !== is.shape || JSON.stringify(loads) !== JSON.stringify(is.side_loads)) {
            throw new Error(`the ${was.name} at ${placeOf(before.entity(entity_number).position)} changes in copy ${copy + 1}: ${was.shape} ${JSON.stringify(loads)}, now ${is.shape} ${JSON.stringify(is.side_loads)}`);
        }
    });
    const [problem] = after.problems.filter(({ code }) => code === "overlap");
    if (problem) throw new Error(`the ${problem.name} at ${placeOf(after.entity(problem.entity_number).position)} lies over the ${after.entity(problem.other).name} at ${placeOf(after.entity(problem.other).position)}`);
}

/** What the build leaves out of the blueprint it was taken from, by name */
function leftOut(entities, own) {
    const kept = new Set(own), counts = {};
    for (const entity of entities) if (!kept.has(entity)) counts[entity.name] = (counts[entity.name] ?? 0) + 1;
    return Object.entries(counts).map(([name, count]) => `${count} ${name}`).sort((a, b) => a.localeCompare(b)).join(", ");
}

/** The sample's rows of every copy where the sample states no positions, each at the place of the entity that it pairs with */
function pairedRows(config, copies, text) {
    const { entities, world, geometry } = readWorld(text);
    // a drill is read only with its ore; which one is no matter for what it is and drops into
    const ore = rowsOf(config, "drills")[0]?.mined_item_name;
    const drills = ore === undefined ? [] : importBlueprint(text, {
        research: withMining(0), setpoint: { copies: 1 }, answers: Object.fromEntries(entities.map(({ entity_number }) => [`drill-ore:${entity_number}`, ore])),
    }, DATA).drills;
    const kindOf = ({ entity_number }) => world.entity(entity_number)?.kind;
    const rowOf = ({ entity_number: id, name, recipe, recipe_quality, position }) => ({ id, prototype: name, type: name, position, ...(recipe && { recipe: { name: recipe, quality: recipe_quality } }) });
    const line_of = new Map(geometry.lines.flatMap(({ first, pieces }) => pieces.map(piece => [piece, first])));
    const endOf = ({ target, entity_number }) => ({ type: target, id: target === "belt" ? line_of.get(entity_number) : entity_number });
    const build = {
        machines: entities.filter(entity => kindOf(entity) === "machine").map(rowOf),
        chests: entities.filter(entity => kindOf(entity) === "chest").map(rowOf),
        drills,
        inserters: geometry.ends.flatMap(({ inserter, source, sink }) => source === null || sink === null ? []
            : [{ id: inserter, position: world.entity(inserter).position, source: endOf(source), sink: endOf(sink) }]),
    };
    const pairs = pairRows({ ...config, setpoint: { copies } }, build);
    return Object.fromEntries(["machines", "drills", "inserters", "chests"].map(list => [list, pairs[list].flatMap(given_of =>
        given_of.flatMap((given, index) => given ? [{ ...rowsOf(config, list)[index], position: given.position }] : []))]));
}

/** What the test's supplies put on each lane that an inserter of the build takes from, by the inserter's number in that blueprint */
function suppliedLanes(text, inputs) {
    const build = importBlueprint(text, { ...inputs, answers: {} }, DATA);
    if (build.kind !== "build") throw new Error(build.problem);
    const lanes_of = new Map(build.belts.map(({ id, lanes }) => [id, lanes])), belt_of = new Map(build.layout.lines.map(({ first, belt }) => [first, belt]));
    return new Map(build.layout.inserter_lines.map(({ entity_number, source_line }) => [entity_number, lanes_of.get(belt_of.get(source_line))]));
}

/** The answers to the import's questions: a lane's item from the supplies that were left out, else from the sample's row at the same place */
function answersFor(text, config, rows, inputs, suppliedTo) {
    const { world, geometry } = readWorld(text);
    const at = (list, number) => rows[list].find(row => placeOf(row.position) === placeOf(world.entity(number).position));
    const endsOn = first => {
        const { pieces } = geometry.lines.find(line => line.first === first);
        return geometry.ends.flatMap(({ inserter, ...ends }) => ["source", "sink"].flatMap(side => pieces.includes(ends[side]?.entity_number) ? [{ inserter, side }] : []));
    };
    const laneOf = (ends, lane) => {
        const stated = ends.map(({ inserter, side }) => at("inserters", inserter)?.[side]).find(end => end?.type === "belt");
        return config.belts.find(({ id }) => id === stated?.id)?.lanes[lane - 1];
    };
    const itemOn = ({ entity_number, lane }) => {
        const ends = endsOn(entity_number);
        const stated = laneOf(ends, lane);
        const supplied = [1, 2].map(it => ends.flatMap(({ inserter }) => suppliedTo(inserter)?.[it - 1].ingredient ?? [])[0]);
        // a loader fills both lanes with the item that the sample has on one
        if (supplied[0] && supplied[1] && supplied[0].name === supplied[1].name && stated?.ingredient === null) return null;
        return supplied[lane - 1] ?? stated?.ingredient;
    };
    const answers = {};
    for (let round = 0; round < 12; round++) {
        const build = importBlueprint(text, { ...inputs, answers }, DATA);
        if (build.kind !== "build") throw new Error(build.problem);
        const open = build.questions.filter(({ key }) => !(key in answers));
        if (open.length === 0) return answers;
        for (const { key, kind, subject, default_answer } of open) {
            const answer = kind === "drill-ore" ? at("drills", subject.entity_number)?.mined_item_name
                : kind === "lane-item" ? itemOn(subject)
                    : kind === "lane-export" ? String(laneOf(endsOn(subject.entity_number), subject.lane)?.consumption_per_second)
                    : default_answer;
            if (answer === undefined) throw new Error(`the sample does not answer ${key}`);
            answers[key] = answer;
        }
    }
    throw new Error("the questions do not end");
}

const wordsOf = names => names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

const speedOf = ({ items_per_second: rate }) => `${typeof rate === "number" ? rate : Math.round(rate.numerator / rate.denominator * 100) / 100} a second`;

function descriptionOf(config, title) {
    const { copies } = config.setpoint;
    const beltsAt = (end, other, type) => new Set(config.inserters.filter(inserter => inserter[end].type === "belt" && inserter[other].type === type).map(inserter => inserter[end].id));
    const taken = beltsAt("source", "sink", "machine"), made = beltsAt("sink", "source", "machine"), filled = beltsAt("sink", "source", "chest");
    for (const { target } of rowsOf(config, "drills")) if (target.type === "belt") made.add(target.id);
    const itemsOn = belts => [...new Set(belts.flatMap(({ lanes }) => lanes.flatMap(({ ingredient }) => ingredient ? [ingredient.name.replaceAll("-", " ")] : [])))].sort();
    const brought = itemsOn(config.belts.filter(({ id }) => taken.has(id) && !made.has(id) && !filled.has(id)));
    const from_chests = itemsOn(config.belts.filter(({ id }) => filled.has(id)));
    const needs_fluid = config.machines.some(({ recipe }) => DATA.recipe[recipe.name].ingredients.some(({ type }) => type === "fluid"));
    return [
        `${title}, ${speedOf(config.setpoint)}${copies > 1 ? ` from ${copies} copies` : ""}, without a clock.`,
        ...(brought.length > 0 ? [`Its belts bring ${wordsOf(brought)}.`] : []),
        ...(from_chests.length > 0 ? [`Infinity chests fill its belts with ${wordsOf(from_chests)}.`] : []),
        `Add power${needs_fluid ? " and a supply of fluids" : ""}.`,
    ].join(" ");
}

function write(sample) {
    const { from, title, step, join, last, outlet, ends_before, turned = place => place, research = ALL_RESEARCH } = SAMPLES[sample];
    const config = JSON.parse(fs.readFileSync(path.join(FOLDER, `${sample}.json`), "utf8"));
    const { item, copies, copy_offset, items_per_second, counts } = config.setpoint;
    const stated = ["machines", "drills", "inserters", "chests"].every(list => rowsOf(config, list).every(({ position }) => position !== undefined));
    const text = fs.readFileSync(from.startsWith("/") ? path.join(ROOT, from) : path.join(FOLDER, `${sample}${from}`), "utf8").trim();
    const { version, entities } = decodeBlueprintFileBrowser(text).blueprint;
    const rows = stated ? everyCopy(config, step ?? copy_offset ?? { x: 0, y: 0 }, turned) : undefined;
    const inSource = list => step ? rows[list].slice(0, config[list].length) : rows[list];
    const by = stated ? shiftOf(inSource("machines"), entities) : { x: 0, y: 0 };
    const in_source = stated ? undefined : pairedRows(config, step ? 1 : copies, text);
    const placesOf = list => new Set(stated ? inSource(list).map(({ position }) => placeOf(shifted(position, by))) : in_source[list].map(({ position }) => placeOf(position)));
    const own = buildEntities(text, entities, { machines: placesOf("machines"), chests: placesOf("chests"), inserters: placesOf("inserters") }, outlet)
        .filter(({ name, position }) => !(name.endsWith("belt") && within(position, ends_before)));
    const placed = laidOut(own, step ? copies : 1, step ?? { x: 0, y: 0 }, join, last);
    const encode = list => encodeBlueprintFileBrowser({ blueprint: {
        item: "blueprint",
        label: `${title}, ${speedOf(config.setpoint)}`,
        description: descriptionOf(config, title),
        icons: [{ index: 1, signal: { name: item.name } }],
        entities: list.map(({ control_behavior: _circuit, copy: _copy, position, ...entity }, index) => ({ ...entity, position: shifted(position, by, -1), entity_number: index + 1 })),
        version,
    } });
    // the beacons of a last copy that is only a part of one, or that stands alone at the end
    const reaching = beaconsThatReach(encode(placed));
    const build = placed.filter(({ name }, index) => name !== "beacon" || reaching.has(index + 1));
    const built = encode(build);
    checkShapes(text, built, build);
    const setpoint = { item, ...(counts && { counts }), items_per_second, copies: 1 };
    const supplied = suppliedLanes(text, { research, setpoint });
    const answers = answersFor(built, config, rows ?? pairedRows(config, copies, built), { research, setpoint }, inserter => supplied.get(build[inserter - 1].entity_number));
    fs.writeFileSync(path.join(FOLDER, `${sample}-build.blueprint`), `${built}\n`);
    fs.writeFileSync(path.join(FOLDER, `${sample}-build.answers`), `${JSON.stringify({ setpoint, research, answers }, null, 2)}\n`);
    console.log(`${sample}: ${own.length} of ${entities.length} entities${step ? `, laid out ${copies} times` : ""}, ${Object.keys(answers).length} answers. Left out: ${leftOut(entities, own)}`);
}

const named = process.argv.slice(2);
for (const sample of Object.keys(SAMPLES)) if (named.length === 0 || named.includes(path.basename(sample))) {
    try { write(sample); } catch (e) { console.log(sample, "FAILED", e.message); process.exitCode = 1; }
}
