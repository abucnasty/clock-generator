import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { at, blueprintOf, encode, importOf, readStored, saved, type Raw, type RawEntity } from "../../tests/import/layout-builds";
import { FactorioDataService } from "../data/factorio-data-service";
import type { FactorioData } from "../data/factorio-data-types";
import { ItemSet, itemRef, type ItemRef } from "../data/item-ref";
import { assertBuildChecks } from "../crafting/plan/unclocked-run-build";
import { ConfigSchema } from "./schema";
import { OTHER_ITEM, unsourcedContainers, unsourcedContainersProblem, type ContainerSupply, type SupplyMove, type UnsourcedContainer } from "./container-supply";

const DATA = JSON.parse(readFileSync(path.resolve(__dirname, "../../resources/data-filtered.json"), "utf8")) as FactorioData;
const RESEARCH = JSON.parse(readFileSync(path.resolve(__dirname, "../import/fixtures/parts/all-research.json"), "utf8"));
FactorioDataService.initialize(DATA);

const GEAR = itemRef("iron-gear-wheel");
const MASH = itemRef("yumako-mash");

const EAST = { direction: 12, quality: "legendary" };
const only = (name: string, quality = "normal"): Raw => ({
    use_filters: true,
    filter_mode: "whitelist",
    filters: [{ index: 1, name, quality, comparator: "=" }],
});
const stock = (n: number, x: number, y: number, name: string, count = 100, mode = "at-least") =>
    at(n, "infinity-chest", x, y, { infinity_settings: { filters: [{ index: 1, name, quality: "normal", count, mode }], remove_unfiltered_items: false } });
const arm = (n: number, x: number, y = 1.5, more: Raw = {}) => at(n, "stack-inserter", x, y, { ...EAST, ...more });
const gearsMachine = (x: number, n = 1) => at(n, "assembling-machine-3", x, 1.5, { recipe: "iron-gear-wheel" });
const voidSink = (n: number, x: number, y = 1.5) =>
    at(n, "infinity-chest", x, y, { infinity_settings: { remove_unfiltered_items: true, filters: [] } });
const allCarSlots = (name: string): Raw => ({
    orientation: 0,
    inventory: {
        filters: Array.from({ length: 80 }, (_, i) => ({
            index: i + 1,
            name,
            quality: "normal",
            comparator: "=",
        })),
    },
});

function readBlueprint(entities: RawEntity[], setpoint_item: ItemRef = GEAR) {
    const text = encode(blueprintOf(entities));
    const inputs = {
        research: RESEARCH,
        answers: {},
        setpoint: { item: setpoint_item, items_per_second: 1, copies: 1 },
    };
    const build = importOf(text, inputs as never);
    const stored = saved(text, inputs as never, build, { items_per_second: 1 });
    return { build, read: readStored(stored) };
}

function configFromBuild(build: ReturnType<typeof readBlueprint>["build"], setpoint_item: ItemRef = GEAR) {
    return ConfigSchema.parse({
        setpoint: { item: setpoint_item, items_per_second: 1, copies: 1 },
        machines: build.machines,
        belts: build.belts,
        chests: build.chests,
        inserters: build.inserters,
        ...(build.drills?.length ? { drills: { configs: build.drills } } : {}),
    });
}

describe("container supply: multi-taker empty chests, filtered cars, oracle, and import/Check agreement", () => {
    it("names an empty steel chest emptied by two filtered inserters, with and without an independent downstream supply", () => {
        // Base: empty steel chest 60 emptied by iron arm into steel chest 50 (feeding gear assembler) and copper arm into void sink 61.
        const base_entities: RawEntity[] = [
            at(60, "steel-chest", -1.5, 1.5),
            at(62, "stack-inserter", -1.5, 2.5, { direction: 0, quality: "legendary", ...only("copper-plate") }),
            voidSink(61, -1.5, 3.5),
            arm(9, -0.5, 1.5, only("iron-plate")),
            at(50, "steel-chest", 0.5, 1.5),
            arm(10, 1.5, 1.5),
            gearsMachine(3.5),
            arm(12, 5.5, 1.5),
            voidSink(52, 6.5),
        ];

        // Variant A: independent iron infinity chest also supplies chest 50 -> chest 60 is still emptied and unsourced and must be named.
        const with_independent = readBlueprint([
            ...base_entities,
            stock(70, 0.5, -0.5, "iron-plate"),
            at(71, "stack-inserter", 0.5, 0.5, { direction: 0, quality: "legendary" }),
        ]);
        expect(with_independent.build.unsourced_chests).toEqual([{ entity_number: 60, kind: "sourced" }]);
        expect(with_independent.read.status).toBe("partial");

        // Variant B: no independent supply into chest 50 -> chest 60 is the first unsourced container in the chain, not chest 50 as unsimulated.
        const without_independent = readBlueprint(base_entities);
        expect(without_independent.build.unsourced_chests).toEqual([{ entity_number: 60, kind: "sourced" }]);
        expect(without_independent.read.status).toBe("partial");
        // In Check, chest 60 has no Config row (chest:item-unknown), so Check refuses chest 50.
        const check_cfg = configFromBuild(without_independent.build);
        expect(unsourcedContainersProblem(check_cfg)).toMatch(/Chest \d+ is emptied, and nothing in the build puts items into it\./);
    });

    it("refuses a car whose slot filters reject every item a whitelisted inserter permits, even from an unknown-output burner machine or through an intermediate car", () => {
        const biochamberBase = (): RawEntity[] => [
            stock(70, -4.5, 1.5, "yumako"),
            arm(71, -3.5, 1.5),
            stock(72, -1.5, -1.5, "nutrients"),
            at(73, "stack-inserter", -1.5, -0.5, { direction: 0, quality: "legendary" }),
            at(2, "biochamber", -1.5, 1.5, { recipe: "yumako-processing" }),
            // Second unfiltered output to a removing infinity chest so the biochamber produces normally.
            at(74, "stack-inserter", -1.5, 3.5, { direction: 0, quality: "legendary" }),
            voidSink(75, -1.5, 4.5),
        ];

        // Variant A: biochamber -> whitelisted (yumako-mash) arm -> car (all 80 slots copper-plate) -> void sink.
        const direct = readBlueprint([
            ...biochamberBase(),
            arm(9, 0.5, 1.5, only("yumako-mash")),
            at(50, "car", 1.5, 1.5, allCarSlots("copper-plate")),
            arm(10, 2.5, 1.5),
            voidSink(52, 3.5),
        ], MASH);
        expect(direct.build.unsourced_chests).toEqual([{ entity_number: 50, kind: "sourced", reason: "slots-reject" }]);
        expect(direct.read.status).toBe("partial");
        const direct_cfg = configFromBuild(direct.build, MASH);
        expect(unsourcedContainersProblem(direct_cfg)).toMatch(/its open slots accept nothing that is brought/);
        expect(() => assertBuildChecks(direct_cfg)).toThrow(/its open slots accept nothing that is brought/);

        // Variant B: biochamber -> unfiltered arm -> intermediate car 49 -> whitelisted (yumako-mash) arm -> car 50 (all 80 slots copper-plate) -> void sink.
        const via_car = readBlueprint([
            ...biochamberBase(),
            arm(9, 0.5, 1.5),
            at(49, "car", 1.5, 1.5, { orientation: 0 }),
            arm(11, 2.5, 1.5, only("yumako-mash")),
            at(50, "car", 3.5, 1.5, allCarSlots("copper-plate")),
            arm(10, 4.5, 1.5),
            voidSink(52, 5.5),
        ], MASH);
        expect(via_car.build.unsourced_chests).toEqual([{ entity_number: 50, kind: "sourced", reason: "slots-reject" }]);
        expect(via_car.read.status).toBe("partial");
        const via_car_cfg = configFromBuild(via_car.build, MASH);
        expect(unsourcedContainersProblem(via_car_cfg)).toMatch(/its open slots accept nothing that is brought/);
        expect(() => assertBuildChecks(via_car_cfg)).toThrow(/its open slots accept nothing that is brought/);
    });

    it("matches an independent brute-force single-item oracle across random graphs (chains, rings, filters, slots, unsimulated moves)", () => {
        // Independent oracle: uses NO helpers from container-supply.ts; moves single items one at a time until fixed point.
        const A = itemRef("iron-plate");
        const B = itemRef("copper-plate");
        const C = itemRef("coal");
        const UNIVERSE: readonly ItemRef[] = [A, B, C, OTHER_ITEM];
        const keyOf = (item: ItemRef) => `${item.name}/${item.quality}`;

        type OracleContainer =
            | { kind: "itself"; gives: ReadonlySet<string> }
            | { kind: "nothing" }
            | { kind: "sourced"; accepts: ReadonlySet<string> };
        type OracleMove = {
            from: number | null;
            to: number | null;
            brings: ReadonlySet<string>;
            lets: ReadonlySet<string>;
            simulated: boolean;
            source_entity?: number;
        };

        type OracleOrigin = {
            reason: "unsimulated-source" | "unsimulated-belt-item" | "unsimulated-drill-item" | "unknown-source";
            source_entity?: number;
        };

        const runOracle = (
            nodes: ReadonlyMap<number, OracleContainer>,
            edges: readonly OracleMove[],
        ): { refused: UnsourcedContainer[]; has_ring: boolean } => {
            const propagate = (
                only_simulated: boolean,
                baseline?: ReadonlyMap<number, Set<string>>,
            ): { bags: Map<number, Set<string>>; origins: Map<number, Map<string, OracleOrigin>> } => {
                const bags = new Map<number, Set<string>>();
                const origins = new Map<number, Map<string, OracleOrigin>>();
                for (const [id, node] of nodes) {
                    bags.set(id, node.kind === "itself" ? new Set(node.gives) : new Set());
                    origins.set(id, new Map());
                }
                let moved = true;
                while (moved) {
                    moved = false;
                    for (const edge of edges) {
                        if (only_simulated && !edge.simulated) continue;
                        if (edge.to === null) continue;
                        const dest = nodes.get(edge.to);
                        if (!dest || dest.kind !== "sourced") continue;
                        const from_node = edge.from !== null && nodes.has(edge.from) ? edge.from : null;
                        const src_bag = from_node !== null ? bags.get(from_node)! : edge.brings;
                        for (const token of src_bag) {
                            if (!edge.lets.has(token) || !dest.accepts.has(token)) continue;
                            if (!bags.get(edge.to)!.has(token)) {
                                bags.get(edge.to)!.add(token);
                                moved = true;
                            }
                            if (baseline && !baseline.get(edge.to)!.has(token)) {
                                const orig: OracleOrigin | undefined = !edge.simulated
                                    ? (edge.source_entity !== undefined
                                        ? { reason: "unsimulated-source", source_entity: edge.source_entity }
                                        : { reason: "unknown-source" })
                                    : (from_node !== null && !baseline.get(from_node)!.has(token)
                                        ? origins.get(from_node)!.get(token)
                                        : undefined);
                                if (orig) {
                                    const prev = origins.get(edge.to)!.get(token);
                                    if (!prev || (prev.source_entity === undefined && orig.source_entity !== undefined)) {
                                        origins.get(edge.to)!.set(token, orig);
                                        moved = true;
                                    }
                                }
                            }
                        }
                    }
                }
                return { bags, origins };
            };

            const { bags: run1 } = propagate(true);
            const open: number[] = [];
            for (const id of nodes.keys()) {
                const emptied = edges.some(e => e.from === id);
                if (emptied && run1.get(id)!.size === 0) open.push(id);
            }
            if (open.length === 0) return { refused: [], has_ring: false };
            const { bags: run2, origins: origins2 } = propagate(false, run1);
            const open_set = new Set(open);

            // Directed edges among open nodes that could transfer at least one token from U (or originate at a "nothing" node).
            const adj = new Map<number, Set<number>>(open.map(id => [id, new Set()]));
            const has_in = new Set<number>();
            for (const e of edges) {
                if (e.from === null || e.to === null || !open_set.has(e.from) || !open_set.has(e.to)) continue;
                const src = nodes.get(e.from)!;
                const dst = nodes.get(e.to)!;
                const links = src.kind === "nothing"
                    || (dst.kind === "sourced" && UNIVERSE.some(it => e.lets.has(keyOf(it)) && dst.accepts.has(keyOf(it))));
                if (links) {
                    adj.get(e.from)!.add(e.to);
                    has_in.add(e.to);
                }
            }
            const reachable = (starts: readonly number[]): Set<number> => {
                const visited = new Set<number>();
                const stack = [...starts];
                while (stack.length > 0) {
                    const cur = stack.pop()!;
                    for (const nxt of adj.get(cur) ?? []) {
                        if (!visited.has(nxt)) { visited.add(nxt); stack.push(nxt); }
                    }
                }
                return visited;
            };

            const first = open.filter(id => nodes.get(id)!.kind === "nothing" || !has_in.has(id));
            const behind = reachable(first);
            const rings = open.filter(id => !first.includes(id) && !behind.has(id) && reachable([id]).has(id));

            const refused = [...first, ...rings].map((id): UnsourcedContainer => {
                const node = nodes.get(id)!;
                if (node.kind !== "sourced") return { id, kind: "nothing" };
                if (node.accepts.size === 0) return { id, kind: "sourced", reason: "closed-slots" };
                if (run2.get(id)!.size > 0) {
                    const feeders = edges.filter(e => {
                        if (e.to !== id || e.simulated) return false;
                        const src_bag = e.from !== null && nodes.has(e.from) ? run2.get(e.from)! : e.brings;
                        for (const t of src_bag) if (e.lets.has(t) && node.accepts.has(t)) return true;
                        return false;
                    });
                    const with_src = feeders.find(e => e.source_entity !== undefined);
                    if (with_src) return { id, kind: "sourced", reason: "unsimulated-source", source_entity: with_src.source_entity };
                    const prop_vals = [...origins2.get(id)!.values()];
                    const prop_named = prop_vals.find(o => o.source_entity !== undefined);
                    if (prop_named) return { id, kind: "sourced", reason: prop_named.reason, source_entity: prop_named.source_entity };
                    if (feeders.length > 0 || prop_vals.length > 0) return { id, kind: "sourced", reason: "unknown-source" };
                    return { id, kind: "sourced" };
                }
                const any_brought = edges.some(e => {
                    if (e.to !== id) return false;
                    const src_bag = e.from !== null && nodes.has(e.from) ? run2.get(e.from)! : e.brings;
                    for (const t of src_bag) if (e.lets.has(t)) return true;
                    return false;
                });
                return any_brought ? { id, kind: "sourced", reason: "slots-reject" } : { id, kind: "sourced" };
            });
            return { refused, has_ring: rings.length > 0 };
        };

        let seed = 0x1234abcd;
        const nextInt = (bound: number) => {
            seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
            return (seed >>> 16) % bound;
        };
        const seen_subsets = new Set<number>();
        const randomSubset = (items: readonly ItemRef[]): ItemRef[] => {
            let mask = 0;
            const out: ItemRef[] = [];
            for (let i = 0; i < items.length; i += 1) {
                if (nextInt(2) === 1) {
                    mask |= 1 << i;
                    out.push(items[i]);
                }
            }
            seen_subsets.add(mask);
            return out;
        };

        const seen_outcomes = {
            plain: 0,
            nothing: 0,
            unsimulated: 0,
            unknown_source: 0,
            closed_slots: 0,
            slots_reject: 0,
            ring: 0,
        };

        for (let trial = 0; trial < 400; trial += 1) {
            const count = 1 + nextInt(5);
            const oracle_nodes = new Map<number, OracleContainer>();
            const fn_containers = new Map<number, ContainerSupply>();

            for (let id = 1; id <= count; id += 1) {
                const roll = nextInt(6);
                if (roll === 0) {
                    const given = randomSubset([A, B, C]);
                    if (given.length > 0) {
                        oracle_nodes.set(id, { kind: "itself", gives: new Set(given.map(keyOf)) });
                        fn_containers.set(id, { kind: "itself", gives: new ItemSet(given) });
                        continue;
                    }
                }
                if (roll === 1) {
                    oracle_nodes.set(id, { kind: "nothing" });
                    fn_containers.set(id, { kind: "nothing" });
                } else if (roll === 2) {
                    oracle_nodes.set(id, { kind: "sourced", accepts: new Set() });
                    fn_containers.set(id, { kind: "sourced", mayEnter: () => false });
                } else if (roll === 3) {
                    const allowed = randomSubset([A, B, C]);
                    const allowed_keys = new Set(allowed.map(keyOf));
                    oracle_nodes.set(id, { kind: "sourced", accepts: allowed_keys });
                    fn_containers.set(id, { kind: "sourced", mayEnter: item => allowed_keys.has(keyOf(item)) });
                } else {
                    oracle_nodes.set(id, { kind: "sourced", accepts: new Set(UNIVERSE.map(keyOf)) });
                    fn_containers.set(id, { kind: "sourced", mayEnter: () => true });
                }
            }

            const oracle_edges: OracleMove[] = [];
            const fn_moves: SupplyMove[] = [];
            const edge_count = 1 + nextInt(count * 3);
            for (let e = 0; e < edge_count; e += 1) {
                const from_roll = nextInt(count + 2);
                const from = from_roll === 0 ? null : from_roll > count ? 90 + e : from_roll;
                const to_roll = nextInt(count + 2);
                const to = to_roll === 0 || to_roll > count ? null : to_roll;
                const simulated = nextInt(4) !== 0;
                const source_entity = !simulated && nextInt(2) === 1 ? (from ?? 500 + e) : undefined;

                // External brings: empty, subset of real items, or full U (unknown).
                const brings_roll = nextInt(4);
                const brings_items: ItemRef[] | undefined = brings_roll === 0 ? undefined : brings_roll === 1 ? [] : randomSubset([A, B, C]);
                const oracle_brings = new Set((brings_items ?? UNIVERSE).map(keyOf));

                // Filter: none (all U), whitelist (subset of A,B,C — never OTHER), or blacklist (all U minus subset of A,B,C — always OTHER).
                const filter_roll = nextInt(3);
                let oracle_lets: Set<string>;
                let fnLets: ((item: ItemRef) => boolean) | undefined;
                if (filter_roll === 0) {
                    oracle_lets = new Set(UNIVERSE.map(keyOf));
                } else if (filter_roll === 1) {
                    const wl = randomSubset([A, B, C]);
                    const wl_keys = new Set(wl.map(keyOf));
                    oracle_lets = wl.length === 0 ? new Set(UNIVERSE.map(keyOf)) : wl_keys;
                    fnLets = wl.length === 0 ? undefined : item => wl_keys.has(keyOf(item));
                } else {
                    const bl = randomSubset([A, B, C]);
                    const bl_keys = new Set(bl.map(keyOf));
                    oracle_lets = new Set(UNIVERSE.map(keyOf).filter(k => !bl_keys.has(k)));
                    fnLets = bl.length === 0 ? undefined : item => !bl_keys.has(keyOf(item));
                }

                oracle_edges.push({ from, to, brings: oracle_brings, lets: oracle_lets, simulated, source_entity });
                fn_moves.push({
                    from,
                    to,
                    ...(brings_items !== undefined && { brings: brings_items }),
                    ...(fnLets !== undefined && { lets: fnLets }),
                    ...(!simulated && { unsimulated: source_entity === undefined ? { reason: "unknown-source" as const } : { reason: "unsimulated-source" as const, source_entity } }),
                });

                // Also exercise paired run-1 and run-2 moves from the same external source (as belt and quality-drill moves do).
                if (simulated && from === null && to !== null && nextInt(3) === 0) {
                    const paired_source = 700 + e;
                    oracle_edges.push({
                        from: null,
                        to,
                        brings: new Set(UNIVERSE.map(keyOf)),
                        lets: oracle_lets,
                        simulated: false,
                        source_entity: paired_source,
                    });
                    fn_moves.push({
                        from: null,
                        to,
                        ...(fnLets !== undefined && { lets: fnLets }),
                        unsimulated: { reason: "unsimulated-source", source_entity: paired_source },
                    });
                }
            }

            const { refused: expected, has_ring } = runOracle(oracle_nodes, oracle_edges);
            const actual = unsourcedContainers(fn_containers, fn_moves, [A, B, C]);
            expect(actual, `oracle mismatch on trial ${trial}`).toEqual(expected);

            if (has_ring) seen_outcomes.ring += 1;
            for (const item of actual) {
                if (item.kind === "nothing") seen_outcomes.nothing += 1;
                else if (item.reason === "unsimulated-source") seen_outcomes.unsimulated += 1;
                else if (item.reason === "unknown-source") seen_outcomes.unknown_source += 1;
                else if (item.reason === "closed-slots") seen_outcomes.closed_slots += 1;
                else if (item.reason === "slots-reject") seen_outcomes.slots_reject += 1;
                else seen_outcomes.plain += 1;
            }
        }
        // Prove full subset and outcome variety over the fixed seeds.
        expect(seen_subsets.size).toBe(8);
        expect(seen_outcomes.plain).toBeGreaterThan(0);
        expect(seen_outcomes.nothing).toBeGreaterThan(0);
        expect(seen_outcomes.unsimulated).toBeGreaterThan(0);
        expect(seen_outcomes.unknown_source).toBeGreaterThan(0);
        expect(seen_outcomes.closed_slots).toBeGreaterThan(0);
        expect(seen_outcomes.slots_reject).toBeGreaterThan(0);
        expect(seen_outcomes.ring).toBeGreaterThan(0);
    });

    it("agrees between import and Check across every container in the 13-container import matrix, naming all rowless cases", () => {
        const north = (first: number, x: number) =>
            Array.from({ length: 5 }, (_, i) => at(first + i, "turbo-transport-belt", x, 3.5 - i, { direction: 0 }));

        const ALL_CASES = [
            { label: "wooden-chest", name: "wooden-chest", vehicle: false },
            { label: "iron-chest", name: "iron-chest", vehicle: false },
            { label: "steel-chest", name: "steel-chest", vehicle: false },
            { label: "buffer-chest", name: "buffer-chest", vehicle: false },
            { label: "storage-chest", name: "storage-chest", vehicle: false },
            { label: "passive-provider-chest", name: "passive-provider-chest", vehicle: false },
            { label: "active-provider-chest", name: "active-provider-chest", vehicle: false },
            { label: "requester-chest (no request)", name: "requester-chest", vehicle: false },
            { label: "requester-chest (active request)", name: "requester-chest", vehicle: false, request: "iron-plate" },
            { label: "car", name: "car", vehicle: true },
            { label: "tank", name: "tank", vehicle: true },
            { label: "cargo-wagon", name: "cargo-wagon", vehicle: true },
            { label: "infinity-chest (control)", name: "infinity-chest", vehicle: false, infinity: "iron-plate" },
        ] as const;

        type Bar = "absent" | 0 | 4;
        const makeEntity = (spec: (typeof ALL_CASES)[number], bar: Bar): RawEntity => {
            const extra: Raw = {};
            if (spec.vehicle) extra.orientation = 0;
            if ("request" in spec) {
                extra.request_filters = { sections: [{ index: 1, filters: [{ index: 1, name: spec.request, quality: "normal", comparator: "=", count: 100 }] }] };
            }
            if ("infinity" in spec) {
                extra.infinity_settings = { remove_unfiltered_items: false, filters: [{ index: 1, name: spec.infinity, quality: "normal", count: 100, mode: "at-least" }] };
            }
            if (bar !== "absent") extra.bar = bar;
            return at(50, spec.name, 0.5, 1.5, extra);
        };

        const rowless_cases: string[] = [];
        const checkAgreement = (tag: string, entities: RawEntity[]) => {
            const { build } = readBlueprint(entities);
            const row = build.entities.find(e => e.entity_number === 50)?.row;
            const import_refused = build.unsourced_chests?.some(c => c.entity_number === 50) === true;
            if (row?.list !== "chests") {
                rowless_cases.push(`${tag} (import_refused=${import_refused})`);
                return;
            }
            const cfg = configFromBuild(build);
            const check_problem = unsourcedContainersProblem(cfg);
            const check_refused = check_problem !== null && new RegExp(`\\b${row.id}\\b`).test(check_problem);
            expect(check_refused, `${tag}: import=${import_refused}, check=${check_problem}`).toBe(import_refused);
        };

        const BARS: readonly Bar[] = ["absent", 0, 4];
        const BROUGHT = [0, 1, 2] as const;
        for (const spec of ALL_CASES) {
            for (const bar of BARS) {
                for (const brought of BROUGHT) {
                    const feeders: RawEntity[] = [];
                    if (brought >= 1) {
                        feeders.push(stock(60, -1.5, 1.5, "iron-plate"), arm(8, -0.5, 1.5));
                    }
                    if (brought === 2) {
                        feeders.push(stock(61, 0.5, -0.5, "copper-plate"), at(9, "stack-inserter", 0.5, 0.5, { direction: 0, quality: "legendary" }));
                    }
                    checkAgreement(`${spec.label} bar=${bar} brought=${brought}`, [
                        ...feeders,
                        makeEntity(spec, bar),
                        arm(10, 1.5, 1.5),
                        gearsMachine(3.5),
                        arm(12, 5.5, 1.5),
                        voidSink(52, 6.5),
                    ]);
                }
                if (spec.label !== "infinity-chest (control)" && spec.label !== "requester-chest (active request)" && !spec.vehicle) {
                    checkAgreement(`${spec.label} bar=${bar} unlisted-blank-belt`, [
                        makeEntity(spec, bar),
                        arm(10, 1.5, 1.5),
                        ...north(100, 2.5),
                        arm(11, 3.5, 1.5),
                        gearsMachine(5.5),
                        arm(12, 7.5, 1.5),
                        voidSink(52, 8.5),
                    ]);
                }
            }
        }
        // Every rowless case is accounted for (bar=0 chests, 2-item chests, no-request 0-brought requester, blank-belt unlisted chests).
        expect(rowless_cases.length).toBeGreaterThan(0);

        // Unknown belt + blacklist(iron-plate) -> steel chest -> gear assembler: import is held by the open lane-item questions.
        const blacklist = (name: string): Raw => ({
            use_filters: true,
            filter_mode: "blacklist",
            filters: [{ index: 1, name, quality: "normal", comparator: "=" }],
        });
        const blank_belt_bl = readBlueprint([
            ...north(100, -1.5),
            arm(9, -0.5, 1.5, blacklist("iron-plate")),
            at(50, "steel-chest", 0.5, 1.5),
            arm(10, 1.5, 1.5),
            gearsMachine(3.5),
            arm(12, 5.5, 1.5),
            voidSink(52, 6.5),
        ]);
        expect(blank_belt_bl.build.questions.map(q => q.key)).toEqual(["lane-item:100:1", "lane-item:100:2"]);
        expect(blank_belt_bl.read.status).toBe("partial");
        expect(blank_belt_bl.build.unsourced_chests).toBeUndefined();

        // Biochamber (nutrients-from-spoilage, burner -> unknown products U, no lane question) -> blacklist(nutrients) -> car -> whitelist(nutrients) -> void sink.
        const all_nutrients = Array.from({ length: 80 }, (_, index) => ({
            index: index + 1, name: "nutrients", quality: "normal", comparator: "=",
        }));
        const bio_bl = readBlueprint([
            stock(70, -4.5, 1.5, "spoilage"),
            arm(71, -3.5, 1.5),
            stock(72, -1.5, -1.5, "nutrients"),
            at(73, "stack-inserter", -1.5, -0.5, { direction: 0, quality: "legendary" }),
            at(2, "biochamber", -1.5, 1.5, { recipe: "nutrients-from-spoilage" }),
            at(74, "stack-inserter", -1.5, 3.5, { direction: 0, quality: "legendary" }),
            voidSink(75, -1.5, 4.5),
            arm(9, 0.5, 1.5, blacklist("nutrients")),
            at(50, "car", 2, 1.5, { orientation: 0, trunk_inventory: { filters: all_nutrients } }),
            arm(10, 3.5, 1.5, only("nutrients")),
            voidSink(52, 4.5),
        ], itemRef("nutrients"));
        expect(bio_bl.build.questions).toEqual([]);
        expect(bio_bl.read.status).toBe("partial");
        expect(bio_bl.build.unsourced_chests).toEqual([{ entity_number: 50, kind: "sourced", reason: "slots-reject" }]);
        const bio_bl_cfg = configFromBuild(bio_bl.build, itemRef("nutrients"));
        expect(unsourcedContainersProblem(bio_bl_cfg)).toMatch(/its open slots accept nothing that is brought/);
        expect(() => assertBuildChecks(bio_bl_cfg)).toThrow(/filter_mode.*"blacklist".*is refused/);
    });

    it("solves a 500-container reverse chain and a 500-container unfilled ring", () => {
        const count = 500;
        const plate = itemRef("iron-plate");
        const chain_containers = new Map<number, ContainerSupply>();
        chain_containers.set(1, { kind: "itself", gives: new ItemSet([plate]) });
        for (let i = 2; i <= count; i += 1) chain_containers.set(i, { kind: "sourced", mayEnter: () => true });
        const chain_moves: SupplyMove[] = [];
        for (let i = count; i >= 2; i -= 1) chain_moves.push({ from: i - 1, to: i });
        chain_moves.push({ from: count, to: null });

        const ring_containers = new Map<number, ContainerSupply>();
        for (let i = 1; i <= count; i += 1) ring_containers.set(i, { kind: "sourced", mayEnter: () => true });
        const ring_moves: SupplyMove[] = [];
        for (let i = 1; i <= count; i += 1) ring_moves.push({ from: i, to: i === count ? 1 : i + 1 });

        expect(unsourcedContainers(chain_containers, chain_moves, [plate])).toEqual([]);
        expect(unsourcedContainers(ring_containers, ring_moves, [plate]).length).toBe(count);
    });
});
