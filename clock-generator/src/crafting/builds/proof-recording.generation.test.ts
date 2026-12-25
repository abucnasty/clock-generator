import { expect, it, vi } from "vitest";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { generateClockAlternatives, generateQuietClockAlternatives } from "../alternatives/alternatives";
import { type ClockAlternativesResult } from "../alternatives/alternatives-types";
import { quiet } from "../generate-blueprint-test-helpers";
import { backendOwner, currentRunBackend } from "../plan/run-backend";
import { hasPricedProof } from "../trial/priced-proof";
import * as ledger from "../assessment/proof-ledger";
import { clockProofReplayOf, materializeReturnWitnesses, proofRecipeOf, type RecoveryProof } from "../assessment";
import { once } from "../../../tests/crafting/once";
import { assertWitnesses, assertWitnessesMatchLedger } from "../../../tests/game/builds/job-checks/return-witnesses";

/** The deeper search priced its selected clock and recorded the recipe of its pilot recovery row */
function expectPilotRecorded(deeper: ClockAlternativesResult): void {
    const { proof_ledger: ledger, priced_proof } = deeper.alternatives[deeper.selected_index].assessment;
    expect(priced_proof).toBeDefined();
    expect(hasPricedProof(ledger)).toBe(true);
    const pilot = ledger?.find((row): row is RecoveryProof => row.part === "recovery" && row.status !== "not_tried"
        && row.loss === "none" && row.copies_run === undefined);
    expect(pilot).toBeDefined();
    expect(proofRecipeOf(pilot!)).toBeDefined();
}

/** A generation, and how many proof requests it recorded */
function withRequestsCounted(generate: () => ClockAlternativesResult): { made: ClockAlternativesResult; requests: number } {
    const requests = vi.spyOn(ledger, "rememberProofRequest");
    try {
        return { made: generate(), requests: requests.mock.calls.length };
    } finally {
        requests.mockRestore();
    }
}

/** The next generation, without deeper search, keeps a proof ledger and records no request or recipe for any row */
function expectRecordingDropped({ made: { alternatives, selected_index }, requests }: ReturnType<typeof withRequestsCounted>): void {
    expect(alternatives[selected_index].assessment.proof_ledger?.length).toBeGreaterThan(0);
    expect(requests).toBe(0);
    for (const alternative of alternatives) {
        expect(clockProofReplayOf(alternative.assessment.proof_ledger ?? []).every(recipe => recipe === null)).toBe(true);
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

/** A deeper search and, straight after it, a generation of the same build without one. The tests of the first read it with its recording */
const pricedFoundries = once(async () => {
    const [search, config] = await Promise.all([
        loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_120_FOUNDRIES_FEED_BELT_TO_ASSEMBLER),
        loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_120_FOUNDRIES_FEED_BELT_TO_ASSEMBLER),
    ]);
    search.overrides = { ...search.overrides, search_for_fewer_wake_ups: true };
    const { made: deeper, requests } = withRequestsCounted(() => generateClockAlternatives(search, { logger: quiet }));
    return { search, deeper, requests, next: withRequestsCounted(() => generateClockAlternatives(config, { logger: quiet })) };
});

it("records the pilot for deeper search and drops recording for the next public generation", async () => {
    const { deeper, requests, next } = await pricedFoundries();
    expect(requests).toBeGreaterThan(0);
    // the pilot is priced from its recorded recipe and repeats, so that every recovery of the clock is priced and proved after it. A proved
    // row takes the place of the sampled one, which keeps the recipe: `expectPilotRecorded` holds only where a row stays unproved
    const { proof_ledger, priced_proof } = deeper.alternatives[deeper.selected_index].assessment;
    expect(priced_proof).toMatchObject({ pilot: "proved", pilot_bins: 7 });
    expect(proof_ledger?.filter(row => row.part === "recovery").map(row => row.status)).toEqual(Array.from({ length: 81 }, () => "proved"));
    expectRecordingDropped(next);
});

it("the priced proof adds a witness to each row it proves, says which repeats drift, and restores them from a copied ledger", async () => {
    const { search, deeper } = await pricedFoundries();
    for (const alt of deeper.alternatives) assertWitnesses(alt, search);

    const selected = deeper.alternatives[deeper.selected_index];
    // without the priced proof the selected clock's rows are only sampled, and a sampled row has no witness
    expect(selected.assessment.priced_proof?.pilot).toBe("proved");
    const proved = selected.assessment.proof_ledger!;
    const witnesses = assertWitnessesMatchLedger(selected);
    expect(witnesses.length).toBeGreaterThan(0);
    const drifting = witnesses.filter(w => {
        const row = proved[w.ledger_index];
        return row.status === "proved" && row.evidence.drift_per_repeat > 0;
    });
    expect(drifting.length).toBeGreaterThan(0);
    expect(drifting.every(w => !w.exact)).toBe(true);

    const restored = materializeReturnWitnesses(selected.id, structuredClone(proved), selected.return_witnesses);
    expect(restored).toEqual(selected.return_witnesses);
});

// The public generation above prices a successful pilot. Here the simulator refuses the pilot's one priced repeat, the cheapest way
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
    const requests = vi.spyOn(ledger, "rememberProofRequest");
    try {
        deeper = generateQuietClockAlternatives(search);
        expect(requests).toHaveBeenCalled();
    } finally {
        core.run = run;
        requests.mockRestore();
    }
    // exactly one pilot request was refused, and none was asked again
    expect(pilot_owner).toBe(owner);
    expect(forks).toBe(1);
    expect(deeper.alternatives[deeper.selected_index].assessment.priced_proof?.pilot).toBe("fork_failed");
    expectPilotRecorded(deeper);
    expectRecordingDropped(withRequestsCounted(() => generateQuietClockAlternatives(config)));
});
