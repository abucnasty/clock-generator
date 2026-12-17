import { expect, it } from "vitest";
import { reportObservedWindowCycleLimit } from "./alternatives";
import { withMakerLog, type MakerLogEvent } from "./maker-log";
import type { NotMadeClock } from "./why-not-stable";

// What a generation reports of the two observed-window makers when the primary's window cycle is over the limit. That the generation
// reaches it on utility science 320 (a 5,184-tick primary) is a per-job check of the record (tests/game/builds/job-checks/samples.ts)
it("logs, calls back and gives the maker-log event of both observed-window makers left out by a long window cycle", () => {
    const makers = [{ id: "derived", label: "Time-Study Windows" }, { id: "uneven-output", label: "Moved Output Swing" }];
    const logs: string[] = [];
    const callbacks: NotMadeClock[] = [];
    const events: MakerLogEvent[] = [];
    const quiet = { log: (message: string) => { logs.push(message); }, info() { }, warn() { }, error() { }, debug() { } };
    withMakerLog(event => events.push(event), () => reportObservedWindowCycleLimit(5_184, quiet, entry => callbacks.push(entry)));

    const reason = "The primary clock's 5,184-tick window cycle exceeds the 2,400-tick limit.";
    expect(callbacks).toEqual(makers.map(maker => ({ ...maker, reason })));
    expect(events.filter(event => event.event === "not_made")).toEqual(makers.map(({ id }) => ({
        event: "not_made", id, reason: { code: "observed_window_cycle_limit", window_cycle_ticks: 5_184, limit_ticks: 2_400 },
    })));
    for (const { label } of makers) {
        expect(logs.filter(message => message.includes(label) && /2,400.+limit/i.test(message))).toHaveLength(1);
    }
});
