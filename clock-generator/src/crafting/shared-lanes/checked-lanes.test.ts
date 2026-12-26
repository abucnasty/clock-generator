import { itemRef as fixtureItem } from '../../data/item-ref';
import { describe, expect, it } from "vitest";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { Config, ConfigSchema } from "../../config/schema";
import { laneCapacityIssues, laneLoadsWithSides, lanesSharedByCopies, sidesOverfilledByOneCopy } from "../../config/lane-capacity-validator";
import { checkedLanesOf } from "./checked-lanes";
import { buildLanesOf, CheckedLanes, CheckedLanesInput } from "./checked-lanes-types";
import { withOtherClocks } from "./other-clocks";
import type { CopiesTrialVerdict } from "./shared-lane-trial";
import type { SharedLaneJudgement, SharedLaneLoss, SharedLaneLossFacts } from "./shared-lane-verdict-types";
import { sharedLanesNotChecked } from "../assessment";

type Parts = Partial<Pick<Config, "machines" | "inserters" | "belts" | "overrides">> & { copies?: number };

function configOf(parts: Parts): Config {
    const { copies = 3, ...rest } = parts;
    return ConfigSchema.parse({
        setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: copies, copies, copy_offset: { x: 4, y: 0 } },
        machines: [{ id: 1, recipe: { name: "iron-gear-wheel", quality: 'normal' as const }, crafting_speed: 1, productivity: 0 }], belts: [], inserters: [], ...rest,
    }) as Config;
}

const lane = (name: string, more: object = {}) => ({ ingredient: name ? fixtureItem(name) : null, stack_size: 4, ...more });
const take = (id: number, belt_id: number) => ({ id, source: { type: "belt" as const, id: belt_id }, sink: { type: "machine" as const, id: 1 } });
const put = (id: number, belt_id: number) => ({ id, source: { type: "machine" as const, id: 1 }, sink: { type: "belt" as const, id: belt_id } });

// three copies take iron plate off a shared lane and drop gears onto a plain belt
const gears = (more: Parts = {}) => configOf({
    belts: [{ id: 1, type: "turbo-transport-belt", lanes: [lane("iron-plate", { lane_end: { kind: "dead_end" } }), lane("")] },
        { id: 2, type: "turbo-transport-belt", lanes: [lane("iron-gear-wheel"), lane("iron-gear-wheel")] }] as Config["belts"],
    inserters: [take(1, 1), put(2, 2)], ...more,
});

/** A loss of copy `copy`'s inserter `inserter_id` on lane 1 of belt 1 */
function lossOf(copy: number, missed: number, swings: number, more: Partial<SharedLaneLoss> = {}): SharedLaneLoss {
    return { belt_id: 1, lane: 1, lane_end: "dead_end", run_as: "dead_end", item: { name: "iron-plate", quality: "normal" }, copies: 3, copy, inserter_id: 1, items: (swings - missed) * 4,
        alone_items: swings * 4, swings: swings - missed, alone_swings: swings, short_swings: 0, window_cycles: swings, flow: { x: 1, y: 0 }, text: "", ...more };
}

const facts: SharedLaneLossFacts = { hand: 4, step_tiles: 4, travel_ticks: 32 };

function judged(losses: SharedLaneLoss[], more: Partial<SharedLaneJudgement> = {}): SharedLaneJudgement {
    return { losses, loss_facts: losses.map(() => facts), fast_check_passes: true, simulated: true, longer_run: false, lanes: ["1/1"], ...more };
}

const checked = (input: Partial<CheckedLanesInput> & { config: Config }): CheckedLanes =>
    checkedLanesOf({ holds: true, judged_config: { judged_config_sha256: "0".repeat(64) }, judged: judged([]), window_cycle_ticks: 60, copies_trial: null, ...input })!;

const rows = (lanes: CheckedLanes) => lanes.rows.map(row => [`${row.belt_id}/${row.lane}`, row.state.kind, row.label, row.sentence]);

describe("the lanes of the build", () => {
    it("are listed for a build of one copy too, with an end the lane states and one its role gives", () => {
        const one = gears({ copies: 1 });
        expect(buildLanesOf(one)).toEqual([
            { belt_id: 1, lane: 1, item: { name: "iron-plate", quality: "normal" }, role: "input", end: "dead_end", end_given_by: "lane", sharing: "shared", supply_rate: 120, supply_rate_by_default: true, capacity: 120 },
            { belt_id: 1, lane: 2, item: null, role: "input", end: "dead_end", end_given_by: "lane", sharing: "shared", supply_rate: 120, supply_rate_by_default: true, capacity: 120 },
            { belt_id: 2, lane: 1, item: { name: "iron-gear-wheel", quality: "normal" }, role: "output", end: "infinite", end_given_by: "role", sharing: "shared", supply_rate: 120, supply_rate_by_default: true, capacity: 120 },
            { belt_id: 2, lane: 2, item: { name: "iron-gear-wheel", quality: "normal" }, role: "output", end: "infinite", end_given_by: "role", sharing: "shared", supply_rate: 120, supply_rate_by_default: true, capacity: 120 },
        ]);
        // a build of one copy has no row
        expect(checkedLanesOf({ config: one, holds: true, judged_config: { judged_config_sha256: "0".repeat(64) }, judged: judged([]), window_cycle_ticks: 60, copies_trial: null })).toBeNull();
    });
});

describe("the rate all the copies made in their run together", () => {
    it("is the judgement's, as a rate to the ninth decimal, with its span", () => {
        const lanes = checked({ config: gears(), judged: judged([lossOf(2, 6, 130)], { copies_made: { items_per_second: 2.1 + 0.6 + 0.0000000001, window_cycles: 65 } }) });
        expect(lanes.copies_made).toEqual({ items_per_second: 2.7, window_cycles: 65 });
    });

    it("is absent where the judgement has none (an older engine) and where the copies were not run", () => {
        expect(checked({ config: gears() }).copies_made).toBeUndefined();
        const made = { copies_made: { items_per_second: 6, window_cycles: 10 } };
        expect(checked({ config: gears(), holds: false, judged: judged([], made) }).copies_made).toBeUndefined();
        expect(checked({ config: gears(), judged: judged([], { ...made, simulated: false }) }).copies_made).toBeUndefined();
        expect(checked({ config: gears(), judged: judged([], made) }).copies_made).toEqual({ items_per_second: 6, window_cycles: 10 });
    });
});

describe("the rows of a clock", () => {
    it("hold where no copy loses swings, and a plain output belt is checked by rate", () => {
        const lanes = checked({ config: gears() });
        expect(rows(lanes)).toEqual([
            ["1/1", "holds", "Holds", "Every copy gets its items."],
            ["2/1", "rate_fits", "Rate fits", "The 3 copies together drop no more than this lane carries. Not simulated: a copy that drops onto a belt that already carries the other copies' items."],
            ["2/2", "rate_fits", "Rate fits", "The 3 copies together drop no more than this lane carries. Not simulated: a copy that drops onto a belt that already carries the other copies' items."],
        ]);
        expect(lanes.rows[0].together).toEqual({ kind: "take", items_per_second: 6, lanes: [1] });
        expect(lanes.line.sentence).toBe("Checked with all 3 copies on the lanes they share. Every copy gets its items. On the output belt, only the sum of the drops is checked.");
        expect(lanes.line).not.toHaveProperty("output_chests_text");
        expect(lanes.line).not.toHaveProperty("copies_trial_text");
        expect(lanes.cause).toBeNull();
    });

    it("are short on a lane a copy loses swings on, first, and the others not the cause", () => {
        const lanes = checked({ config: gears(), judged: judged([lossOf(2, 3, 65)]) });
        expect(rows(lanes)[0]).toEqual(["1/1", "short", "Swings missed on copy 2", "Copy 2 misses 3 of 65 swings."]);
        expect(lanes.rows[0].state).toEqual({ kind: "short", copies: [{ copy: 2, missed: 3, swings: 65 }] });
        expect(lanes.line.sentence).toBe("Checked with all 3 copies on the lanes they share. Copy 2 does not get all its items. On the output belt, only the sum of the drops is checked.");
        expect(lanes.cause!.headline.text).toBe("Copy 2 misses 3 of 65 swings");
    });

    it("sum the swings of two takers of one copy on one lane, and name each taker in where and how much", () => {
        const two = gears({ inserters: [take(1, 1), take(3, 1), put(2, 2)] });
        const lanes = checked({ config: two, judged: judged([lossOf(2, 3, 65), lossOf(2, 2, 60, { inserter_id: 3 })]) });
        expect(lanes.rows[0].state).toEqual({ kind: "short", copies: [{ copy: 2, missed: 5, swings: 125 }] });
        expect(lanes.cause!.where.text).toBe("The inserter (inserter 1) of copy 2 that takes iron plate misses 3 of its 65 swings in 65 window cycles. Each swing is a hand of 4. "
            + "The inserter (inserter 3) of copy 2 that takes iron plate misses 2 of its 60 swings in 60 window cycles. Each swing is a hand of 4.");
    });

    it("hold in the steady run where the copies do not get back after a trial and lose no swings", () => {
        const trial = { survives: false, lanes: ["1/1"], expected_output_items: 4, recovered_after_window_cycles: null, text: "Iron plate stops arriving." } as CopiesTrialVerdict;
        const lanes = checked({ config: gears(), copies_trial: trial });
        expect(rows(lanes)[0]).toEqual(["1/1", "holds", "Holds", "Every copy gets its items in the steady run."]);
        expect(lanes.line.sentence).toBe("Checked with all 3 copies on the lanes they share. Every copy gets its items in the steady run. "
            + "On the output belt, only the sum of the drops is checked. Iron plate stops arriving.");
        // the trial's part of the sentence, on its own
        expect(lanes.line.copies_trial_text).toBe("Iron plate stops arriving.");
        expect(lanes.line.output_chests_text).toBeUndefined();
    });

    it("are not run with the copies where the clock does not hold on one copy, output rows included", () => {
        const lanes = checked({ config: gears(), holds: false, judged: null });
        expect(lanes.rows.map(row => row.state.kind)).toEqual(["not_run", "not_run", "not_run"]);
        expect(lanes.rows[0].sentence).toBe("The clock does not hold its output on one copy, so the copies are not run.");
        expect(lanes.line).toMatchObject({ run_with_copies: false, sentence: "Not run with the copies: the clock does not hold its output on one copy." });
        expect(lanes.rows.some(row => row.state.kind === "holds")).toBe(false);
    });

    it("are not checked on a lane taken from a belt the build drops onto, with a line of one copy", () => {
        const buffer = configOf({
            belts: [{ id: 1, type: "turbo-transport-belt", lanes: [lane("iron-plate"), lane("iron-gear-wheel")] }] as Config["belts"],
            machines: [{ id: 1, recipe: { name: "iron-gear-wheel", quality: 'normal' as const }, crafting_speed: 1, productivity: 0 }],
            inserters: [take(1, 1), put(2, 1)],
        });
        const lanes = checked({ config: buffer, judged: judged([], { simulated: false, lanes: [], loss_facts: [] }) });
        expect(rows(lanes)[0]).toEqual(["1/1", "not_checked", "Not checked", "The build drops items onto this belt, and the check of a shared lane does not run those drops yet."]);
        // the reason is a code; the sentence is the same words as before
        expect(lanes.rows[0].state).toEqual({ kind: "not_checked", reason: { code: "build_drops_onto_belt" } });
        expect(lanes.line.sentence).toContain("Checked on one copy. No lane the copies take from is run with every copy on it.");
    });

    it("are not checked where the check stopped: the error's message as data, the sentence as before", () => {
        const stopped = sharedLanesNotChecked("Lane 1 of belt 9 is not in the config");
        const lanes = checked({ config: gears(), judged: { stopped } });
        const row = lanes.rows.find(it => it.state.kind === "not_checked")!;
        expect(row.state).toEqual({ kind: "not_checked", reason: { code: "check_stopped", data: { message: "Lane 1 of belt 9 is not in the config" } } });
        expect(row.sentence).toBe(stopped.text);
    });

    it("are not checked where the simulator does not run the check yet: the code of a missing feature, the refusal as data", () => {
        const stopped = sharedLanesNotChecked("a run of the copies with a made-up entity (not ported)", "missing_feature");
        const lanes = checked({ config: gears(), judged: { stopped } });
        const row = lanes.rows.find(it => it.state.kind === "not_checked")!;
        expect(row.state).toEqual({ kind: "not_checked", reason: { code: "missing_feature", data: { message: "a run of the copies with a made-up entity (not ported)" } } });
        expect(row.sentence).toBe(stopped.text);
        expect(row.sentence).toMatch(/^The generator cannot do a check of the lanes its copies share at this time: /);
    });

    it("say of the output lanes what the input lanes say where the check stopped, and that the rate fits where it ran", () => {
        const stopped = sharedLanesNotChecked("Lane 1 of belt 9 is not in the config");
        expect(rows(checked({ config: gears(), judged: { stopped } })).map(row => row.slice(1))).toEqual(Array(3).fill(["not_checked", "Not checked", stopped.text]));
        expect(rows(checked({ config: gears() })).slice(1).map(row => row[2])).toEqual(["Rate fits", "Rate fits"]);
    });

    it("have no row for a lane that is one per copy", () => {
        const per_copy = gears({ belts: [{ id: 1, type: "turbo-transport-belt", lanes: [lane("iron-plate", { sharing: "per_copy" }), lane("")] },
            { id: 2, type: "turbo-transport-belt", lanes: [lane("iron-gear-wheel"), lane("iron-gear-wheel")] }] as Config["belts"] });
        expect(checked({ config: per_copy, judged: judged([], { lanes: [] }) }).rows.map(row => `${row.belt_id}/${row.lane}`)).toEqual(["2/1", "2/2"]);
    });
});

describe("the rows of a build that states its output belt", () => {
    const join = (copy: number) => lossOf(copy, 21, 189, { item: { name: "iron-gear-wheel", quality: "normal" }, join_full: { held_hands: 84, hands: 336, target_swings: 378 } });

    it("are a full join on the output belt and take less on the input lane, with the copy also short there without the output belt", async () => {
        const config = await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_240) as Config;
        const losses = [join(4), join(8)];
        const judgement = judged(losses, { lanes: ["1/1", "1/2"], loss_facts: [{ ...facts, without_output_belt: { swings: 178, alone_swings: 189 } }, facts] });
        const lanes = checked({ config, judged: judgement });
        expect(rows(lanes)).toEqual([
            ["2/1", "join_full", "Join full on copies 4 and 8", "42 of 378 swings missed, on each."],
            ["2/2", "join_full", "Join full on copies 4 and 8", "42 of 378 swings missed, on each."],
            ["1/1", "takes_less", "Copies 4 and 8 take less", "They wait for the output belt. Without the output belt, copy 4 still misses 11 of 189 swings here."],
            ["1/2", "holds", "Not the cause", "Every copy gets its items."],
        ]);
        expect(lanes.line.output_belt).toBe("misses");
        expect(lanes.cause!.cause!.text).toBe("The side belts of copies 4 and 8 are full where they join the automation science pack output belt.");
        // a full join: its code, with the missed output swings and the output swings over the copies
        expect(lanes.cause!.reason).toEqual({ code: "target_full", data: { missed: 84, swings: 756 } });
    });

    it("name an output inserter of each copy in the cause, where one copy's loss is a taker's and another's is on the output belt itself", async () => {
        const config = await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_240) as Config;
        const output = config.inserters.findIndex(it => it.source.type === "machine" && it.sink.type === "belt") + 1;
        const losses = [join(4), { ...join(8), belt_id: 2, inserter_id: output, on_output_belt: true as const }];
        const { cause } = checked({ config, judged: judged(losses, { lanes: ["1/1", "1/2"] }) });
        expect(cause!.where.data.takers.map(it => [it.copy, it.inserter_id])).toEqual([[4, output], [8, output]]);
    });

    it("hold at the output belt and count the waits at a join that misses no swing", async () => {
        const config = await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_240) as Config;
        const waits = [{ copy: 1, held_hands: 0, hands: 390 }, { copy: 4, held_hands: 130, hands: 390 }, { copy: 8, held_hands: 130, hands: 390 }];
        const lanes = checked({ config, judged: judged([], { lanes: ["1/1", "1/2"], join_waits: waits }) });
        expect(rows(lanes)[2]).toEqual(["2/1", "holds", "Holds", "Copies 4 and 8 wait for room at their join in 130 of their 390 swings. No swing is missed."]);
        expect(lanes.line.sentence).toBe("Checked with all 9 copies on the lanes they share. Every copy gets its items, and no copy misses a swing at the output belt.");
        const none = checked({ config, judged: judged([], { lanes: ["1/1", "1/2"], join_waits: [{ copy: 1, held_hands: 0, hands: 390 }] }) });
        expect(rows(none)[2][3]).toBe("No copy waits at its join.");
        expect(none.line.sentence).toBe("Checked with all 9 copies on the lanes they share. Every copy gets its items, and no copy is held back at the output belt.");
    });
});

describe("the rows of a build whose copies drop onto one side of a belt", () => {
    const more = "The 3 copies together drop more than this lane carries.";
    const full = { kind: "not_checked", reason: { code: "drops_more_than_lane_carries", data: { copies: 3 } } };

    it("say the copies drop more than the lane carries on the side their drops land on, as the warning does, with the item on both lanes too", async () => {
        // utility science 320: each copy drops 53.33 a second onto lane 2 of belt 3, which carries the packs on both lanes, and onto lane 1 of belt 4
        const config = await loadConfigFromFile(config_paths.UTILITY_SCIENCE_320_METERED_TAKERS) as Config;
        const lanes = checked({ config });
        const output = lanes.rows.filter(row => row.belt_id === 3 || row.belt_id === 4);
        const fits = "The 3 copies together drop no more than this lane carries. Not simulated: a copy that drops onto a belt that already carries the other copies' items.";
        expect(output.map(row => [`${row.belt_id}/${row.lane}`, row.state, row.label, row.sentence, row.together])).toEqual([
            ["3/1", { kind: "rate_fits", drop_per_second: 0, carries_per_second: 120 }, "Rate fits", fits,
                { kind: "drop", items_per_second: 0, lanes: [1], carries_per_second: 120 }],
            ["3/2", full, "Not checked", more, { kind: "drop", items_per_second: 160, lanes: [2], carries_per_second: 120 }],
            ["4/1", full, "Not checked", more, { kind: "drop", items_per_second: 160, lanes: [1], carries_per_second: 120 }],
        ]);
        expect(overfilledRows(config)).toEqual(["3/2", "4/1"]);
        expect(warnedLanes(config)).toEqual(["3/2", "4/1"]);
        // lane 1 of belt 3 is checked by the sum of its drops alone
        expect(lanes.line.plain_output_belts).toBe(1);
        expect(lanes.line.sentence).toBe("Checked with all 3 copies on the lanes they share. Every copy gets its items. On the output belt, only the sum of the drops is checked.");
    });
});

/** The lanes whose row says the drops are more than the lane carries, and those the warnings name */
const overfilledRows = (config: Config) => checked({ config }).rows
    .filter(row => row.state.kind === "not_checked" && row.state.reason.code === "drops_more_than_lane_carries").map(row => `${row.belt_id}/${row.lane}`).sort();
const warnedLanes = (config: Config) => [...lanesSharedByCopies(config), ...sidesOverfilledByOneCopy(config)]
    .flatMap(issue => issue.lanes.map(lane => `${issue.belt_id}/${lane}`)).sort();

describe("the rows and the warnings of a belt with its item on both lanes, by the sides the drops land on", () => {
    // beside belt 2, which runs north: an inserter that faces east drops on lane 1, one that faces west on lane 2, one with no direction on a side not known
    const facing = { 1: 4, 2: 12 };
    const sided = (sides: (1 | 2 | null)[], items_per_second: number, copies = 3) => {
        const { setpoint, ...build } = gears({ copies, inserters: [take(1, 1), ...sides.map((side, index) => ({ ...put(index + 2, 2),
            ...(side !== null && { direction: facing[side], sink: { type: "belt" as const, id: 2, belt_direction: 0 } }) }))] as Config["inserters"] });
        return { ...build, setpoint: { ...setpoint, items_per_second }, machines: build.machines.map(machine => ({ ...machine, crafting_speed: 1000 })) } as Config;
    };
    const figures = (config: Config) => checked({ config }).rows.filter(row => row.belt_id === 2)
        .map(row => [row.lane, row.state.kind, row.together!.items_per_second, row.together!.lanes, row.together!.carries_per_second]);

    it("agree where each side fits, where one is over, and where a drop of unknown side leaves both lanes over", () => {
        const fits = sided([1, 2], 200);
        expect(figures(fits)).toEqual([[1, "rate_fits", 100, [1], 120], [2, "rate_fits", 100, [2], 120]]);
        expect(warnedLanes(fits)).toEqual([]);
        for (const side of [1, 2] as const) {
            const over = sided([side], 150);
            expect(figures(over)).toEqual([1, 2].map(lane => lane === side ? [lane, "not_checked", 150, [lane], 120] : [lane, "rate_fits", 0, [lane], 120])
                .sort((a, b) => Number(a[0]) - Number(b[0])));
            expect(overfilledRows(over)).toEqual([`2/${side}`]);
            expect(warnedLanes(over)).toEqual([`2/${side}`]);
        }
        // no side known: both lanes together, as before
        const unknown = sided([null], 200);
        expect(figures(unknown)).toEqual([[1, "rate_fits", 200, [1, 2], 240], [2, "rate_fits", 200, [1, 2], 240]]);
        expect(warnedLanes(unknown)).toEqual([]);
        // 125 on each side: both lanes over, each by itself
        expect(overfilledRows(sided([1, 2], 250))).toEqual(["2/1", "2/2"]);
        expect(warnedLanes(sided([1, 2], 250))).toEqual(["2/1", "2/2"]);
    });

    it("agree for a build of one copy whose inserters drop on one side", () => {
        const one = sided([1, 1], 130, 1);
        expect(overfilledRows(one)).toEqual(["2/1"]);
        expect(warnedLanes(one)).toEqual(["2/1"]);
        const [over, fits] = checked({ config: one }).rows.filter(row => row.belt_id === 2);
        expect(fits.state).toEqual({ kind: "rate_fits", drop_per_second: 0, carries_per_second: 120 });
        expect(fits.sentence).toBe("This build drops no more than this lane carries. Not simulated: items that already lie on the belt where it drops.");
        expect(over.sentence).toBe("This build drops more than this lane carries.");
    });

    it("put a drop of unknown side on the lane with room where the other is over by itself", () => {
        // 130 on lane 1, 65 of unknown side: they fit on lane 2
        const fits = sided([1, 1, null], 195);
        expect(figures(fits)).toEqual([[1, "not_checked", 130, [1], 120], [2, "rate_fits", 65, [2], 120]]);
        expect(warnedLanes(fits)).toEqual(["2/1"]);
        // 80 on lane 1, 240 of unknown side: only both lanes together are over
        const both = sided([1, null, null, null], 320);
        expect(figures(both)).toEqual([[1, "not_checked", 320, [1, 2], 240], [2, "not_checked", 320, [1, 2], 240]]);
    });

    it("name the same belts over, and every lane the warnings name, for each mix of sides, rates and copies", () => {
        const sides = [1, 2, null] as const;
        const mixes = sides.flatMap(a => [[a], ...sides.flatMap(b => [[a, b], ...sides.map(c => [a, b, c])])]);
        let over = 0;
        for (const mix of mixes) for (const copies of [1, 3]) for (const rate of [100, 130, 170, 235, 250, 330]) {
            // what one copy cannot drop on the two lanes together is refused before there is a table; what it takes does not matter here
            const config = sided(mix, rate, copies);
            if (laneCapacityIssues(config).some(issue => issue.kind === "drop")) continue;
            // a table of one copy lists the lanes that two or more of its inserters drop on
            if (copies * mix.length < 2) continue;
            const warned = warnedLanes(config), rows = overfilledRows(config);
            expect(rows.length > 0, JSON.stringify({ mix, copies, rate, warned, rows })).toBe(warned.length > 0);
            expect(rows).toEqual(expect.arrayContaining(warned));
            // a lane more only where a drop of unknown side has to use it, as the other one is over by itself
            if (!mix.includes(null)) expect(rows).toEqual(warned);
            if (warned.length > 0) over++;
        }
        expect(over).toBeGreaterThan(20);
    });

    it("weigh a lane that nothing lands on by its own stack size", () => {
        const config = sided([1], 100);
        const small = { ...config, belts: config.belts.map(belt => belt.id !== 2 ? belt : { ...belt, lanes: [belt.lanes[0], { ...belt.lanes[1], stack_size: 1 }] }) } as Config;
        expect(figures(small)).toEqual([[1, "rate_fits", 100, [1], 120], [2, "rate_fits", 0, [2], 30]]);
    });

    it("keep both lanes together on an output belt the config states", () => {
        const stated = { ...sided([1], 150), output_belt: {} } as unknown as Config;
        expect(laneLoadsWithSides(stated).side_loads.filter(load => load.kind === "drop").map(load => load.lanes)).toEqual([[1, 2]]);
    });
});

describe("the line of a build that drops into a chest of each copy", () => {
    it("names the chest by its kind and item", async () => {
        const config = await loadConfigFromFile(config_paths.ELECTROMAGNETIC_SCIENCE_330) as Config;
        const lanes = checked({ config, judged: judged([], { lanes: ["1/1", "1/2"] }) });
        expect(lanes.rows.map(row => `${row.belt_id}/${row.lane}`)).toEqual(["1/1", "1/2"]);
        expect(lanes.line.sentence).toBe("Checked with all 11 copies on the lanes they share. Every copy gets its items. "
            + "The output goes into a chest of each copy: the infinity chest that holds electromagnetic science pack.");
        // the chests' part of the sentence, on its own
        expect(lanes.line.output_chests_text).toBe("The output goes into a chest of each copy: the infinity chest that holds electromagnetic science pack.");
        expect(lanes.line).not.toHaveProperty("copies_trial_text");
    });
});

describe("where the product goes", () => {
    it("is where the inserters that carry it put it: a by-product in a chest is not the output", () => {
        const lineFor = (item: string) => {
            const config = configOf({ machines: [{ id: 1, recipe: fixtureItem("uranium-processing"), crafting_speed: 1, productivity: 0 }] as Config["machines"],
                belts: [{ id: 1, type: "turbo-transport-belt", lanes: [lane("uranium-ore"), lane("")] }, { id: 2, type: "turbo-transport-belt", lanes: [lane("uranium-238"), lane("")] }] as Config["belts"],
                inserters: [take(1, 1), { ...put(2, 2), filters: [fixtureItem("uranium-238")] }, { ...put(3, 1), sink: { type: "chest", id: 1 }, filters: [fixtureItem("uranium-235")] }] as Config["inserters"] });
            return checked({ config: { ...config, setpoint: { ...config.setpoint, item: fixtureItem(item) }, chests: [{ id: 1, type: "infinity-chest", item_filter: [] }] } as unknown as Config }).line;
        };
        expect(lineFor("uranium-238")).not.toHaveProperty("output_chests_text");
        expect(lineFor("uranium-235").output_chests_text).toBe("The output goes into a chest of each copy: the infinity chest.");
    });

    it("is the belt behind a buffer chest too, which a stated output belt runs with the copies", async () => {
        const config = structuredClone(await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_240)) as Config;
        const buffered = { ...config, chests: [{ id: 9, type: "buffer-chest", storage_size: 48, item_filter: config.setpoint.item }], inserters: config.inserters.flatMap(inserter => inserter.sink.type !== "belt" ? [inserter]
            : [{ ...inserter, sink: { type: "chest", id: 9 } }, { ...inserter, id: 90, source: { type: "chest", id: 9 } }]) } as unknown as Config;
        const output = (of: Config) => rows(checked({ config: of, judged: judged([], { lanes: ["1/1", "1/2"], join_waits: [{ copy: 1, held_hands: 0, hands: 390 }] }) })).filter(row => row[0].startsWith("2/"));
        expect(output(buffered)[0]).toEqual(["2/1", "holds", "Holds", "No copy waits at its join."]);
        expect(output(buffered)).toEqual(output(config));
    });
});

describe("the parts of the cause", () => {
    it("say that the same inserter makes every swing for one copy, and say no change before the other clocks are known", () => {
        const short = checked({ config: gears(), judged: judged([lossOf(2, 3, 65)]) });
        expect(short.cause!.alone).toEqual({ text: "The same inserter makes all 65 swings. The clock is right for one copy.", data: { makes_all: true, missed: 0, swings: 65 } });
        expect(short.cause!.changes).toBeNull();
    });

    it("write the cause only where the run shows it: the copy before's gap, the full output, both, with their counts", () => {
        const stops = { missed: 6, lane_empty: 3, gap_from_copy_before: 3, machine_full: 5, both: 2, neither: 0, lane_items: [fixtureItem('iron-plate')], gap_items: [fixtureItem('iron-plate')] };
        const lanes = checked({ config: gears(), judged: judged([lossOf(2, 6, 130)], { loss_facts: [{ ...facts, stops }] }) });
        expect(lanes.cause!.cause!.text).toBe("In 3 of the 6 missed swings, the gap that copy 1 leaves on the iron plate lane reaches copy 2 when its inserter must pick up. "
            + "In 5 of the 6 missed swings, the machine of copy 2 that makes iron gear wheel has its output full and takes no more items. 2 of the 6 show both.");
        expect(lanes.cause!.spacing!.text).toMatch(/^The copies stand 4 tiles apart\. It takes 32 ticks for items to travel between copies, and the window cycle is 60 ticks\./);
        // no record of the stops, or a count that does not add up to the swings missed: no cause and no reason from the spacing
        const unknown = checked({ config: gears(), judged: judged([lossOf(2, 6, 130)]) });
        expect(unknown.cause!.cause).toBeNull();
        expect(unknown.cause!.spacing).toBeNull();
        const other = checked({ config: gears(), judged: judged([lossOf(2, 5, 130)], { loss_facts: [{ ...facts, stops }] }) });
        expect(other.cause!.cause).toBeNull();
    });

    it("give the reason code of belt gaps where a missed swing shows the copy before's gap, unknown where none shows the gap or a full output", () => {
        const stops = { missed: 6, lane_empty: 3, gap_from_copy_before: 3, machine_full: 5, both: 2, neither: 0, lane_items: [fixtureItem('iron-plate')], gap_items: [fixtureItem('iron-plate')] };
        const gaps = checked({ config: gears(), judged: judged([lossOf(2, 6, 130)], { loss_facts: [{ ...facts, stops }] }) });
        expect(gaps.cause!.reason).toEqual({ code: "belt_gaps", data: { missed: 6, with_gap: 3 } });
        // the run shows the missed swings, and none of them shows the gap: no reason
        const no_gap = { ...stops, lane_empty: 0, gap_from_copy_before: 0, machine_full: 6, both: 0, gap_items: [] };
        const full = checked({ config: gears(), judged: judged([lossOf(2, 6, 130)], { loss_facts: [{ ...facts, stops: no_gap }] }) });
        expect(full.cause!.cause).not.toBeNull();
        expect(full.cause).not.toHaveProperty("reason");
        // the run shows the missed swings, and none of them shows the gap or a full output: unknown
        const neither = { ...stops, lane_empty: 2, gap_from_copy_before: 0, machine_full: 0, both: 0, neither: 4, gap_items: [] };
        const unknown_cause = checked({ config: gears(), judged: judged([lossOf(2, 6, 130)], { loss_facts: [{ ...facts, stops: neither }] }) });
        expect(unknown_cause.cause!.reason).toEqual({ code: "unknown", data: { missed: 6 } });
        // no record of the stops: unknown
        const unknown = checked({ config: gears(), judged: judged([lossOf(2, 6, 130)]) });
        expect(unknown.cause!.reason).toEqual({ code: "unknown", data: { missed: 6 } });
    });

    it("name another clock of the result that holds with all the copies", () => {
        const short = checked({ config: gears(), judged: judged([lossOf(2, 3, 65)]) });
        const holding = checked({ config: gears() });
        const clocks = [
            { id: "a", label: "Euclidean Swings: 1 output swing each output cycle", verdict: "unstable", checked_lanes: short, result: { simulation_duration: { ticks: 72 } } },
            { id: "b", label: "Time-Study Windows: 3 output swings each output cycle", verdict: "stable", checked_lanes: holding, result: { simulation_duration: { ticks: 216 } } },
        ];
        // a clock rounded down runs the whole ticks its combinator counts
        const rounded = [clocks[0], { ...clocks[1], result: { simulation_duration: { ticks: 356.524 } }, rounded: { window_cycle_ticks: 356 } }];
        expect(withOtherClocks(rounded, 1, 3)[0].checked_lanes!.cause!.changes).toMatchObject({ text: "Another clock of this build holds with all 3: Time-Study Windows, window cycle 356 ticks.",
            data: { other_clock: { window_cycle_ticks: 356 } } });
        const [first] = withOtherClocks(clocks, 1, 3);
        expect(first.checked_lanes!.cause!.changes).toEqual({ text: "Another clock of this build holds with all 3: Time-Study Windows, window cycle 216 ticks.",
            data: { fewer_copies: null, other_clock: { id: "b", label: "Time-Study Windows: 3 output swings each output cycle", window_cycle_ticks: 216 } } });
    });
});
