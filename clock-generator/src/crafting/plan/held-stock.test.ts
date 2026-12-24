import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import type { Config } from "../../config/schema";
import { openNativeSession } from "../../node";
import { quiet } from "../generate-blueprint-test-helpers";
import { currentRunBackend, type RunBackend } from "./run-backend";
import { runBuild } from "./unclocked-run-build";

type Request = { kind?: string; held?: [number, number]; members?: Record<string, boolean> };

/** The bytes of recordings that the simulator keeps (session/held.rs) */
const HELD_BYTES = 16 * 2 ** 20;

describe("the stock of a run, kept in the simulator session and read a series at a time", () => {
    let close: () => void;
    let backend: RunBackend;
    let core: RunBackend["core"];
    let config: Config;
    let requests: Request[];

    beforeEach(async () => {
        config = await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_240);
        close = openNativeSession();
        backend = currentRunBackend()!;
        core = backend.core;
        requests = [];
        backend.core = { run: text => {
            requests.push(JSON.parse(text) as Request);
            return core.run(text);
        } };
    });
    afterEach(() => {
        backend.core = core;
        close();
    });

    const recorded = (simulate_window_cycles = 3) =>
        runBuild(config, { logger: quiet, machine_stock: true, stock_detail: "full", simulate_window_cycles }).machine_stock!;
    /** The same stock from an answer that holds the text of every series */
    const asTexts = () => {
        const counted = backend.core;
        backend.core = { run: text => {
            const request = JSON.parse(text) as Request;
            const { stock_held: _, ...members } = request.members!;
            return core.run(JSON.stringify({ ...request, members: { ...members, stock_texts: true } }));
        } };
        try {
            const stock = recorded();
            return stock;
        } finally {
            backend.core = counted;
        }
    };
    const heldRequests = () => requests.filter(it => it.kind === "held_series");
    const runsWithTexts = () => requests.filter(it => it.members?.stock_texts === true);
    /** Makes runs whose recordings are more than the session keeps: a series takes 12 bytes at least where its value changes */
    const dropTheKept = () => {
        const { machines } = recorded(1000);
        const changes = machines[0].crafting_progress.filter((it, tick, progress) => it !== progress[tick - 1]).length;
        // each of another length: the session answers a request it had before without a run
        for (let bytes = 0, more = 1; bytes <= HELD_BYTES; bytes += 12 * changes, more++) recorded(1000 + more);
    };

    it("asks for a series once, when it is read, and reads what the text of the series gives", () => {
        const texts = asTexts();
        const stock = recorded();
        expect(requests.at(-1)!.members).toMatchObject({ stock_held: true });
        expect(heldRequests()).toEqual([]);

        const held = stock.inserters[0].held;
        expect(held).toEqual(texts.inserters[0].held);
        expect(held.some(items => items > 0)).toBe(true);
        expect(heldRequests()).toHaveLength(1);
        expect(stock.inserters[0].held).toEqual(held);
        expect(heldRequests()).toHaveLength(1);

        expect(stock).toEqual(texts);
        const asked = heldRequests().map(it => it.held![1]);
        expect(asked.length).toBeGreaterThan(1);
        expect(new Set(asked).size).toBe(asked.length);
        expect(runsWithTexts()).toEqual([]);
    });

    it("makes the run again, once, for the series of a recording the session has dropped", () => {
        const texts = asTexts();
        const stock = recorded();
        const read_before = stock.inserters[0].held;
        dropTheKept();
        requests.length = 0;

        expect(stock).toEqual(texts);
        expect(stock.inserters[0].held).toEqual(read_before);
        expect(heldRequests()).toHaveLength(1);
        expect(runsWithTexts()).toHaveLength(1);
        expect(requests).toHaveLength(2);
    });

    it("keeps the recordings of two runs apart", () => {
        const short = recorded(1), long = recorded(3);
        expect([long.inserters[0].held.length, short.inserters[0].held.length]).toEqual([long.ticks, short.ticks]);
        expect(long.ticks).toBeGreaterThan(short.ticks);
    });

    it("does not read a series from the job that replaced the one of the run", () => {
        const stock = recorded();
        const read = stock.inserters[0].held;
        close();
        close = openNativeSession();
        recorded();

        expect(stock.inserters[0].held).toEqual(read);
        expect(() => stock.inserters[0].status).toThrow("The simulator job that made this run is gone.");
    });
});
