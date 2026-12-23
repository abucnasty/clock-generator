import { describe, expect, it } from "vitest";
import { assertWitnesses, assertWitnessesMatchLedger } from "../../tests/game/builds/job-checks/return-witnesses";
import { config_paths } from "../config/config-paths";
import { loadConfigFromFile } from "../config/loader";
import { automationRow } from "../test-data/automation-row";
import type { Config } from "../config";
import { generateClockAlternatives } from "./alternatives";
import { quiet } from "./generate-blueprint-test-helpers";
import { materializeReturnWitnesses } from "./assessment";

// The witnesses of whole samples with several copies, and of clocks that share a cached recovery, are checked on the jobs of the record
// (AUTOMATION_SCIENCE_240 and CHEMICAL_SCIENCE_240_SHARED_FOUNDRY in tests/game/builds/job-checks/samples.ts).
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

    it("the priced proof adds a witness to each row it proves, says which repeats drift, and restores them from a copied ledger", async () => {
        const config = await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_120_FOUNDRIES_FEED_BELT_TO_ASSEMBLER);
        config.overrides = { ...config.overrides, search_for_fewer_wake_ups: true };
        const generated = generateClockAlternatives(config, { logger: quiet });
        for (const alt of generated.alternatives) assertWitnesses(alt, config);

        const selected = generated.alternatives[generated.selected_index];
        // without the priced proof the selected clock's rows are only sampled, and a sampled row has no witness
        expect(selected.assessment.priced_proof?.pilot).toBe("proved");
        const ledger = selected.assessment.proof_ledger!;
        const witnesses = assertWitnessesMatchLedger(selected);
        expect(witnesses.length).toBeGreaterThan(0);
        const drifting = witnesses.filter(w => {
            const row = ledger[w.ledger_index];
            return row.status === "proved" && row.evidence.drift_per_repeat > 0;
        });
        expect(drifting.length).toBeGreaterThan(0);
        expect(drifting.every(w => !w.exact)).toBe(true);

        const restored = materializeReturnWitnesses(selected.id, structuredClone(ledger), selected.return_witnesses);
        expect(restored).toEqual(selected.return_witnesses);
    });
});
