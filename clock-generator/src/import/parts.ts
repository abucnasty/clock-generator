/** Units and belt-cut parts of a paste. Entity numbers are the keys; config row ids stay local to each import. */
import type { FactorioData } from "../data/factorio-data-types";
import type { BlueprintEntityRead } from "./blueprint-entities";
import { burnerFuelsOf, soleFuelOf } from "./burner-fuels";
import { knownLaneItem, type BuildFlows } from "./flows";
import type { BuildGeometry } from "./geometry";
import type { ImportBuild, ImportPart, ImportUnit } from "./outcome";
import type { BuildWorld } from "./world";
import { isBeltBuffer } from "../config/belt-buffer";

const sorted = (values: Iterable<number>) => [...new Set(values)].sort((a, b) => a - b);
const members = (unit: ImportUnit) => [...unit.machines, ...unit.drills, ...unit.chests, ...unit.inserters];

/** All physical units for cutting, and the parts that have at least one machine row. */
export function partsOf(build: ImportBuild, world: BuildWorld, geometry: BuildGeometry, flows: BuildFlows): { units: ImportUnit[]; parts: ImportPart[] } {
    const numberOf = new Map<string, number>(build.entities.flatMap(e => e.row ? [[`${e.row.list}:${e.row.id}`, e.entity_number] as const] : []));
    for (const i of build.layout.inserter_lines) if (i.held_back) numberOf.set(`held:${i.id}`, i.entity_number);
    for (const d of build.layout.drills) if (d.drill === null) numberOf.set(`held-drill:${d.place}`, d.entity_number);
    type Node = { number: number; kind: "machines" | "drills" | "chests"; recipe?: string };
    const nodes = new Map<string, Node>();
    const add = (key: string, kind: Node["kind"], number: number | undefined, recipe?: string) => {
        if (number !== undefined) nodes.set(key, { number, kind, recipe });
    };
    for (const m of build.machines) add(`machine:${m.id}`, "machines", numberOf.get(`machines:${m.id}`), m.recipe);
    // an infinity chest is a supply or a sink outside the units, unless it keeps what a belt pickup gives it (config/belt-buffer.ts)
    for (const c of build.chests) if (c.type !== "infinity-chest" || isBeltBuffer(build, c)) add(`chest:${c.id}`, "chests", numberOf.get(`chests:${c.id}`));
    for (const d of build.drills) add(`drill:${d.id}`, "drills", numberOf.get(`drills:${d.id}`));
    for (const d of build.layout.held_back.drills) add(`held-drill:${d.id}`, "drills", numberOf.get(`held-drill:${d.id}`));
    // An unresolved machine or buffer can have no config row yet. Physical ends still put it in its unit. A machine whose
    // recipe a wired circuit sets is left out of the paste, and so of every unit.
    const nodeAt = new Map([...nodes].map(([key, node]) => [node.number, key]));
    const leftOut = new Set(flows.circuit_set.filter(c => c.sets === "recipe" && c.wired).map(c => c.entity_number));
    for (const entity of world.entities) {
        if (nodeAt.has(entity.entity_number) || leftOut.has(entity.entity_number)) continue;
        const kind = ["assembling-machine", "furnace"].includes(entity.prototype ?? "") ? "machines"
            : entity.prototype === "mining-drill" ? "drills"
                : ["container", "logistic-container", "linked-container"].includes(entity.prototype ?? "") ? "chests" : null;
        if (kind !== null) {
            const key = `entity:${entity.entity_number}`;
            add(key, kind, entity.entity_number);
            nodeAt.set(entity.entity_number, key);
        }
    }
    const parent = new Map([...nodes.keys()].map(k => [k, k]));
    const find = (key: string): string => {
        const p = parent.get(key)!;
        if (p === key) return key;
        const root = find(p);
        parent.set(key, root);
        return root;
    };
    const join = (a: string, b: string) => { if (nodes.has(a) && nodes.has(b)) parent.set(find(a), find(b)); };
    const arms = geometry.ends.map(i => ({ number: i.inserter, source: i.source === null ? undefined : nodeAt.get(i.source.entity_number), sink: i.sink === null ? undefined : nodeAt.get(i.sink.entity_number) }));
    for (const i of arms) if (i.source !== undefined && i.sink !== undefined) join(i.source, i.sink);
    for (const d of flows.drills) {
        // The physical target is available even while the drill's ore (and its furnace's recipe) is pending.
        const from = nodeAt.get(d.entity_number);
        const to = nodeAt.get(d.target.entity_number);
        if (from !== undefined && to !== undefined) join(from, to);
    }
    const groups = new Map<string, string[]>();
    for (const key of nodes.keys()) groups.set(find(key), [...(groups.get(find(key)) ?? []), key]);
    const units = [...groups.values()].filter(keys => keys.some(k => nodes.get(k)!.kind === "machines")).map(keys => {
        const mine = new Set(keys);
        const ofKind = (kind: Node["kind"]) => sorted(keys.filter(k => nodes.get(k)!.kind === kind).map(k => nodes.get(k)!.number));
        const machines = ofKind("machines");
        const inserters = sorted(arms.filter(i => (i.source !== undefined && mine.has(i.source)) || (i.sink !== undefined && mine.has(i.sink))).map(i => i.number));
        return { key: machines[0], part: machines[0], machines, drills: ofKind("drills"), chests: ofKind("chests"), inserters };
    }).sort((a, b) => a.key - b.key);
    const partParent = new Map(units.map(u => [u.key, u.key]));
    const rootOf = (key: number): number => {
        const p = partParent.get(key)!;
        if (p === key) return key;
        const root = rootOf(p);
        partParent.set(key, root);
        return root;
    };
    const first = new Map<string, number>();
    const lineOf = new Map(geometry.lines.flatMap(l => l.pieces.map(p => [p, l.first] as const)));
    for (const unit of units) {
        const drops = geometry.drops.filter(i => unit.inserters.includes(i.inserter)).flatMap(i => lineOf.has(i.piece) ? [lineOf.get(i.piece)!] : []);
        const recipes = [...new Set(build.machines.filter(m => unit.machines.includes(numberOf.get(`machines:${m.id}`)!)).map(m => m.recipe))].sort();
        const keys = drops.length > 0 ? sorted(drops).map(n => `belt:${n}`) : [`recipes:${JSON.stringify(recipes)}`];
        for (const key of keys) {
            const previous = first.get(key);
            if (previous === undefined) first.set(key, unit.key);
            else partParent.set(rootOf(unit.key), rootOf(previous));
        }
    }
    const partGroups = new Map<number, ImportUnit[]>();
    for (const unit of units) partGroups.set(rootOf(unit.key), [...(partGroups.get(rootOf(unit.key)) ?? []), unit]);
    const clocked = clockedNumbers(build);
    const parts = [...partGroups.values()].filter(group => group.some(unit => unit.machines.some(n => clocked.has(n)))).map(group => {
        const keys = sorted(group.map(u => u.key));
        for (const unit of group) unit.part = keys[0];
        return { key: keys[0], units: keys };
    }).sort((a, b) => a.key - b.key);
    return { units, parts: parts.length < 2 ? [] : parts };
}

const clockedNumbers = (build: ImportBuild) => new Set(build.entities.filter(e => e.row?.list === "machines").map(e => e.entity_number));

/** A request can cut offered units only, and must retain at least one machine row. */
export function selectedUnits(build: ImportBuild, request: readonly number[] = []): ImportUnit[] {
    const wanted = new Set(request);
    const kept = build.units.filter(u => members(u).some(n => wanted.has(n)));
    if (kept.length === 0 || kept.length === build.units.length) return [];
    const clocked = clockedNumbers(build);
    return kept.some(unit => unit.machines.some(n => clocked.has(n))) ? kept : [];
}

/** Entities outside every unit stay in every cut, including every beacon and machine-free group. */
export function removedEntities(units: readonly ImportUnit[], kept: readonly ImportUnit[]): Set<number> {
    const keys = new Set(kept.map(u => u.key));
    return new Set(units.filter(u => !keys.has(u.key)).flatMap(members));
}

export type CutLaneRole = { line: number; lane: 1 | 2; role: "takes" | "drops"; item: string };

/**
 * Per physical transport lane, a kept dropper and taker close the lane; no outside actors are invented. A pickup takes
 * the lanes of what its sink takes: a machine's ingredients and its one fuel, or the item of a chest of one item; else
 * its near lane.
 */
export function cutLaneRoles(geometry: BuildGeometry, flows: BuildFlows, entities: readonly BlueprintEntityRead[], data: FactorioData, selectedInserters: ReadonlySet<number>): CutLaneRole[] {
    return cutLanesOf(geometry, flows, entities, data, selectedInserters).roles;
}

/**
 * The cut's takes lanes that show a supply field, as `line:lane`: a lane whose item is known, and that a selected pickup
 * taking it lets through its own filters (filters that a circuit sets let nothing through that is known). A lane a pickup
 * keeps only as its near lane, with no known item or one its filters block, shows none.
 */
export function suppliedCutLanes(geometry: BuildGeometry, flows: BuildFlows, entities: readonly BlueprintEntityRead[], data: FactorioData, selectedInserters: ReadonlySet<number>): Set<string> {
    return cutLanesOf(geometry, flows, entities, data, selectedInserters).supplied;
}

function cutLanesOf(geometry: BuildGeometry, flows: BuildFlows, entities: readonly BlueprintEntityRead[], data: FactorioData, selectedInserters: ReadonlySet<number>): { roles: CutLaneRole[]; supplied: Set<string> } {
    const supplied = new Set<string>();
    const lineOf = new Map(geometry.lines.flatMap(l => l.pieces.map(p => [p, l.first] as const)));
    const itemOf = (line: number, lane: number) => knownLaneItem(flows, line, lane);
    /** Whether an inserter's filters let the item through: no filter, a whitelist that names it, or a blacklist that does not */
    const lets = (n: number, item: string): boolean => {
        const e = entities.find(it => it.entity_number === n);
        if (!e?.use_filters || !e.filters.some(f => f.item !== undefined)) return true;
        return e.filters.some(f => f.item === item) !== (e.filter_mode === "blacklist");
    };
    const roles = new Map<string, { line: number; lane: 1 | 2; takes: boolean; drops: boolean }>();
    const mark = (line: number | undefined, lane: number | null, role: "takes" | "drops") => {
        if (line === undefined || (lane !== 1 && lane !== 2)) return;
        const key = `${line}:${lane}`;
        const row = roles.get(key) ?? { line, lane, takes: false, drops: false };
        row[role] = true;
        roles.set(key, row);
    };
    for (const drop of geometry.drops) if (selectedInserters.has(drop.inserter)) mark(lineOf.get(drop.piece), drop.line.value, "drops");
    for (const pickup of geometry.pickups) {
        if (!selectedInserters.has(pickup.inserter)) continue;
        const line = lineOf.get(pickup.piece);
        if (line === undefined) continue;
        const end = geometry.ends.find(e => e.inserter === pickup.inserter)?.sink;
        const recipe = end?.target === "machine" ? (flows.machines.find(m => m.entity_number === end.entity_number)?.recipe ?? entities.find(e => e.entity_number === end.entity_number)?.recipe) : undefined;
        // the data's empty recipe holds an empty object for its list
        const listed = recipe ? data.recipe[recipe]?.ingredients : undefined;
        const entries = Array.isArray(listed) ? listed : [];
        const ingredients = new Set(entries.map(i => i.name));
        // a machine's one fuel that is no ingredient (a biochamber's nutrients) is taken too
        const machine = end?.target === "machine" ? entities.find(e => e.entity_number === end.entity_number)?.name : undefined;
        const fuel = machine === undefined ? null : soleFuelOf(burnerFuelsOf(data, machine), new Set(entries.filter(i => i.type !== "fluid").map(i => i.name)));
        if (fuel !== null) ingredients.add(fuel);
        // a chest of one item takes that item, where this inserter's own filters let it through; filters that a circuit sets
        // are not known, so such an inserter keeps its near lane
        const held = end?.target === "chest" ? flows.chests.find(c => c.entity_number === end.entity_number)?.items : undefined;
        const circuitFilters = flows.circuit_set.some(c => c.entity_number === pickup.inserter && c.sets === "filters");
        if (held?.length === 1 && !circuitFilters && lets(pickup.inserter, held[0])) ingredients.add(held[0]);
        let lanes = ([1, 2] as const).filter(lane => ingredients.has(itemOf(line, lane)));
        if (lanes.length === 2 && itemOf(line, 1) === itemOf(line, 2)) lanes = [pickup.near_lane.value ?? 1];
        if (lanes.length === 0) lanes = [pickup.near_lane.value ?? 1];
        for (const lane of lanes) {
            mark(line, lane, "takes");
            const item = itemOf(line, lane);
            if (item !== "" && !circuitFilters && lets(pickup.inserter, item)) supplied.add(`${line}:${lane}`);
        }
    }
    const listed = [...roles.values()].filter(r => r.takes !== r.drops).map(r => ({ line: r.line, lane: r.lane, role: r.takes ? "takes" as const : "drops" as const, item: itemOf(r.line, r.lane) }))
        .sort((a, b) => a.line - b.line || a.lane - b.lane);
    return { roles: listed, supplied: new Set([...supplied].filter(key => listed.some(r => r.role === "takes" && `${r.line}:${r.lane}` === key))) };
}
