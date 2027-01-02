import { describe, expect, it } from "vitest";
import { reversed, type Setpoint } from "../../../../tests/configs/gears-and-sticks";
import { arm, at, withSecondStickBelt } from "../../../../tests/configs/sticks-and-rails";
import { ConfigSchema, type Config } from "../../../config/schema";
import { targetRateMaxOf } from "../max-rate";
import { setpointLimitsOf } from "../../generate/setpoint-limits";
import { graphOf } from "./assert-feasible";
import { demandOf } from "./demand";

interface Lane { ingredient: object | null; stack_size: number; lane_end?: { kind: string }; supply_rate?: number }
interface SticksBuild { setpoints: Setpoint[]; belts: { id: number; lanes: Lane[] }[]; inserters: { id: number }[]; chests: object[] }

/** Sticks first. Inserter 2 drops sticks onto belt 1, which the rails take from, and inserter 6 onto belt 2. Sticks' lane of belt 1 has this end. */
function sticksOnTwoBelts(end: string | null): SticksBuild {
    const raw = reversed(withSecondStickBelt() as unknown as SticksBuild);
    return { ...raw, belts: raw.belts.map(belt => belt.id !== 1 ? belt : { ...belt, lanes: belt.lanes.map(({ lane_end: _end, ...lane }, index) =>
        ({ ...lane, ...(index === 0 && end !== null && { lane_end: { kind: end } }) })) }) };
}

const TAKES_ALL = { type: "infinity-chest", item_filter: [], remove_unfiltered_items: true };
/** Inserter 6 puts its sticks into chest 2 */
const withChest = (raw: SticksBuild, chest: object): SticksBuild => ({ ...raw, belts: raw.belts.slice(0, 1), chests: [...raw.chests, { id: 2, ...chest }],
    inserters: raw.inserters.map(it => it.id === 6 ? { ...it, sink: at("chest", 2) } : it) });
/** Without inserter 6 */
const onOneBelt = (raw: SticksBuild): SticksBuild => ({ ...raw, belts: raw.belts.slice(0, 1), inserters: raw.inserters.filter(it => it.id !== 6) });
/** Inserter 7 takes sticks off belt 2 too, into the machine of the rails */
const bothTakenFrom = (raw: SticksBuild): SticksBuild => ({ ...raw, inserters: [...raw.inserters, arm(7, at("belt", 2), at("machine", 2), "iron-stick")] });

describe("the inserters that take the setpoint out of the build, where the build takes some of it back", () => {
    it.each<[name: string, raw: SticksBuild, inserters: number[]]>([
        ["the only belt, with no end stated", onOneBelt(sticksOnTwoBelts(null)), [2]],
        ["a belt that nothing takes from, and one with an infinite end", sticksOnTwoBelts("infinite"), [2, 6]],
        ["a belt that nothing takes from, beside one with no end stated", sticksOnTwoBelts(null), [6]],
        ["a belt that nothing takes from, beside one whose end is not known", sticksOnTwoBelts("unknown"), [6]],
        ["two belts, both taken from", bothTakenFrom(sticksOnTwoBelts(null)), [2, 6]],
        ["two belts, both taken from, one with an infinite end", bothTakenFrom(sticksOnTwoBelts("infinite")), [2]],
        ["a chest that takes all, beside a belt with no end stated", withChest(sticksOnTwoBelts(null), TAKES_ALL), [6]],
        ["a chest that takes all, and a belt with an infinite end", withChest(sticksOnTwoBelts("infinite"), TAKES_ALL), [2, 6]],
    ])("%s", (_, raw, inserters) => {
        const { facts, graph } = graphOf(ConfigSchema.parse(raw) as Config)!;
        const target = demandOf(facts, graph).demands.find(it => it.kind === "target");
        expect(target?.edges.map(edge => edge.entity)).toEqual(inserters.map(id => `inserter:${id}`));
    });

    it("gives no demand where the setpoint ends in a chest that nothing takes from", () => {
        const { facts, graph } = graphOf(ConfigSchema.parse(withChest(sticksOnTwoBelts(null), { type: "car" })) as Config)!;
        expect(demandOf(facts, graph).demands.filter(it => it.kind === "target")).toEqual([]);
    });

    it("counts the sticks that a lane states it brings from outside: the machine then makes its 5 a second for the setpoint alone", () => {
        const raw = onOneBelt(sticksOnTwoBelts(null));
        const setpoints = raw.setpoints.map((entry, index) => index === 0 ? { ...entry, items_per_second: 20 } : entry);
        const highest = (supply_rate?: number) => {
            const belts = raw.belts.map(belt => ({ ...belt, lanes: belt.lanes.map((lane, index) => index === 0 && supply_rate !== undefined ? { ...lane, supply_rate } : lane) }));
            const config = ConfigSchema.parse({ ...raw, setpoints, belts }) as Config;
            return [targetRateMaxOf(config)?.per_copy_per_second, setpointLimitsOf(config).highest_setpoint];
        };
        // 2 rails a second take 1 stick, from the 10 that come from outside or from the 5 that the machine makes
        expect(highest(10)).toEqual([5, 5]);
        expect(highest()).toEqual([4, 4]);
    });
});
