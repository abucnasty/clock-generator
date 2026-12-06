import fs from "fs";
import path from "path";
import { expect, test } from "vitest";
import { GameFixturePaths } from "../../game/helpers/fixture-paths";
import type { OutputClip } from "../../game/mechanics/belt-drop/output-stock-comparison";
import { askCorePart, type PartHand, type PartStep } from "../core-part";

/**
 * src/simulation/components/belt-hand-drop.test.ts asked of the core: a stack inserter from a chest of 32 plates onto a
 * belt, from a disabled start, ticked whole (`tick`, world.rs `World::run_tick`), against the game's hand, source and lane
 * packets each tick. The writes between ticks are those of tests/game/mechanics/belt-drop/output-stock-comparison.ts: the
 * inserter's own tick at tick 0 under a control that is off then (`control`, `update`), the chest set to 32
 * (`container_set`), the control on from then, and the observed packets seeded in the tick the clip names (`seed_drop`).
 * The control reads the tick and looks no tick ahead, as TypeScript's lambda control does; it is written between ticks.
 */
const fixture = JSON.parse(fs.readFileSync(path.join(GameFixturePaths.TURBO_BELT_DROP, "output-clips.json"), "utf8")) as { clips: OutputClip[] };
const speeds = { normal: 15, fast: 30, express: 45, turbo: 60 } as const;
const INSERTER = "inserter:1", CHEST = "chest:1";

function compareOutputStock(clip: OutputClip) {
    const config = {
        setpoint: { item: "iron-gear-wheel", items_per_second: 1, copies: 1 }, machines: [],
        chests: [{ id: 1, type: "buffer-chest", storage_size: 1, item_filter: "iron-plate" }],
        belts: [{ id: 1, type: clip.speed === "normal" ? "transport-belt" : `${clip.speed}-transport-belt`,
            lanes: [{ ingredient: "iron-plate", stack_size: clip.stack_size }, { ingredient: "", stack_size: clip.stack_size }] }],
        inserters: [{ id: 1, source: { id: 1, type: "chest" }, sink: { id: 1, type: "belt" }, stack_size: 16 }],
    };
    const control = (enabled: boolean): PartStep => ({ control: { inserter: INSERTER, enabled, looks_ahead: false, game_clock: false } });
    const steps: PartStep[] = [
        control(false),
        { update: { inserter: INSERTER } },
        { container_set: { container: CHEST, item: "iron-plate", quantity: 32 } },
        control(true),
    ];
    const first = steps.length;
    clip.frames.forEach((_, index) => {
        const at = index + 1;
        steps.push({ tick: {} }, { hand: { inserter: INSERTER } }, { container: { container: CHEST, item: "iron-plate" } }, { drop_traffic: { inserter: INSERTER, tick: at } });
        if (clip.seed?.tick === at) {
            steps.push({ seed_drop: { inserter: INSERTER, tick: at, positions: clip.seed.positions, spot_ticks: 128 / (speeds[clip.speed] / 15 * 8) } });
        }
    });
    const { answers } = askCorePart(config, steps);
    const differences: { tick: number; field: string; expected: number | readonly number[]; actual: number | readonly number[] }[] = [];
    let k = first;
    clip.frames.forEach(([held, remaining, positions], index) => {
        const at = index + 1;
        expect(answers[k], "the tick the world stands at").toBe(at);
        // the lane's packets front first, as LaneTraffic.snapshot sorts them (the core keeps them in the order placed)
        const hand = answers[k + 1] as PartHand, source = answers[k + 2] as number, stock = [...answers[k + 3] as number[]].sort((a, b) => b - a);
        k += clip.seed?.tick === at ? 5 : 4;
        if (hand.quantity !== held) differences.push({ tick: at, field: "held", expected: held, actual: hand.quantity });
        if (source !== remaining) differences.push({ tick: at, field: "source", expected: remaining, actual: source });
        if (JSON.stringify(stock) !== JSON.stringify(positions)) differences.push({ tick: at, field: "stock", expected: positions, actual: stock });
    });
    return differences;
}

for (const clip of fixture.clips) test(`the core's finite output stock matches native hand, source and lane: ${clip.name}`, () => {
    expect(compareOutputStock(clip)).toEqual([]);
});
