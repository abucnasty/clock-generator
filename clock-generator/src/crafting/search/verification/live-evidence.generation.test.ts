import { expect, test } from "vitest";
import { config_paths } from "../../../config/config-paths";
import { loadConfigFromFile } from "../../../config/loader";
import { itemRef } from "../../../data/item-ref";
import type { Config } from "../../../config/schema";
import { generateClockAlternatives } from "../../alternatives";
import { generateClockWithSwingBackoff } from "../../generate-clock";
import { quiet } from "../../generate-blueprint-test-helpers";
import { pitchPickupsClock } from "../../candidates/pitch-pickups";
import { phaseShiftedBatchClock } from "../../candidates/phase-shifted-batch";
import { recoveryLayoutOf } from "../../assessment";
import { observeVerification, type VerificationEvent } from "./record";

/** The two-belt circuit sample on two copies that share its belts */
const twoCopies = async (items_per_second: number): Promise<Config> => {
    const sample = await loadConfigFromFile(config_paths.ELECTRONIC_CIRCUIT_2_BELT_CHEST);
    return { ...sample, setpoint: { ...sample.setpoint, copies: 2, items_per_second } };
};
const evidence_builds: Record<"loop" | "skip" | "stop" | "copy", () => Promise<Config>> = {
    // the ore that the recycler gives back goes round again, so the wake-ups depend on the start
    loop: () => loadConfigFromFile(config_paths.IRON_ORE_VOIDER_400_OVERBEACONED),
    skip: async () => {
        const config = await twoCopies(4);
        return { ...config, overrides: { ...config.overrides, disturbance_trials_on_copies: false } };
    },
    // no smaller build is known whose selected clock does not get back from a loss
    stop: () => loadConfigFromFile(config_paths.UTILITY_SCIENCE_120),
    // at 4 a second every recovery of the selected clock is proved before the pricing, which then replaces none
    copy: () => twoCopies(3),
};

test.each(["loop", "skip", "stop", "copy"] as const)("pricing retains the selected %s evidence", async mode => {
    const config = await evidence_builds[mode]();
    const events: VerificationEvent[] = [];
    const result = observeVerification(e => events.push(e), () => generateClockAlternatives(config, { logger: quiet, prove_selected_clock: true }));
    const selected = result.alternatives[result.selected_index];
    const listing = events.find(e => e.kind === "listing" && e.facts.starts?.check === selected.result.stability_check.as_built);
    const pricing = events.find(e => e.kind === "pricing");
    if (listing?.kind !== "listing" || !pricing) throw Error("Missing listing or pricing");
    const before = listing.facts.proof!.rows;
    const after = pricing.ledger;
    expect(listing.comparison?.losses).toBe(mode === "skip" ? "copies_skipped" : mode === "stop" ? "early_stop" : "indices_unknown");
    if (mode === "loop") {
        expect(selected.assessment.wake_ups_from_starts?.mean).toBeCloseTo(25 / 3, 9);
        expect(listing.facts.events.wake_ups?.value).toBe(0);
        expect(listing.facts.rates.from_starts).toBe(selected.assessment.wake_ups_from_starts);
        expect(listing.facts.rates.wake_ups_per_minute).toBe(selected.assessment.wake_ups_per_minute);
        expect(listing.facts.events.wake_ups?.value).toBe(selected.result.stability_check.as_built?.wake_ups?.wake_ups_per_minute);
    }
    if (mode === "skip") expect(listing.flags.copies_skipped).toBe(true);
    if (mode === "stop") expect(listing.flags.early_stop).toBe(true);
    if (mode === "copy") {
        const replaced = before.filter((row, index) => {
            const next = after?.[index];
            if (row.part !== "recovery" || row.status === "not_tried" || !row.copies_run || !next || next === row) return false;
            if (next.part !== "recovery" || next.status === "not_tried") throw Error("lost recovery");
            expect(recoveryLayoutOf(row)).toBeDefined();
            expect(recoveryLayoutOf(next)).toBe(recoveryLayoutOf(row));
            return true;
        });
        expect(replaced.length).toBeGreaterThan(0);
    }
    expect(pricing).toMatchObject({ flags: listing.flags, comparison: { losses: listing.comparison!.losses } });
});

test.each(["shift", "pitch"])("the confirmed %s candidate owns its final check", async mode => {
    const config = await loadConfigFromFile(mode === "shift" ? config_paths.PROCESSING_UNIT_15_CHEST_FED : config_paths.AUTOMATION_SCIENCE_240);
    const events: VerificationEvent[] = [];
    observeVerification(e => events.push(e), () => generateClockWithSwingBackoff(config,
        { logger: quiet, verify_as_built: true, lane_hand_room: "always" }, mode === "shift" ? phaseShiftedBatchClock : pitchPickupsClock));
    const reused = events.filter(e => e.kind === "starts" && e.plan.pass.kind === "check" && e.plan.prior?.plan.pass.kind === "confirm");
    expect(reused.length).toBeGreaterThan(0);
    for (const event of reused) {
        if (event.kind !== "starts") throw Error("missing trace");
        expect(event.diagnostics).toMatchObject({ cross_proposal: false, coverage: "sampled" });
    }
});

/** The voider with its ore from a belt that two copies share */
const twoVoiders = async (): Promise<Config> => {
    const sample = await loadConfigFromFile(config_paths.IRON_ORE_VOIDER_400_OVERBEACONED);
    const lane = { ingredient: itemRef("iron-ore"), stack_size: 4, lane_end: { kind: "infinite" as const } };
    return { ...sample, setpoint: { ...sample.setpoint, copies: 2, items_per_second: 40 },
        belts: [{ id: 1, type: "turbo-transport-belt", lanes: [lane, lane] }],
        inserters: sample.inserters.filter(it => it.id <= 3).map(it => it.id === 3 ? { ...it, source: { type: "belt", id: 1 } } : it),
        chests: sample.chests.filter(it => it.id === 1) };
};

test("a backlog of results that come by chance is tried on one copy, also where the copies share a lane", async () => {
    const { alternatives, selected_index } = generateClockAlternatives(await twoVoiders(), { logger: quiet });
    const { disturbance_trial, proof_ledger } = alternatives[selected_index].assessment;
    expect(disturbance_trial).toMatchObject({ survives: true, on_copies: { survives: true } });
    expect(proof_ledger!.some(row => row.part === "recovery" && row.status !== "not_tried" && row.copies_run === undefined && row.loss.startsWith("excess"))).toBe(true);
});
