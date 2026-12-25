import { createRequire } from "node:module";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { isolatedPair } from "../../../tests/configs/isolated-output-swing-pair";
import { openNativeSession } from "../../node";
import { generateClockAlternatives, generateQuietClockAlternatives } from "../alternatives/alternatives";
import { quiet } from "../generate-blueprint-test-helpers";
import { generateStaged } from "../alternatives/staged";
import { runBackendCounts } from "../plan/run-backend";

const compiled = (name: string) => createRequire(__filename)(path.resolve(__dirname, "../../../dist/crafting/search", name + ".js"));
const router: typeof import("../search/routing") = compiled("routing");
const sessions: typeof import("../search/task-session") = compiled("task-session");

afterEach(() => { vi.restoreAllMocks(); });

const builds = [
    ["a gear wheel assembler", () => loadConfigFromFile(config_paths.IRON_GEAR_WHEEL_BULK)],
    ["two copies with output wait passes", isolatedPair],
] as const;

// on two copies with output wait passes: staged-exhaustive.generation.test.ts, which generates that build with this coverage
it("settles one ordinary receipt across Find, fresh jobs and exhaustive passes, on a gear wheel assembler", async () => {
    const config = await loadConfigFromFile(config_paths.IRON_GEAR_WHEEL_BULK);
    const route = vi.spyOn(router, "routeSearch");
    const session = vi.spyOn(sessions, "openTaskSession");
    const close = openNativeSession();
    try {
        const result = generateStaged(config, { stages: "full", coverage: "exhaustive", policy: { version: "fio-1" }, logger: quiet });
        expect(result.ledger.reconciled).toBe(true);
        expect(route).toHaveBeenCalledTimes(1);
        expect(session).toHaveBeenCalledTimes(1);
        expect(route.mock.calls[0][0]).toMatchObject({
            binding: { installation: expect.any(Symbol), data: expect.any(Number), effective: config },
            controls: { stages: "full", coverage: "exhaustive" },
        });
        const run = route.mock.results[0].value as ReturnType<typeof router.routeSearch>;
        expect(run.owner).toBeUndefined();
        expect(run.attempts).toHaveLength(1);
        expect(run.attempts[0].receipts).toHaveLength(1);
        expect(run.work.calls).toBeGreaterThan(0);
        expect(run.work.members).toBeGreaterThanOrEqual(run.work.calls);
        expect(run.work.unknown).toBe(true);
        expect(Object.values(runBackendCounts()!.answered).some(n => n > 0)).toBe(true);
        expect(result).not.toHaveProperty("attempts");
    } finally {
        close();
    }
}, 600_000);

it.each(builds)("preserves the quiet listing and installed counters on a direct replay, on %s", async (_name, make) => {
    const config = await make();
    const route = vi.spyOn(router, "routeSearch");
    const generate = () => {
        const close = openNativeSession();
        try {
            const result = generateQuietClockAlternatives(config);
            const { core_ms: _elapsed, ...counts } = runBackendCounts()!;
            return { result, counts };
        } finally {
            close();
        }
    };
    const original = generate();
    expect(route).toHaveBeenCalledTimes(1);
    const entry: typeof import("../search/node-entry") = compiled("node-entry");
    vi.spyOn(entry, "invokeNode").mockImplementation(entry.directNode);
    expect(generate()).toEqual(original);
    expect(route).toHaveBeenCalledTimes(1);
}, 600_000);

it("retires a thrown callback and admits a fresh request on the same job", async () => {
    const config = await isolatedPair();
    const route = vi.spyOn(router, "routeSearch");
    const failure = new Error("arrival");
    const close = openNativeSession();
    try {
        expect(() => generateClockAlternatives(config, { logger: quiet, onClockArrival() { throw failure; } })).toThrow(failure);
        const first = route.mock.results[0].value as ReturnType<typeof router.routeSearch>;
        expect(first.result).toMatchObject({ kind: "crash", error: failure });
        expect(first.owner).toBeUndefined();
        expect(first.work.unknown).toBe(true);
        expect(first.work.calls).toBeGreaterThan(0);
        generateClockAlternatives(config, { logger: quiet });
        expect(route).toHaveBeenCalledTimes(2);
        expect(route.mock.calls[1][0]).not.toMatchObject({ request: first.attempts[0].owner.request });
    } finally {
        close();
    }
}, 600_000);
