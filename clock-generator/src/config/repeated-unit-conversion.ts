import { canonicalRate } from "./setpoint-rate";
import { topologyOfKept } from "./fluid-topology";
import { buildKeyOf, withoutPastedBuild } from "./pasted-build";
import { withByProductLanes } from "./by-product-lanes";
import { Config, ConfigSchema, RepeatedUnitConfigSchema } from './schema';
import { followOutputLines, followRowNumbers } from './row-numbers';
import { findRepeatedUnits } from './copies-validator';
import { unitCapacity, unitsMakeTheirShare } from './speed-as-capacity';
import { outsideSupplyOf } from './outside-supply';
import { chestInCopy } from './modelled-chest';
import { gcdNumberSigned } from '../data-types/fraction';
import { multipliedCopies } from './copies-value';
import { orderByMachineDependencies } from '../common/order-by-machine-dependencies';
import { outputLineComponents, type OutputLines } from './output-lines';

export type ConversionEntityKind = 'machines' | 'inserters' | 'belts' | 'chests' | 'drills';
export interface RetainedConversionEntity { sourceIndex: number; sourceId?: number; resultId: number }
export type RetainedConversionEntities = Record<ConversionEntityKind, RetainedConversionEntity[]>;
export type RepeatedUnitConversionReasonCode = 'invalid-config' | 'invalid-references' | 'not-repeated'
    | 'unassigned-entities' | 'nonuniform-units' | 'unsupported-boundary' | 'unsupported-order'
    | 'copies-not-representable' | 'candidate-still-repeated' | 'split-not-divisor' | 'split-by-capacity' | 'near-lane-differs'
    | 'lane-ends-differ' | 'output-lines-not-splittable';
/** A unit the reason names, by the ids of its machines */
export interface NamedConversionUnit { number: number; machines: number[] }
export interface RepeatedUnitConversionReason {
    code: RepeatedUnitConversionReasonCode; message: string;
    /** The units that differ from the others, where the reason is that the units differ */
    units?: NamedConversionUnit[];
    /** The belts the reason names, by their config ids */
    belts?: number[];
}
/** A unit of the build as the proof finds it, in the order of its lowest machine: the ids of its entities */
interface ConversionUnitMembers { machines: number[]; inserters: number[]; chests: number[]; drills: number[] }
export interface ConversionUnit extends ConversionUnitMembers {
    kept: boolean;
    /** The kept unit it is a copy of, by its place in the plan's units; its own place where it is kept. Machines pair by their place in the units' lists */
    copy_of: number;
}
export type RepeatedUnitSource = Pick<Config, 'machines' | 'inserters' | 'belts' | 'chests' | 'drills' | 'output_lines' | 'overrides'>;
export interface RepeatedUnitStructure {
    units: ConversionUnitMembers[];
    splits: number[];
}
export interface RepeatedUnitConversionPlan {
    kind: 'available'; sourceConfigKey: string;
    /** How many copies of one unit the build holds by the proof */
    multiplicity: number;
    /** How many copies the build is cut into: a divisor of the multiplicity, each copy `multiplicity / split` units */
    split: number;
    previousCopies: number; copies: number;
    candidate: Config; retained: RetainedConversionEntities;
    /** Every unit the proof found, the kept ones marked */
    units: ConversionUnit[];
}
export interface RepeatedUnitConversionOptions {
    /** How many copies to cut the build into, a divisor of the multiplicity; the whole multiplicity by default (one unit), 1 for the whole build */
    split?: number;
}
/** One of the equal copies of a build, for a clock that is planned on it and then judged on the whole build (`equalCopiesOf`) */
export interface EqualCopies {
    count: number;
    one_copy: Config;
    /** Each entity of the one copy ("inserter:3", "belt:1") with its partner in every copy by its key in the build, the kept copy's first */
    partners: Record<string, string[]>;
}
/** How units are compared: `exact` for a build that is planned as copies, `loose` for a clock that the whole build then judges */
type Pairing = 'exact' | 'loose';
export type RepeatedUnitConversionResult = RepeatedUnitConversionPlan
    | { kind: 'unavailable'; reason: RepeatedUnitConversionReason };

const kinds: ConversionEntityKind[] = ['machines', 'inserters', 'belts', 'chests', 'drills'];
type Row = { id?: number };
type NodeKind = 'machine' | 'chest' | 'drill';
type End = Config['inserters'][number]['source'];
const keyOf = (kind: string, id: number): string => `${kind}:${id}`;
const own = (value: object, key: string): boolean => Object.prototype.hasOwnProperty.call(value, key);
class Refusal extends Error {
    constructor(readonly code: RepeatedUnitConversionReasonCode, message: string) { super(message); }
}
function refuse(code: RepeatedUnitConversionReasonCode, message: string): never { throw new Refusal(code, message); }

/** Preserve property presence and ordered arrays; canonicalize only object-key order. */
function canonical(value: unknown): string {
    if (value === undefined) return 'undefined';
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(',')}}`;
}
function clone<T>(value: T): T {
    if (Array.isArray(value)) return value.map(clone) as T;
    if (value !== null && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, clone(child)])) as T;
    }
    return value;
}
/** Zod strips unknown keys. Check coverage without adopting its normalized output. */
function supported(source: unknown, parsed: unknown): boolean {
    if (source === null || typeof source !== 'object') return typeof source !== 'number' || Number.isFinite(source);
    if (parsed === null || typeof parsed !== 'object') return false;
    return Object.keys(source).every(key => own(parsed, key)
        && supported((source as Record<string, unknown>)[key], (parsed as Record<string, unknown>)[key]));
}
function arrays(config: RepeatedUnitSource): Record<ConversionEntityKind, Row[]> {
    return { machines: config.machines, inserters: config.inserters, belts: config.belts,
        chests: config.chests ?? [], drills: config.drills?.configs ?? [] };
}
interface Component { nodes: Set<string>; inserters: number[]; minimum_machine: number }
interface Analysis {
    rows: Record<ConversionEntityKind, Row[]>;
    ids: Record<ConversionEntityKind, Map<number, number>>;
    components: Component[];
    component_of: Map<string, number>;
    users: Map<string, Set<number>>;
}

/** Validate every reference and assign every row, including machine-free subsystems. */
function analyze(config: RepeatedUnitSource, schema: typeof ConfigSchema | typeof RepeatedUnitConfigSchema = ConfigSchema): Analysis {
    const parsed = schema.safeParse(config);
    if (!parsed.success || !supported(config, parsed.data)) {
        refuse('invalid-config', 'The selection contains invalid or unsupported configuration fields.');
    }
    const rows = arrays(config);
    const ids = {} as Analysis['ids'];
    for (const kind of kinds) {
        ids[kind] = new Map();
        let previous = 0;
        rows[kind].forEach((row, index) => {
            const id = row.id ?? index + 1;
            if (ids[kind].has(id)) refuse('invalid-references', `Duplicate ${kind} ID ${id}.`);
            ids[kind].set(id, index);
            if (id <= previous) refuse('unsupported-order', 'Entity IDs must increase in their original row order.');
            previous = id;
        });
    }
    const endpointKind = (end: End): ConversionEntityKind => end.type === 'machine' ? 'machines' : end.type === 'belt' ? 'belts' : 'chests';
    const checkEnd = (end: End): void => {
        const index = ids[endpointKind(end)].get(end.id);
        if (index === undefined) refuse('invalid-references', `Missing ${end.type} ${end.id}.`);
        if (end.type === 'belt') {
            const lane = end.near_lane ?? end.drop?.lane;
            if (lane !== undefined && lane > config.belts[index].lanes.length) {
                refuse('invalid-references', `Belt ${end.id} does not contain lane ${lane}.`);
            }
        }
    };
    config.inserters.forEach(ins => { checkEnd(ins.source); checkEnd(ins.sink); });
    const parent = new Map<string, string>();
    config.machines.forEach(row => parent.set(keyOf('machine', row.id), keyOf('machine', row.id)));
    // a chest of any type that keeps what it is given is a member of its copy, as in the copies check (copies-validator.ts)
    const chest_types = new Map((config.chests ?? []).map(row => [keyOf('chest', row.id), chestInCopy(config, row).type]));
    chest_types.forEach((type, key) => { if (type !== 'infinity-chest') parent.set(key, key); });
    config.drills?.configs.forEach(row => parent.set(keyOf('drill', row.id), keyOf('drill', row.id)));
    const find = (key: string): string => {
        const next = parent.get(key)!;
        if (next === key) return key;
        const root = find(next);
        parent.set(key, root);
        return root;
    };
    const join = (a: string, b: string): void => { parent.set(find(a), find(b)); };
    config.inserters.forEach(ins => {
        const a = keyOf(ins.source.type, ins.source.id), b = keyOf(ins.sink.type, ins.sink.id);
        if (parent.has(a) && parent.has(b)) join(a, b);
    });
    // the copies of a machine that places its results into a container are not converted (yet): the conversion follows
    // inserters between entities, not a machine to its result target
    if (config.machines.some(machine => machine.result_target !== undefined)) {
        refuse('unsupported-boundary', 'A machine that places its results into a container is not supported in repeated copies.');
    }
    config.drills?.configs.forEach(drill => {
        // the copies of a drill into a chest are not converted (yet): the conversion follows a drill to its machine
        if (drill.target.type !== 'machine') refuse('unsupported-boundary', 'A drill into a chest is not supported in repeated copies.');
        if (!ids.machines.has(drill.target.id)) refuse('invalid-references', `Missing drill target ${drill.target.id}.`);
        join(keyOf('drill', drill.id), keyOf('machine', drill.target.id));
    });
    // Outside supply (outside-supply.ts) is supply from outside the copies: its inserters and their chests are left out of
    // the one copy, and the belt counts as supplied, as its lanes state. So is a chest nothing refers to. A chest something
    // drops into (an inserter, a machine that places its results, a drill) is part of the build's flow, and an inserter from
    // it is not left out. Nor is one with enable windows of its own, which no copy holds: the conversion is refused.
    const supply = outsideSupplyOf(config);
    // a chest alone in its subsystem, that such inserters alone take from, or that nothing refers to
    const outsideChest = (nodes: Set<string>): boolean => nodes.size === 1
        && [...nodes].every(key => key.startsWith('chest:') && supply.chests.has(Number(key.slice('chest:'.length))));
    const groups = new Map<string, Set<string>>();
    for (const key of parent.keys()) {
        const root = find(key);
        if (!groups.has(root)) groups.set(root, new Set());
        groups.get(root)!.add(key);
    }
    const components: Component[] = [...groups.values()].flatMap(nodes => {
        const machines = config.machines.filter(row => nodes.has(keyOf('machine', row.id)));
        if (machines.length === 0) {
            if (outsideChest(nodes)) return [];
            // cars, tanks, cargo wagons and rocket silos alone: an inserter drops into one or takes from it
            if ([...nodes].every(key => chest_types.has(key) && chest_types.get(key) !== 'buffer-chest')) refuse('unassigned-entities', 'An inserter belongs to a subsystem without a machine.');
            refuse('unassigned-entities', 'A buffer chest or drill belongs to a subsystem without a machine.');
        }
        return [{ nodes, inserters: [], minimum_machine: Math.min(...machines.map(row => row.id)) }];
    });
    const component_of = new Map<string, number>();
    components.forEach((component, index) => component.nodes.forEach(key => component_of.set(key, index)));
    const users = new Map<string, Set<number>>();
    config.belts.forEach(row => users.set(keyOf('belt', row.id), new Set()));
    chest_types.forEach((type, key) => { if (type === 'infinity-chest') users.set(key, new Set()); });
    // an infinity chest that inserters of one unit alone drop into, and that nothing takes from, is that unit's sink: it goes with
    // the unit as a resource of its own. One that two units drop into, or that an inserter takes from, is part of the build's flow
    const sink_of = new Map<string, Set<number>>();
    config.inserters.forEach(ins => {
        const from = component_of.get(keyOf(ins.source.type, ins.source.id)), into = keyOf(ins.sink.type, ins.sink.id);
        if (ins.sink.type === 'chest' && users.has(into) && from !== undefined) sink_of.set(into, new Set([...(sink_of.get(into) ?? []), from]));
    });
    for (const [chest, from] of sink_of) {
        if (from.size > 1 || config.inserters.some(ins => keyOf(ins.source.type, ins.source.id) === chest)) {
            refuse('unsupported-boundary', 'Infinity chests are supported only as external sources.');
        }
    }
    const outside = new Set<number>();
    config.inserters.forEach((ins, index) => {
        const ends = [ins.source, ins.sink];
        const touching = ends.map(end => component_of.get(keyOf(end.type, end.id))).filter((it): it is number => it !== undefined);
        if (touching.length === 0 && supply.inserters.has(index)) {
            outside.add(index);
            return;
        }
        if (touching.length === 0) refuse('unassigned-entities', 'An inserter belongs to a subsystem without a machine.');
        const component = touching[0];
        if (touching.some(it => it !== component)) throw new Error('Incomplete component union');
        components[component].inserters.push(index);
        ends.forEach(end => users.get(keyOf(end.type, end.id))?.add(component));
    });
    for (const [key, used_by] of users) {
        // an infinity chest no copy uses: nothing drops into it here (an inserter that did belongs to a copy, or is refused
        // above), so it is supply from outside or nothing at all, and is left out
        if (used_by.size === 0 && key.startsWith('chest:')) continue;
        // a belt that only inserters from outside fill stays: a candidate without it passes Check where one with it (as the
        // build is) does not, as nothing takes its items off; the refusal names every such belt
        const chestFed = (belt: string): boolean => config.inserters.some((ins, index) => outside.has(index) && keyOf(ins.sink.type, ins.sink.id) === belt);
        if (used_by.size === 0 && chestFed(key)) {
            const belts = [...users].filter(([belt, by]) => belt.startsWith('belt:') && by.size === 0 && chestFed(belt)).map(([belt]) => Number(belt.slice(5)));
            throw Object.assign(new Refusal('unassigned-entities', belts.length === 1 ? `Belt ${belts[0]} is filled from chests, and no group takes from it.`
                : `Belts ${listed(belts)} are filled from chests, and no group takes from them.`), { belts });
        }
        if (used_by.size === 0) refuse('unassigned-entities', 'An unreferenced belt or infinity chest cannot be assigned to a complete copy.');
        if (key.startsWith('belt:')) {
            const belt = config.belts[ids.belts.get(Number(key.slice(5)))!];
            if (belt.strategy === 'export') refuse('unsupported-boundary', 'Export belts have fixed external demand and cannot be converted automatically.');
            if (used_by.size > 1 && config.inserters.some((ins, index) => !outside.has(index)
                && ins.sink.type === 'belt' && ins.sink.id === belt.id && ins.sink.drop !== undefined)) {
                refuse('unsupported-boundary', 'A shared belt has coupled drop coordinates. Select one complete copy in Factorio.');
            }
        }
    }
    return { rows, ids, components, component_of, users };
}

/** Where a member of a copy stands, with its kind: a machine, chest or drill, or an inserter */
type Place = { kind: NodeKind | 'inserter'; at: { x: number; y: number } | undefined };

function withoutPathPosition(source: Config['inserters'][number]['source']): typeof source {
    if (source.type !== 'belt' || source.path_position === undefined) return source;
    const { path_position: _position, ...rest } = source;
    return rest;
}

function orderedInserters(config: RepeatedUnitSource, component: Component): number[] {
    // Compare the order the simulator actually executes, rather than incidental Sidecar export order.
    // Stable ties still distinguish competing inserters; filter, rule and resource order stay intact.
    return orderByMachineDependencies(component.inserters,
        index => {
            const source = config.inserters[index].source;
            return source.type === 'machine' ? keyOf(source.type, source.id) : undefined;
        },
        index => {
            const sink = config.inserters[index].sink;
            return keyOf(sink.type, sink.id);
        });
}

/**
 * The witness explicitly labels every local member and every private resource alias. Where the members stand is no part of
 * it (copies stand apart); it comes back beside it, with each member's kind, for the gap between copies.
 */
function witness(config: RepeatedUnitSource, analysis: Analysis, component: Component, pairing: Pairing): { proof: unknown; places: Place[] } {
    const local = new Map<string, string>();
    const members = (kind: NodeKind, rows: { id: number }[]): { id: number }[] => rows.filter(row => component.nodes.has(keyOf(kind, row.id)));
    const machines = members('machine', config.machines);
    const chests = members('chest', config.chests ?? []);
    const drills = members('drill', config.drills?.configs ?? []);
    ([['machine', machines], ['chest', chests], ['drill', drills]] as const).forEach(([kind, rows]) =>
        rows.forEach((row, index) => local.set(keyOf(kind, row.id), keyOf(kind, index))));
    const private_roles = new Map<string, string>();
    // loose: a belt that nothing takes from, by its place among the unit's own output belts, whichever units share it
    const outputs = pairing === 'loose' ? outputBeltsOf(config) : new Set<string>();
    const output_roles = new Map<string, number>();
    const resource = (key: string): Row => {
        const [kind, id] = key.split(':');
        const category = kind === 'belt' ? 'belts' : 'chests';
        return analysis.rows[category][analysis.ids[category].get(Number(id))!];
    };
    const places: Place[] = [];
    const withoutId = (row: Row): unknown => {
        const { id: _id, position: _position, ...rest } = row as Row & { position?: { x: number; y: number } };
        return { ownIdPresent: own(row, 'id'), record: rest };
    };
    const placed = (kind: Place['kind'], rows: Row[]): void =>
        rows.forEach(row => places.push({ kind, at: (row as Row & { position?: { x: number; y: number } }).position }));
    const end = (endpoint: End): unknown => {
        const key = keyOf(endpoint.type, endpoint.id);
        let label: unknown = local.get(key);
        if (outputs.has(key)) {
            if (!output_roles.has(key)) output_roles.set(key, output_roles.size);
            label = { output: output_roles.get(key) };
        }
        if (label === undefined) {
            if (analysis.users.get(key)!.size > 1) label = { shared: key, record: resource(key) };
            else {
                if (!private_roles.has(key)) {
                    const role_index = [...private_roles.keys()].filter(it => it.startsWith(`${endpoint.type}:`)).length;
                    private_roles.set(key, keyOf(endpoint.type, role_index));
                }
                label = { private: private_roles.get(key) };
            }
        }
        return { ...endpoint, id: label };
    };
    const execution_order = orderedInserters(config, component);
    placed('machine', machines); placed('chest', chests); placed('drill', drills);
    placed('inserter', execution_order.map(index => config.inserters[index]));
    // a drop's side-load mark (`drop_capture`) is no part of what makes units copies: it changes the drop check, its note and
    // the side-loaded drop notice, never the clock, so the candidate keeps the marks of the units it keeps
    type Sink = Config['inserters'][number]['sink'];
    const unmarked = (sink: Sink): Sink => {
        if (sink.type !== 'belt' || sink.drop_capture === undefined) return sink;
        const { drop_capture: _mark, ...rest } = sink;
        return rest;
    };
    const inserters = execution_order.map(index => {
        const ins = config.inserters[index];
        return withoutId({ ...ins, source: end(withoutPathPosition(ins.source)), sink: end(unmarked(ins.sink) as End) } as Row);
    });
    const proof = {
        machines: machines.map(withoutId), chests: chests.map(withoutId),
        drills: drills.map(row => {
            const drill = row as NonNullable<Config['drills']>['configs'][number];
            return withoutId({ ...drill, target: { ...drill.target, id: local.get(keyOf('machine', drill.target.id)) } } as Row);
        }), inserters,
        // Preserve private resource execution order as well as encounter-based aliasing.
        privateResources: (['belts', 'chests'] as const).map(kind => analysis.rows[kind].flatMap(row => {
            const key = keyOf(kind === 'belts' ? 'belt' : 'chest', row.id!);
            return private_roles.has(key) ? [{ role: private_roles.get(key), record: withoutId(row) }] : [];
        })),
    };
    return { proof: pairing === 'loose' ? looseProof(proof) : proof, places };
}
function outputBeltsOf(config: RepeatedUnitSource): Set<string> {
    const taken = new Set(config.inserters.flatMap(ins => ins.source.type === 'belt' ? [ins.source.id] : []));
    return new Set(config.belts.filter(belt => !taken.has(belt.id)).map(belt => keyOf('belt', belt.id)));
}
/** What the check of the whole build judges, so that units which differ in nothing else can try one clock */
const LOOSE_DIFFERENCES = ['mirror', 'belt_direction', 'flow_direction', 'lane_end', 'near_lane', 'drop_capture'];
function looseProof(proof: unknown): unknown {
    return LOOSE_DIFFERENCES.reduce(without, withoutSpeed(proof));
}
function equalWitness(a: unknown, b: unknown): boolean {
    if (Object.is(a, b)) return true;
    if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    const keys = Object.keys(a), other = Object.keys(b);
    return keys.length === other.length && keys.every(key => own(b, key)
        && equalWitness((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
}

/**
 * Where the next copy stands from the one before it: the same step from every member of a copy to its counterpart in the
 * next. The members of a copy, from every unit of every group, are paired by kind and then by place (x, then y), not by the
 * order they are listed in: a copy moved along keeps that order, so a copy listed in another order (one that is symmetric
 * inside, listed from the other side) still pairs. None when a member has no place or the steps differ, as between copies
 * mirrored against each other.
 */
function copyOffsetOf(groups: Iterable<{ places: Place[] }[]>, multiplicity: number): { x: number; y: number } | undefined {
    const copies: Place[][] = Array.from({ length: multiplicity }, () => []);
    for (const group of groups) {
        const step = group.length / multiplicity;
        group.forEach((unit, index) => copies[Math.floor(index / step)].push(...unit.places));
    }
    if (copies.some(copy => copy.some(member => member.at === undefined))) return undefined;
    const sorted = copies.map(copy => [...copy].sort((a, b) => a.kind.localeCompare(b.kind) || a.at!.x - b.at!.x || a.at!.y - b.at!.y));
    let offset: { x: number; y: number } | undefined;
    for (let copy = 1; copy < multiplicity; copy++) {
        const before = sorted[copy - 1], after = sorted[copy];
        for (let member = 0; member < before.length; member++) {
            const a = before[member].at!, b = after[member].at!;
            const moved = { x: Number((b.x - a.x).toFixed(6)), y: Number((b.y - a.y).toFixed(6)) };
            if (offset === undefined) offset = moved;
            else if (offset.x !== moved.x || offset.y !== moved.y) return undefined;
        }
    }
    return offset !== undefined && (offset.x !== 0 || offset.y !== 0) ? offset : undefined;
}

type WitnessedUnit = { component: Component; witness: unknown; places: Place[] };

/** A witness without the speed of its machines and drills */
function withoutSpeed(proof: unknown): unknown {
    const out = clone(proof) as { machines: { record: Record<string, unknown> }[]; drills: { record: Record<string, unknown> }[] };
    out.machines.forEach(machine => { delete machine.record.crafting_speed; });
    out.drills.forEach(drill => { delete drill.record.speed_bonus; });
    return out;
}

/**
 * The units grouped by their witnesses without speed, each set split by whether each unit makes its share (speed-as-capacity.ts),
 * where that gives copies; else null
 */
function byCapacity(config: Config, groups: ReadonlyMap<string, WitnessedUnit[]>): { groups: Map<string, WitnessedUnit[]>; multiplicity: number } | null {
    const loose = new Map<string, WitnessedUnit[]>();
    for (const group of groups.values()) for (const unit of group) {
        const key = canonical(withoutSpeed(unit.witness));
        loose.set(key, [...(loose.get(key) ?? []), unit]);
    }
    const next = new Map<string, WitnessedUnit[]>();
    for (const [key, set] of loose) {
        const makes = unitsMakeTheirShare(config, set.map(unit => [...unit.component.nodes].filter(node => node.startsWith('machine:') || node.startsWith('drill:'))));
        set.forEach((unit, at) => {
            const signature = makes[at] ? `capacity|${key}` : `own|${canonical(unit.witness)}`;
            next.set(signature, [...(next.get(signature) ?? []), unit]);
        });
    }
    const multiplicity = [...next.values()].reduce((value, group) => gcdNumberSigned(value, group.length), 0);
    return multiplicity > 1 ? { groups: next, multiplicity } : null;
}

/** The units of a build grouped by their witnesses; units that are not exact copies of the first of their group are refused */
function groupedUnits(config: RepeatedUnitSource, analysis: Analysis, pairing: Pairing = 'exact'): Map<string, WitnessedUnit[]> {
    const groups = new Map<string, WitnessedUnit[]>();
    for (const component of analysis.components) {
        const { proof, places } = witness(config, analysis, component, pairing), signature = canonical(proof);
        const group = groups.get(signature) ?? [];
        if (group.length > 0 && !equalWitness(group[0].witness, proof)) {
            refuse('nonuniform-units', 'Complete ordered copy correspondence could not be verified.');
        }
        group.push({ component, witness: proof, places });
        groups.set(signature, group);
    }
    return groups;
}
const multiplicityOf = (groups: ReadonlyMap<string, WitnessedUnit[]>): number => [...groups.values()].reduce((value, group) => gcdNumberSigned(value, group.length), 0);

function orderedComponents(analysis: Analysis): Component[] {
    return [...analysis.components].sort((a, b) => a.minimum_machine - b.minimum_machine);
}

function unitMembers(config: RepeatedUnitSource, component: Component): ConversionUnitMembers {
    const ids = (kind: NodeKind, rows: { id: number }[]): number[] => rows.filter(row => component.nodes.has(keyOf(kind, row.id))).map(row => row.id);
    return {
        machines: ids('machine', config.machines),
        inserters: component.inserters.map(index => config.inserters[index].id ?? index + 1).sort((a, b) => a - b),
        chests: ids('chest', config.chests ?? []),
        drills: ids('drill', config.drills?.configs ?? []),
    };
}

/** Exact ordered repeats of the pasted rows. Each divisor is a proposal for a later candidate Check. */
export function repeatedUnitStructure(given: RepeatedUnitSource): RepeatedUnitStructure | null {
    const source = withoutPastedBuild(given);
    if (source.machines.length === 0) return null;
    try {
        const rows = { ...source, setpoint: undefined };
        const analysis = analyze(rows, RepeatedUnitConfigSchema);
        const multiplicity = multiplicityOf(groupedUnits(source, analysis));
        if (multiplicity <= 1) return null;
        return {
            units: orderedComponents(analysis).map(component => unitMembers(source, component)),
            splits: Array.from({ length: multiplicity - 1 }, (_, i) => i + 2).filter(split => multiplicity % split === 0),
        };
    } catch (error) {
        if (!(error instanceof Refusal)) throw error;
        return null;
    }
}

/** Numbers in a sentence, runs of three or more as "a to b": [1, 2, 4, 5, 6] is "1, 2 and 4 to 6" */
function listed(numbers: readonly number[]): string {
    const parts: string[] = [];
    for (let at = 0; at < numbers.length;) {
        let end = at;
        while (end + 1 < numbers.length && numbers[end + 1] === numbers[end] + 1) end++;
        if (end - at >= 2) parts.push(`${numbers[at]} to ${numbers[end]}`);
        else for (let k = at; k <= end; k++) parts.push(String(numbers[k]));
        at = end + 1;
    }
    return parts.length <= 1 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}
/** "Group 3 (machine 3)", "groups 1, 2 and 4 (machines 1, 2 and 4 to 9)": units by their place in the order of their lowest machine */
function unitsText(numbers: readonly number[], machines: readonly number[], capital: boolean): string {
    const word = numbers.length === 1 ? 'group' : 'groups';
    return `${capital ? word.charAt(0).toUpperCase() + word.slice(1) : word} ${listed(numbers)} (${machines.length === 1 ? 'machine' : 'machines'} ${listed(machines)})`;
}
/** A copy of a witness without each property of the name, at every depth */
function without(value: unknown, key: string): unknown {
    if (Array.isArray(value)) return value.map(item => without(item, key));
    if (value === null || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value).filter(([name]) => name !== key).map(([name, child]) => [name, without(child, key)]));
}
/**
 * The paste-only differences a refusal names: where the units are copies of each other but for this one property, the units
 * that differ are named. Each stays a refusal: a candidate with and without the difference does not give the same checks.
 */
const NAMED_DIFFERENCES: {
    key: string; code: RepeatedUnitConversionReasonCode; message: (named: string, others: string) => string;
}[] = [
    { key: 'near_lane', code: 'near-lane-differs', message: (named, others) =>
        `${named} ${/^Group /.test(named) ? 'picks' : 'pick'} up from a different near lane from ${others}. A clock made for one group can fall short on a group that picks up from the other lane.` },
    // a lane of an end not known is run as a dead end and as a moving end, and its pickups get moving starts; the checked lanes
    // report each end as it is
    { key: 'lane_end', code: 'lane-ends-differ', message: (named, others) =>
        `${named} ${/^Group /.test(named) ? 'takes' : 'take'} from lanes that end differently from the lanes of ${others}: a dead end, a moving belt or an end not known. Give these lanes the same end to plan the build as copies.` },
];

/**
 * Why units that look alike give no copies: a difference of NAMED_DIFFERENCES, the units that have it named; else the first unit
 * that differs from unit 1, where the copies check finds copies; else none (null).
 */
function differingUnits(config: Config, groups: ReadonlyMap<string, WitnessedUnit[]>): Refusal | null {
    const units = [...groups.values()].flat().sort((a, b) => a.component.minimum_machine - b.component.minimum_machine);
    if (units.length < 2) return null;
    const machinesOf = (unit: WitnessedUnit): number[] => config.machines.filter(row => unit.component.nodes.has(keyOf('machine', row.id))).map(row => row.id);
    const named = (code: RepeatedUnitConversionReasonCode, message: string, which: WitnessedUnit[]): Refusal =>
        Object.assign(new Refusal(code, message), { units: which.map(unit => ({ number: units.indexOf(unit) + 1, machines: machinesOf(unit) })) });
    const describe = (which: WitnessedUnit[], capital: boolean): string =>
        unitsText(which.map(unit => units.indexOf(unit) + 1), which.flatMap(machinesOf), capital);
    for (const difference of NAMED_DIFFERENCES) {
        const alike = new Set(units.map(unit => canonical(without(unit.witness, difference.key))));
        if (alike.size !== 1) continue;
        // the units of the largest class of exact copies are the others; on a tie, the class of unit 1
        const classes = new Map<string, WitnessedUnit[]>();
        units.forEach(unit => { const key = canonical(unit.witness); classes.set(key, [...(classes.get(key) ?? []), unit]); });
        const largest = [...classes.values()].reduce((best, set) => set.length > best.length ? set : best, classes.get(canonical(units[0].witness))!);
        const differ = units.filter(unit => !largest.includes(unit));
        const others = units.filter(unit => !differ.includes(unit));
        return named(difference.code, difference.message(describe(differ, true), describe(others, false)), differ);
    }
    if (findRepeatedUnits(config).gcd <= 1) return null;
    const first = units.find(unit => !equalWitness(unit.witness, units[0].witness))!;
    return named('nonuniform-units', `${describe([first], true)} differs from ${describe([units[0]], false)} in its wiring, resources or configuration.`, [first]);
}

/**
 * The section without the belts that have no side load and no splitter: the import reads those only where several drops
 * share them. Undefined where nothing is left.
 */
function withoutPlainLines(section: OutputLines): OutputLines | undefined {
    if (!('lines' in section)) return section;
    const componentOf = outputLineComponents(section);
    const kept = new Set([...section.side_loads.map(load => load.receiver), ...section.splitters.map(splitter => splitter.inputs.left[0])].map(componentOf));
    // the two lanes of a belt stay together
    for (let size = -1; size !== kept.size;) {
        size = kept.size;
        const entities = new Set(section.lines.filter(line => line.entity !== undefined && kept.has(componentOf(line.id))).map(line => line.entity));
        section.lines.forEach(line => { if (entities.has(line.entity)) kept.add(componentOf(line.id)); });
    }
    const stays = (id: string) => kept.has(componentOf(id));
    if (kept.size === 0) return section.fallbacks.length === 0 ? undefined : { fallbacks: section.fallbacks };
    return { ...section, lines: section.lines.filter(line => stays(line.id)), drops: section.drops.filter(drop => stays(drop.line)),
        terminal_lanes: section.terminal_lanes.filter(lane => stays(lane.line)) };
}

/**
 * The output lines of the candidate. Copies that share a belt with no side load and no splitter are cut without its lines,
 * and the result says that the belt was not judged.
 */
function convertOutputLines(...[section, ...rest]: Parameters<typeof splitOutputLines>): OutputLines | undefined {
    try {
        return splitOutputLines(section, ...rest);
    } catch (error) {
        if (!(error instanceof Refusal) || error.code !== 'output-lines-not-splittable') throw error;
        const joined = withoutPlainLines(section);
        return joined === undefined ? undefined : splitOutputLines(joined, ...rest);
    }
}

/** Change the keys of the walked layout while keeping its physical lines and their order. */
function splitOutputLines(section: OutputLines, config: Config, groups: readonly WitnessedUnit[][], kept: ReadonlySet<Component>,
    maps: Pick<Record<ConversionEntityKind, Map<number, number>>, 'inserters' | 'belts'>, split: number, copies: number): OutputLines | undefined {
    const cannotSplit = (): never => refuse('output-lines-not-splittable', 'The output belts are read for the whole build.');
    const graph = 'lines' in section ? section : null;
    if (split > 1 && (!Number.isInteger(config.setpoint.copies) || (graph !== null && graph.copies !== config.setpoint.copies))) cannotSplit();
    const slots = new Map([...maps.inserters].map(([source, inserter]) => [source, { inserter, offset: 1 }]));
    const belts = new Map(maps.belts);
    if (split > 1) {
        for (const group of groups) {
            const members = group.map(unit => orderedInserters(config, unit.component));
            const representatives = members.filter((_, i) => kept.has(group[i].component));
            members.forEach((rows, i) => {
                const retained = representatives[i % representatives.length];
                const offset = Math.floor(i / representatives.length) + 1;
                rows.forEach((index, j) => {
                    const row = config.inserters[index];
                    const peer_index = retained[j];
                    const peer = config.inserters[peer_index];
                    const inserter = maps.inserters.get(peer.id ?? peer_index + 1) ?? cannotSplit();
                    slots.set(row.id ?? index + 1, { inserter, offset });
                    for (const end of ['source', 'sink'] as const) {
                        if (row[end].type !== 'belt') continue;
                        const belt = maps.belts.get(peer[end].id) ?? cannotSplit();
                        const previous = belts.get(row[end].id);
                        if (previous !== undefined && previous !== belt) cannotSplit();
                        belts.set(row[end].id, belt);
                    }
                });
            });
        }
    }
    const next = followOutputLines(section, (source, source_copy) => {
        const { inserter, offset } = slots.get(source) ?? cannotSplit();
        const copy = (source_copy - 1) * split + offset;
        if (split > 1 && copy > copies) cannotSplit();
        return { inserter, copy };
    }, belt => belts.get(belt) ?? cannotSplit());
    if (graph === null || next === undefined || !('lines' in next)) return next;
    if (split > 1) {
        // A coupled outlet keeps the whole build. Check both physical joins and aliases of the original terminal lanes.
        const componentOf = outputLineComponents(graph);
        const owners = new Map<string, number>();
        const name = (key: string, copy: number): void => {
            const owner = owners.get(key);
            if (owner !== undefined && owner !== copy) cannotSplit();
            owners.set(key, copy);
        };
        next.drops.forEach(drop => name(componentOf(drop.line), drop.copy));
        const outlets = new Map<string, number>();
        // the belts as the build names them: two of its belts can be one belt of the candidate
        for (const lane of graph.terminal_lanes) {
            const owner = owners.get(componentOf(lane.line));
            if (owner === undefined) continue;
            const key = `${lane.belt}/${lane.lane}`;
            const previous = outlets.get(key);
            if (previous !== undefined && previous !== owner) cannotSplit();
            outlets.set(key, owner);
        }
    }
    return split === 1 ? next : { ...next, copies };
}

/** Each entity of the kept units, by its key in the candidate, with its partner in every copy: inserters pair by the order they run in */
function partnersOf(config: Config, groups: Iterable<readonly WitnessedUnit[]>, kept_for: ReadonlyMap<Component, Component>,
    maps: Record<ConversionEntityKind, Map<number, number>>): Record<string, string[]> {
    const entitiesOf = (component: Component): { kind: NodeKind | 'inserter' | 'belt'; id: number }[] => {
        const { machines, chests, drills } = unitMembers(config, component);
        const arms = orderedInserters(config, component);
        return [...machines.map(id => ({ kind: 'machine' as const, id })), ...chests.map(id => ({ kind: 'chest' as const, id })),
            ...drills.map(id => ({ kind: 'drill' as const, id })),
            ...arms.map(index => ({ kind: 'inserter' as const, id: config.inserters[index].id ?? index + 1 })),
            ...arms.flatMap(index => [config.inserters[index].source, config.inserters[index].sink].map(end => ({ kind: end.type, id: end.id })))];
    };
    const rows = { machine: 'machines', chest: 'chests', drill: 'drills', inserter: 'inserters', belt: 'belts' } as const;
    const partners: Record<string, string[]> = {};
    for (const group of groups) {
        for (const kept of new Set(group.map(unit => kept_for.get(unit.component)!))) {
            const copies = [kept, ...group.map(unit => unit.component).filter(it => it !== kept && kept_for.get(it) === kept)].map(entitiesOf);
            copies[0].forEach(({ kind, id }, place) => {
                partners[keyOf(kind, maps[rows[kind]].get(id)!)] = copies.map(copy => keyOf(copy[place].kind, copy[place].id));
            });
        }
    }
    return partners;
}

/**
 * The equal copies of a build that is written out one by one, paired loosely: units that differ in what the check of the whole
 * build judges are copies here too (`LOOSE_DIFFERENCES`, machine and drill speeds, which output belt they share). The one copy has
 * the slowest machine and drill of each set of partners, and leaves out the output lines, the spacing of the copies and the flow
 * of the belts. It proposes a clock and proves nothing: what can be planned as copies is `planRepeatedUnitConversion`'s to say.
 */
export function equalCopiesOf(given: Config): EqualCopies | null {
    if (given.setpoint.copies !== 1) return null;
    const { output_lines: _lines, ...rest } = given;
    const { copy_offset: _offset, ...setpoint } = given.setpoint;
    const whole: Config = { ...rest, setpoint, belts: given.belts.map(belt => {
        const { flow_direction: _flow, ...still } = belt;
        return still as typeof belt;
    }) };
    const plan = convertRepeatedUnits(whole, {}, 'loose');
    if (plan.kind === 'unavailable') return null;
    const { candidate, partners } = plan;
    const slowest = <T extends object>(kind: 'machine' | 'drill', rows: readonly (T & { id: number })[], speedOf: (row: T) => number, id: number): number =>
        Math.min(...rows.filter(row => partners[keyOf(kind, id)].includes(keyOf(kind, row.id))).map(speedOf));
    const drills = given.drills?.configs ?? [];
    return { count: plan.split, partners, one_copy: { ...candidate,
        machines: candidate.machines.map(row => ({ ...row, crafting_speed: slowest('machine', given.machines, it => it.crafting_speed, row.id) })),
        ...(candidate.drills && { drills: { ...candidate.drills,
            configs: candidate.drills.configs.map(row => ({ ...row, speed_bonus: slowest('drill', drills, it => it.speed_bonus, row.id) })) } }) } };
}

/**
 * A sufficient ordered structural proof; ordinary candidate planning remains a separate worker Check. With a split, the build is
 * cut into that many copies of `multiplicity / split` units each; by default into one unit times the whole multiplicity.
 */
export function planRepeatedUnitConversion(given: Config, options: RepeatedUnitConversionOptions = {}): RepeatedUnitConversionResult {
    const result = convertRepeatedUnits(given, options, 'exact');
    if (result.kind === 'unavailable') return result;
    const { partners: _partners, ...plan } = result;
    return plan;
}

function convertRepeatedUnits(given: Config, options: RepeatedUnitConversionOptions, pairing: Pairing):
    (RepeatedUnitConversionPlan & { partners: Record<string, string[]> }) | Extract<RepeatedUnitConversionResult, { kind: 'unavailable' }> {
    // copies have different entity numbers: the proof reads the build without them, and the candidate's rows keep their own.
    // So does a by-product's lane its rate (by-product-lanes.ts)
    const with_pasted = canonicalRate(given);
    const config = withByProductLanes(withoutPastedBuild(with_pasted));
    try {
        const analysis = analyze(config);
        const groups = groupedUnits(config, analysis, pairing);
        let multiplicity = multiplicityOf(groups);
        // where the witnesses give no copies, they are compared without machine and drill speeds: units that match then are copies
        // where each makes its share (speed-as-capacity.ts), and the one of least capacity is kept
        let by_capacity = false;
        if (multiplicity <= 1 && pairing === 'exact') {
            const regrouped = byCapacity(config, groups);
            if (regrouped !== null) {
                groups.clear();
                regrouped.groups.forEach((group, signature) => groups.set(signature, group));
                multiplicity = regrouped.multiplicity;
                by_capacity = true;
            }
        }
        if (multiplicity <= 1) {
            const differ = pairing === 'exact' ? differingUnits(config, groups) : null;
            if (differ !== null) throw differ;
            refuse('not-repeated', 'No complete repeated modeled copy was found.');
        }
        const split = options.split ?? multiplicity;
        if (!Number.isInteger(split) || split < 1 || multiplicity % split !== 0) {
            refuse('split-not-divisor', `${split} is not a divisor of the ${multiplicity} copies found.`);
        }
        // copies found by their capacity are units that differ in speed: whether a group of them makes its share is not known
        if (by_capacity && split !== multiplicity && split !== 1) {
            refuse('split-by-capacity', 'Copies found by their capacity are offered as one group or as the whole build only.');
        }
        const kept_nodes = new Set<string>(), kept_inserters = new Set<number>(), kept_units = new Set<Component>();
        const kept_for = new Map<Component, Component>();
        for (const group of groups.values()) {
            group.sort((a, b) => a.component.minimum_machine - b.component.minimum_machine);
            // copies found by their capacity keep the unit of least capacity; chosen on a copy of the group, which keeps its order
            // for the copies' gap below
            const capacity = (unit: { component: Component }) => unitCapacity(config, [...unit.component.nodes]);
            const kept = !by_capacity ? group : [...group].sort((a, b) => capacity(a)[0] - capacity(b)[0] || capacity(a)[1] - capacity(b)[1]
                || a.component.minimum_machine - b.component.minimum_machine);
            kept.slice(0, group.length / split).forEach(({ component }) => {
                kept_units.add(component);
                component.nodes.forEach(key => kept_nodes.add(key));
                component.inserters.forEach(index => kept_inserters.add(index));
            });
            // the other units copy the kept ones in turn, both in the order of their lowest machine
            const [originals, repeats] = [true, false].map(is_kept => group.map(unit => unit.component).filter(it => kept_units.has(it) === is_kept));
            originals.forEach(component => kept_for.set(component, component));
            repeats.forEach((component, index) => kept_for.set(component, originals[index % originals.length]));
        }
        const kept_resources = new Set<string>();
        kept_inserters.forEach(index => {
            const ins = config.inserters[index];
            [ins.source, ins.sink].forEach(end => kept_resources.add(keyOf(end.type, end.id)));
        });
        const retained = {} as RetainedConversionEntities;
        const maps = {} as Record<ConversionEntityKind, Map<number, number>>;
        for (const kind of kinds) {
            retained[kind] = [];
            maps[kind] = new Map();
            analysis.rows[kind].forEach((row, source_index) => {
                const id = row.id ?? source_index + 1;
                const key = keyOf(kind === 'machines' ? 'machine' : kind === 'drills' ? 'drill' : kind === 'belts' ? 'belt' : 'chest', id);
                const keep = kind === 'inserters' ? kept_inserters.has(source_index) : kept_nodes.has(key) || kept_resources.has(key);
                if (!keep) return;
                const result_id = retained[kind].length + 1;
                retained[kind].push({ sourceIndex: source_index, ...(own(row, 'id') ? { sourceId: row.id } : {}), resultId: result_id });
                maps[kind].set(id, result_id);
            });
        }
        const copies = multipliedCopies(config.setpoint.copies, split);
        if (copies === undefined) refuse('copies-not-representable', 'The multiplied Copies value cannot be represented exactly.');
        let candidate = clone(with_pasted);
        candidate.machines = retained.machines.map(it => ({ ...candidate.machines[it.sourceIndex], id: it.resultId }));
        candidate.inserters = retained.inserters.map(it => {
            const row = candidate.inserters[it.sourceIndex];
            return { ...row, id: it.resultId, source: copies > 1 ? withoutPathPosition(row.source) : row.source };
        });
        candidate.belts = retained.belts.map(it => ({ ...candidate.belts[it.sourceIndex], id: it.resultId }));
        if (candidate.chests) candidate.chests = retained.chests.map(it => ({ ...candidate.chests![it.sourceIndex], id: it.resultId }));
        if (candidate.drills) candidate.drills.configs = retained.drills.map(it => ({ ...candidate.drills!.configs[it.sourceIndex], id: it.resultId }));
        // every row that a kept row names is kept with it
        candidate = followRowNumbers(candidate, (kind, id) => maps[kind].get(id),
            section => convertOutputLines(section, config, [...groups.values()], kept_units, maps, split, copies));
        // the pipes are not compared between the copies: with one left out, the kept copy's own connections are not known
        const kept_machines = new Set(candidate.machines.map(row => row.id));
        if (candidate.fluid_topology) {
            const fluid_topology = topologyOfKept(candidate.fluid_topology, id => kept_machines.has(id));
            if (fluid_topology === undefined) delete candidate.fluid_topology;
            else candidate.fluid_topology = fluid_topology;
        }
        candidate.setpoint.copies = copies;
        // where the next copy stands, read from the places of the copies; a config that had copies already says nothing of it.
        // A stated copy_offset (pasted from the export) may be the gap of other copies than the ones found here, so it is
        // kept only where the copies found stand that far apart, which is the gap read here: one they do not agree with is
        // replaced by it, and one they cannot confirm (a member without a place, copies mirrored) is left out. The whole build
        // (a split of 1) keeps the setpoint it has.
        if (split > 1) {
            const offset = config.setpoint.copies === 1 ? copyOffsetOf(groups.values(), split) : undefined;
            delete candidate.setpoint.copy_offset;
            if (offset !== undefined) candidate.setpoint.copy_offset = offset;
        }
        const candidate_build = withByProductLanes(withoutPastedBuild(candidate));
        if (!ConfigSchema.safeParse(candidate_build).success) refuse('copies-not-representable', 'The multiplied Copies value is outside the supported schema.');
        // the kept units repeat exactly multiplicity / split times by the proof's own count, never more: a split that keeps
        // units which are copies of each other again (two groups alike but for the belt each takes from) is no such cut
        const repeats = split === 1 ? multiplicity : multiplicityOf(groupedUnits(candidate_build, analyze(candidate_build), pairing));
        if (Math.max(1, repeats) !== multiplicity / split) {
            refuse('candidate-still-repeated', `The retained groups repeat ${Math.max(1, repeats)} times. This split needs ${multiplicity / split} repetitions.`);
        }
        // the unit kept is checked with its speeds: speed is read as a capacity on the whole build only, where copies differ in it
        if (split === multiplicity && findRepeatedUnits(candidate_build, 'with-speed').gcd > 1) {
            refuse('candidate-still-repeated', 'The retained composition still contains repetition under the existing Copies check.');
        }
        const ordered = orderedComponents(analysis);
        const units = ordered.map(component => ({ ...unitMembers(config, component), kept: kept_units.has(component),
            copy_of: ordered.indexOf(kept_for.get(component)!) }));
        return { kind: 'available', sourceConfigKey: buildKeyOf(given), multiplicity, split,
            previousCopies: config.setpoint.copies, copies, candidate, retained, units,
            partners: partnersOf(config, groups.values(), kept_for, maps) };
    } catch (error) {
        if (!(error instanceof Refusal)) throw error;
        const { units, belts } = error as Refusal & Pick<RepeatedUnitConversionReason, 'units' | 'belts'>;
        return { kind: 'unavailable', reason: { code: error.code, message: error.message,
            ...(units !== undefined && { units }), ...(belts !== undefined && { belts }) } };
    }
}
