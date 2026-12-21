import { describe, expect, it } from "vitest";
import { digestAlternative } from "../../scripts/blast/blast.digest";
import { config_paths } from "../config/config-paths";
import { loadConfigFromFile } from "../config/loader";
import { withoutOutsideSupply } from "../config/outside-supply";
import type { Config } from "../config";
import { generateClockAlternatives } from "./alternatives";
import { type ClockAlternative } from "./alternatives-types";
import { quiet } from "./generate-blueprint-test-helpers";
import { materializeReturnWitnesses, type ProofLedgerRow, type ReturnWitness } from "./assessment";

function assertWitnessesMatchLedger(alt: ClockAlternative): ReturnWitness[] {
    const ledger = alt.assessment.proof_ledger ?? [];
    const witnesses = alt.return_witnesses ?? [];
    const by_index = new Map<number, ReturnWitness[]>();
    for (const w of witnesses) {
        const list = by_index.get(w.ledger_index) ?? [];
        list.push(w);
        by_index.set(w.ledger_index, list);
    }

    let proved_count = 0;
    for (let i = 0; i < ledger.length; i++) {
        const row = ledger[i];
        const found = by_index.get(i) ?? [];
        if (row.status === "proved") {
            proved_count++;
            expect(found.length, `${alt.id} ledger[${i}] must have exactly one witness`).toBe(1);
            const w = found[0];
            expect(w.clock).toBe(alt.id);
            expect(w.ledger_index).toBe(i);
            expect(w.part).toBe(row.part);
            if (row.part === "recovery") {
                expect(w.loss).toBe(row.loss);
                expect(w.plan_index).toBe(row.plan_index);
                expect(w.copies_run).toBe(row.copies_run);
            } else {
                expect(w.loss).toBeUndefined();
                expect(w.plan_index).toBeUndefined();
                expect(w.copies_run).toBeUndefined();
            }
            expect(w.bins.period_ticks).toBe(row.evidence.repeat_ticks);
            expect((w.bins.to - w.bins.from) * w.bins.bin_ticks).toBe(w.bins.period_ticks);
            expect(w.exact).toBe(row.evidence.drift_per_repeat === 0);
        } else {
            expect(found.length, `${alt.id} non-proved ledger[${i}] (${row.part}/${row.status}) must have no witness`).toBe(0);
        }
    }
    expect(witnesses.length).toBe(proved_count);
    if (proved_count === 0) {
        expect(alt.return_witnesses).toBeUndefined();
    }
    return witnesses;
}

function assertAllNumbersFinite(w: ReturnWitness): void {
    expect(Number.isFinite(w.bins.from)).toBe(true);
    expect(Number.isFinite(w.bins.to)).toBe(true);
    expect(Number.isFinite(w.bins.bin_ticks)).toBe(true);
    expect(Number.isFinite(w.bins.period_ticks)).toBe(true);
    for (const m of w.machines) {
        expect(Number.isFinite(m.copy)).toBe(true);
        expect(Number.isFinite(m.crafting_progress)).toBe(true);
        expect(Number.isFinite(m.productivity_progress)).toBe(true);
        for (const ic of [...m.inputs, ...m.outputs]) {
            expect(Number.isFinite(ic.count)).toBe(true);
            expect(ic.count).toBeGreaterThanOrEqual(0);
        }
    }
    for (const h of w.hands) {
        expect(Number.isFinite(h.copy)).toBe(true);
        expect(Number.isFinite(h.count)).toBe(true);
        expect(h.count).toBeGreaterThanOrEqual(0);
        if (h.count === 0) expect(h.item).toBeUndefined();
        else expect(h.item).toBeDefined();
    }
    for (const l of w.lanes) {
        expect(Number.isFinite(l.belt_id)).toBe(true);
        expect(l.lane === 1 || l.lane === 2).toBe(true);
        for (const ic of l.items) {
            expect(Number.isFinite(ic.count)).toBe(true);
            expect(ic.count).toBeGreaterThanOrEqual(0);
        }
    }
}

function assertSingleCopyWitness(w: ReturnWitness, config: Config): void {
    const simulated = withoutOutsideSupply(config);
    expect(w.scope).toEqual({ kind: "single_copy", copy: 1 });
    expect(w.lanes).toEqual([]);
    expect(w.covered).toEqual(["machines", "hands"]);
    const expected_machines = new Set(simulated.machines.map(m => `machine:${m.id}`));
    const expected_inserters = new Set(simulated.inserters.map((ins, i) => `inserter:${ins.id ?? i + 1}`));
    expect(new Set(w.machines.map(m => m.entity_id))).toEqual(expected_machines);
    expect(new Set(w.hands.map(h => h.inserter_id))).toEqual(expected_inserters);
    for (const m of w.machines) expect(m.copy).toBe(1);
    for (const h of w.hands) expect(h.copy).toBe(1);
    assertAllNumbersFinite(w);
}

/** No witness, nor any of its fields, reaches `assessment` (and so `proof_ledger`, `priced_proof` or a `ProofUpdate`) */
function assertNoWitnessInAssessment(alt: ClockAlternative): void {
    const text = JSON.stringify(alt.assessment);
    for (const key of ["return_witness", "return_witnesses", "productivity_progress", "period_ticks"]) {
        expect(text, `${alt.id} assessment carries ${key}`).not.toContain(`"${key}"`);
    }
}

function assertNeutralDigest(alt: ClockAlternative): void {
    assertNoWitnessInAssessment(alt);
    const assessment_before = JSON.stringify(alt.assessment);
    const digest_with = digestAlternative(alt, undefined);
    const without_witnesses = { ...alt };
    delete without_witnesses.return_witnesses;
    const digest_without = digestAlternative(without_witnesses, undefined);
    expect(JSON.stringify(without_witnesses.assessment)).toBe(assessment_before);
    expect(digest_with).toEqual(digest_without);
}

describe("return witnesses on proven repeats", () => {
    it("S1 (IRON_GEAR_WHEEL_BULK): single-copy witnesses match proved rows, entity ids, exact flag and neutral digest", async () => {
        const config = await loadConfigFromFile(config_paths.IRON_GEAR_WHEEL_BULK);
        const generated = generateClockAlternatives(config, { logger: quiet });
        let total_proved = 0;
        let saw_exact = false;
        let saw_non_proved = false;
        for (const alt of generated.alternatives) {
            const witnesses = assertWitnessesMatchLedger(alt);
            total_proved += witnesses.length;
            for (const row of alt.assessment.proof_ledger ?? []) {
                if (row.status !== "proved") saw_non_proved = true;
            }
            for (const w of witnesses) {
                assertSingleCopyWitness(w, config);
                if (w.exact) saw_exact = true;
            }
            assertNeutralDigest(alt);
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

    it("S2 (AUTOMATION_SCIENCE_240): copies rows decode lanes, join checked_lanes layouts, and stay digest-neutral", async () => {
        const config = await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_240);
        const generated = generateClockAlternatives(config, { logger: quiet });
        let copies_witnesses = 0;
        let single_copy_witnesses = 0;
        let saw_non_proved = false;
        for (const alt of generated.alternatives) {
            const witnesses = assertWitnessesMatchLedger(alt);
            const ledger = alt.assessment.proof_ledger ?? [];
            for (const row of ledger) {
                if (row.status !== "proved") saw_non_proved = true;
            }
            for (const w of witnesses) {
                const row = ledger[w.ledger_index];
                assertAllNumbersFinite(w);
                if (row.status === "proved" && row.part === "recovery" && row.copies_run !== undefined) {
                    copies_witnesses++;
                    const scope = w.scope;
                    expect(scope.kind).toBe("copies");
                    if (scope.kind !== "copies") continue;
                    expect(scope.copies_run).toBe(row.copies_run);
                    expect(w.covered).toContain("lanes");
                    expect(w.lanes.length).toBeGreaterThan(0);
                    expect(alt.checked_lanes).toBeDefined();
                    for (const lane of w.lanes) {
                        const checked_row = alt.checked_lanes!.rows.find(
                            r => r.belt_id === lane.belt_id && r.lane === lane.lane,
                        );
                        expect(checked_row, `missing checked_lanes row for belt ${lane.belt_id} lane ${lane.lane}`).toBeDefined();
                        const layout = checked_row!.layouts?.find(
                            l => l.reading === scope.reading && l.layout_index === scope.layout_index,
                        );
                        expect(layout, `missing layout (${scope.reading}, ${scope.layout_index}) for belt ${lane.belt_id} lane ${lane.lane}`).toBeDefined();
                        for (const member of layout!.members) {
                            expect(scope.copies).toContain(member.copy);
                        }
                    }
                } else {
                    single_copy_witnesses++;
                    assertSingleCopyWitness(w, config);
                }
            }
            assertNeutralDigest(alt);
        }
        expect(copies_witnesses).toBeGreaterThan(0);
        expect(single_copy_witnesses).toBeGreaterThan(0);
        expect(saw_non_proved).toBe(true);
    });

    it("S3 and FIO-6 (UTILITY_SCIENCE_480_LDS_FOUNDRY_CHAIN): drifting witness has exact=false and partial copy 4 parts match on_copies", async () => {
        const config = await loadConfigFromFile(config_paths.UTILITY_SCIENCE_480_LDS_FOUNDRY_CHAIN);
        config.overrides = { ...config.overrides, search_for_fewer_wake_ups: true };
        const generated = generateClockAlternatives(config, { logger: quiet });
        let saw_drifting = false;
        let saw_partial_copy4 = false;
        for (const alt of generated.alternatives) {
            const witnesses = assertWitnessesMatchLedger(alt);
            const ledger = alt.assessment.proof_ledger ?? [];
            const on_copies_partial4 = alt.assessment.disturbance_trial?.on_copies?.partial_copies?.find(p => p.copy === 4);
            for (const w of witnesses) {
                const row = ledger[w.ledger_index];
                assertAllNumbersFinite(w);
                if (row.status === "proved" && row.evidence.drift_per_repeat > 0) {
                    expect(w.exact).toBe(false);
                    saw_drifting = true;
                }
                if (w.scope.kind === "copies" && w.scope.partial_copies !== undefined) {
                    const part4 = w.scope.partial_copies.find(p => p.copy === 4);
                    if (part4 !== undefined && on_copies_partial4 !== undefined) {
                        expect(part4.parts.length).toBe(2);
                        expect(part4.parts.every(p => p.share === 0.25)).toBe(true);
                        expect(part4.parts).toEqual(
                            on_copies_partial4.judged_at.shares.map(({ branch, sink, product, share }) => ({
                                branch,
                                sink,
                                product,
                                share,
                            })),
                        );
                        saw_partial_copy4 = true;
                    }
                }
            }
        }
        for (const alt of generated.alternatives) assertNeutralDigest(alt);
        const selected = generated.alternatives[generated.selected_index];
        expect(selected.assessment.priced_proof).toBeDefined();
        // the priced proof ran and proved its pilot, so withSelectedProof upgraded rows to proved: each has its witness
        expect(selected.assessment.priced_proof?.pilot).toBe("proved");
        assertWitnessesMatchLedger(selected);
        expect(saw_drifting).toBe(true);
        expect(saw_partial_copy4).toBe(true);
    });

    it("priced proof (AUTOMATION_SCIENCE_240 with search_for_fewer_wake_ups) and structuredClone prior survival", async () => {
        const config = await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_240);
        config.overrides = { ...config.overrides, search_for_fewer_wake_ups: true };
        const generated = generateClockAlternatives(config, { logger: quiet });
        const selected = generated.alternatives[generated.selected_index];
        expect(selected.assessment.priced_proof).toBeDefined();
        const witnesses = assertWitnessesMatchLedger(selected);
        expect(witnesses.length).toBeGreaterThan(0);
        for (const alt of generated.alternatives) assertNeutralDigest(alt);

        const cloned_ledger = structuredClone(selected.assessment.proof_ledger!);
        const restored = materializeReturnWitnesses(selected.id, cloned_ledger, selected.return_witnesses);
        expect(restored).toEqual(selected.return_witnesses);
    });

    it("shared rows (CHEMICAL_SCIENCE_240_SHARED_FOUNDRY): alternatives sharing cached recovery rows publish separate arrays with own clock", async () => {
        const config = await loadConfigFromFile(config_paths.CHEMICAL_SCIENCE_240_SHARED_FOUNDRY);
        const generated = generateClockAlternatives(config, { logger: quiet });
        const row_owners = new Map<ProofLedgerRow, string[]>();
        for (const alt of generated.alternatives) {
            assertWitnessesMatchLedger(alt);
            assertNeutralDigest(alt);
            for (const row of alt.assessment.proof_ledger ?? []) {
                if (row.status === "proved" && row.part === "recovery") {
                    const owners = row_owners.get(row) ?? [];
                    owners.push(alt.id);
                    row_owners.set(row, owners);
                }
            }
        }
        const shared = [...row_owners.entries()].filter(([, owners]) => new Set(owners).size >= 2);
        expect(shared.length, "expected at least two alternatives to share a proved recovery row object").toBeGreaterThan(0);

        const [shared_row] = shared[0];
        const holders = generated.alternatives.filter(alt => (alt.assessment.proof_ledger ?? []).includes(shared_row));
        expect(holders.length).toBeGreaterThanOrEqual(2);
        const [a, b] = holders;
        expect(a.id).not.toBe(b.id);
        expect(a.return_witnesses).not.toBe(b.return_witnesses);
        const index_a = a.assessment.proof_ledger!.indexOf(shared_row);
        const index_b = b.assessment.proof_ledger!.indexOf(shared_row);
        const witness_a = a.return_witnesses!.find(w => w.ledger_index === index_a)!;
        const witness_b = b.return_witnesses!.find(w => w.ledger_index === index_b)!;
        expect(witness_a.clock).toBe(a.id);
        expect(witness_b.clock).toBe(b.id);
    });
});
