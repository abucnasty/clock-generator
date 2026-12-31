import assert from '../common/assert';
import { decodedItemRef } from '../config/chest-filters';
import { lanesCapacityOf } from '../config/lane-capacity-validator';
import { endsOfDrops } from '../config/output-lines-plan';
import { outputLineComponents, outputLinesProblems } from '../config/output-lines';
import type { OutputLines, OutputLinesFallback, OutputLinesGraph, OutputLinesLine, OutputLinesSideLoad, OutputLinesSplitter, OutputLinesTerminalLane } from '../config/output-lines';
import type { BeltConfig } from '../config/schema';
import type { InserterConfig } from '../config';
import type { FactorioData } from '../data/factorio-data-types';
import { isItemQuality, itemRef, type ItemRef } from '../data/item-ref';
import { outputLineDropKey, outputLineOf } from '../entities/belt/join/output-line';
import { BELT_TYPES, SPEED_LISTS, own, readKindOf } from './assemble-data';
import { ofKind, type BuildEntity } from './build-entity';
import type { BuildFlows } from './flows-helpers';
import type { BuildGeometry } from './geometry-paths';
import type { BeltId, BuildIds } from './ids';
import type { ImportBeaconPrototype, ImportEffectBonus, ImportInputs, ImportModuleEffect, ImportNote, ImportSpeed, ReadKind } from './outcome';
import type { OutputWalk } from './output-walk';
import type { SpeedResult } from './speeds';
import type { BuildWorld } from './world';

// ---------------------------------------------------------------- the output lines

/** The output lines as a walk of the belts gives them, in any order: the drops without their entities, no terminal lane */
export interface OutputLinesWalk {
    lines: OutputLinesLine[];
    side_loads: OutputLinesSideLoad[];
    splitters: OutputLinesSplitter[];
    drops: { inserter: number; copy: number; line: string; spot: number }[];
    /** The copies the lines hold: 1 for a whole paste */
    copies: number;
    fallbacks: OutputLinesFallback[];
}



/**
 * The config belt, lane and transport line that a line of the output lines ends on. Belts that no inserter touches have no
 * belt row: past a splitter, the end stands for a lane of a row before it, since the splitter passes that lane on. `belt` is
 * null where no row can stand for the end; `lane` is null where the belt's lanes have no entry for the transport line (lanes
 * `[2]`: transport line 1)
 */
export interface OutputLineSource {
    belt: number | null;
    lane: number | null;
    physical: 1 | 2;
}



export interface OutputLinesWriterInputs {
    /** The import's belts and inserters, before a setpoint is chosen */
    belts: BeltConfig[];
    inserters: InserterConfig[];
    /** No line and no fallback: no section */
    graph: OutputLinesWalk;
    notes: ImportNote[];
    /** By inserter id: the inserter's entity number in the blueprint */
    inserter_entities: ReadonlyMap<number, number>;
    /**
     * By line id: the config belt, lane and transport line it ends on. A drain takes its source line's. A line that ends on
     * no belt row or no lane refuses the lines joined to it: their drops are written as fallbacks (`graph-refused`).
     */
    terminal_sources: ReadonlyMap<string, OutputLineSource>;
}



export interface OutputLinesWritten {
    inserters: InserterConfig[];
    belts: BeltConfig[];
    /** After `belts`; absent where the graph has no line and no fallback */
    output_lines?: OutputLines;
    /** The notes, less the side-loaded drop of each inserter that the section holds a drop of */
    notes: ImportNote[];
}



const DRAIN = "drain/";


const sourceKey = (id: string) => id.startsWith(DRAIN) ? id.slice(DRAIN.length) : id;


const upstreamFirst = (load: OutputLinesSideLoad) => load.side === "upstream" ? 0 : 1;



/**
 * The order of the output lines (the merge order, config/output-lines.ts): the lines of the blueprint by entity number and
 * transport line, then for each receiving line the places its senders hold taken again by those senders upstream first
 * (a tie keeps their order); then the drains, in the order of the lines they drain; then any other line as given. The side
 * loads by their receiver's place, then their sender's.
 */
function mergeOrder(graph: OutputLinesWalk): { lines: OutputLinesLine[]; side_loads: OutputLinesSideLoad[] } {
    const physical = graph.lines.filter(line => line.entity !== undefined && line.line !== undefined)
        .sort((a, b) => a.entity! - b.entity! || a.line! - b.line!);
    const place = (ids: OutputLinesLine[]) => new Map(ids.map((line, at) => [line.id, at]));
    const receivers = new Map<string, OutputLinesSideLoad[]>();
    for (const load of graph.side_loads) receivers.set(load.receiver, [...(receivers.get(load.receiver) ?? []), load]);
    for (const loads of receivers.values()) {
        const at = place(physical);
        const senders = loads.filter(load => at.has(load.sender)).sort((a, b) => at.get(a.sender)! - at.get(b.sender)!);
        const slots = senders.map(load => at.get(load.sender)!);
        const lines = senders.map(load => physical[at.get(load.sender)!]);
        const upstream_first = senders.map((load, k) => ({ load, line: lines[k] })).sort((a, b) => upstreamFirst(a.load) - upstreamFirst(b.load));
        slots.forEach((slot, k) => { physical[slot] = upstream_first[k].line; });
    }
    const physical_at = place(physical);
    const rest = graph.lines.filter(line => !physical_at.has(line.id));
    const sourceAt = (line: OutputLinesLine) => line.id.startsWith(DRAIN) ? physical_at.get(line.id.slice(DRAIN.length)) : undefined;
    const drains = rest.filter(line => sourceAt(line) !== undefined).sort((a, b) => sourceAt(a)! - sourceAt(b)!);
    const lines = [...physical, ...drains, ...rest.filter(line => sourceAt(line) === undefined)];
    const at = place(lines);
    const order = (id: string) => at.get(id) ?? Number.MAX_SAFE_INTEGER;
    const side_loads = [...graph.side_loads].sort((a, b) => order(a.receiver) - order(b.receiver) || order(a.sender) - order(b.sender));
    return { lines, side_loads };
}



/** Why a line with an end cannot have a terminal lane, or null where it can */
function refusalOf(id: string, source: OutputLineSource): string | null {
    if (source.belt === null) return `Output line "${id}" ends on no belt of the config.`;
    if (source.lane === null) return `Output line "${id}" ends on transport line ${source.physical} of belt ${source.belt}, which has no lane for it.`;
    return null;
}



/**
 * The `output_lines` section of the import, from the lines a walk of the belts gives: in the merge order, the drops by
 * inserter and copy with their entity numbers, a terminal lane for each line with an end (a drain's is its source line's),
 * and the fallbacks by inserter and copy. A line with an end on no belt row or no lane refuses the lines joined to it: they
 * are left out, and each of their drops is a fallback (`graph-refused`). Lines of fallbacks alone are written as
 * `{ fallbacks }`. The belts and inserters are returned as given: each inserter keeps its side-load mark. The
 * `drop:side-loaded` note of each inserter that has a drop in the section is removed from the notes.
 */
export function writeOutputLines(inputs: OutputLinesWriterInputs): OutputLinesWritten {
    const { belts, inserters, graph } = inputs;
    const entityOf = (inserter: number) => inputs.inserter_entities.get(inserter) ?? null;
    const sourceOf = (id: string) => {
        const source = inputs.terminal_sources.get(id) ?? inputs.terminal_sources.get(sourceKey(id));
        if (source === undefined) throw new Error(`Output line "${id}" has an end and no config belt it ends on`);
        return source;
    };
    const { lines: ordered, side_loads: ordered_loads } = mergeOrder(graph);
    const component = outputLineComponents(graph);
    const refused = new Map<string, string>();
    for (const line of ordered) {
        if (line.end === undefined) continue;
        const reason = refusalOf(line.id, sourceOf(line.id));
        if (reason !== null && !refused.has(component(line.id))) refused.set(component(line.id), reason);
    }
    const kept = (id: string) => !refused.has(component(id));
    const lines = ordered.filter(line => kept(line.id));
    const side_loads = ordered_loads.filter(load => kept(load.receiver));
    const splitters = graph.splitters.filter(splitter => kept(splitter.inputs.left[0]));
    const byInserter = <T extends { inserter: number; copy: number }>(a: T, b: T) => a.inserter - b.inserter || a.copy - b.copy;
    const drops = graph.drops.filter(drop => kept(drop.line)).sort(byInserter)
        .map(drop => ({ inserter: drop.inserter, copy: drop.copy, entity: entityOf(drop.inserter), line: drop.line, spot: drop.spot }));
    const fallbacks: OutputLinesFallback[] = [...graph.fallbacks, ...graph.drops.filter(drop => !kept(drop.line)).map((drop): OutputLinesFallback => ({
        inserter: drop.inserter, copy: drop.copy, entity: entityOf(drop.inserter), rule: "graph-refused", reason: refused.get(component(drop.line))!, cause: "missing-exit",
    }))].sort(byInserter);
    if (lines.length === 0) {
        return { inserters, belts, ...(fallbacks.length > 0 && { output_lines: { fallbacks } }), notes: inputs.notes };
    }
    const terminal_lanes = lines.filter(line => line.end !== undefined).map((line): OutputLinesTerminalLane => {
        const { belt, lane, physical } = sourceOf(line.id);
        return { line: line.id, belt: belt!, lane: lane!, physical };
    });
    const output_lines: OutputLinesGraph = { lines, side_loads, splitters, drops, terminal_lanes, copies: graph.copies, fallbacks };
    const written = new Set(drops.flatMap(drop => drop.entity === null ? [] : [drop.entity]));
    const notes = inputs.notes.filter(note => !(note.code === "drop:side-loaded" && written.has(note.entity_number)));
    return { inserters, belts, output_lines, notes };
}



/**
 * The section of a walk: each component written and checked on its own, a component the checks refuse written as
 * fallbacks (`graph-refused`) with one sentence that the check refused them, then every kept component and every
 * fallback written as one section. Null where the walk gives no line and no fallback.
 */
export function outputLinesOf(walked: OutputWalk, belts: BeltConfig[], inserters: InserterConfig[], inserter_entities: ReadonlyMap<number, number>): {
    section: OutputLines | null;
    fallbacks: OutputLinesFallback[];
    /** The inserters with a drop on the written lines, by entity number */
    dropped: number[];
    /** The loaders that end the written lines, by entity number */
    loaders: number[];
    /** Unpaired underground entrances ending the written lines, by entity number */
    unpaired_entrances: number[];
} {
    const fallbacks: OutputLinesFallback[] = [...walked.fallbacks];
    const graph: OutputLinesWalk = { lines: [], side_loads: [], splitters: [], drops: [], copies: 1, fallbacks: [] };
    const terminal_sources = new Map<string, OutputLineSource>();
    const dropped: number[] = [];
    const loaders: number[] = [];
    const unpaired_entrances = new Set<number>();
    for (const component of walked.components) {
        const alone = writeOutputLines({ belts, inserters, notes: [], inserter_entities, terminal_sources: component.terminal_sources, graph: component.walk });
        const problems = alone.output_lines === undefined ? [] : outputLinesProblems(alone.output_lines, { inserters, belts });
        if (problems.length > 0) {
            // the check's own words name lines by entity number: the note says only that the check refused them
            const reason = "The check of the output lines found a problem in this line, so it is not modelled.";
            for (const d of component.drops) fallbacks.push({ inserter: d.inserter, copy: 1, entity: d.entity, rule: "graph-refused", reason });
            continue;
        }
        graph.lines.push(...component.walk.lines);
        graph.side_loads.push(...component.walk.side_loads);
        graph.splitters.push(...component.walk.splitters);
        graph.drops.push(...component.walk.drops);
        for (const [id, source] of component.terminal_sources) terminal_sources.set(id, source);
        dropped.push(...component.drops.map((d) => d.entity));
        loaders.push(...component.loaders);
        for (const entrance of component.unpaired_entrances) unpaired_entrances.add(entrance);
    }
    graph.fallbacks = fallbacks.sort((a, b) => a.inserter - b.inserter || a.copy - b.copy);
    const written = writeOutputLines({ belts, inserters, notes: [], inserter_entities, terminal_sources, graph });
    return { section: written.output_lines ?? null, fallbacks: graph.fallbacks, dropped, loaders, unpaired_entrances: [...unpaired_entrances].sort((a, b) => a - b) };
}

export function readEntityCounts(
    world: BuildWorld, geometry: BuildGeometry, flows: BuildFlows,
    not_clocked_numbers: ReadonlySet<number>, untouched: ReadonlySet<number>, omitted_supply_chests: ReadonlySet<number>,
): { counts: Map<ReadKind, number>; ignored: Map<string, number> } {
    const counts = new Map<ReadKind, number>();
    const ignored = new Map<string, number>();
    // a machine whose recipe a wired circuit sets, and any crafting machine that gets no row, is not read: its note names it in the line of what is not
    const wired_recipe = new Set(flows.circuit_set.filter((c) => c.sets === "recipe" && c.wired).map((c) => c.entity_number));
    for (const e of world.entities) {
        if (wired_recipe.has(e.entity_number) || not_clocked_numbers.has(e.entity_number)) continue;
        // Count only chests read for this import.
        if (untouched.has(e.entity_number) || omitted_supply_chests.has(e.entity_number)) continue;
        const kind = readKindOf(e.prototype);
        if (kind !== null) counts.set(kind, (counts.get(kind) ?? 0) + 1);
        else if (e.prototype === null || !BELT_TYPES.includes(e.prototype)) ignored.set(e.name, (ignored.get(e.name) ?? 0) + 1);
    }
    if (geometry.lines.length > 0) counts.set("belt", geometry.lines.length);
    return { counts, ignored };
}

export function buildImportSpeeds(
    ids: BuildIds,
    kept_chests: readonly BuildIds["chests"][number][],
    entity_of: ReadonlyMap<number, BuildEntity>,
    speed_of: ReadonlyMap<number, SpeedResult["rows"][number]>,
    data: FactorioData,
    bonuses: ImportInputs["research"]["bonuses"],
    silos: readonly { id: number; recipe: string }[],
    recipeOfMachine: (entity_number: number) => string,
    percent: (value: { toDecimal(): number } | undefined) => number,
): ImportSpeed[] {
    const entityOf = (n: number): BuildEntity => entity_of.get(n)!;
    const modulesIn = (e: BuildEntity) => (ofKind(e, "machine", "drill", "rocket-silo")?.requests ?? [])
        .filter((r) => own(data.module, r.item) !== undefined)
        .reduce((sum, r) => sum + (Number.isInteger(r.count) && (r.count as number) > 0 ? (r.count as number) : 1), 0);
    const baseEffect = (row: { effect_receiver?: { base_effect?: { productivity?: number } } } | undefined) => 100 * (row?.effect_receiver?.base_effect?.productivity ?? 0);
    const capOf = (recipe: string) => 100 * (own(data.recipe, recipe)?.maximum_productivity ?? 3);
    const effectBonus = (part: NonNullable<SpeedResult["rows"][number]["parts"]["energy"]>): ImportEffectBonus => ({
        base: part.base.toDecimal(),
        modules: part.modules.toDecimal(),
        beacons: part.beacons.toDecimal(),
        min: part.min,
        total: part.total.toDecimal(),
    });
    const moduleEffect = (m: SpeedResult["rows"][number]["parts"]["own_modules"][number]): ImportModuleEffect => ({
        item: decodedItemRef(m.item, m.quality) ?? itemRef(m.item),
        count: m.count,
        speed: m.speed.toDecimal(),
        productivity: m.productivity.toDecimal(),
        energy: m.energy.toDecimal(),
    });
    const beaconPrototype = (p: SpeedResult["rows"][number]["parts"]["beacon_prototypes"][number]): ImportBeaconPrototype => ({
        prototype: p.prototype,
        count: p.count,
        profile: p.profile,
        groups: p.groups.map((g) => ({
            prototype: g.prototype,
            quality: isItemQuality(g.quality) ? g.quality : "normal",
            count: g.count,
            efficiency: g.efficiency.toDecimal(),
            modules: g.modules.map(moduleEffect),
            passed: { speed: g.passed.speed.toDecimal(), productivity: g.passed.productivity.toDecimal(), energy: g.passed.energy.toDecimal() },
        })),
        given: { speed: p.given.speed.toDecimal(), productivity: p.given.productivity.toDecimal(), energy: p.given.energy.toDecimal() },
    });
    const speedRow = (list: ImportSpeed["list"], id: number, n: number, base: number, research: number, cap: number | null): ImportSpeed => {
        const row = speed_of.get(n);
        const total = percent(row?.productivity);
        const parts = row?.parts;
        return {
            list, id, beacons: row?.beacons.length ?? 0, modules: modulesIn(entityOf(n)),
            productivity: {
                base, modules: total - base,
                ...(parts && { own_modules: parts.productivity.modules.toDecimal(), beacons: parts.productivity.beacons.toDecimal() }),
                research, cap,
            },
            ...(parts && row?.crafting_speed !== undefined && parts.base_speed !== undefined && parts.quality_multiplier !== undefined && parts.quality_speed !== undefined && {
                speed: {
                    ...effectBonus(parts.speed),
                    base_speed: parts.base_speed.toDecimal(),
                    quality_multiplier: parts.quality_multiplier.toDecimal(),
                    quality_speed: parts.quality_speed.toDecimal(),
                    crafting_speed: row.crafting_speed.toDecimal(),
                },
            }),
            ...(parts && list === "drills" && { speed_bonus: effectBonus(parts.speed) }),
            ...(parts?.energy && { energy: effectBonus(parts.energy) }),
            ...(parts && {
                own_modules: parts.own_modules.map(moduleEffect),
                beacon_prototypes: parts.beacon_prototypes.map(beaconPrototype),
            }),
        };
    };
    return [
        ...ids.machines.map((m) => {
            const recipe = recipeOfMachine(m.entity_number);
            return speedRow("machines", m.id, m.entity_number, baseEffect(own(data.crafting_machine, entityOf(m.entity_number).prototype)), own(bonuses.recipes, recipe)?.productivity_bonus ?? 0, capOf(recipe));
        }),
        ...ids.drills.map((d) => speedRow("drills", d.id, d.entity_number, baseEffect(own(data["mining-drill"], entityOf(d.entity_number).prototype)), bonuses.mining_drill_productivity_bonus, null)),
        ...kept_chests.filter((c) => c.chest_type === "rocket-silo").map((c) => {
            const recipe = silos.find((s) => s.id === c.id)?.recipe ?? "";
            return speedRow("chests", c.id, c.entity_number, baseEffect(own(data.rocket_silo, entityOf(c.entity_number).prototype)), own(bonuses.recipes, recipe)?.productivity_bonus ?? 0, capOf(recipe));
        }),
    ].sort((a, b) => SPEED_LISTS.indexOf(a.list) - SPEED_LISTS.indexOf(b.list) || a.id - b.id);
}

export function terminalsAtCut(
    section: OutputLines | null,
    walk_target: ItemRef | null,
    listed: { inserters: InserterConfig[]; belts: BeltConfig[] },
    geometry: BuildGeometry,
    flows: BuildFlows,
    line_of_piece: ReadonlyMap<number, number>,
    belt_ids: ReadonlyMap<number, BeltId>,
    belt_places: ReadonlyMap<number, number>,
): Map<string, Map<string, { place: number; lane: number; capacity: number }>> {
    const terminals_at_cut = new Map<string, Map<string, { place: number; lane: number; capacity: number }>>();
    if (section === null || !("drops" in section)) return terminals_at_cut;
    assert(walk_target !== null, "A walked output line requires an item");
    const line = outputLineOf({ setpoint: { item: walk_target, copies: section.copies }, inserters: listed.inserters,
        belts: listed.belts, output_lines: section })!;
    const drops = [...line.drops.values()];
    const reaches = endsOfDrops({ line, drops });
    const landings = new Map(geometry.drops.map(drop => [drop.inserter, drop]));
    for (const drop of drops) {
        const landing = drop.entity === null ? undefined : landings.get(drop.entity);
        if (landing === undefined || landing.line.value === null) continue;
        const first = line_of_piece.get(landing.piece);
        if (first === undefined) continue;
        const key = `${first}/${flows.drop_lane_at_outlet?.get(landing.inserter) ?? landing.line.value}`;
        const ends = reaches.get(outputLineDropKey(drop.inserter, drop.copy)) ?? [];
        const at_cut = terminals_at_cut.get(key) ?? new Map();
        for (const terminal of line.terminal_lanes) {
            if (!ends.includes(terminal.line)) continue;
            const belt = listed.belts.find(row => row.id === terminal.belt);
            const first = belt_ids.get(terminal.belt)?.first_line;
            const place = first === undefined ? undefined : belt_places.get(first);
            if (belt !== undefined && place !== undefined) {
                at_cut.set(`${place}/${terminal.physical}`, { place, lane: terminal.physical, capacity: lanesCapacityOf(belt, [terminal.lane]).toDecimal() });
            }
        }
        if (at_cut.size > 0) terminals_at_cut.set(key, at_cut);
    }
    return terminals_at_cut;
}
