import { sample, variants, misses, type Edit } from "../../../tests/configs/kepler-chest";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { parseConfigFromObject, parseConfigFromObjectSafe } from "../../config/config-browser";
import { currentRunBackend, installRunBackend } from "../plan/run-backend";
import { isolatedPair } from "../../../tests/configs/isolated-output-swing-pair";
import { proposeChest } from "./propose";
import { resolveChest } from "./resolve";
import { deriveTiming, schedule } from "./timing";

const run = vi.fn(() => { throw new Error("Unexpected native request"); });
let previous: ReturnType<typeof currentRunBackend>;
beforeEach(() => {
    previous = currentRunBackend();
    installRunBackend({ core: { run: run.mockClear() } });
});
afterEach(() => {
    installRunBackend(previous);
    expect(run).not.toHaveBeenCalled();
});

const ranges = (starts: number[]) => starts.map(start => ({ start, end: start + 3 }));
test.each(variants)("%s preserves the world and yields 17 unshifted intervals", (_, edit, arms) => {
    const input = sample();
    edit(input);
    const config = parseConfigFromObject(input);
    const before = structuredClone(config);
    expect(proposeChest(config)).toEqual({ kind: "proposal", rule: "kepler_chest_v1", periodTicks: 480, arms,
        windows: {
            [`inserter:${arms.iron}`]: [{ start: 0, end: 7 }],
            [`inserter:${arms.cable}`]: ranges([0, 56, 112, 168, 224, 280, 336, 392]),
            [`inserter:${arms.product}`]: ranges([68, 124, 180, 236, 292, 348, 404, 460]),
        } });
    expect(config).toStrictEqual(before);
});

test("whole hands, craft time, service and admission", () => {
    const facts = resolveChest(parseConfigFromObject(sample()));
    if (typeof facts === "string") throw new Error(facts);
    expect(deriveTiming(facts)).toMatchObject({ work: 24, batches: 8, grabs: 4, service: 8, spacing: 56,
        limits: { iron: 4, cable: 12, product: 4 } });
});

test.each(misses)("%s abstains before dispatch", (_, edit, reason) => {
    const input = sample();
    edit(input);
    const parsed = parseConfigFromObjectSafe(input);
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(proposeChest(parsed.config)).toEqual({ kind: "abstain", reason });
});

test.each<[string, Edit]>([
    ["retaining sink", c => c.chests[1].remove_unfiltered_items = false],
    ["invalid ID", c => c.machines[0].id = 0],
    ["non-reduced", c => c.setpoint.items_per_second = { numerator: 4, denominator: 2 }],
])("loader refuses %s", (_, edit) => {
    const input = sample();
    edit(input);
    expect(parseConfigFromObjectSafe(input).success).toBe(false);
});

test("capped output wait layout never requests a native limit", async () => {
    const capped = await isolatedPair();
    expect(proposeChest(capped)).toEqual({ kind: "abstain", reason: "unsupported" });
    expect(proposeChest({ ...parseConfigFromObject(sample()), output_lines: capped.output_lines }))
        .toEqual({ kind: "abstain", reason: "unsupported" });
});

// Probe the typed boundary too, including extensions a loader may strip or reject.
test.each<[string, Edit]>([
    ["drills", c => c.drills = { configs: [] }],
    ["output belt", c => c.output_belt = {}],
    ["fluids", c => c.fluid_topology = {}],
    ["destroyed", c => c.setpoint.counts = "destroyed"],
    ["fuel", c => c.machines[0].fuel = { name: "coal", quality: "normal" }],
    ["result target", c => c.machines[0].result_target = { type: "chest", id: 3 }],
    ["other belt", c => c.belts.push({ ...c.belts[0], id: 7 })],
    ["flow", c => c.belts[0].flow_direction = 4],
    ["infinite", c => c.belts[0].lanes[1].lane_end.kind = "infinite"],
    ["supply tiles", c => c.belts[0].lanes[1].supply_tiles = 3],
    ["underground", c => c.belts[0].lanes[1].underground_entrances = [1]],
    ["consumption", c => c.belts[0].lanes[1].consumption_per_second = 1],
    ["splitter", c => c.inserters[0].source.splitter_feeds = []],
    ["pickup lines", c => c.inserters[0].source.pickup_lane_lines = [1]],
    ["capture", c => c.inserters[0].source.pickup_capture = {}],
    ["mismatched whitelist", c => c.inserters[1].filters[0].name = "iron-plate"],
    ["extra arm filter", c => c.inserters[2].filters.push(c.inserters[0].filters[0])],
    ["wrong machine", c => c.inserters[1].sink.id = 2],
    ["wrong chest item", c => c.chests[0].item_filter[0].item_name.name = "iron-plate"],
    ["unknown behavior", c => c.inserters[0].unexpected = true],
])("rejects %s on a loaded world", (_, edit) => {
    const config = parseConfigFromObject(sample());
    edit(config);
    expect(proposeChest(config).kind).toBe("abstain");
});

test("arithmetic, admission, clearance and wrap fail closed on changed operating facts", () => {
    const facts = resolveChest(parseConfigFromObject(sample()));
    if (typeof facts === "string") throw new Error(facts);
    expect(schedule({ ...facts, hands: { ...facts.hands, cable: 5 } })).toBe("arithmetic");
    expect(schedule({ ...facts, overload: 2 })).toBe("service");
    expect(schedule({ ...facts, stack: 2 })).toBe("service");
    expect(schedule({ ...facts, speed: 1 })).toBe("period");
    expect(schedule({ ...facts, rate: 1 })).toBe("period");
});

test("missing full-hand service prevents a proposal", async () => {
    const { FactorioDataService } = await import("../../data");
    const prototype = FactorioDataService.findInserterOrThrow("stack-inserter");
    const lookup = vi.spyOn(FactorioDataService, "findInserterOrThrow").mockReturnValue({ ...prototype, wait_for_full_hand: false });
    try {
        expect(proposeChest(parseConfigFromObject(sample()))).toEqual({ kind: "abstain", reason: "service" });
    } finally {
        lookup.mockRestore();
    }
});

test.each([undefined, null, {}, [null], { length: 0 }])("malformed chest filter %j fails routing", value => {
    const config = parseConfigFromObject(sample());
    Object.assign(config.chests![1], { item_filter: value });
    expect(resolveChest(config)).toBe("routing");
});

test("UI mapped omissions preserve eligibility but defined extensions do not", () => {
    const config = parseConfigFromObject(sample());
    Object.assign(config, { drills: undefined, overrides: undefined });
    Object.assign(config.machines[0], { energy_consumption_bonus: undefined });
    expect(proposeChest(config).kind).toBe("proposal");
    expect(resolveChest({ ...config, drills: { configs: [] } })).toBe("unsupported");
    expect(resolveChest(Object.assign({}, config, { overrides: {} }))).toBe("unsupported");
    Object.assign(config.machines[0], { energy_consumption_bonus: 0 });
    expect(resolveChest(config)).toBe("unsupported");
});
