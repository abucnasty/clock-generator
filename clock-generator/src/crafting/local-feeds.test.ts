import { describe, expect, it } from "vitest";
import { config_paths } from "../config/config-paths";
import { loadConfigFromFile } from "../config/loader";
import type { Config } from "../config/schema";
import { checkedLanesOf } from "./shared-lanes/checked-lanes";
import { localFeedsOf } from "./shared-lanes/checked-lanes-types";

/** The config with each lane's `sharing` by "belt/lane" (undefined: the lane states none) */
function sharing(config: Config, by_lane: Record<string, "shared" | "per_copy" | undefined>): Config {
    return { ...config, belts: config.belts.map(belt => ({ ...belt, lanes: belt.lanes.map((lane, index) => {
        const key = `${belt.id}/${index + 1}`;
        if (!(key in by_lane)) return lane;
        const { sharing: _sharing, ...rest } = lane;
        return by_lane[key] === undefined ? rest : { ...rest, sharing: by_lane[key] };
    }) as typeof belt.lanes })) };
}

const NOT_MODELLED = { evidence_status: "unknown", reason: "local_delivery_not_modelled", label: "Not modelled" };

// automation science 120 with foundries: 9 copies, each with its own stretch of belt 1, which its foundries fill with copper plate (inserter
// 2) and gears (inserter 1), and which its assembler's inserter 3 takes both from
describe("the feeds of each copy", () => {
    it("are the two lanes of the feed belt of automation science 120, with the items, the inserters and the sentence", async () => {
        const config = await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_120_FOUNDRIES_FEED_BELT_TO_ASSEMBLER);
        const taker = "the inserter that takes copper plate and iron gear wheel";
        expect(localFeedsOf(config)).toEqual([
            { belt_id: 1, lane: 1, item: { name: "copper-plate", quality: "normal" }, copies: 9, taker_ids: [3], possible_dropper_ids: [2], ...NOT_MODELLED,
                sentence: `Each copy has its own feed of copper plate to ${taker}; the check does not test whether it arrives in time.` },
            { belt_id: 1, lane: 2, item: { name: "iron-gear-wheel", quality: "normal" }, copies: 9, taker_ids: [3], possible_dropper_ids: [1], ...NOT_MODELLED,
                sentence: `Each copy has its own feed of iron gear wheel to ${taker}; the check does not test whether it arrives in time.` },
        ]);
        // the config is read, never changed
        expect(config).toEqual(await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_120_FOUNDRIES_FEED_BELT_TO_ASSEMBLER));
    });

    it("are none on that build with its feed belt shared by the copies, or stating no sharing", async () => {
        const config = await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_120_FOUNDRIES_FEED_BELT_TO_ASSEMBLER);
        expect(localFeedsOf(sharing(config, { "1/1": "shared", "1/2": "shared" }))).toEqual([]);
        expect(localFeedsOf(sharing(config, { "1/1": undefined, "1/2": undefined }))).toEqual([]);
    });

    it("are the copper lane only where no inserter drops gears onto the belt", async () => {
        const config = await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_120_FOUNDRIES_FEED_BELT_TO_ASSEMBLER);
        const without_gears = { ...config, inserters: config.inserters.filter(inserter => inserter.id !== 1) };
        expect(localFeedsOf(without_gears).map(feed => [feed.belt_id, feed.lane, feed.item.name, feed.possible_dropper_ids])).toEqual([[1, 1, "copper-plate", [2]]]);
    });

    it("are none on lanes of each copy that a supply from outside the build fills (automation science 240)", async () => {
        const config = await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_240);
        const all = Object.fromEntries(config.belts.flatMap(belt => belt.lanes.map((_, index) => [`${belt.id}/${index + 1}`, "per_copy" as const])));
        expect(localFeedsOf(sharing(config, all))).toEqual([]);
    });

    it("name the drills of a lane a drill fills, with the sentence that does not name a delivery", async () => {
        const sample = await loadConfigFromFile(config_paths.STONE_BRICK_HALF_DRILL_BELT);
        const copies = { ...sample, setpoint: { ...sample.setpoint, copies: 3, items_per_second: 1.5 },
            inserters: [...sample.inserters, { ...sample.inserters[0], id: 3, source: { ...sample.inserters[0].source }, sink: { type: "machine" as const, id: 1 } }] };
        const feeds = localFeedsOf(sharing(copies as Config, { "1/2": "per_copy" }));
        expect(feeds.map(feed => [feed.belt_id, feed.lane, feed.item.name, feed.possible_drill_ids, feed.label, feed.sentence])).toEqual([
            [1, 2, "stone", [1], "Not modelled", "Each copy has its own feed belt. Local delivery onto this lane is not modelled."]]);
    });

    it("change neither the rows of the checked lanes nor their sentences", async () => {
        const config = await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_120_FOUNDRIES_FEED_BELT_TO_ASSEMBLER);
        const lanes = () => checkedLanesOf({ config, holds: true, judged_config: { judged_config_sha256: "0".repeat(64) },
            judged: { losses: [], loss_facts: [], fast_check_passes: true, simulated: false, longer_run: false, lanes: [] }, window_cycle_ticks: 60, copies_trial: null });
        const before = lanes();
        expect(localFeedsOf(config)).toHaveLength(2);
        expect(lanes()).toEqual(before);
        // the feed lanes are each copy's own: no row of the checked lanes names them
        expect(before!.rows.map(row => `${row.belt_id}/${row.lane}`)).toEqual(["2/1", "2/2"]);
    });
});
