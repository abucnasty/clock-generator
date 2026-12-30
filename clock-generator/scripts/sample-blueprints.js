// node scripts/sample-blueprints.js [<sample>...]
// Writes the blueprint of a sample's own build, beside the sample: <sample>-build.blueprint with every copy and nothing that only
// tests need, and <sample>-build.answers.json with what the import needs besides it. Without a <sample>, all of SAMPLES.
// Run `npm run compile` first.
//
// It starts from a blueprint that holds the build among the supplies of a test (`from`): the sample's scaffold, or its blueprint of
// all copies. Left out are the infinity chests that fill a belt or empty one, with their inserters and loaders, infinity pipes, circuits,
// lamps, power poles, belts that lead neither to nor from an inserter of the build, and beacons that reach no machine of it. An
// infinity chest that an inserter of the build takes from or drops into stays, since the sample lists it too, and so does a supply
// that the sample itself lists. Each belt keeps its shape: a cut that would change one stops the script. The entities stand where
// the sample's positions are, except in a blueprint that holds the build `turned`.
//
// Where `from` holds one copy and the sample has several, each on belts of its own, `step` lays the others beside it.
//
// The answers come from the sample: a lane's item is that of the belt that the sample's inserter at the same place reaches. The
// setpoint is the whole build's, so it has one copy. A question that the sample does not answer stops the script.
const fs = require("fs"), path = require("path");
const { ROOT, dist } = require("./lib");
const { decodeBlueprintFileBrowser, encodeBlueprintFileBrowser } = dist("blueprints/serde-browser.js");
const { importBlueprint } = dist("import/index.js");
const { geometryDataOf, speedDataOf, worldDataOf } = dist("import/assemble-data.js");
const { decodeBlueprint } = dist("import/decode.js");
const { geometryOf } = dist("import/geometry.js");
const { speedsOf } = dist("import/speeds.js");
const { worldOf } = dist("import/world.js");

const FOLDER = path.join(ROOT, "resources", "config-samples");
const DATA = JSON.parse(fs.readFileSync(path.join(ROOT, "resources", "data-filtered.json"), "utf8"));
const ALL_RESEARCH = JSON.parse(fs.readFileSync(path.join(ROOT, "src", "import", "fixtures", "parts", "all-research.json"), "utf8"));
/** All research with the mining productivity, in percent, that the sample's drill has. A drill onto a belt is read only with none. */
const withMining = mining_drill_productivity_bonus => ({
    profile: `All research, mining productivity ${mining_drill_productivity_bonus} %`, template: null, bonuses: { ...ALL_RESEARCH.bonuses, mining_drill_productivity_bonus },
});
/** Where a sample's place lies in a blueprint that holds it turned over a diagonal */
const overDiagonal = ({ x, y }) => ({ x: -y, y: -x });

const SAMPLES = {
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

const NOT_OF_A_BUILD = /^(infinity-pipe|small-lamp|.*-combinator|.*electric-pole|.*loader|substation)$/;
const shifted = ({ x, y }, by, times = 1) => ({ x: x + by.x * times, y: y + by.y * times });
const placeOf = ({ x, y }) => `${x},${y}`;
const rowsOf = (config, list) => (list === "drills" ? config.drills?.configs : config[list]) ?? [];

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
function buildEntities(text, entities, own) {
    const { entities: read, world, geometry } = readWorld(text);
    const by_number = new Map(entities.map(entity => [entity.entity_number, entity]));
    const isInfinityChest = end => end !== null && by_number.get(end.entity_number).name === "infinity-chest";
    const isBelt = end => end?.target === "belt";
    const kept = new Set();
    const other_machines = new Set(entities.filter(entity => entity.recipe !== undefined && !own.machines.has(placeOf(entity.position))).map(entity => entity.entity_number));
    const isSupply = (source, sink) => (isInfinityChest(source) && isBelt(sink)) || (isBelt(source) && isInfinityChest(sink));
    const ends = geometry.ends.filter(({ inserter, source, sink }) => (!isSupply(source, sink) || own.inserters.has(placeOf(by_number.get(inserter).position)))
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

/** Stops where a belt of the build has another shape, or loads another belt of the build otherwise, than in the blueprint it was taken from */
function checkShapes(source, built, own) {
    const before = readWorld(source).world, after = readWorld(built).world;
    const numbers = new Map(own.map((entity, at) => [entity.entity_number, at + 1]));
    own.forEach(({ entity_number }, index) => {
        const was = before.piece(entity_number), is = after.piece(index + 1);
        if (was === undefined) return;
        const loads = was.side_loads.filter(({ receiver }) => numbers.has(receiver)).map(load => ({ ...load, receiver: numbers.get(load.receiver) }));
        if (was.shape !== is.shape || JSON.stringify(loads) !== JSON.stringify(is.side_loads)) {
            throw new Error(`the ${was.name} at ${placeOf(before.entity(entity_number).position)} changes: ${was.shape} ${JSON.stringify(loads)}, now ${is.shape} ${JSON.stringify(is.side_loads)}`);
        }
    });
}

/** What the build leaves out of the blueprint it was taken from, by name */
function leftOut(entities, own) {
    const kept = new Set(own), counts = {};
    for (const entity of entities) if (!kept.has(entity)) counts[entity.name] = (counts[entity.name] ?? 0) + 1;
    return Object.entries(counts).map(([name, count]) => `${count} ${name}`).sort((a, b) => a.localeCompare(b)).join(", ");
}

/** The answers to the import's questions, from the sample's rows at the same places */
function answersFor(text, config, rows, inputs) {
    const { world, geometry } = readWorld(text);
    const at = (list, number) => rows[list].find(row => placeOf(row.position) === placeOf(world.entity(number).position));
    const beltAt = first => {
        const { pieces } = geometry.lines.find(line => line.first === first);
        for (const { inserter, ...ends } of geometry.ends) for (const side of ["source", "sink"]) {
            if (!pieces.includes(ends[side]?.entity_number)) continue;
            const end = at("inserters", inserter)?.[side];
            if (end?.type === "belt") return config.belts.find(belt => belt.id === end.id);
        }
        return undefined;
    };
    const answers = {};
    for (let round = 0; round < 12; round++) {
        const build = importBlueprint(text, { ...inputs, answers }, DATA);
        if (build.kind !== "build") throw new Error(build.problem);
        const open = build.questions.filter(({ key }) => !(key in answers));
        if (open.length === 0) return answers;
        for (const { key, kind, subject, default_answer } of open) {
            const answer = kind === "drill-ore" ? at("drills", subject.entity_number)?.mined_item_name
                : kind === "lane-item" ? beltAt(subject.entity_number)?.lanes[subject.lane - 1].ingredient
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
    const { from, title, step, turned = place => place, research = ALL_RESEARCH } = SAMPLES[sample];
    const config = JSON.parse(fs.readFileSync(path.join(FOLDER, `${sample}.json`), "utf8"));
    const { item, copies, copy_offset, items_per_second, counts } = config.setpoint;
    const rows = everyCopy(config, step ?? copy_offset ?? { x: 0, y: 0 }, turned);
    const text = fs.readFileSync(path.join(FOLDER, `${sample}${from}`), "utf8").trim();
    const { version, entities } = decodeBlueprintFileBrowser(text).blueprint;
    const inSource = list => step ? rows[list].slice(0, config[list].length) : rows[list];
    const by = shiftOf(inSource("machines"), entities);
    const placesOf = list => new Set(inSource(list).map(({ position }) => placeOf(shifted(position, by))));
    const own = buildEntities(text, entities, { machines: placesOf("machines"), inserters: placesOf("inserters") });
    const placed = Array.from({ length: step ? copies : 1 }, (_, copy) => own.map(({ control_behavior: _circuit, position, ...entity }) =>
        ({ ...entity, position: shifted(shifted(position, by, -1), step ?? { x: 0, y: 0 }, copy) }))).flat();
    const blueprint = {
        item: "blueprint",
        label: `${title}, ${speedOf(config.setpoint)}`,
        description: descriptionOf(config, title),
        icons: [{ index: 1, signal: { name: item.name } }],
        entities: placed.map((entity, index) => ({ ...entity, entity_number: index + 1 })),
        version,
    };
    const built = encodeBlueprintFileBrowser({ blueprint });
    checkShapes(text, built, own);
    const setpoint = { item, ...(counts && { counts }), items_per_second, copies: 1 };
    const answers = answersFor(built, config, rows, { research, setpoint });
    fs.writeFileSync(path.join(FOLDER, `${sample}-build.blueprint`), `${built}\n`);
    fs.writeFileSync(path.join(FOLDER, `${sample}-build.answers.json`), `${JSON.stringify({ setpoint, research, answers }, null, 2)}\n`);
    console.log(`${sample}: ${own.length} of ${entities.length} entities${step ? `, laid out ${copies} times` : ""}, ${Object.keys(answers).length} answers. Left out: ${leftOut(entities, own)}`);
}

const named = process.argv.slice(2);
for (const sample of Object.keys(SAMPLES)) if (named.length === 0 || named.includes(path.basename(sample))) {
    try { write(sample); } catch (e) { console.log(sample, "FAILED", e.message); process.exitCode = 1; }
}
