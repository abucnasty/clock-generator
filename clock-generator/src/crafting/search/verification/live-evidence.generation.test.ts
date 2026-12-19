import { expect, test } from "vitest";
import { config_paths } from "../../../config/config-paths";
import { loadConfigFromFile } from "../../../config/loader";
import { generateClockAlternatives } from "../../alternatives";
import { generateClockWithSwingBackoff } from "../../generate-clock";
import { quiet } from "../../generate-blueprint-test-helpers";
import { pitchPickupsClock } from "../../candidates/pitch-pickups";
import { phaseShiftedBatchClock } from "../../candidates/phase-shifted-batch";
import { row_layouts } from "../../return-witness";
import { observeVerification, type VerificationEvent } from "./record";

test.each(["loop", "skip", "stop", "copy"])("pricing retains the selected %s evidence", async mode => {
    const sample = await loadConfigFromFile(mode === "loop" ? config_paths.IRON_BACTERIA_380_CULTIVATION
        : mode === "stop" ? config_paths.UTILITY_SCIENCE_120 : config_paths.ADVANCED_CIRCUIT_230);
    const config = mode === "loop" ? { ...sample, setpoint: { ...sample.setpoint, items_per_second: 360 } }
        : mode === "skip" ? { ...sample, overrides: { ...sample.overrides, disturbance_trials_on_copies: false } } : sample;
    const events: VerificationEvent[] = [];
    const result = observeVerification(e => events.push(e), () => generateClockAlternatives(config, { logger: quiet, prove_selected_clock: true }));
    const selected = result.alternatives[result.selected_index];
    const listing = events.find(e => e.kind === "listing" && e.facts.starts?.check === selected.result.stability_check.as_built);
    const pricing = events.find(e => e.kind === "pricing");
    if (listing?.kind !== "listing" || !pricing) throw Error("Missing listing or pricing");
    const before = listing.facts.proof!.rows;
    const after = pricing.ledger;
    console.log(mode, selected.id, listing.facts.rates.wake_ups_per_minute, selected.assessment.wake_ups_per_minute,
        listing.flags, listing.comparison?.losses, pricing.comparison?.losses, after?.length);
    expect(listing.comparison?.losses).toBe(mode === "skip" ? "copies_skipped" : mode === "stop" ? "early_stop" : "indices_unknown");
    if (mode === "loop") {
        expect(selected.assessment.wake_ups_from_starts?.mean).toBe(498.7625);
        expect(listing.facts.events.wake_ups?.value).toBe(456.15);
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
            expect(row_layouts.get(row)).toBeDefined();
            expect(row_layouts.get(next)).toBe(row_layouts.get(row));
            return true;
        });
        expect(replaced.length).toBeGreaterThan(0);
    }
    expect(pricing).toMatchObject({ flags: listing.flags, comparison: { losses: listing.comparison!.losses } });
});

test.each(["shift", "pitch"])("the confirmed %s candidate owns its final check", async mode => {
    const config = await loadConfigFromFile(mode === "shift" ? config_paths.PROCESSING_UNIT_15_CHEST_FED : config_paths.ADVANCED_CIRCUIT_230);
    const events: VerificationEvent[] = [];
    observeVerification(e => events.push(e), () => generateClockWithSwingBackoff(config,
        { logger: quiet, verify_as_built: true, lane_hand_room: "always" }, mode === "shift" ? phaseShiftedBatchClock : pitchPickupsClock));
    const reused = events.filter(e => e.kind === "starts" && e.plan.pass.kind === "check" && e.plan.prior?.plan.pass.kind === "confirm");
    expect(reused.length).toBeGreaterThan(0);
    for (const event of reused) {
        if (event.kind !== "starts") throw Error("missing trace");
        console.log(mode, event.diagnostics);
        expect(event.diagnostics).toMatchObject({ cross_proposal: false, coverage: "sampled" });
    }
});
