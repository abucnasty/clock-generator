import { expect, it } from "vitest";
import { openNativeSession } from "../core-node";
import { config_paths } from "../config/config-paths";
import { loadConfigFromFile } from "../config/loader";
import { generateClockAlternatives } from "../index";
import { generateQuietClockAlternatives } from "./alternatives";
import { quiet } from "./generate-blueprint-test-helpers";
import { withMakerLog, type MakerLogEvent } from "./maker-log";
import type { GenerateClockOptions, GenerationProgress } from "./plan/unclocked-run-types";
import { observeFills, type FillReport } from "./fill-report";
import { withTickLedger, type TickLedgerCount } from "./tick-ledger";

const shiftedWorkOf = (ledger: TickLedgerCount) => ledger.rows
    .filter(row => row.maker === "fractional" && row.purpose === "start_phase")
    .map(({ loop, runs, ticks }) => ({ loop, runs, ticks }));

it("keeps the better ghost wakeup retry in the quiet listing without repeating the losing trial's shifted start", async () => {
    const config = await loadConfigFromFile(config_paths.ELECTRIC_FURNACE_20);
    const generate = () => {
        const events: MakerLogEvent[] = [];
        let ledger: TickLedgerCount | undefined;
        const close = openNativeSession();
        try {
            const result = withTickLedger(count => { ledger = count; }, () => withMakerLog(
                event => { if (event.event !== "seconds") events.push(event); },
                () => generateQuietClockAlternatives(config),
            ));
            return { result, events, ledger: ledger! };
        } finally {
            close();
        }
    };

    // The fill observer is the ordinary way to request every fill, including a losing attempt's.
    const fills: FillReport[] = [];
    const stopObserving = observeFills(report => { fills.push(report); });
    let observed: ReturnType<typeof generate>;
    try {
        observed = generate();
    } finally {
        stopObserving();
    }
    const unobserved = generate();

    expect(fills.length).toBeGreaterThan(0);
    expect(unobserved.result).toEqual(observed.result);
    expect(unobserved.events).toEqual(observed.events);
    expect(unobserved.ledger.memo_hits).toEqual(observed.ledger.memo_hits);
    expect(shiftedWorkOf(observed.ledger)).toEqual([
        { loop: "prepare_step", runs: 48, ticks: 736 },
        { loop: "warmup_step", runs: 24, ticks: 198_720 },
        { loop: "simulate_step", runs: 24, ticks: 19_872 },
    ]);
    // The fill observer causes one extra request, which reuses a completed native answer.
    expect(shiftedWorkOf(unobserved.ledger)).toEqual([
        { loop: "prepare_step", runs: 46, ticks: 736 },
        { loop: "warmup_step", runs: 23, ticks: 198_720 },
        { loop: "simulate_step", runs: 23, ticks: 19_872 },
    ]);
});

it("reports every shifted start to a callback supplied by the options object", async () => {
    const config = await loadConfigFromFile(config_paths.ELECTRIC_FURNACE_20);
    const reports: GenerationProgress[] = [];
    const report = (progress: GenerationProgress) => { reports.push(progress); };
    const options = new Proxy({ logger: quiet }, {
        get(target, key, receiver) {
            return key === "onProgress" ? report : Reflect.get(target, key, receiver);
        },
    });
    generateClockAlternatives(config, options);
    // The LCM 18 repeat adds 16 progress reports after the Euclidean Swings checks.
    expect(reports).toHaveLength(84);
    expect(reports.at(-1)?.step).toBe("Done");
});

it("reports shifted starts to a progress callback registered during generation", async () => {
    const config = await loadConfigFromFile(config_paths.ELECTRIC_FURNACE_20);
    const reports: GenerationProgress[] = [];
    const options: GenerateClockOptions = { logger: quiet };
    let fills = 0;
    // The three Takt hand-validation replays precede Euclidean Swings. Register at its first fill.
    const stopObserving = observeFills(() => {
        if (++fills !== 53) return;
        options.onProgress = progress => { reports.push(progress); };
        stopObserving();
    });
    try {
        generateClockAlternatives(config, options);
    } finally {
        stopObserving();
    }
    expect(reports).toHaveLength(40);
    expect(reports[0]).toMatchObject({ step: "Euclidean Swings", detail: expect.stringContaining("Ghost round 1") });
    expect(reports.filter(report => report.step === "Euclidean Swings"
        // the ghost rounds' checks say which round they belong to before the check's own caption
        && report.detail?.endsWith("Checking clock-only output, clock start 2/12") === true))
        .toHaveLength(3);
});
