import fs from "fs";
import path from "path";
import ts from "typescript";
import * as E from "fp-ts/Either";
import { afterEach, expect, it, vi } from "vitest";
import { sample } from "../../../../tests/configs/kepler-chest";
import { parseConfigFromObject } from "../../../config/config-browser";
import { Entity } from "../../../entities";
import { onWindowCycles } from "./coordinated-sources";
import * as groups from "../../candidates/coordinated-sources-groups";
import { windowCycleClocksOf, type CoordinatedSourcesPart } from "../../candidates/coordinated-sources-parts";
import { alternativeIdOf, strategyOf } from "../../clock/clock-strategy";
import { alwaysOnReasonsOf, classifyEntities, entityRoutesOf } from "../../clock/enable-control-router";
import { keplerDefinition } from "../../kepler/isolated";
import { proposeChest } from "../../kepler/propose";
import * as rank from "../rank";
import * as eligibility from "../verification/eligibility";
import { createEntityRegistryFromConfig } from "../../sequence/config-registry";
import { catalogRowOf, strategyRowOf } from "../../clock/strategy-catalog";

const result = { used_terminal_swing_count: 1, fuel_hand_room_ticks: {} };
const findings = { destroyed_target: false };
const calculated = { id: "takt_batches", tuning_method: "calculated" } as const;
const observed = { id: "takt_batches", tuning_method: "observed" } as const;
const config = () => parseConfigFromObject(sample());

afterEach(() => { vi.restoreAllMocks(); });

it("keeps preference code out of the construction and routing runtime imports", () => {
    const root = path.resolve(__dirname, "../..");
    const seen = new Set<string>();
    function visit(file: string, direct_only = false) {
        if (seen.has(file)) return;
        seen.add(file);
        const code = ts.transpileModule(fs.readFileSync(file, "utf8"), {
            compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
        }).outputText;
        for (const [, , specifier] of code.matchAll(/require\((["'])([^"']+)\1\)/g)) {
            if (!specifier.startsWith(".") || specifier.endsWith(".json")) continue;
            const base = path.resolve(path.dirname(file), specifier);
            const target = [base + ".ts", path.join(base, "index.ts")].find(candidate => fs.existsSync(candidate));
            if (!target) throw Error("Cannot resolve " + specifier + " from " + file);
            const relative = path.relative(root, target).split(path.sep).join("/");
            expect(relative, file).not.toMatch(/^search\/(?:index\.ts|rank\.ts|models\/)/);
            if (!direct_only) visit(target);
        }
    }
    for (const entry of ["kepler/propose", "kepler/timing", "kepler/resolve", "clock/enable-control-router",
        "clock/clock-strategy", "clock/strategy-catalog"]) visit(path.join(root, entry + ".ts"));
    visit(path.join(root, "candidates/coordinated-sources-groups.ts"), true);
});

function forbidRanking() {
    const unexpected = (): never => { throw Error("Ranking during construction"); };
    vi.spyOn(rank, "byRank").mockImplementation(unexpected);
    vi.spyOn(rank, "costKey").mockImplementation(unexpected);
    vi.spyOn(eligibility, "rankingOf").mockImplementation(unexpected);
    vi.spyOn(rank, "combineClockAlternativeRuns").mockImplementation(unexpected);
}

it("routes the explicit chest comparison with its own catalog row even without a ranker", () => {
    const build = config();
    const registry = createEntityRegistryFromConfig(build);
    const before = proposeChest(build);
    forbidRanking();
    const proposal = proposeChest(build);
    expect(proposal).toStrictEqual(before);
    if (proposal.kind !== "proposal") throw Error(proposal.reason);
    const definition = keplerDefinition(() => { throw Error("Unexpected dispatch"); });
    const strategy = strategyOf(definition.strategy, result, findings);
    const row = strategyRowOf(strategy);
    expect([proposal.rule, definition.id, strategy.id]).toEqual(["kepler_chest_v1", "kepler_chest_v1", "kepler_chest_v1"]);
    expect(row).toMatchObject({ name: "Kepler", selection: "one_version", tuning_method: "calculated",
        line: "A separate comparison for direct chest service." });
    expect([definition.label, definition.description]).toEqual([row.name, row.definition]);
    const routes = entityRoutesOf(registry, { clock_windows: proposal.windows }, new Set(), strategy);
    expect([...routes]).toStrictEqual(["inserter:1", "inserter:3", "inserter:4"].map(id =>
        [id, E.right({ kind: "catalog", id: "kepler_chest_v1", tuning_method: "calculated" })]));
});

it("keeps overrides across Direct and Coordinated Sources while naming each remaining window by its actual maker", () => {
    const registry = createEntityRegistryFromConfig(config());
    const arms = registry.getAll().filter(Entity.isInserter)
        .map(it => ({ id: it.entity_id.id, source: it.source.entity_id.id, sink: it.sink.entity_id.id }));
    const base: CoordinatedSourcesPart = { name: "base", strategy: calculated, window_cycle_ticks: 480,
        windows: { "inserter:1": [{ start: 0, end: 7 }], "inserter:3": [{ start: 9, end: 14 }] },
        always_on: { "inserter:4": { kind: "override" } } };
    const donor: CoordinatedSourcesPart = { ...base, name: "donor", strategy: observed,
        windows: { ...base.windows, "inserter:3": [{ start: 11, end: 19 }, { start: 231, end: 239 }] } };
    const clocked = new Set(["inserter:1"]);
    const selected = new Map([["machine:1", 0], ["belt:1", 0], ["chest:2", 1]]);
    forbidRanking();
    const ordered = groups.partGroups(arms, [base, donor], 480);
    const made = { windows: donor.windows, left_open: new Map([["inserter:4", { kind: "override" } as const]]) };
    expect(Object.entries(made.windows)).toStrictEqual([
        ["inserter:1", [{ start: 0, end: 7 }]],
        ["inserter:3", [{ start: 11, end: 19 }, { start: 231, end: 239 }]],
    ]);
    const classified = classifyEntities(registry, {
        hasWindows: id => made.windows[id] !== undefined, inserterClock: () => undefined, chest_drills: [],
        clocked_by_config: clocked, override: new Set(["inserter:4"]), swung: new Set(arms.map(it => it.id)), left_open: made.left_open,
    });
    const reasons = alwaysOnReasonsOf(classified);
    const sources = groups.sourceControlsOf(ordered, selected, reasons, groups.quiet, "contract");
    expect(sources).toStrictEqual([
        { source: "machine:1", entities: { "inserter:4": { kind: "always_on", reason: { kind: "override" } } } },
        { source: "belt:1", entities: { "inserter:1": { kind: "strategy", ...calculated } } },
        { source: "chest:2", entities: { "inserter:3": { kind: "strategy", ...observed } } },
    ]);
    const direct = strategyOf("batched_swings", { ...result, window_maker: "arithmetic" }, findings);
    const read = strategyOf("batched_swings", result, findings);
    const mixed = strategyOf("coordinated_sources", { ...result, coordinated_sources: {
        parts: { "machine:1": "base", "belt:1": "base", "chest:2": "donor" }, sources,
    } }, findings);
    expect([direct, read, mixed].map(strategy => [alternativeIdOf(strategy, {}), strategyRowOf(strategy).selection]))
        .toEqual([["takt_batches", "one_version"], ["takt_batches_observed", "one_version"], ["coordinated_sources", "best_of_versions"]]);
    expect(catalogRowOf({ id: "round_robin_polling", tuning_method: "calculated" }).selection).toBe("best_of_versions");
    expect(catalogRowOf({ id: "time_study_windows", tuning_method: "observed" }).selection).toBe("found_by_search");
    const unforced = entityRoutesOf(registry, { clock_windows: made.windows, always_on_reasons: reasons }, new Set(), mixed);
    expect([...unforced]).toStrictEqual([
        ["inserter:1", E.right({ kind: "catalog", ...calculated })],
        ["inserter:3", E.right({ kind: "catalog", ...observed })],
        ["inserter:4", E.left({ kind: "override" })],
    ]);
    for (const [strategy, rule] of [[direct, calculated], [read, observed], [mixed, observed]] as const) {
        const routes = entityRoutesOf(registry, { clock_windows: made.windows, always_on_reasons: reasons }, clocked, strategy);
        expect([...routes]).toStrictEqual([
            ["inserter:1", E.right({ kind: "override_clocked" })],
            ["inserter:3", E.right({ kind: "catalog", ...rule })],
            ["inserter:4", E.left({ kind: "override" })],
        ]);
    }
    expect(groups).toHaveProperty("sourceAssembly", expect.any(Function));
    expect(groups.sourceAssembly(arms, base, 480)(ordered, selected)).toStrictEqual({ ...made, window_cycle_ticks: 480 });
});

it("selects between cycle versions by ordinary rank even when the second has slightly more raw wakeups", () => {
    const parts = [480, 240].map((ticks): CoordinatedSourcesPart => ({
        name: String(ticks), alternative_id: String(ticks), verdict: "stable", window_cycle_ticks: ticks,
        windows: { "inserter:1": [{ start: ticks - 4, end: ticks - 1 }] },
    }));
    const ids = windowCycleClocksOf(parts, ["480", "240"]).map(part => part.alternative_id!);
    const tried: string[] = [];
    const best = onWindowCycles({ recommended_id: "480", window_cycle_ids: ids, parts }, around => {
        const part = around.parts.find(it => it.alternative_id === around.recommended_id)!;
        tried.push(part.name);
        const first = part.name === "480";
        return { signature: part.name, alternatives: [{ part, ranking: {
            meets_target_rate: true, rate_off_target: 0, holds_expected_output: true, window_count: 1,
            wake_ups_per_minute: first ? 6 : 6.0001, signals_per_minute: first ? 60 : 30,
            window_cycle_ticks: part.window_cycle_ticks,
        } }] };
    }, runs => {
        const combined = rank.combineClockAlternativeRuns([...runs], it => it.ranking);
        return runs.findIndex(run => run.alternatives.includes(combined.alternatives[combined.selected_index]));
    });
    expect(tried).toEqual(["480", "240"]);
    expect(best?.index).toBe(1);
    expect(best?.made.alternatives[0].part.windows).toStrictEqual({ "inserter:1": [{ start: 236, end: 239 }] });
});
