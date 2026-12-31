import { expect, it, vi } from "vitest";
import { openNativeSession } from "../../node";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { gearsOfThree } from "../../../tests/configs/gears-of-three";
import { generateClockAlternatives } from "../../index";
import { generateQuietClockAlternatives } from "../alternatives/alternatives";
import { CHECK_SELECTED_LABEL } from "../search";
import * as generation from "../generate/generate-clock";
import { quiet } from "../generate-blueprint-test-helpers";
import { withMakerLog, type MakerLogEvent } from "../run-log/maker-log";
import type { GenerateClockOptions, GenerationProgress } from "../plan/unclocked-run-types";
import { observeFills, type FillReport } from "../generate/fill-report";
import { withRunMemo } from "../plan/run-memo";
import { withTickLedger, type TickLedgerCount } from "../run-log/tick-ledger";
import { leaveOutBackwardScheduling } from "../../../tests/crafting/backward-scheduling-test-helpers";

// these tests are of the strategies that run before it
leaveOutBackwardScheduling();

const shiftedWorkOf = (ledger: TickLedgerCount) => ledger.rows
    .filter(row => row.purpose === "start_phase")
    .map(({ loop, runs, ticks }) => ({ loop, runs, ticks }));

it("keeps the better ghost wakeup retry without repeating the losing trial's shifted start", async () => {
    const config = await loadConfigFromFile(config_paths.ELECTRIC_FURNACE_20);
    // Euclidean Swings alone, as the quiet generation makes it
    const generate = (progressIsUnobserved: () => boolean) => {
        let ledger: TickLedgerCount | undefined;
        const events: MakerLogEvent[] = [];
        const close = openNativeSession();
        try {
            const result = withTickLedger(count => { ledger = count; }, () => withMakerLog(event => { events.push(event); },
                () => withRunMemo(() => generation.generateClockWithSwingBackoff(config, { logger: quiet, verify_as_built: true, fractional_swings: true },
                    (given, options) => generation.generateClockForQuietFractionalAlternative(given, options, progressIsUnobserved)))));
            return { result, events, work: shiftedWorkOf(ledger!), memo_hits: ledger!.memo_hits };
        } finally {
            close();
        }
    };

    // The fill observer is the ordinary way to request every fill, including a losing attempt's.
    const fills: FillReport[] = [];
    const stopObserving = observeFills(report => { fills.push(report); });
    let observed: ReturnType<typeof generate>;
    try {
        observed = generate(() => true);
    } finally {
        stopObserving();
    }
    const unobserved = generate(() => true);

    expect(fills.length).toBeGreaterThan(0);
    // the windows of one of the two shaped inserters are kept, those of the other wake no fewer
    expect(unobserved.result.ghost_wakeup_windows?.map(it => it.inserter_id)).toEqual(["inserter:2", "inserter:2"]);
    expect(unobserved.result).toEqual(observed.result);
    // but for the seconds, which no two runs share
    const untimed = (events: MakerLogEvent[]) => events.filter(event => event.event !== "seconds");
    expect(untimed(unobserved.events).length).toBeGreaterThan(0);
    expect(untimed(unobserved.events)).toEqual(untimed(observed.events));
    expect(unobserved.memo_hits).toEqual(observed.memo_hits);
    expect(observed.work).toEqual([
        { loop: "prepare_step", runs: 48, ticks: 736 },
        { loop: "warmup_step", runs: 24, ticks: 198_720 },
        { loop: "simulate_step", runs: 24, ticks: 19_872 },
    ]);
    // The fill observer causes one extra request, which reuses a completed native answer.
    expect(unobserved.work).toEqual([
        { loop: "prepare_step", runs: 46, ticks: 736 },
        { loop: "warmup_step", runs: 23, ticks: 198_720 },
        { loop: "simulate_step", runs: 23, ticks: 19_872 },
    ]);

    // progress asked for after the first check and before the retries: every start is run and reported again
    let asked = 0;
    const late = generate(() => asked++ === 0);
    expect(asked).toBeGreaterThan(1);
    expect(late.work).toEqual(observed.work);
    expect(late.result).toEqual(observed.result);
});

it("makes Euclidean Swings with the quiet retry only where the generation owns its options", async () => {
    const config = await gearsOfThree();
    const make = vi.spyOn(generation, "generateClockForQuietFractionalAlternative");
    try {
        generateQuietClockAlternatives(config);
        expect(make.mock.calls.length).toBeGreaterThan(0);
        for (const [, , progressIsUnobserved] of make.mock.calls) expect(progressIsUnobserved()).toBe(true);
        make.mockClear();
        generateClockAlternatives(config, { logger: quiet });
        expect(make).not.toHaveBeenCalled();
    } finally {
        make.mockRestore();
    }
});

const isGhostRound = (report: GenerationProgress) => report.step === "Euclidean Swings" && report.detail?.startsWith("Ghost round 1") === true;

it("reports every shifted start to a callback supplied by the options object", async () => {
    const config = await gearsOfThree();
    const reports: GenerationProgress[] = [];
    const report = (progress: GenerationProgress) => { reports.push(progress); };
    const options = new Proxy({ logger: quiet }, {
        get(target, key, receiver) {
            return key === "onProgress" ? report : Reflect.get(target, key, receiver);
        },
    });
    generateClockAlternatives(config, options);
    expect(reports.filter(it => it.step !== CHECK_SELECTED_LABEL)).toHaveLength(37);
    expect(reports.filter(it => it.step === CHECK_SELECTED_LABEL)).toHaveLength(1);
    expect(reports.filter(it => isGhostRound(it) && it.detail!.endsWith("Checking clock-only output, clock start 2/12"))).toHaveLength(1);
    expect(reports.at(-1)?.step).toBe("Done");
});

it("reports shifted starts to a progress callback registered during generation", async () => {
    const config = await gearsOfThree();
    // the generation with a callback from the start: at which fill its ghost round begins
    const all: GenerationProgress[] = [];
    let fills = 0, round_at_fill = 0;
    const stopCounting = observeFills(() => { fills++; });
    try {
        generateClockAlternatives(config, { logger: quiet, onProgress: progress => {
            if (round_at_fill === 0 && isGhostRound(progress)) round_at_fill = fills;
            all.push(progress);
        } });
    } finally {
        stopCounting();
    }
    expect(round_at_fill).toBeGreaterThan(0);

    const late: GenerationProgress[] = [];
    const options: GenerateClockOptions = { logger: quiet };
    fills = 0;
    const stopObserving = observeFills(() => {
        if (++fills !== round_at_fill) return;
        options.onProgress = progress => { late.push(progress); };
        stopObserving();
    });
    try {
        generateClockAlternatives(config, options);
    } finally {
        stopObserving();
    }
    expect(late.length).toBeGreaterThan(0);
    expect(late.length).toBeLessThan(all.length);
    expect(late.some(isGhostRound)).toBe(true);
    expect(late).toEqual(all.slice(-late.length));
});
