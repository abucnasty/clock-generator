import path from "path";
import { expect, test } from "vitest";
import { game_fixture_paths } from "../../game/helpers/fixture-paths";
import { compareOutputStock, type OutputClip } from "../../game/mechanics/belt-drop/output-stock-comparison";
import { readCommittedJson } from "../../committed-data.cjs";

/**
 * src/simulation/components/belt-hand-drop.test.ts asked of the core: a stack inserter from a chest of 32 plates onto a
 * belt, from a disabled start, ticked whole (`tick`, world/update.rs `World::run_tick`), against the game's hand, source and lane
 * packets each tick. The writes between ticks are those of tests/game/mechanics/belt-drop/output-stock-comparison.ts: the
 * inserter's own tick at tick 0 under a control that is off then (`control`, `update`), the chest set to 32
 * (`container_set`), the control on from then, and the observed packets seeded in the tick the clip names (`seed_drop`).
 * The control reads the tick and looks no tick ahead, as TypeScript's lambda control does; it is written between ticks.
 */
const fixture = readCommittedJson(path.join(game_fixture_paths.TURBO_BELT_DROP, "output-clips.json.zst")) as { clips: OutputClip[] };

for (const clip of fixture.clips) test(`the core's finite output stock matches native hand, source and lane: ${clip.name}`, () => {
    expect(compareOutputStock(clip)).toEqual([]);
});
