import {expect, it} from "vitest";
import {loadConfigFromFile} from "../../config/loader";
import {config_paths} from "../../config/config-paths";
import {quiet, withSearches, SEARCH_MAKERS} from "../generate-blueprint-test-helpers";
import {planClockAlternatives, runClockAlternativeTask} from "../alternatives/alternatives-plan";
import {combineClockAlternativeRuns, eachRun} from "../search";

// The logistic science sample (LOGISTIC_SCIENCE_240) as it is, with the belt its clocks are made for, is a job of the record, with its checks
// (tests/game/builds/job-checks/samples.ts); here the batched clock and the clocks of the four searches, ranked together.
it("keeps the batched clock of logistic science that beats every clock the searches find", async () => {
    const config = withSearches(await loadConfigFromFile(config_paths.LOGISTIC_SCIENCE_240));
    // asked for, the searches are tasks like the others and wait for nothing
    const {primary, context, tasks} = planClockAlternatives(config, {logger: quiet});
    expect(tasks.filter(task => SEARCH_MAKERS.includes(task.id) && !task.only_when_needed).map(task => task.id)).toEqual(SEARCH_MAKERS);
    const clocks = [...eachRun([primary, ...SEARCH_MAKERS.map(id => runClockAlternativeTask(config, context, id, {logger: quiet}))])].flatMap(run => run.alternatives);
    // the other two searches find no clock for this build; full-hand output swings finds one on the 4-swing plan
    expect(clocks.map(it => it.maker)).toEqual(["planned-belt-slack", "derived", "full-hand"]);
    // the 4-swing clock, its two pickup windows a window cycle with the belt pickup slack inside them, wakes 20.6 a minute, no more
    // than any clock the searches find (derived 102.9)
    const {selected_index} = combineClockAlternativeRuns([{signature: "", alternatives: clocks}], it => it.ranking);
    const selected = clocks[selected_index];
    expect(selected.maker).toBe("planned-belt-slack");
    expect(selected.verdict).toBe("stable");
    expect(selected.assessment.wake_ups_per_minute!).toBeCloseTo(20.454545454545453, 1);
});
