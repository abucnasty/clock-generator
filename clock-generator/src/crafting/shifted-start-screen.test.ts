import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import { stack, steelHub } from "../../tests/crafting/container-output.fixture";
import { OpenRange } from "../data-types";
import type { FindPreviewEvent } from "./find-preview-events";
import { inFindMaker, withFindPreview, withFindProductionTrial } from "./find-production-preview";
import { quiet } from "./generate-blueprint-test-helpers";
import * as crossing from "./plan/phase-crossings";
import { currentRunBackend, installRunBackend } from "./plan/run-backend";
import * as planningBuild from "./plan/unclocked-run-build";
import { createEntityRegistryFromConfig } from "./sequence/config-registry";
import { takerOrderName, type TakerOrder } from "./taker-order";
import { otherTakerOrdersOf } from "./trial-core";
import { runAsBuiltCheck } from "./trial-as-built";
import * as unclockedRunTypes from "./plan/unclocked-run-types";

const period = 24;

function build(mixed: boolean, items_per_second = 26) {
    const config = steelHub(items_per_second);
    for (const source of mixed ? [1, 2, 2] : [1, 1]) {
        const item = source === 1 ? "steel-plate" : "iron-plate";
        config.inserters.push(stack({ type: "machine", id: source }, { type: "chest", id: 2 }, [item]) as typeof config.inserters[number]);
    }
    return config;
}

const sampled_screens = ["loop-placement", "tightening"] as const;
type CheckMode = typeof sampled_screens[number] | "starts";

function check({ batch = false, mixed = true, shiftFails = false, lastFails = false, screen = "loop-placement" as CheckMode, proof = false, preview = false } = {}) {
    vi.stubEnv("CLOCK_ORBIT_JUDGING", "0");
    vi.stubEnv("CLOCK_PROOF_PHASES", proof ? "1" : "0");
    const config = build(mixed, preview ? 40 : 26);
    if (preview) delete config.drills;
    const windows = new Map<string, OpenRange[]>(preview ? [["inserter:3", [OpenRange.from(0, 11)]]] : []);
    const orders = otherTakerOrdersOf(config, windows, period).map(takerOrderName);
    const last = orders.at(-1);
    const observed: string[] = [];
    const record = (order?: TakerOrder) => order === undefined ? undefined : takerOrderName(order);
    const original = currentRunBackend();
    installRunBackend({ core: { run: () => { throw new Error("expected the mock span"); }, ...(batch && {
        batch: (requests: string[]) => {
            for (const request of requests) {
                const order = record(JSON.parse(JSON.parse(request).options).competing_takers_order);
                if (order !== undefined) observed.push(order);
            }
            return { answers: requests.map(() => '{"ok":false}'), memberMs: [] };
        },
    }) } });
    if (proof) {
        vi.spyOn(crossing, "phaseCrossings").mockImplementation((_config, _swings, offset, bin) => {
            if (offset === 0) observed.push("proof");
            return [
                { key: "repeat", tick: offset, dropped: 0, exports: [] },
                { key: "repeat", tick: offset + bin, dropped: 16, exports: [] },
            ];
        });
    }
    vi.spyOn(planningBuild, "runBuild").mockImplementation((as_built, options) => {
        const order = record(options.competing_takers_order);
        const shifted = order === undefined && options.factorio_states === false && options.without_output_lines === true;
        if (shifted) observed.push("shift");
        if (!batch && order !== undefined) observed.push(order);
        const holds = !(shiftFails && shifted || lastFails && order === last);
        const ticks = period * (options.simulate_window_cycles ?? 1);
        // The export inserter drops exactly one hand each period of the recorded long run.
        const held = Array.from({ length: preview && options.detect_repeat ? ticks : 0 }, (_, tick) => tick % period === 1 ? 16 : 0);
        return {
            stability_check: { holds, expected_output_items: 16, actual_output_items: holds ? 16 : 0, repeat_window_cycles: 1 },
            ...(held.length > 0 && { output_dropped_at_first_tick: 0, recorded_duration: { ticks }, machine_stock: {
                ticks, detail: "hands", machines: [], inserters: [
                    { inserter_id: "inserter:3", held, held_item: [], status: [], factorio_state: [] },
                ],
            } }),
            ...(proof && { entity_registry: createEntityRegistryFromConfig(as_built), inserter_clocks: new Map(), total_expected_output: 16 }),
        } as unclockedRunTypes.BuildRun;
    });
    vi.spyOn(planningBuild, "trialRunOf").mockImplementation(run => run as unknown as planningBuild.TrialRun);
    try {
        const inputs = [config, windows, period, quiet, 3, undefined, preview ? 3 * period : 1, undefined, false, "hands", {}] as const;
        const runCheck = () => {
            const run = screen === "tightening" ? runAsBuiltCheck(...inputs, { screen, discardAfterLongRun: () => false })
                : runAsBuiltCheck(...inputs, screen);
            if (run === null) throw new Error("the mock never discards on cost");
            return run;
        };
        const events: FindPreviewEvent[] = [];
        const run = preview ? withFindPreview({ run: "loop-screen", onPreview: event => events.push(event) },
            () => inFindMaker("pitch_pickups", () => withFindProductionTrial(runCheck))) : runCheck();
        return { result: run.check, observed, orders, events };
    } finally {
        installRunBackend(original);
        vi.restoreAllMocks();
    }
}

afterEach(() => vi.unstubAllEnvs());

describe.each([false, true])("dispatch with batch=%s", batch => {
    it("keeps the global-only checks in their old order", () => {
        const { observed, result, orders } = check({ batch, mixed: false });
        expect(orders).toEqual(["rotated by 1", "rotated by 2"]);
        expect(observed).toEqual([...orders, "shift", "shift"]);
        expect(result.taker_orders_checked).toBe(3);
    });

    it.each(sampled_screens)("%s does no local work after a failed shift", screen => {
        const published = check({ batch, shiftFails: true, screen: "starts" });
        const sampled = check({ batch, shiftFails: true, screen });
        expect(published.orders.filter(order => order.startsWith("source orders"))).toHaveLength(3);
        expect(published.observed).toEqual([...published.orders, "shift"]);
        expect(sampled.observed).toEqual(["rotated by 1", "rotated by 2", "shift"]);
        expect(sampled.result).toEqual({ ...published.result, taker_orders_checked: 3 });
    });

    it.each(sampled_screens)("%s finds a failure in the last local order after the shifts pass", screen => {
        const { result, observed, orders } = check({ batch, lastFails: true, screen });
        expect(observed).toEqual([...orders.slice(0, 2), "shift", "shift", ...orders.slice(2)]);
        expect(result).toMatchObject({ holds: false, failed_taker_order: orders.at(-1), failed_start_offset: 0,
            taker_orders_checked: orders.length + 1 });
    });

    it("withdraws the preview when a deferred local order fails", () => {
        const { result, observed, orders, events } = check({ batch, lastFails: true, preview: true });
        expect(observed.indexOf(orders[2])).toBeGreaterThan(observed.lastIndexOf("shift"));
        expect(result).toMatchObject({ holds: false, failed_taker_order: orders.at(-1), failed_start_offset: 0 });
        expect(events[0]).toMatchObject({ type: "issued", items_per_second: 40 });
        expect(events[1]).toEqual({ type: "withdrawn", id: events[0].id, reason: "start failed" });
    });

    it("checks every taker order before the exhaustive start proof", () => {
        const { result, observed, orders } = check({ batch, proof: true });
        expect(observed).toEqual([...orders, "proof"]);
        expect(result).toMatchObject({ holds: true, start_phases_proven: true, start_phases_checked: period,
            taker_orders_checked: orders.length + 1 });
    });

    it("preserves published failure precedence for a double failure", () => {
        const { result, observed, orders } = check({ batch, shiftFails: true, lastFails: true, screen: "starts" });
        expect(result).toMatchObject({ holds: false, failed_taker_order: orders.at(-1), failed_start_offset: 0 });
        expect(observed).toEqual(orders);
    });
});

it("tags only the loop screens and keeps full candidate confirmation on the ordinary path", () => {
    const code = ["trial-as-built.ts", "trial-windows.ts"].map(file => readFileSync(join(__dirname, file), "utf8"));
    const source = ts.createSourceFile("trial.ts", code.join("\n"), ts.ScriptTarget.Latest);
    const screens: [string | undefined, string][] = [];
    const visit = (node: ts.Node, caller?: string): void => {
        if (ts.isFunctionDeclaration(node)) caller = node.name?.text;
        if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) &&
            (node.expression.text === "verifiedCheck" || node.expression.text === "runAsBuiltCheck")) {
            const through = node.arguments.at(-1)?.getText(source);
            if (through !== undefined && /["']loop-/.test(through)) {
                screens.push([caller, through.replace(/\s+/g, " ")]);
            }
        }
        ts.forEachChild(node, child => visit(child, caller));
    };
    visit(source);
    expect(screens).toEqual([
        ["placedOutOfLoopWindows", '"loop-placement"'],
        ["trialWithLoopWindows", 'start_phases === FULL_CHECK_START_PHASES ? "starts" : "loop-candidate"'],
        ["marginOfLoopWindows", '"loop-margin"'],
    ]);
});
