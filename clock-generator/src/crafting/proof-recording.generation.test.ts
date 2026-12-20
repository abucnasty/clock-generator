import { expect, it, vi } from "vitest";
import { config_paths } from "../config/config-paths";
import { loadConfigFromFile } from "../config/loader";
import { generateClockAlternatives, generateQuietClockAlternatives } from "./alternatives";
import { type ClockAlternativesResult } from "./alternatives-types";
import { quiet } from "./generate-blueprint-test-helpers";
import { backendOwner, currentRunBackend } from "./plan/run-backend";
import { hasPricedProof } from "./priced-proof";
import { loss_proof_recipes, proof_requests, span_proof_recipes, type RecoveryProof } from "./assessment";

/** The deeper search priced its selected clock and recorded the recipe of its pilot recovery row */
function expectPilotRecorded(deeper: ClockAlternativesResult): void {
    const { proof_ledger: ledger, priced_proof } = deeper.alternatives[deeper.selected_index].assessment;
    expect(priced_proof).toBeDefined();
    expect(hasPricedProof(ledger)).toBe(true);
    const pilot = ledger?.find((row): row is RecoveryProof => row.part === "recovery" && row.status !== "not_tried"
        && row.loss === "none" && row.copies_run === undefined);
    expect(pilot).toBeDefined();
    expect(loss_proof_recipes.has(pilot!)).toBe(true);
}

/** The next generation, without deeper search, keeps a proof ledger and records no request or recipe for any row */
function expectRecordingDropped(generate: () => ClockAlternativesResult): void {
    const requests = vi.spyOn(proof_requests, "set");
    const spans = vi.spyOn(span_proof_recipes, "set");
    const losses = vi.spyOn(loss_proof_recipes, "set");
    try {
        const { alternatives, selected_index } = generate();
        expect(alternatives[selected_index].assessment.proof_ledger?.length).toBeGreaterThan(0);
        expect(requests.mock.calls.length).toBe(0);
        expect(spans.mock.calls.length).toBe(0);
        expect(losses.mock.calls.length).toBe(0);
        for (const { assessment } of alternatives) {
            for (const row of assessment.proof_ledger ?? []) {
                expect(proof_requests.has(row)).toBe(false);
                expect(row.part === "recovery" ? row.status !== "not_tried" && loss_proof_recipes.has(row)
                    : span_proof_recipes.has(row)).toBe(false);
            }
        }
    } finally {
        requests.mockRestore();
        spans.mockRestore();
        losses.mockRestore();
    }
}

/** A request for the pilot's priced repeat: its encoded options ask for a recovery to a certificate as the pilot */
function isPilotCertificate(text: string): boolean {
    if (!text.includes("recover_to_certificate")) return false;
    try {
        const request: unknown = JSON.parse(text);
        if (typeof request !== "object" || request === null || !("options" in request) || typeof request.options !== "string") return false;
        return JSON.parse(request.options)?.disturbance_trial?.recover_to_certificate?.pilot === true;
    } catch {
        return false;
    }
}

it("records the pilot for deeper search and drops recording for the next public generation", async () => {
    const [search, config] = await Promise.all([
        loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_240), loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_240),
    ]);
    search.overrides = { ...search.overrides, search_for_fewer_wake_ups: true };
    expectPilotRecorded(generateClockAlternatives(search, { logger: quiet }));
    expectRecordingDropped(() => generateClockAlternatives(config, { logger: quiet }));
});

// The public case above prices a successful pilot. Here the simulator refuses the pilot's one priced repeat, the cheapest way
// to a priced proof on a small build: everything else, the pilot's own recovery trial included, runs on the simulator.
it("records the pilot for deeper search and drops recording for the next quiet generation", async () => {
    const [search, config] = await Promise.all([
        loadConfigFromFile(config_paths.STONE_BRICK_120_DRILL_DIRECT_INSERT), loadConfigFromFile(config_paths.STONE_BRICK_120_DRILL_DIRECT_INSERT),
    ]);
    search.overrides = { ...search.overrides, search_for_fewer_wake_ups: true };
    const owner = currentRunBackend()!;
    const core = owner.core;
    let pilot_owner: typeof owner | undefined;
    const run = core.run;
    let forks = 0;
    core.run = function (this: unknown, text: string): string {
        if (isPilotCertificate(text) && ++forks === 1) {
            pilot_owner = backendOwner(currentRunBackend()!);
            return JSON.stringify({ ok: false, refused: "pilot certificate refused" });
        }
        return run.call(this, text);
    };
    let deeper: ClockAlternativesResult;
    try {
        deeper = generateQuietClockAlternatives(search);
    } finally {
        core.run = run;
    }
    // exactly one pilot request was refused, and none was asked again
    expect(pilot_owner).toBe(owner);
    expect(forks).toBe(1);
    expect(deeper.alternatives[deeper.selected_index].assessment.priced_proof?.pilot).toBe("fork_failed");
    expectPilotRecorded(deeper);
    expectRecordingDropped(() => generateQuietClockAlternatives(config));
});
