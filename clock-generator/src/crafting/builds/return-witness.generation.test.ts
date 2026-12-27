import { describe, expect, it } from "vitest";
import { assertWitnesses } from "../../../tests/game/builds/job-checks/return-witnesses";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { automationRow } from "../../test-data/automation-row";
import type { Config } from "../../config";
import { generateClockAlternatives } from "../alternatives/alternatives";
import { runAlternativeOf } from "../alternatives/alternatives-run-one";
import type { VerificationAssessment } from "../alternatives/alternatives-definitions";
import { materializeReturnWitnesses } from "../assessment";
import { quiet } from "../generate-blueprint-test-helpers";

// The witnesses of whole samples with several copies are checked on the jobs of the record
// (AUTOMATION_SCIENCE_240 in tests/game/builds/job-checks/samples.ts), and those of a priced proof in proof-recording.generation.test.ts.
describe("return witnesses on proven repeats", () => {
    it("single-copy witnesses match proved rows, entity ids, exact flag and neutral digest", async () => {
        const config = await loadConfigFromFile(config_paths.IRON_GEAR_WHEEL_BULK);
        const generated = generateClockAlternatives(config, { logger: quiet });
        let total_proved = 0;
        let saw_exact = false;
        let saw_non_proved = false;
        for (const alt of generated.alternatives) {
            total_proved += assertWitnesses(alt, config).single_copy;
            for (const row of alt.assessment.proof_ledger ?? []) {
                if (row.status !== "proved") saw_non_proved = true;
            }
            if (alt.return_witnesses?.some(w => w.exact)) saw_exact = true;
        }
        expect(total_proved).toBeGreaterThan(0);
        expect(saw_exact).toBe(true);
        expect(saw_non_proved).toBe(true);

        // a generation keeps no witness state once it ends: a second one shares no object with the first
        const again = generateClockAlternatives(config, { logger: quiet });
        const first = generated.alternatives.flatMap(alt => alt.return_witnesses ?? []);
        const second = again.alternatives.flatMap(alt => alt.return_witnesses ?? []);
        expect(second).toEqual(first);
        const objects = new Set<object>(first.flatMap(w => [...w.machines, ...w.hands, w.covered, ...w.machines.flatMap(m => [...m.inputs, ...m.outputs])]));
        for (const w of second) {
            for (const o of [...w.machines, ...w.hands, w.covered, ...w.machines.flatMap(m => [...m.inputs, ...m.outputs])]) {
                expect(objects.has(o)).toBe(false);
            }
        }
    });

    it("two clocks with one cached recovery each get its witness in a list of their own, under their own id", async () => {
        const config = await loadConfigFromFile(config_paths.IRON_GEAR_WHEEL_BULK);
        const generated = generateClockAlternatives(config, { logger: quiet });
        const clock = generated.alternatives[generated.selected_index];
        // the rows themselves: a second clock with the same windows is given the proof the first one made
        const ledger = clock.assessment.proof_ledger!;
        expect(ledger.some(row => row.status === "proved" && row.part === "recovery")).toBe(true);
        const other = materializeReturnWitnesses("another clock", ledger);
        expect(other).not.toBe(clock.return_witnesses);
        expect(other!.map(witness => witness.clock)).toEqual(clock.return_witnesses!.map(() => "another clock"));
        expect(clock.return_witnesses!.every(witness => witness.clock === clock.id)).toBe(true);
        expect(other!.map(witness => ({ ...witness, clock: clock.id }))).toEqual(clock.return_witnesses);
    });

    it("two clocks that share one verification cache have the same recovery, and witness lists of their own", async () => {
        const config = await loadConfigFromFile(config_paths.IRON_GEAR_WHEEL_BULK);
        const generated = generateClockAlternatives(config, { logger: quiet });
        const { result } = generated.alternatives[generated.selected_index];
        const cache = new Map<string, VerificationAssessment>();
        const [first, second] = (["batched_swings", "time_study_windows"] as const).map(strategy => runAlternativeOf(
            { id: strategy, label: strategy, description: "", strategy, run: () => result }, config, quiet, undefined, undefined, cache)!.alternatives[0]);
        expect(cache.size).toBe(1);
        const [cached] = cache.values();
        const recovery = (clock: typeof first) => clock.assessment.proof_ledger!.filter(row => row.part === "recovery");
        expect(recovery(first).some(row => row.status === "proved")).toBe(true);
        // the second clock has the rows of the cache themselves, not rows made again
        for (const clock of [first, second]) for (const row of cached.recovery_proof_rows!) expect(clock.assessment.proof_ledger!.includes(row)).toBe(true);
        expect(second.assessment.disturbance_trial).toEqual(first.assessment.disturbance_trial);
        expect(first.id).not.toBe(second.id);
        expect(second.return_witnesses).not.toBe(first.return_witnesses);
        for (const clock of [first, second]) {
            expect(clock.return_witnesses!.length).toBeGreaterThan(0);
            expect(clock.return_witnesses!.every(witness => witness.clock === clock.id)).toBe(true);
        }
        expect(second.return_witnesses!.map(witness => ({ ...witness, clock: first.id }))).toEqual(first.return_witnesses);
    });

    it("a part copy's witness has the shares its recovery was judged at", () => {
        // two assemblers a copy on 1.5 copies: copy 2 is the half that holds the first of them
        const row = automationRow({ machines: 2, pitch: 9, copies: 1.5, copy_offset: { x: 18, y: 0 }, items_per_second: 60 });
        const config: Config = { ...row, inserters: row.inserters.map((inserter, index) => ({ id: index + 1, ...inserter })) };
        const generated = generateClockAlternatives(config, { logger: quiet });
        const selected = generated.alternatives[generated.selected_index];
        for (const alt of generated.alternatives) assertWitnesses(alt, config);

        const judged = selected.assessment.disturbance_trial?.on_copies?.partial_copies;
        expect(judged?.map(part => part.copy)).toEqual([2]);
        const shares = judged![0].judged_at.shares.map(({ branch, sink, product, share }) => ({ branch, sink, product, share }));
        expect(shares).toEqual([{ branch: "output", sink: "belt:2", product: "automation-science-pack", share: 0.5 }]);
        const parts = (selected.return_witnesses ?? []).flatMap(w => w.scope.kind === "copies" ? [w.scope.partial_copies] : []);
        expect(parts.length).toBeGreaterThan(0);
        for (const part of parts) expect(part).toEqual([{ copy: 2, parts: shares }]);
    });
});
