import { afterEach, expect, it, vi } from "vitest";
import type { Config } from "../../config";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { withoutOutsideSupply } from "../../config/outside-supply";
import { buildFeeders, withBuildFeeders } from "../shared-lanes/copies-verdict";
import { quiet } from "../generate-blueprint-test-helpers";
import { withTickLedger, type TickLedgerCount } from "../run-log/tick-ledger";
import * as check from "../trial/selected-clock-check";
import { generateClockAlternatives } from "./alternatives";
import { runCheckSelectedTask } from "./selected-check-task";

afterEach(() => { vi.restoreAllMocks(); });

it("checks the clock on the build without its outside supply, in a generation and as a worker's task", async () => {
    const given = await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_240);
    const clocked = withoutOutsideSupply(given);
    expect(clocked.inserters.length).toBeLessThan(given.inserters.length);
    const calls: { config: Config; clock: check.FinishedClock; answer: check.SelectedClockCheck }[] = [];
    const checked = check.checkFinishedClock;
    vi.spyOn(check, "checkFinishedClock").mockImplementation((config, clock, ...rest) => {
        const answer = checked(config, clock, ...rest);
        calls.push({ config, clock, answer });
        return answer;
    });
    const { alternatives, selected_index } = generateClockAlternatives(given, { logger: quiet });
    const clock = check.finishedClockOf(alternatives[selected_index])!;
    // the clock selected before Backward Scheduling, then the one selected with its clocks
    expect(calls).toMatchObject([{ answer: { answer: "holds" } }, { clock, answer: { answer: "holds" } }]);
    expect(runCheckSelectedTask(given, clock, { logger: quiet })).toEqual(calls[1].answer);
    expect(calls.map(it => it.config)).toEqual([clocked, clocked, clocked]);
    // feeders set around the check do not reach its runs
    const counted = () => {
        const ledgers: TickLedgerCount[] = [];
        const answer = withTickLedger(count => { ledgers.push(count); }, () => checked(clocked, clock, quiet));
        return { answer, rows: ledgers.flatMap(it => it.rows) };
    };
    const alone = counted();
    expect(alone.rows.length).toBeGreaterThan(0);
    expect(withBuildFeeders(given, () => {
        expect(buildFeeders()).toBeDefined();
        return counted();
    })).toEqual(alone);
});
