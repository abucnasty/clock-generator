import fs from "node:fs";
import { config_paths } from "../../../src/config/config-paths";
import type { Config } from "../../../src/config/schema";
import { loadConfigFromFile } from "../../../src/config/loader";
import { decodeBlueprint } from "../../../src/import/decode";
import type { BlueprintEntityRead } from "../../../src/import/blueprint-entities";
import { decodeOutputLines } from "../../../src/config/output-lines";

export const EM480 = {
    item: "electromagnetic-science-pack",
    rate: 480,
    cycle: 352,
    warmTicks: 11 * 352,
    stagedTicks: 5 * 352,
    clockHash: "fecd5668c650fe88422ea431f857a9a2234efae67f3277930b7cf818439cbb27",
};
const anchor = {x: -496, y: -982};
const key = ({x, y}: {x: number; y: number}) => `${x},${y}`;

export async function em480Fixture() {
    const sample = config_paths.ELECTROMAGNETIC_SCIENCE_480;
    const scaffold = fs.readFileSync(sample.replace(/\.json$/, ".scaffold"), "utf8").trim();
    const decoded = decodeBlueprint(scaffold);
    if (decoded.kind !== "blueprint") throw new Error("Could not decode the EM 480 scaffold");
    const config: Config = await loadConfigFromFile(sample);
    if (!config.chests) throw new Error("EM 480 has no supply chests");
    if (!config.output_lines) throw new Error("EM 480 has no output belt");
    const graph = decodeOutputLines(config.output_lines);
    const entity_by_number = new Map(decoded.entities.map(entity => [entity.entity_number, entity]));
    const entity_by_position = new Map(decoded.entities.map(entity => [key(entity.position), entity]));
    const at = (entity: BlueprintEntityRead) => ({
        entity: entity.entity_number, name: entity.name,
        x: entity.position.x - anchor.x, y: entity.position.y - anchor.y,
    });
    const positioned = (position: {x: number; y: number} | undefined, name: string) => {
        const entity = position && entity_by_position.get(key(position));
        if (!entity || entity.name !== name) throw new Error(`Missing ${name} at ${position && key(position)}`);
        return at(entity);
    };
    const numbered = (number: number) => {
        const entity = entity_by_number.get(number);
        if (!entity) throw new Error(`EM 480 scaffold has no entity ${number}`);
        return at(entity);
    };

    const drop_by_inserter = new Map(graph.drops.map(drop => [drop.inserter, drop]));
    const inserters = config.inserters.map((inserter, index) => {
        const id = inserter.id ?? index + 1;
        const spec = positioned(inserter.position, "stack-inserter");
        const role = inserter.source.type === "chest" ? "feeder" : inserter.sink.type === "machine" ? "input" : "output";
        const drop = drop_by_inserter.get(id);
        if (role === "output" ? drop?.entity !== spec.entity : drop !== undefined) throw new Error(`Wrong drop for inserter ${id}`);
        return {...spec, id, role, line: drop?.line, spot: drop?.spot};
    });

    const terminal = new Set(graph.terminal_lanes.map(lane => lane.line));
    const belts = new Map<number, ReturnType<typeof at> & {lines: {id: string; index: number; length: number; terminal: boolean}[]}>();
    for (const line of graph.lines) {
        if (line.entity === undefined || line.line === undefined) throw new Error(`No scaffold entity for ${line.id}`);
        let belt = belts.get(line.entity);
        if (!belt) {
            belt = {...numbered(line.entity), lines: []};
            belts.set(line.entity, belt);
        }
        belt.lines.push({id: line.id, index: line.line, length: line.length, terminal: terminal.has(line.id)});
    }

    return {
        config, scaffold, graph,
        mapping: {
            entities: decoded.entities.length,
            belts: [...belts.values()],
            machines: config.machines.map(machine => ({...positioned(machine.position, "electromagnetic-plant"), id: machine.id})),
            inserters,
            supplies: config.chests.map(chest => positioned(chest.position, "infinity-chest")),
            pipes: decoded.entities.filter(entity => entity.name === "infinity-pipe").map(entity => ({
                ...at(entity), fluid: entity.infinity_fluid?.name,
            })),
            voids: [numbered(440), numbered(441)],
        },
    };
}
