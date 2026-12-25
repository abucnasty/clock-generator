import { expect, it } from "vitest";
import { valueKeyOf } from "../alternatives/staged";
import { variantJobs } from "../../../tests/game/builds/variant-jobs";
import { expectStagedParts, stagedRun } from "../../../tests/crafting/staged-runs";

// a real dropped clock: a per-hand or shared variant of Round-Robin Polling that is not stable (staged-pool.generation.test.ts gives one)
it("holds the clock of a child run that the stable-only listing drops on a real build", async () => {
    const job = variantJobs().find(it => it.name === "INSERTER_CRAFTING_220_PART_COPY_INFINITE_ENDS")!;
    const { staged } = stagedRun(await job.config());
    expectStagedParts(staged);
    // the listing of a child run keeps its stable clocks only (alternatives-plan.ts, the per-hand and the shared runs)
    const listed = new Set(staged.legacy.alternatives.map(clock => valueKeyOf(clock.result)));
    const dropped = staged.pool.filter(entry => entry.assessed && /-(per-hand|shared)$/.test(entry.provenance[0].maker) && entry.verdict !== "stable");
    expect(dropped.length).toBeGreaterThan(0);
    for (const entry of dropped) expect(listed.has(entry.result_key)).toBe(false);
}, 600_000);
