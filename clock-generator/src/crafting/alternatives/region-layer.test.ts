import { type PlanningOverrides } from "../../config/planning-period";
import path from "path";
import { beforeAll, describe, expect, it } from "vitest";
import { loadConfigFromFile } from "../../config/loader";
import { BeltType } from "../../common/entity-types";
import { config_paths } from "../../config/config-paths";
import { withoutOutsideSupply } from "../../config/outside-supply";
import { withBuildFeeders } from "../shared-lanes/copies-verdict";
import { ConfigSchema, type Config } from "../../config/schema";
import type { SerializableClockWindows } from "../clock/clock";
import { quiet } from "../generate-blueprint-test-helpers";
import { unclockedRun, type UnclockedRun } from "../plan/unclocked-run-build";
import { buildRegionsOf, firstOrbitOf } from "../graph/build-regions";
import { cutRegionConfig } from "../graph/region-config";
import { assertFeasible } from "../plan/feasibility/assert-feasible";
import type { RegionOrbit } from "../graph/regions";
import { offsetsOf, regionLiftOf } from "../candidates/region-lift";
import type { InputWindowJudge } from "../candidates/metered-input-windows";
import type { OutputWindowDecision } from "../candidates/metered-output-windows";
import { chooseStaggeredWindows, ownOutputRelation, repeatedRun, staggeredInputWindows, type StaggerProposal } from "../candidates/staggered-input-windows";
import { Entity } from "../../entities";

const PERIOD = 324;
const SERVICE = 108;
type Range = { start: number; end: number };
const every = (start: number, end: number): Range[] => repeatedRun({ start: ((start % SERVICE) + SERVICE) % SERVICE, length: end - start + 1 }, SERVICE, PERIOD);
const ids = (...numbers: number[]) => numbers.map(n => `inserter:${n}`);
const orbitOf = (config: Config): RegionOrbit => firstOrbitOf(buildRegionsOf(config))!;

describe("the cut of the first repeated group of machines", () => {
    let utility: Config;
    let orbit: RegionOrbit;
    beforeAll(async () => {
        utility = await loadConfigFromFile(config_paths.UTILITY_SCIENCE_320_METERED_TAKERS);
        orbit = orbitOf(utility);
    });

    it("keeps the group's machines and arms, the anchor and its arms that touch the group or no group, and half the setpoint", () => {
        const cut = cutRegionConfig(utility, orbit, 0);
        expect(cut.kind).toBe("cut");
        if (cut.kind !== "cut") return;
        expect(cut.region).toBe("machine:4/region:1");
        expect(cut.kept_inserters).toEqual(ids(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 13));
        expect(cut.dropped_anchor_arms).toEqual(ids(15));
        expect(cut.config.machines.map(it => it.id)).toEqual([1, 2, 3, 4, 5]);
        expect(cut.config.inserters.map(it => it.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 13]);
        expect(cut.config.setpoint).toEqual({ ...utility.setpoint, items_per_second: 160 });
    });

    it("is refused, with the code, where the build cannot be cut", async () => {
        const military = await loadConfigFromFile(config_paths.MILITARY_SCIENCE_240);
        expect(cutRegionConfig(military, orbitOf(military), 0)).toMatchObject({ kind: "not_cut", reason: "output_belt" });
        const without = (node: string): RegionOrbit => ({ ...orbit, regions: orbit.regions.map((region, k) => k > 0 ? region
            : { ...region, nodes: region.nodes.filter(it => it !== node), arms: region.arms.filter(it => it !== node) }) });
        expect(cutRegionConfig(utility, without("machine:1"), 0)).toMatchObject({ kind: "not_cut", reason: "target_outside_regions" });
        expect(cutRegionConfig(utility, without("inserter:13"), 0)).toMatchObject({ kind: "not_cut", reason: "arm_in_no_region", detail: "inserter:13" });
        expect(cutRegionConfig(utility, without("machine:3"), 0)).toMatchObject({ kind: "not_cut", reason: "end_outside_cut" });
    });
});

// The utility science 320 build as a pasted blueprint gives it: its two groups drop onto lane 1 of belt 2 and lane 1 of belt 4.
// It holds the scaffold's feeders: the build is read as the generation reads it, without its outside supply.
describe("the cut of a group that drops onto lanes the groups share", () => {
    it("keeps the group's own arms on each shared lane, and each shared belt whole as the build states it", async () => {
        const written = await loadConfigFromFile(path.join(__dirname, "..", "graph", "fixtures", "utility-320-paste.json"));
        const paste = withBuildFeeders(written, () => withoutOutsideSupply(written));
        const orbit = withBuildFeeders(written, () => firstOrbitOf(buildRegionsOf(paste)));
        expect(orbit).not.toBeNull();
        const cut = cutRegionConfig(paste, orbit!, 0);
        expect(cut.kind).toBe("cut");
        if (cut.kind !== "cut") return;
        const onto = (config: Config, belt: number) => config.inserters.filter(it => it.sink.type === "belt" && it.sink.id === belt).map(it => it.id);
        expect([onto(cut.config, 2), onto(cut.config, 4)]).toEqual([[10], [12, 20]]);
        expect(cut.config.belts.filter(it => it.id === 2 || it.id === 4)).toEqual(paste.belts.filter(it => it.id === 2 || it.id === 4));
        expect(cut.config.setpoint).toEqual({ ...paste.setpoint, items_per_second: 160 });
    });

    // the processing unit 80 build exports 40 electronic circuits a second on each lane of belt 2; both groups drop onto its lane 1
    it("gives each group its share of what a shared belt exports, so that the group alone can make it", async () => {
        const build = await loadConfigFromFile(config_paths.PROCESSING_UNIT_80_CIRCUIT_EXPORT);
        const orbit = firstOrbitOf(buildRegionsOf(build));
        expect(orbit?.shared_lanes).toEqual(["belt:2/lane:1"]);
        for (const k of [0, 1]) {
            const cut = cutRegionConfig(build, orbit!, k);
            expect(cut.kind).toBe("cut");
            if (cut.kind !== "cut") continue;
            const lanes = cut.config.belts.find(it => it.id === 2)!.lanes as { consumption_per_second?: number }[];
            expect(lanes.map(it => it.consumption_per_second)).toEqual([20, 20]);
            expect(() => assertFeasible(cut.config)).not.toThrow();
        }
    });

    /**
     * The same build with a second belt, belt 6, of the same item, and an arm more in each group: machine 5 has inserters 16 and 25 and
     * machine 6 has 17 and 26, onto belts 2 and 6. Inserters 16 and 26 have the small hand and the others one of 16: 16 items in
     * 11 ticks, 960/11 = 87.3 a second. Each group has both hands, with opposite destinations.
     */
    async function twoSharedBelts(small_hand: number, each_lane_of_belt_2: number, each_lane_of_belt_6: number, more: { belt_6?: BeltType; speed?: number } = {}) {
        const build = structuredClone(await loadConfigFromFile(config_paths.PROCESSING_UNIT_80_CIRCUIT_EXPORT));
        const high = build.belts.find(belt => belt.id === 2)!;
        const low = { ...structuredClone(high), id: 6, type: more.belt_6 ?? high.type };
        for (const [belt, rate] of [[high, each_lane_of_belt_2], [low, each_lane_of_belt_6]] as const) {
            for (const lane of belt.lanes) if ("consumption_per_second" in lane) lane.consumption_per_second = rate;
        }
        build.belts.push(low);
        for (const id of [16, 17]) {
            const arm = build.inserters.find(arm => arm.id === id)!;
            const second = structuredClone(arm);
            second.id = id + 9;
            second.sink.id = 6;
            second.position!.y += 1;
            (id === 16 ? arm : second).stack_size = small_hand;
            build.inserters.push(second);
        }
        for (const machine of build.machines) machine.crafting_speed! *= more.speed ?? 1;
        const config = ConfigSchema.parse(build);
        expect(() => assertFeasible(config)).not.toThrow();
        const orbit = firstOrbitOf(buildRegionsOf(config))!;
        expect(orbit.shared_lanes).toEqual(["belt:2/lane:1", "belt:6/lane:1"]);
        return orbit.regions.map((_, k) => cutRegionConfig(config, orbit, k));
    }

    it("judges a group's share of an export by the sum over its belts, as the whole build is judged", async () => {
        // A hand of 4 carries 4 items in 8 ticks, 30 a second. Half of belt 2's 72 is more than inserter 16's 30, but a group's half of
        // both belts is 37, and its two hands carry 30 + 87.3.
        expect((await twoSharedBelts(4, 36, 1)).map(cut => cut.kind)).toEqual(["cut", "cut"]);
    });

    it("refuses a group whose two hands carry less than its share of both belts, though the whole build carries all", async () => {
        // A hand of 3 carries 3 items in 8 ticks, 22.5 a second. Belt 6 is a basic belt: 15 stacks of 4 a second, 60. Group 1 drops its big
        // hand there: 22.5 + 60 = 82.5. Group 2 drops its small one there: 87.3 + 22.5. The whole build carries 22.5 + 87.3 + 60 = 169.8.
        // At 2 x 54 + 2 x 30 = 168 a group's share is 84, and at 2 x 52 + 2 x 30 = 164 it is 82. The machines are twice as fast, to make that.
        const cutsAt = (each_lane_of_belt_2: number) => twoSharedBelts(3, each_lane_of_belt_2, 30, { belt_6: BeltType.TRANSPORT_BELT, speed: 2 });
        const [first, second] = await cutsAt(54);
        expect(first).toMatchObject({ kind: "not_cut", reason: "infeasible", detail: expect.stringContaining("Inserters 16 and 25 can put at most 82.5 a second") });
        expect(second.kind).toBe("cut");
        expect((await cutsAt(52)).map(cut => cut.kind)).toEqual(["cut", "cut"]);
    });
});

// A shared belt that also carries what the groups do not make alone: only the export that the groups alone fill, equally, is
// shared out. The processing unit 80 build's anchor is machine:1 (iron plates); inserters 16 and 17, one of each group, drop
// electronic circuits onto lane 1 of belt 2.
describe("the cut of a group whose shared belt is also filled from outside the groups", () => {
    let build: Config;
    beforeAll(async () => {
        build = await loadConfigFromFile(config_paths.PROCESSING_UNIT_80_CIRCUIT_EXPORT);
    });
    const lanesOf = (config: Config, belt: number) => config.belts.find(it => it.id === belt)!.lanes
        .map(it => [it.ingredient, "consumption_per_second" in it ? it.consumption_per_second : undefined]);
    /** The build with one more arm, a copy of inserter 16 with another id and source */
    const withArm = (config: Config, id: number, source: number): Config => ({ ...config,
        inserters: [...config.inserters, { ...config.inserters.find(it => it.id === 16)!, id, source: { type: "machine", id: source } }] });

    it("keeps whole an export of the anchor on the shared belt, and shares out the export the groups alone fill", () => {
        // lane 2 of belt 2 exports 5 iron plates a second, which the anchor drops (inserter 25)
        const mixed = withArm({ ...build, belts: build.belts.map(belt => belt.id !== 2 ? belt
            : { ...belt, lanes: [belt.lanes[0], { ...belt.lanes[1], ingredient: { name: "iron-plate", quality: "normal" }, consumption_per_second: 5 }] as typeof belt.lanes }) }, 25, 1);
        const orbit = firstOrbitOf(buildRegionsOf(mixed));
        expect(orbit?.anchor.slice(0, 2)).toEqual(["machine:1", "belt:2/lane:2"]);
        expect(orbit?.shared_lanes).toEqual(["belt:2/lane:1"]);
        const cut = cutRegionConfig(mixed, orbit!, 0);
        expect(cut.kind).toBe("cut");
        if (cut.kind !== "cut") return;
        expect(cut.kept_inserters).toContain("inserter:25");
        expect(lanesOf(cut.config, 2)).toEqual([[{ name: "electronic-circuit", quality: "normal" }, 20], [{ name: "iron-plate", quality: "normal" }, 5]]);
        expect(() => assertFeasible(cut.config)).not.toThrow();
    });

    it("is refused where an arm outside the groups also fills the export the groups fill", () => {
        // inserter 17 taken out of group 2 and given to the anchor: the circuits on belt 2 come from group 1 and from outside
        const orbit = firstOrbitOf(buildRegionsOf(build))!;
        const outside: RegionOrbit = { ...orbit, anchor: [...orbit.anchor, "inserter:17"],
            regions: orbit.regions.map((region, k) => k === 0 ? region : { ...region, arms: region.arms.filter(it => it !== "inserter:17") }) };
        expect(cutRegionConfig(build, outside, 0)).toMatchObject({ kind: "not_cut", reason: "shared_export", detail: "belt:2 electronic-circuit: inserter:17 outside the groups" });
    });

    it("is refused where the groups fill the export unequally", () => {
        // a second arm of group 1 (inserter 25, from machine:5) onto belt 2: group 1 drops two arms of circuits, group 2 one
        const unequal = withArm(build, 25, 5);
        const orbit = firstOrbitOf(buildRegionsOf(build))!;
        const more: RegionOrbit = { ...orbit, regions: orbit.regions.map((region, k) => k !== 0 ? region : { ...region, arms: [...region.arms, "inserter:25"] }) };
        expect(cutRegionConfig(unequal, more, 0)).toMatchObject({ kind: "not_cut", reason: "shared_export", detail: "belt:2 electronic-circuit: 2 and 1 arms of the groups" });
    });
});

describe("the lift of a group's clock onto every group", () => {
    let utility: Config;
    let grenade: Config;
    beforeAll(async () => {
        utility = await loadConfigFromFile(config_paths.UTILITY_SCIENCE_320_METERED_TAKERS);
        grenade = await loadConfigFromFile(config_paths.GRENADE_240_FILLS_BELT_EXACTLY);
    });
    const window = [{ start: 10, end: 20 }];

    it("gives each arm's windows to its partner in every group, with no shift", () => {
        const { windows, code } = regionLiftOf(utility, orbitOf(utility), 0).lift({ "inserter:1": window, "inserter:3": every(14, 41) });
        expect(code).toBe("lifted");
        expect(windows).toEqual({ "inserter:1": window, "inserter:11": window, "inserter:3": every(14, 41), "inserter:20": every(14, 41) });
    });

    it("gives an anchor arm's windows to the anchor arm of the other group, and keeps those of an anchor arm that touches no group", () => {
        const lift = regionLiftOf(utility, orbitOf(utility), 0);
        expect(lift.lift({ "inserter:8": window }).windows).toEqual({ "inserter:8": window, "inserter:15": window });
        expect(lift.lift({ "inserter:7": window }).windows).toEqual({ "inserter:7": window });
    });

    it("leaves an open arm open in every group", () => {
        const reason = { kind: "no-swing" } as const;
        const { windows, left_open } = regionLiftOf(utility, orbitOf(utility), 0).lift({}, new Map([["inserter:2", reason]]));
        expect(windows).toEqual({});
        expect(Object.fromEntries(left_open)).toEqual({ "inserter:2": reason, "inserter:12": reason });
    });

    it("gives no lift where a drill with windows has no partner", () => {
        const orbit = orbitOf(grenade);
        const unmapped: RegionOrbit = { ...orbit, maps: orbit.maps.map((map, k) => k === 0 ? map : Object.fromEntries(Object.entries(map).filter(([from]) => from !== "drill:1"))) };
        expect(regionLiftOf(grenade, unmapped, 0).lift({ "drill:1": window }).code).toBe("no_drill_map");
    });

    it.each([
        ["takes the negative half-cycle shift when all pairs agree", [56, 56, 56, 56, 56, 56], -56],
        ["takes the shift supported by five pairs over a closer shift supported by one", [50, 56, 56, 56, 56, 56], -56],
        ["takes the smaller shift when two rotations have equal support", [20, 20, 20, -30, -30, -30], 20],
        ["takes the negative shift when two rotations of equal size have equal support", [20, 20, 20, -20, -20, -20], -20],
    ] as const)("%s", (_description, shifts, expected) => {
        const lift = regionLiftOf(grenade, orbitOf(grenade), 0);
        const at = (start: number) => [{ start, end: start + 3 }];
        const mine = lift.takersIn(0), theirs = lift.takersIn(1);
        const windows: SerializableClockWindows = Object.fromEntries([
            ...mine.map((key, i) => [key, at(10 + 4 * i)]),
            ...theirs.map((key, i) => [key, at((10 + 4 * i + shifts[i] + 112) % 112)]),
        ]);
        expect(Object.fromEntries(offsetsOf(lift, windows, 112))).toEqual({ 1: expected });
    });

    it("keeps zero for a group with no windowed pairs, and null when no rotation matches any pair", () => {
        const lift = regionLiftOf(grenade, orbitOf(grenade), 0);
        expect(Object.fromEntries(offsetsOf(lift, {}, 112))).toEqual({ 1: 0 });
        const mine = lift.takersIn(0), theirs = lift.takersIn(1);
        const windows: SerializableClockWindows = Object.fromEntries([
            ...mine.map((key, i) => [key, [{ start: 10 + 4 * i, end: 13 + 4 * i }]]),
            ...theirs.map((key, i) => [key, [{ start: 66 + 4 * i, end: 70 + 4 * i }]]),
        ]);
        expect(Object.fromEntries(offsetsOf(lift, windows, 112))).toEqual({ 1: null });
    });

    it("reads the grenade offset when one of its six mapped pairs enables fewer ticks in the target group", () => {
        const lift = regionLiftOf(grenade, orbitOf(grenade), 0);
        const windows: SerializableClockWindows = {
            "inserter:1": [{ start: 0, end: 0 }],
            "inserter:7": [{ start: 56, end: 56 }],
            "inserter:2": [{ start: 1, end: 11 }],
            "inserter:8": [{ start: 56, end: 56 }],
            "drill:1": [{ start: 2, end: 3 }],
            "drill:3": [{ start: 58, end: 59 }],
            "drill:2": [{ start: 2, end: 3 }],
            "drill:4": [{ start: 58, end: 59 }],
            "inserter:3": [{ start: 2, end: 43 }],
            "inserter:5": [{ start: 58, end: 99 }],
            "inserter:4": [{ start: 2, end: 43 }],
            "inserter:6": [{ start: 58, end: 99 }],
        };
        expect(Object.fromEntries(offsetsOf(lift, windows, 112))).toEqual({ 1: -56 });
    });
});

describe("the stagger step inside a repeated group's generation", () => {
    let config: Config;
    let plan: UnclockedRun;
    beforeAll(async () => {
        config = await loadConfigFromFile(path.join(__dirname, "..", "fixtures", "utility-science-320-metered-takers.json"));
        plan = unclockedRun({ ...config, overrides: { terminal_swing_count: 6, lcm: 1, derive_clock_windows: false } as PlanningOverrides }, { logger: quiet });
    });
    const TURNS: Record<number, number> = { 5: 0, 6: 36, 9: 72, 14: 18, 16: 54, 17: 90 };
    const takers = new Set(ids(5, 6, 9, 14, 16, 17));
    const windowsOf = (): SerializableClockWindows => Object.fromEntries(Object.entries({
        ...Object.fromEntries(Object.entries(TURNS).map(([id, turn]) => [id, every(turn, turn + 1)])),
        2: every(14, 41), 3: every(14, 41), 10: every(14, 41), 12: [{ start: 0, end: PERIOD - 1 }], 20: [{ start: 0, end: PERIOD - 1 }], 21: [{ start: 0, end: PERIOD - 1 }],
        11: every(0, 24), 18: every(36, 60), 19: every(72, 96), 1: every(0, 10), 4: every(36, 46), 13: every(72, 82),
    }).map(([id, ranges]) => [`inserter:${id}`, ranges]));
    const outputs = (kinds: Record<number, OutputWindowDecision["kind"]>): Record<string, OutputWindowDecision> => Object.fromEntries(Object.entries(kinds)
        .map(([id, kind]) => [`inserter:${id}`, kind === "bounded" ? { kind, service_ticks: SERVICE, observed_ticks: 5184, items_taken: 768 } : { kind }] as [string, OutputWindowDecision]));
    // the staggered machines' own outputs left already bounded, and no other target machine's output left so
    const own_bounded = outputs({ 1: "already_bounded", 4: "already_bounded", 13: "already_bounded", 11: "bounded", 18: "bounded", 19: "bounded" });

    it("relates an own output with no sibling to its own machine's metered taker", () => {
        const inserter = (id: number) => plan.run.entity_registry.getAll().filter(Entity.isInserter).find(it => it.entity_id.id === `inserter:${id}`)!;
        const arm = inserter(1), taker = inserter(5);
        const run = ownOutputRelation(arm, taker, plan, SERVICE)!;
        const hands = Math.ceil(plan.run.swing_counts.get(arm.entity_id)!.total_transfer_count.toDecimal() * SERVICE / PERIOD);
        expect(run.length).toBe(hands * arm.animation.total.ticks + 1);
        // the run ends in the tick the taker's hand lands: the circuit latency, then its pickup, swing and drop
        expect((run.start + run.length - 1) % SERVICE).toBe(2 + taker.animation.pickup_to_drop.ticks - 1);
    });

    it("staggers an own output left already bounded only inside a group's generation", () => {
        const whole = staggeredInputWindows(plan, windowsOf(), takers, own_bounded)!;
        for (const id of ids(1, 4, 13)) expect(whole.decisions[id]).toEqual({ kind: "retained", reason: "output_not_bounded" });
        const region = staggeredInputWindows(plan, windowsOf(), takers, own_bounded, { clusters: {} })!;
        const first = region.groups[0].proposals[0];
        expect(first.staggered["inserter:1"]).toMatchObject({ kind: "staggered", role: "output", relation_from: ["own:machine:1"] });
        expect(Object.keys(first.changes).sort()).toEqual(ids(1, 10, 13, 2, 3, 4).sort());
    });

    it("proposes each reference's own observed cluster, moved to each arm's turn, only inside a group's generation", () => {
        const outputs_bounded = outputs({ 1: "bounded", 4: "bounded", 13: "bounded", 11: "already_bounded", 18: "already_bounded", 19: "already_bounded" });
        const whole = staggeredInputWindows(plan, windowsOf(), takers, outputs_bounded)!;
        expect(whole.groups[0].proposals.map(it => it.reference)).toEqual(ids(2, 10, 3));
        const region = staggeredInputWindows(plan, windowsOf(), takers, outputs_bounded, { clusters: { "inserter:2": every(20, 30) } })!;
        expect(region.groups[0].proposals.map(it => it.reference)).toEqual([...ids(2, 10, 3), "cluster:inserter:2"]);
        const cluster = region.groups[0].proposals[3];
        expect([cluster.changes["inserter:2"], cluster.changes["inserter:3"], cluster.changes["inserter:10"]]).toEqual([every(20, 30), every(56, 66), every(92, 102)]);
    });
});

describe("the recovery gate of a repeated group's stagger step", () => {
    const proposal: StaggerProposal = { reference: "inserter:2", changes: { "inserter:2": every(14, 41) },
        staggered: { "inserter:2": { kind: "staggered", role: "input", reference: "inserter:2", shift_ticks: 0, service_ticks: SERVICE } } };
    const judge = (mine: [number, number], theirs: [number, number]): InputWindowJudge => ({
        longRun: changes => ({ holds: true, wake_ups: Object.keys(changes).length === 0 ? 632.07 : 498.71, stage: null }),
        wholeCheck: () => null,
        recovery: changes => {
            const [one_copy, copies] = Object.keys(changes).length === 0 ? theirs : mine;
            return { one_copy, copies };
        },
    });

    it("reads the worse of the two readings: 16/19 against 15/19 is taken, 16/20 against 19/19 refused", () => {
        expect(chooseStaggeredWindows([proposal], judge([16, 19], [15, 19]), "worse_of_two").taken).toBe(proposal);
        expect(chooseStaggeredWindows([proposal], judge([16, 20], [19, 19]), "worse_of_two").decisions["inserter:2"])
            .toEqual({ kind: "retained", reason: "recovery_worse" });
    });
});
