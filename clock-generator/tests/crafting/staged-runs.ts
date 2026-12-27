import { expect } from "vitest";
import type { Config } from "../../src/config";
import { generateClockAlternatives } from "../../src/crafting/alternatives/alternatives";
import { type ClockAlternativesResult } from "../../src/crafting/alternatives/alternatives-types";
import { quiet } from "../../src/crafting/generate-blueprint-test-helpers";
import { type MakerLogEvent } from "../../src/crafting/run-log/maker-log";
import { generateStaged, valueKeyOf, type StagedResult } from "../../src/crafting/alternatives/staged";
import type { GenerateClockOptions } from "../../src/crafting/plan/unclocked-run-types";
import { openNativeSession } from "../../src/node";

/** Runs `work` in a native session of its own, as the blast runs each job: nothing one generation left in the engine is met by another */
export function inOwnSession<T>(work: () => T): T {
    const close = openNativeSession();
    try {
        return work();
    } finally {
        close();
    }
}

export const POLICY = { version: "fio-1" } as const;

export const deeper = (config: Config): Config => ({ ...config, overrides: { ...config.overrides, search_for_fewer_wake_ups: true } });

/** The total ticks of a generation's maker log (`ticks` event) */
export function ticksOf(events: readonly MakerLogEvent[]): number {
    const ticks = events.find(event => event.event === "ticks");
    return ((ticks?.rows ?? []) as { ticks: number }[]).reduce((sum, row) => sum + row.ticks, 0);
}

/** Today's fresh deeper run, logged, and its ticks */
export function deeperRun(config: Config, options: GenerateClockOptions = {}): { result: ClockAlternativesResult; ticks: number } {
    const events: MakerLogEvent[] = [];
    const result = inOwnSession(() => generateClockAlternatives(deeper(config), { search_stage: "full", logger: quiet, ...options, makerLog: event => { events.push(event); } }));
    return { result, ticks: ticksOf(events) };
}

export function stagedRun(config: Config, options: GenerateClockOptions = {}): { staged: StagedResult; events: MakerLogEvent[] } {
    const events: MakerLogEvent[] = [];
    const staged = inOwnSession(() => generateStaged(config, { stages: "full", policy: POLICY, logger: quiet, ...options, makerLog: event => { events.push(event); } }));
    return { staged, events };
}

/** Every invariant of the staged result's own parts: the manifest, the pool and the ledger */
export function expectStagedParts(staged: StagedResult) {
    // every listed clock is in the pool, by its generation result
    const results = new Set(staged.pool.map(entry => entry.result_key));
    for (const clock of staged.legacy.alternatives) expect(results.has(valueKeyOf(clock.result)), `${clock.id} in the pool`).toBe(true);
    // every alias names a clock of the pool by its signature, and an unassessed one is never selectable
    const signatures = new Set(staged.pool.filter(entry => entry.provenance.some(it => it.kind !== "alias")).map(entry => entry.signature));
    for (const entry of staged.pool) {
        for (const provenance of entry.provenance.filter(it => it.kind === "alias")) expect(signatures.has(provenance.aliases!)).toBe(true);
        if (!entry.assessed) expect(entry.selectable).toBe(false);
        for (const provenance of entry.provenance.filter(it => it.replaces !== undefined)) {
            expect(staged.pool.some(it => it.result_key === provenance.replaces), `${entry.id}'s replaced clock in the pool`).toBe(true);
        }
    }
    // every slot that made a clock has a manifest row in that pass, and every row that did not run names why
    for (const entry of staged.pool) {
        const first = entry.provenance[0];
        expect(staged.manifest.some(row => row.pass === first.pass && row.slot === first.slot)
            || ["per-branch", "region-layer", "takt-witness", "tighten-selected", "neighbour-clocks"].includes(first.slot), `a row for ${first.slot} in ${first.pass}`).toBe(true);
    }
    for (const row of staged.manifest) if (row.status !== "attempted") expect(row.reason, `${row.slot}'s reason`).toBeTruthy();
    // both views of the ticks sum to the maker log's total
    expect(staged.ledger.reconciled).toBe(true);
}

/** Every alias of the pool is an unassessed record, never selectable, that names the clock it is the same as, which a maker made */
export function expectAliasesUnassessed(staged: StagedResult) {
    const made = new Set(staged.pool.filter(entry => entry.assessed).map(entry => entry.signature));
    for (const entry of staged.pool.filter(it => !it.assessed)) {
        expect(entry).toMatchObject({ selectable: false, ranking: null, proof: null, verdict: null });
        expect(entry.raw).toBeDefined();
        expect(entry.clock).toBeUndefined();
        // its provenance names the clock it is the same as, which a maker made
        expect(entry.provenance.every(it => it.kind === "alias" && made.has(it.aliases!))).toBe(true);
    }
}

/** One staged generation of every stage at a coverage, in a native session of its own */
export function stagedWith(config: Config, coverage: "deeper-as-today" | "exhaustive"): StagedResult {
    return inOwnSession(() => generateStaged(config, { stages: "full", coverage, policy: POLICY, logger: quiet }));
}

export const layerTicksOf = (result: StagedResult, layer: 1 | 2, pass?: string) => result.ledger.by_pass
    .filter(row => row.layer === layer && (pass === undefined || row.pass === pass)).reduce((sum, row) => sum + row.ticks, 0);
