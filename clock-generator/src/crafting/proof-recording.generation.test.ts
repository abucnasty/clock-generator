import { expect, it, vi } from "vitest";
import type { Config } from "../config";
import { ConfigPaths } from "../config/config-paths";
import { loadConfigFromFile } from "../config/loader";
import { generateClockAlternatives, generateQuietClockAlternatives } from "./alternatives";
import { quiet } from "./generate-blueprint-test-helpers";
import { hasPricedProof } from "./priced-proof";
import { lossProofRecipes, proofRequests, spanProofRecipes, type RecoveryProof } from "./proof-ledger";

const fixture = () => loadConfigFromFile(ConfigPaths.AUTOMATION_SCIENCE_240);

it.each([
    ["public", (config: Config) => generateClockAlternatives(config, { logger: quiet })],
    ["quiet", generateQuietClockAlternatives],
] as const)("records the pilot for deeper search and drops recording for the next %s generation", async (_, generate) => {
    const [search, config] = await Promise.all([fixture(), fixture()]);
    search.overrides = { ...search.overrides, search_for_fewer_wake_ups: true };
    const deeper = generate(search);
    const { proof_ledger: ledger, priced_proof } = deeper.alternatives[deeper.selected_index].assessment;
    expect(priced_proof).toBeDefined();
    expect(hasPricedProof(ledger)).toBe(true);
    const pilot = ledger?.find((row): row is RecoveryProof => row.part === "recovery" && row.status !== "not_tried"
        && row.loss === "none" && row.copies_run === undefined);
    expect(pilot).toBeDefined();
    expect(lossProofRecipes.has(pilot!)).toBe(true);

    const requests = vi.spyOn(proofRequests, "set");
    const spans = vi.spyOn(spanProofRecipes, "set");
    const losses = vi.spyOn(lossProofRecipes, "set");
    try {
        const { alternatives, selected_index } = generate(config);
        expect(alternatives[selected_index].assessment.proof_ledger?.length).toBeGreaterThan(0);
        expect(requests.mock.calls.length).toBe(0);
        expect(spans.mock.calls.length).toBe(0);
        expect(losses.mock.calls.length).toBe(0);
        for (const { assessment } of alternatives) {
            for (const row of assessment.proof_ledger ?? []) {
                expect(proofRequests.has(row)).toBe(false);
                expect(row.part === "recovery" ? row.status !== "not_tried" && lossProofRecipes.has(row)
                    : spanProofRecipes.has(row)).toBe(false);
            }
        }
    } finally {
        requests.mockRestore();
        spans.mockRestore();
        losses.mockRestore();
    }
});
