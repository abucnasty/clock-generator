import { compareItems, isItemQuality, isItemRef, ItemMap, ItemSet, itemRef, sameItem, sameRecipe, type ItemRef } from "../data/item-ref";
/** Units and belt-cut parts of a paste. Entity numbers are the keys; config row ids stay local to each import. */
import type { FactorioData, Ingredient } from "../data/factorio-data-types";
import type { MachineConfiguration } from "../config";
import { refusalOfSetpoint } from "../config/setpoint-check";
import { pastedMachineFacts } from "../config/suggested-target";
import { recipeWithItemQuality } from "../entities/machine/recipe/recipe-metadata";
import { setpointOutputOfRecipe } from "../data/setpoint-output";
import { entitiesByNumber, ofKind, type BuildEntity } from "./build-entity";
import { burnerFuelsOf, effectiveBurnerFuels } from "./burner-fuels";
import { allowedBurnerFuels, filterLetsThrough, knownLaneItem, resolveInserterFilters, type BuildFlows, type InserterFilter } from "./flows-helpers";
import type { BuildGeometry, InserterEnds } from "./geometry-paths";
import type { ImportBuild, ImportInputs, ImportPart, ImportProduct, ImportUnit } from "./outcome";
import type { BeltPiece, BuildWorld } from "./world";
import { isBeltBuffer } from "../config/belt-buffer";
import { findRepeatedUnits } from "../config/copies-validator";

const sorted = (values: Iterable<number>) => [...new Set(values)].sort((a, b) => a - b);
const members = (unit: ImportUnit) => [...unit.machines, ...unit.drills, ...unit.chests, ...unit.inserters];

interface ProductMachine {
    entity_number: number;
    machine: MachineConfiguration;
}
type ModeledProducer = ProductMachine & { facts: NonNullable<ReturnType<typeof pastedMachineFacts>> };

export interface TerminalProduct {
    item: ItemRef;
    producers: { number: number; id: number; rate: number }[];
    route_members: Set<number>;
    edges: Set<string>;
}

export function productSections(products: readonly TerminalProduct[], units: readonly ImportUnit[]): ImportProduct[] {
    return products.map(({ item, producers, route_members }) => {
        const needed = new Set([...producers.map(producer => producer.number), ...route_members]);
        return { item, units: units.filter(unit => members(unit).some(number => needed.has(number))).map(unit => unit.key) };
    });
}

/** An item returned at a loss by a machine whose results are placed directly. */
function recyclerItem({ machine, facts }: ModeledProducer): ItemRef | undefined {
    if (machine.result_target?.type !== "machine") return undefined;
    if (facts.inputs.length !== 1 || facts.outputs?.length !== 1) return undefined;
    const [input] = facts.inputs;
    const [output] = facts.outputs;
    if (sameItem(input.item_name, output.item_name) && output.amount_per_craft < input.amount_per_craft) return input.item_name;
    return undefined;
}

/** A direct result route ends in a loop of same-item recyclers, with no exit into a productive machine. */
function closedRecyclers(rows: readonly ModeledProducer[]): Map<number, { item: ItemRef; route: number[] }> {
    const number_of = new Map(rows.map(({ entity_number, machine }) => [machine.id, entity_number]));
    const links = new Map(rows.flatMap(row => {
        const { entity_number, machine } = row;
        const item = recyclerItem(row);
        const next = machine.result_target?.type === "machine" ? number_of.get(machine.result_target.id) : undefined;
        return item === undefined || next === undefined ? [] : [[entity_number, { item, next }] as const];
    }));
    const closed = new Map<number, { item: ItemRef; route: number[] }>();
    for (const [start, { item }] of links) {
        const seen = new Set<number>();
        let next = start;
        while (!seen.has(next) && sameItem(links.get(next)?.item, item)) {
            seen.add(next);
            next = links.get(next)!.next;
        }
        if (seen.has(next)) closed.set(start, { item, route: [...seen, next] });
    }
    return closed;
}

type RouteArm = { inserter: number; from: number; to: number };

/** Proved outgoing routes from the producer, through inserters, belts and single-item buffers. */
function productRoutes(
    world: BuildWorld, geometry: BuildGeometry, flows: BuildFlows, entities: readonly BuildEntity[],
    arms: ReadonlySet<number>, filters: ReturnType<typeof resolveInserterFilters>,
) {
    const reads = entitiesByNumber(entities);
    const outgoing = new Map<number, InserterEnds[]>();
    for (const edge of geometry.ends) {
        if (edge.source === null || edge.sink === null || edge.basis !== "game" || !arms.has(edge.inserter)) continue;
        const source = edge.source.entity_number;
        outgoing.set(source, [...(outgoing.get(source) ?? []), edge]);
    }
    const lets = (arm: number, item: ItemRef) => filterLetsThrough(filters.get(arm), item);
    const one = (arm: number, item: ItemRef) => {
        const filter = filters.get(arm);
        return filter !== undefined && !filter.blacklist && !filter.missing_item && filter.items.length === 1 && sameItem(filter.items[0], item);
    };
    const chests = new Map(flows.chests.map(chest => [chest.entity_number, chest.items]));
    const belt_line = new Map(geometry.lines.flatMap(line => line.pieces.map(piece => [piece, line.first] as const)));
    const drops = new Map(geometry.drops.map(drop => [drop.inserter, drop]));
    const hands = new Map(flows.drop_hands.map(hand => [hand.inserter, hand.items]));
    const pickups = new Set(geometry.pickups.filter(pickup => pickup.near_lane.value !== null && pickup.near_lane.basis === "game"
        && pickup.problem.value === null).map(pickup => pickup.inserter));
    const beltDrop = (arm: number, item: ItemRef): { piece: BeltPiece; lane: 1 | 2 } | undefined => {
        const drop = drops.get(arm);
        if (drop === undefined || drop.line.basis !== "game" || hands.get(arm)?.length !== 1 || !sameItem(hands.get(arm)?.[0], item)) return undefined;
        const physical_lane = drop.line.value;
        if (physical_lane !== 1 && physical_lane !== 2) return undefined;
        const outlet_lane = flows.drop_lane_at_outlet?.get(arm) ?? physical_lane;
        const lane = flows.lanes.find(lane => lane.line === belt_line.get(drop.piece) && lane.lane === outlet_lane);
        if (lane?.source === "drops" && !lane.waiting && !lane.unread_drop && lane.items.length === 1 && sameItem(lane.items[0], item)) {
            const piece = world.piece(drop.piece);
            if (piece !== undefined) return { piece, lane: physical_lane };
        }
        return undefined;
    };
    return (machine: number, item: ItemRef, coproduct: boolean) => {
        const targets: { number: number; feed: RouteArm[] }[] = [];
        let terminal = false;
        const seen = new Set<number>([machine]);
        const followBelt = (start: { piece: BeltPiece; lane: 1 | 2 }, feed: RouteArm[]) => {
            const stack = [start];
            const visited = new Set<string>();
            while (stack.length > 0) {
                const { piece, lane } = stack.pop()!;
                const number = piece.entity_number;
                const key = `${number}:${lane}`;
                if (visited.has(key) || (piece.kind === "splitter" && ofKind(reads.get(number), "splitter")?.filter !== undefined)) continue;
                visited.add(key);
                follow(number, feed, pickups);
                const next = world.lineAfter(piece);
                if (next.length === 0 && !(piece.kind === "underground" && piece.end === "input")) terminal = true;
                for (const receiver of next) {
                    const side = piece.side_loads.find(side => side.receiver === receiver.entity_number);
                    if (side === undefined) stack.push({ piece: receiver, lane });
                    else if (side.passing.includes(lane)) stack.push({ piece: receiver, lane: side.lane });
                }
            }
        };
        const follow = (from: number, feed: RouteArm[], allowed?: ReadonlySet<number>) => {
            for (const edge of outgoing.get(from) ?? []) {
                if ((allowed !== undefined && !allowed.has(edge.inserter)) || !lets(edge.inserter, item)
                    || feed.some(arm => arm.inserter === edge.inserter)) continue;
                const sink = edge.sink!;
                const path = [...feed, { inserter: edge.inserter, from, to: sink.entity_number }];
                if (sink.target === "machine") targets.push({ number: sink.entity_number, feed: path });
                const drop = beltDrop(edge.inserter, item);
                if (drop !== undefined) followBelt(drop, path);
                if (sink.target !== "chest") continue;
                const items = chests.get(sink.entity_number);
                const next = outgoing.get(sink.entity_number) ?? [];
                const one_item = items?.length === 1 && sameItem(items[0], item);
                const infinity = ofKind(reads.get(sink.entity_number), "chest")?.infinity;
                const voids_item = infinity?.remove_unfiltered_items === true && !infinity.filters.some(filter => filter.item === item.name && filter.quality === item.quality);
                if ((one_item || voids_item) && !next.some(edge => lets(edge.inserter, item))
                    && (from !== machine || !coproduct || one(edge.inserter, item))) terminal = true;
                if (!one_item) continue;
                if (!seen.has(sink.entity_number)) {
                    seen.add(sink.entity_number);
                    follow(sink.entity_number, path);
                }
            }
        };
        follow(machine, []);
        return { targets, terminal };
    };
}

/** Eligible main items and proved co-products, before any setpoint rate is ranked. */
export function terminalProductsOf(
    rows: readonly ProductMachine[], world: BuildWorld, geometry: BuildGeometry, flows: BuildFlows & { internal_items: ItemSet },
    entities: readonly BuildEntity[], arms: ReadonlySet<number>, data: FactorioData,
    filters: ReturnType<typeof resolveInserterFilters>,
): TerminalProduct[] {
    const routes = productRoutes(world, geometry, flows, entities, arms, filters);
    const producers = rows.flatMap(row => {
        const facts = pastedMachineFacts(row.machine);
        return facts === null ? [] : [{ ...row, facts }];
    });
    const closed = closedRecyclers(producers);
    const products = new ItemMap<TerminalProduct>();
    for (const { entity_number: number, machine, facts } of producers) {
        const recipe = data.recipe[machine.recipe.name];
        if (recipe === undefined) continue;
        const supported = setpointOutputOfRecipe(recipeWithItemQuality(recipe, machine.recipe.quality));
        // A fluid setpoint uses the paste's fluid selector and has no item route to cut.
        if (supported.kind === "output" && supported.product_kind === "fluid") continue;
        for (const output of facts.outputs ?? []) {
            const { item_name: item, rate_per_second: rate } = output;
            if (!Number.isFinite(rate) || rate <= 0 || sameItem(closed.get(number)?.item, item)) continue;
            const coproduct = !sameItem(item, facts.output_item);
            if (coproduct && (supported.kind !== "output" || !supported.choices.some(entry => sameItem(entry, item)))) continue;
            const consumers = producers.filter(other => !sameRecipe(other.machine.recipe, machine.recipe)
                && other.facts.inputs.some(input => sameItem(input.item_name, item)));
            if (consumers.some(consumer => !sameItem(closed.get(consumer.entity_number)?.item, item))) continue;
            const { targets, terminal } = routes(number, item, coproduct);
            const feeds = targets.flatMap(target => {
                const recycler = closed.get(target.number);
                return recycler !== undefined && sameItem(recycler.item, item) ? [{ route: recycler.route, feed: target.feed }] : [];
            });
            if (feeds.length === 0 && (consumers.length > 0 || flows.internal_items.has(item) || (coproduct && !terminal))) continue;
            const product = products.get(item) ?? { item, producers: [], route_members: new Set(), edges: new Set() };
            product.producers.push({ number, id: machine.id, rate });
            for (const { route, feed } of feeds) {
                for (const { inserter, from, to } of feed) {
                    product.edges.add(`arm:${inserter}:${from}:${to}`);
                    for (const number of [inserter, from, to]) product.route_members.add(number);
                }
                for (const [index, from] of route.slice(0, -1).entries()) {
                    product.route_members.add(from);
                    product.edges.add(`recycler:${from}:${route[index + 1]}`);
                }
            }
            products.set(item, product);
        }
    }
    const machines = rows.map(row => row.machine);
    const recipes = machines.map(machine => machine.recipe.name);
    // Generation counts the primary output of a machine. A routed co-product can add rate where the build also counts that item.
    const counted = new ItemSet(producers.map(({ facts }) => facts.output_item));
    return [...products.values()].filter(({ item }) => {
        return refusalOfSetpoint(item, recipes) === null
            && counted.has(item);
    }).sort((a, b) => compareItems(a.item, b.item));
}

/** All physical units for cutting, and the parts that have at least one machine row. */
export function partsOf(build: ImportBuild, world: BuildWorld, geometry: BuildGeometry, flows: BuildFlows, data: FactorioData): { units: ImportUnit[]; parts: ImportPart[] } {
    const number_of = new Map<string, number>(build.entities.flatMap(e => e.row ? [[`${e.row.list}:${e.row.id}`, e.entity_number] as const] : []));
    for (const i of build.layout.inserter_lines) if (i.held_back) number_of.set(`held:${i.id}`, i.entity_number);
    for (const d of build.layout.drills) if (d.drill === null) number_of.set(`held-drill:${d.place}`, d.entity_number);
    type Node = { number: number; kind: "machines" | "drills" | "chests"; recipe?: string };
    const nodes = new Map<string, Node>();
    const add = (key: string, kind: Node["kind"], number: number | undefined, recipe?: string) => {
        if (number !== undefined) nodes.set(key, { number, kind, recipe });
    };
    for (const m of build.machines) add(`machine:${m.id}`, "machines", number_of.get(`machines:${m.id}`), m.recipe.name);
    // an infinity chest is a supply or a sink outside the units, unless it keeps what a belt pickup gives it (config/belt-buffer.ts)
    for (const c of build.chests) if (c.type !== "infinity-chest" || isBeltBuffer(build, c)) add(`chest:${c.id}`, "chests", number_of.get(`chests:${c.id}`));
    for (const d of build.drills) add(`drill:${d.id}`, "drills", number_of.get(`drills:${d.id}`));
    for (const d of build.layout.held_back.drills) add(`held-drill:${d.id}`, "drills", number_of.get(`held-drill:${d.id}`));
    // An unresolved machine or buffer can have no config row yet. Physical ends still put it in its unit. A machine whose
    // recipe a wired circuit sets is left out of the paste, and so of every unit.
    const node_at = new Map([...nodes].map(([key, node]) => [node.number, key]));
    const left_out = new Set(flows.circuit_set.filter(c => c.sets === "recipe" && c.wired).map(c => c.entity_number));
    for (const entity of world.entities) {
        if (node_at.has(entity.entity_number) || left_out.has(entity.entity_number)) continue;
        const kind = ["assembling-machine", "furnace"].includes(entity.prototype ?? "") ? "machines"
            : entity.prototype === "mining-drill" ? "drills"
                : ["container", "logistic-container", "linked-container"].includes(entity.prototype ?? "") ? "chests" : null;
        if (kind !== null) {
            const key = `entity:${entity.entity_number}`;
            add(key, kind, entity.entity_number);
            node_at.set(entity.entity_number, key);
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
    const arms = geometry.ends.map(i => ({ number: i.inserter, source: i.source === null ? undefined : node_at.get(i.source.entity_number), sink: i.sink === null ? undefined : node_at.get(i.sink.entity_number) }));
    for (const i of arms) if (i.source !== undefined && i.sink !== undefined) join(i.source, i.sink);
    // The links of a drill to what it mines into and of a recycler to what it places into, as in config/copies-validator.ts.
    // A drill onto a belt belongs to what the belt's inserter feeds, also where only its ore leaves it out.
    const line_at = new Map(geometry.lines.flatMap(line => line.pieces.map(piece => [piece, line.first] as const)));
    const fedFrom = (piece: number) => geometry.ends.find(({ source }) => source?.target === "belt" && line_at.get(source.entity_number) === line_at.get(piece))?.sink?.entity_number;
    for (const { entity_number, target } of [...flows.drills, ...flows.left_out_drills, ...flows.recyclers]) {
        // The physical target is available even while the drill's ore (and its furnace's recipe) is pending.
        const from = node_at.get(entity_number);
        const at = target?.kind === "belt" ? fedFrom(target.entity_number) : target?.entity_number;
        const to = at === undefined ? undefined : node_at.get(at);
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
    const part_parent = new Map(units.map(u => [u.key, u.key]));
    const rootOf = (key: number): number => {
        const p = part_parent.get(key)!;
        if (p === key) return key;
        const root = rootOf(p);
        part_parent.set(key, root);
        return root;
    };
    const first = new Map<string, number>();
    const line_of = new Map(geometry.lines.flatMap(l => l.pieces.map(p => [p, l.first] as const)));
    for (const unit of units) {
        const drops = geometry.drops.filter(i => unit.inserters.includes(i.inserter)).flatMap(i => line_of.has(i.piece) ? [line_of.get(i.piece)!] : []);
        const recipes = [...new Set(build.machines.filter(m => unit.machines.includes(number_of.get(`machines:${m.id}`)!)).map(m => m.recipe.name))].sort();
        const keys = drops.length > 0 ? sorted(drops).map(n => `belt:${n}`) : [`recipes:${JSON.stringify(recipes)}`];
        for (const key of keys) {
            const previous = first.get(key);
            if (previous === undefined) first.set(key, unit.key);
            else part_parent.set(rootOf(unit.key), rootOf(previous));
        }
    }
    const part_groups = new Map<number, ImportUnit[]>();
    for (const unit of units) part_groups.set(rootOf(unit.key), [...(part_groups.get(rootOf(unit.key)) ?? []), unit]);
    const clocked = clockedNumbers(build);
    const offered = [...part_groups.values()].filter(group => group.some(unit => unit.machines.some(n => clocked.has(n))));
    const rows = new Map(build.entities.flatMap(entity => entity.row ? [[entity.entity_number, entity.row] as const] : []));
    const signatures = new Map<string, string>();
    if (offered.length >= 2 && offered.some(group => group.length > 1)) {
        const modeled = findRepeatedUnits({ ...build, drills: { configs: build.drills } }, 'with-speed', data);
        for (const unit of modeled.units) signatures.set(unit.machine_ids.join(','), unit.signature);
    }
    const signatureOf = (unit: ImportUnit): string | undefined => {
        if (members(unit).some(number => !rows.has(number))) return undefined;
        const ids = sorted(unit.machines.map(number => rows.get(number)!.id));
        return signatures.get(ids.join(','));
    };
    const parts = offered.map(group => {
        const keys = sorted(group.map(u => u.key));
        for (const unit of group) unit.part = keys[0];
        const signature = group.length > 1 ? signatureOf(group[0]) : undefined;
        const copies = signature !== undefined && group.every(unit => signatureOf(unit) === signature) ? keys.length : undefined;
        return { key: keys[0], units: keys, ...(copies !== undefined && { copies }) };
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

export type CutLaneRole = { line: number; lane: 1 | 2; role: "takes" | "drops"; item: ItemRef | null };

/**
 * Per physical transport lane, a kept dropper and taker close the lane; no outside actors are invented. A pickup takes
 * the lanes of what its sink takes: a machine's ingredients and its one fuel, or the item of a chest of one item; else
 * its near lane. A takes lane can show a supply field if its item is known and the selected pickup lets it through.
 */
export function cutLaneRoles(
    geometry: BuildGeometry, flows: BuildFlows, entities: readonly BuildEntity[], data: FactorioData,
    selected_inserters: ReadonlySet<number>, filters: ReturnType<typeof resolveInserterFilters> = resolveInserterFilters(entities),
    machine_fuels?: ImportInputs["machine_fuels"],
): CutLaneRole[] {
    return cutLanesOf(geometry, flows, entities, data, selected_inserters, filters, machine_fuels).roles;
}

/** Takes lanes that expose a supply field, as `line:lane`. */
export function suppliedCutLanes(
    geometry: BuildGeometry, flows: BuildFlows, entities: readonly BuildEntity[], data: FactorioData,
    selected_inserters: ReadonlySet<number>, filters: ReturnType<typeof resolveInserterFilters> = resolveInserterFilters(entities),
    machine_fuels?: ImportInputs["machine_fuels"],
): Set<string> {
    return cutLanesOf(geometry, flows, entities, data, selected_inserters, filters, machine_fuels).supplied;
}

/**
 * The items that the sink of an inserter takes: a machine's ingredients and the fuels of its burner, or the item of a chest of
 * one item. The filter is applied to the fuels and to the chest's item, and not to the ingredients. `fuels` holds every fuel
 * of the burner.
 */
export function sinkItemsOf(
    inserter: number, geometry: BuildGeometry, flows: BuildFlows, entities: readonly BuildEntity[], data: FactorioData,
    filter: InserterFilter | undefined, machine_fuels?: ImportInputs["machine_fuels"],
): { items: ItemSet; fuels: ItemRef[] } {
    const end = geometry.ends.find(e => e.inserter === inserter)?.sink;
    const found = end?.target === "machine" ? flows.machines.find(m => m.entity_number === end.entity_number) : undefined;
    const entity = end?.target === "machine" ? entities.find(e => e.entity_number === end.entity_number) : undefined;
    const read = ofKind(entity, "machine");
    const recipe = found?.recipe ?? read?.recipe;
    const source = recipe ? data.recipe[recipe] : undefined;
    const quality = found?.quality ?? read?.recipe_quality;
    // The data's empty recipe holds an empty object for its list.
    let listed: Ingredient<string | ItemRef>[] | undefined = source?.ingredients;
    if (source !== undefined && quality !== undefined && quality !== "normal") {
        try {
            listed = isItemQuality(quality) ? recipeWithItemQuality(source, quality).ingredients : undefined;
        } catch {
            listed = undefined;
        }
    }
    const entries = Array.isArray(listed) ? listed : [];
    const items = new ItemSet(entries.map(i => isItemRef(i.name) ? i.name : itemRef(i.name)));
    // Fuels and recipe ingredients use the same effective filter as the lane questions.
    const machine = entity?.prototype;
    const fuels = machine === undefined ? [] : [...effectiveBurnerFuels(burnerFuelsOf(data, machine), end?.target === "machine" ? machine_fuels?.[end.entity_number] : undefined)];
    for (const fuel of allowedBurnerFuels(fuels, filter)) items.add(fuel);
    // a chest of one item takes that item where this inserter's own filters let it through
    const held = end?.target === "chest" ? flows.chests.find(c => c.entity_number === end.entity_number)?.items : undefined;
    if (held?.length === 1 && filterLetsThrough(filter, held[0])) items.add(held[0]);
    return { items, fuels };
}

function cutLanesOf(
    geometry: BuildGeometry, flows: BuildFlows, entities: readonly BuildEntity[], data: FactorioData,
    selected_inserters: ReadonlySet<number>, filters: ReturnType<typeof resolveInserterFilters>,
    machine_fuels?: ImportInputs["machine_fuels"],
): { roles: CutLaneRole[]; supplied: Set<string> } {
    const supplied = new Set<string>();
    const line_of = new Map(geometry.lines.flatMap(l => l.pieces.map(p => [p, l.first] as const)));
    const itemOf = (line: number, lane: number) => knownLaneItem(flows, line, lane);
    const roles = new Map<string, { line: number; lane: 1 | 2; takes: boolean; drops: boolean }>();
    const mark = (line: number | undefined, lane: number | null, role: "takes" | "drops") => {
        if (line === undefined || (lane !== 1 && lane !== 2)) return;
        const key = `${line}:${lane}`;
        const row = roles.get(key) ?? { line, lane, takes: false, drops: false };
        row[role] = true;
        roles.set(key, row);
    };
    for (const drop of geometry.drops) if (selected_inserters.has(drop.inserter)) {
        mark(line_of.get(drop.piece), flows.drop_lane_at_outlet?.get(drop.inserter) ?? drop.line.value, "drops");
    }
    for (const pickup of geometry.pickups) {
        if (!selected_inserters.has(pickup.inserter)) continue;
        const line = line_of.get(pickup.piece);
        if (line === undefined) continue;
        const filter = filters.get(pickup.inserter);
        const { items: ingredients, fuels } = sinkItemsOf(pickup.inserter, geometry, flows, entities, data, filter, machine_fuels);
        let lanes = ([1, 2] as const).filter(lane => {
            const item = itemOf(line, lane);
            return item !== null && ingredients.has(item) && filterLetsThrough(filter, item);
        });
        if (lanes.length === 2 && sameItem(itemOf(line, 1), itemOf(line, 2))) lanes = [pickup.near_lane.value ?? 1];
        if (lanes.length === 0) {
            const near = pickup.near_lane.value ?? 1;
            const item = itemOf(line, near);
            // With a burner, a known lane its taker cannot use does not supply the cut.
            if (fuels.length > 0 && item !== null && (!ingredients.has(item) || !filterLetsThrough(filter, item))) continue;
            lanes = [near];
        }
        for (const lane of lanes) {
            mark(line, lane, "takes");
            const item = itemOf(line, lane);
            if (item !== null && filterLetsThrough(filter, item)) supplied.add(`${line}:${lane}`);
        }
    }
    // A drill that is read feeds its lane itself. Without the belt's inserter in the selection, nothing asks about the lane.
    for (const { target } of flows.drills) {
        const row = target.kind === "belt" ? roles.get(`${line_of.get(target.entity_number)}:${target.lane}`) : undefined;
        if (row !== undefined) row.drops = true;
    }
    const listed = [...roles.values()].filter(r => r.takes !== r.drops).map(r => ({ line: r.line, lane: r.lane, role: r.takes ? "takes" as const : "drops" as const, item: itemOf(r.line, r.lane) }))
        .sort((a, b) => a.line - b.line || a.lane - b.lane);
    return { roles: listed, supplied: new Set([...supplied].filter(key => listed.some(r => r.role === "takes" && `${r.line}:${r.lane}` === key))) };
}
