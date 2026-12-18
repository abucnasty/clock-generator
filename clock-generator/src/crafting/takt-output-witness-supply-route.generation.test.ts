import path from "node:path";
import { expect, it } from "vitest";
import { decompressed } from "../../tests/committed-data.cjs";
import { parseConfig } from "../config/loader";
import type { Config } from "../config/schema";
import { runTaktWitnessTask } from "./generate-blueprint";
import { quiet } from "./generate-blueprint-test-helpers";

// A file of its own (from takt-output-witness.generation.test.ts) so that the sequencer can give its one witness task a shard of its own
it("keeps an explicit Always on supply route when requested as a separate task", async () => {
    const fixture = await parseConfig(decompressed(path.join(__dirname, "fixtures", "takt-output-only.json.zst")));
    const config: Config = { ...fixture, setpoint: { ...fixture.setpoint, items_per_second: 87.27272727272727 } };
    const with_override: Config = { ...config, inserters: config.inserters.map(arm => arm.id === 6
        ? { ...arm, overrides: { ...arm.overrides, enable_control: { mode: "ALWAYS" } } } : arm) };
    const run = runTaktWitnessTask(with_override, { logger: quiet });
    expect(run?.alternatives[0]).toMatchObject({ id: "takt_batches_observed_witness", maker: "takt-witness",
        assessment: { holds: true }, result: { always_on_reasons: { "inserter:6": { kind: "override" } } } });
});
