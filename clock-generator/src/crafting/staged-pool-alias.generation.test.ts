import { expect, it } from "vitest";
import { config_paths } from "../config/config-paths";
import { loadConfigFromFile } from "../config/loader";
import { deeperRun, expectAliasesUnassessed, expectStagedParts, stagedRun } from "../../tests/crafting/staged-runs";

// a real alias: here the shared enable windows of Round-Robin Polling give the clock it already made (staged-pool.generation.test.ts gives one)
it("finds a clock made twice on a real build and holds it in the pool as an unassessed record, which adds no tick", async () => {
    const config = await loadConfigFromFile(config_paths.GRENADE_240_FILLS_BELT_EXACTLY);
    const today = deeperRun(config);
    const { staged } = stagedRun(config);
    expectStagedParts(staged);
    expect(staged.pool.filter(entry => !entry.assessed).length).toBeGreaterThan(0);
    expectAliasesUnassessed(staged);
    // nothing was verified for it: the run's ticks are today's
    expect(staged.ledger.total - staged.stage_ticks.find).toBe(today.ticks);
}, 600_000);
