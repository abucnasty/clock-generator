import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Config } from "../../config";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { quiet } from "../generate-blueprint-test-helpers";
import type { GenerateClockOptions } from "../plan/unclocked-run-types";
import { confirmationIncumbent, costKey, searchesToRun } from "../search";
import * as check from "../trial/selected-clock-check";
import { generateClockAlternatives } from "./alternatives";
import { planClockAlternatives, runClockAlternativeTaskWithParts } from "./alternatives-plan";
import type { ClockAlternativeRun } from "./alternatives-types";

let config: Config;
beforeAll(async () => { config = await loadConfigFromFile(config_paths.ELECTRONIC_CIRCUIT_2_BELT_CHEST); });
afterEach(() => { vi.restoreAllMocks(); });

const generate = (options: GenerateClockOptions = {}) => {
    const result = generateClockAlternatives(config, { logger: quiet, ...options });
    return { selected: result.alternatives[result.selected_index], ids: result.alternatives.map(it => it.id), alternatives: result.alternatives };
};

describe("a clock with more wake-ups than a stable clock on offer", () => {
    it("is not listed, and with check_every_clock it is, below the same selected clock", () => {
        const some = generate();
        const every = generate({ check_every_clock: true });
        const dropped = every.alternatives.filter(it => !some.ids.includes(it.id));
        expect(dropped.length).toBeGreaterThan(0);
        for (const { ranking } of dropped) expect(costKey(ranking)).toBeGreaterThan(costKey(some.selected.ranking));
        expect(some.ids).toEqual(every.ids.filter(id => some.ids.includes(id)));
        expect(some.selected.result.clock_windows).toEqual(every.selected.result.clock_windows);
    });

    it("is listed where the confirmation cut is off", () => {
        expect(generate({ confirmation_cut: false }).ids).toEqual(generate({ check_every_clock: true }).ids);
    });

    it("is checked after all where the check refuses every clock that beat it", () => {
        const checked = check.checkFinishedClock;
        // one clock after another is refused, until `passes` is reached
        const refusing = (options: GenerateClockOptions, passes: number) => {
            const seen: number[] = [];
            vi.spyOn(check, "checkFinishedClock").mockImplementation((build, clock, ...rest) => {
                seen.push(clock.window_cycle_ticks);
                if (seen.length > passes) return checked(build, clock, ...rest);
                return { answer: "falls_short", loss: { start: "full", clock_tick: 0, output_items_per_window_cycle: 0,
                    expected_output_items: clock.expected_output_items, items_per_second: 0, rate_off_target: -1 } };
            });
            const made = generate(options);
            vi.restoreAllMocks();
            return { ...made, seen };
        };
        const { alternatives } = generate({ check_every_clock: true });
        for (let refused = 1; refused < alternatives.length; refused++) {
            const some = refusing({}, refused);
            const every = refusing({ check_every_clock: true }, refused);
            expect(some.seen).toEqual(every.seen);
            expect(some.selected.result.clock_windows).toEqual(every.selected.result.clock_windows);
            expect(some.selected.verdict).toBe("stable");
        }
        // with all but the last refused, every clock was needed
        expect(refusing({}, alternatives.length - 1).ids).toEqual(alternatives.map(it => it.id));
    });

    it("is dropped by a worker's task that is given the clock to beat, which says so", () => {
        const plan = planClockAlternatives(config, { logger: quiet });
        const incumbent = { id: "best", label: "Best", wake_ups_per_minute: 0.001 };
        const search = plan.tasks.find(it => it.id === "derived")!;
        const make = (options: GenerateClockOptions, cut?: { incumbent: typeof incumbent; stable_signatures: string[] }) =>
            runClockAlternativeTaskWithParts(config, plan.context, search.id, { logger: quiet, ...options }, [], cut);
        const cut = { incumbent, stable_signatures: [] };
        const listed = make({}).run!.alternatives[0];
        const dropped = make({}, cut);
        expect(dropped).toMatchObject({ run: null, beaten: listed.ranking.wake_ups_per_minute });
        expect(dropped.composition_parts).toContainEqual(expect.objectContaining({ beaten: true, windows: listed.result.clock_windows }));
        const every = make({ check_every_clock: true }, cut);
        expect(every.beaten).toBeUndefined();
        expect(every.run!.alternatives).toHaveLength(1);
    });

    it("is dropped by Node and by the page's workers alike, from the same search", () => {
        const plan = planClockAlternatives(config, { logger: quiet });
        const tasks = plan.tasks.filter(it => !it.coordinated_sources && !it.region_layer);
        const runs: (ClockAlternativeRun | null)[] = [plan.primary, ...tasks.map(() => null)];
        const beaten: string[] = [];
        const make = (task: typeof tasks[number], incumbent?: ReturnType<typeof confirmationIncumbent>) => {
            const index = 1 + tasks.indexOf(task);
            const known = runs.slice(0, index).flatMap(it => it?.alternatives.length ? [it.signature] : []);
            const made = runClockAlternativeTaskWithParts(config, plan.context, task.id, { logger: quiet }, known, incumbent && { incumbent, stable_signatures: [] });
            runs[index] = made.run;
            if (made.beaten !== undefined) beaten.push(task.id);
        };
        tasks.filter(it => !it.only_when_needed).forEach(it => make(it));
        const incumbent = confirmationIncumbent(runs, it => it.ranking);
        const searches = tasks.filter(it => it.only_when_needed && !it.fallback && !it.wake_less_fallback && !it.deferred_lower_swings);
        // every search has the clock from before the first of them to beat
        searchesToRun(runs, it => it.ranking, searches, plan.context.window_cycle_ticks).forEach(it => make(it, incumbent));
        expect(beaten.length).toBeGreaterThan(0);
        const page = runs.flatMap(it => it?.alternatives ?? []).map(it => it.id);
        const makers = new Set([...plan.primary!.alternatives.map(it => it.maker), ...tasks.map(it => it.id)]);
        const node = generate();
        expect(node.alternatives.filter(it => makers.has(it.maker)).map(it => it.id).sort()).toEqual(page.sort());
        // and Node lists what the page's workers dropped only where every clock is checked
        const every = generate({ check_every_clock: true }).alternatives.map(it => it.maker);
        for (const id of beaten) expect([node.alternatives.some(it => it.maker === id), every.includes(id)]).toEqual([false, true]);
    });

    it("is not dropped where it does not recover, so its maker can make one with fewer wake-ups", async () => {
        // the first clock of Time-Study Windows has 675 wake-ups a minute and does not recover; made again without the confirmation cut it
        // has 32 and is stable, and Coordinated Sources takes its windows for one with 11. Euclidean Swings, made before, has 54
        const drills = await loadConfigFromFile(config_paths.PRODUCTION_SCIENCE_120_TWO_BELTS);
        const { alternatives, selected_index } = generateClockAlternatives(drills, { logger: quiet });
        expect(alternatives.find(it => it.maker === "derived")?.verdict).toBe("stable");
        expect(alternatives[selected_index]).toMatchObject({ id: "coordinated_sources", verdict: "stable" });
    });
});
