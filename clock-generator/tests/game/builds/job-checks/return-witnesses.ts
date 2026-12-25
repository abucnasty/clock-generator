// Checks of the return witnesses of a clock (`return_witnesses`: the state a proven repeat comes back to), shared by the per-job checks of the
// record and by return-witness.generation.test.ts and proof-recording.generation.test.ts, which make them on small builds.
import { expect } from "vitest";
import { digestAlternative } from "../../../../scripts/blast/blast.digest";
import type { Config } from "../../../../src/config";
import { withoutOutsideSupply } from "../../../../src/config/outside-supply";
import type { ClockAlternative } from "../../../../src/crafting/alternatives/alternatives-types";
import type { ReturnWitness } from "../../../../src/crafting/assessment";

/** Every proved row of the clock's proof ledger has one witness with the row's own figures, and no other row has one */
export function assertWitnessesMatchLedger(alt: ClockAlternative): ReturnWitness[] {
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

/** The witness of a recovery on the copies names its lanes, each of them in the layout that `checked_lanes` says was run */
function assertCopiesWitness(alt: ClockAlternative, w: ReturnWitness, copies_run: number): void {
    const { scope } = w;
    if (scope.kind !== "copies") throw new Error(`${alt.id}: a recovery on ${copies_run} copies has a witness of one copy`);
    expect(scope.copies_run).toBe(copies_run);
    expect(w.covered).toContain("lanes");
    expect(w.lanes.length).toBeGreaterThan(0);
    expect(alt.checked_lanes).toBeDefined();
    for (const lane of w.lanes) {
        const at = `belt ${lane.belt_id} lane ${lane.lane}`;
        const checked_row = alt.checked_lanes!.rows.find(row => row.belt_id === lane.belt_id && row.lane === lane.lane);
        expect(checked_row, `missing checked_lanes row for ${at}`).toBeDefined();
        const layout = checked_row!.layouts?.find(it => it.reading === scope.reading && it.layout_index === scope.layout_index);
        expect(layout, `missing layout (${scope.reading}, ${scope.layout_index}) for ${at}`).toBeDefined();
        for (const member of layout!.members) expect(scope.copies).toContain(member.copy);
    }
}

/** Checks every witness of a clock against its ledger, its build and its lanes; gives how many there are of each kind */
export function assertWitnesses(alt: ClockAlternative, config: Config): { copies: number; single_copy: number } {
    const ledger = alt.assessment.proof_ledger ?? [];
    const found = { copies: 0, single_copy: 0 };
    for (const w of assertWitnessesMatchLedger(alt)) {
        assertAllNumbersFinite(w);
        const row = ledger[w.ledger_index];
        if (row.status === "proved" && row.part === "recovery" && row.copies_run !== undefined) {
            assertCopiesWitness(alt, w, row.copies_run);
            found.copies++;
        } else {
            assertSingleCopyWitness(w, config);
            found.single_copy++;
        }
    }
    assertNeutralDigest(alt);
    return found;
}
