import { expect, test } from "vitest";
import { ConfigSchema } from "../../src/config/schema";
import { parseConfig } from "../../src/config/loader";
import { generateClockAlternatives } from "../../src/crafting/alternatives";
import { planClockAlternatives } from "../../src/crafting/alternatives-plan";
import { quiet } from "../../src/crafting/generate-blueprint-test-helpers";
import { outputLinesOfRun } from "../../src/crafting/plan/core-result";
import { currentRunBackend, runBackendCounts } from "../../src/crafting/plan/run-backend";
import { clockOnlyRunOf } from "../../src/crafting/plan/unclocked-run";
import { runBuild, trialRunOf } from "../../src/crafting/plan/unclocked-run-build";
import { withTickLedger, type TickLedgerCount } from "../../src/crafting/tick-ledger";
import { itemRef, recipeRef } from "../../src/data/item-ref";
import { coreMissing } from "./core-backend";

type Request = { members?: Record<string, boolean> };

function gearBuild(copies = 1) {
    const plate = itemRef("iron-plate"), gear = itemRef("iron-gear-wheel");
    const arm = { prototype: "bulk-inserter", quality: "legendary", stack_size: 12 };
    const lane = (ingredient: typeof gear | null) => ({ ingredient, stack_size: 4, lane_end: { kind: "infinite" } });
    const sides = ["left", "right"] as const;
    return ConfigSchema.parse({
        setpoint: { item: gear, items_per_second: 2, copies },
        machines: [{ id: 1, recipe: recipeRef(gear.name), prototype: "assembling-machine-3", crafting_speed: 3, productivity: 0 }],
        belts: [{ id: 1, type: "turbo-transport-belt", lanes: [lane(gear), lane(gear)] }],
        chests: [{ id: 1, type: "infinity-chest", item_filter: [{ item_name: plate, request_count: 100 }] }],
        inserters: [
            { ...arm, id: 1, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 }, filters: [plate] },
            ...sides.map((_, index) => ({
                ...arm, id: index + 2, source: { type: "machine", id: 1 },
                sink: { type: "belt", id: 1 }, filters: [gear],
            })),
        ],
        output_lines: {
            copies, side_loads: [], splitters: [], fallbacks: [],
            lines: sides.flatMap(side => [
                { id: side, length: 256, feeds: `drain/${side}` },
                { id: `drain/${side}`, length: 128, end: "loader" },
            ]),
            drops: Array.from({ length: copies }, (_, at) => sides.map((line, index) => ({ inserter: index + 2, copy: at + 1, entity: null, line, spot: 128 - 64 * at }))).flat(),
            terminal_lanes: sides.map((side, index) => ({ line: `drain/${side}`, belt: 1, lane: index + 1, physical: index + 1 })),
        },
    });
}

/** The requests `work` sends one by one, in order */
function requestsOf(work: (sent: string[]) => void): string[] {
    const core = currentRunBackend()!.core;
    const run = core.run;
    const sent: string[] = [];
    core.run = request => {
        sent.push(request);
        return run(request);
    };
    try {
        work(sent);
    } finally {
        core.run = run;
    }
    return sent;
}

test.skipIf(coreMissing() !== undefined)("a run made without its output lines is made once more when they are first read", async () => {
    const config = await parseConfig(JSON.stringify(gearBuild()));
    const options = { logger: quiet, output_belt: true };
    const lines = outputLinesOfRun(runBuild(config, options));
    expect(lines?.statuses.map(it => [it.inserter, it.status])).toEqual([[2, "graph"], [3, "graph"]]);
    expect(lines!.deliveries.length).toBeGreaterThan(0);

    const answered = runBackendCounts()!.answered.seam;
    const sent = requestsOf(sent => {
        const run = runBuild(config, { ...options, without_output_lines: true });
        const trial = trialRunOf(run), clock_run = clockOnlyRunOf(trial);
        // nobody has read the lines: nothing more is asked
        expect(sent).toHaveLength(1);
        const read = outputLinesOfRun(clock_run);
        expect(read).toEqual(lines);
        expect(sent).toHaveLength(2);
        // the run and what was made from it have them now
        for (const other of [clock_run, trial, run]) expect(outputLinesOfRun(other)).toBe(read);
    });
    expect(sent).toHaveLength(2);
    expect(runBackendCounts()!.answered.seam - answered).toBe(2);
    const [first, second] = sent.map(request => JSON.parse(request) as Request);
    expect(first.members?.output_lines).toBe(false);
    expect(second).toEqual({ ...first, members: { shadow: true, output_lines: true } });

    // a run of one copy has none to ask for where the config states no lines, or the lines of several copies
    const { output_lines: _lines, ...unlined } = config;
    for (const other of [unlined, await parseConfig(JSON.stringify(gearBuild(2)))]) {
        expect(outputLinesOfRun(runBuild(other, options))).toBeUndefined();
        expect(requestsOf(() => {
            expect(outputLinesOfRun(runBuild(other, { ...options, without_output_lines: true }))).toBeUndefined();
        })).toHaveLength(1);
    }
});

test.skipIf(coreMissing() !== undefined)("a generation asks again only for clocks that no check of the lanes gave output lines", async () => {
    const config = await parseConfig(JSON.stringify(gearBuild()));
    let count: TickLedgerCount | undefined;
    const verdicts: string[] = [];
    const sent = requestsOf(() => {
        const { alternatives } = withTickLedger(it => { count = it; }, () => generateClockAlternatives(config, { logger: quiet }));
        verdicts.push(...alternatives.map(it => it.verdict));
    });
    const asked = sent.filter(request => (JSON.parse(request) as Request).members?.output_lines === true);
    // a stable clock has them from the run that checked its lanes; an unstable one is checked no further than its first run
    expect(verdicts).toContain("stable");
    expect(asked.length).toBeGreaterThan(0);
    expect(asked).toHaveLength(verdicts.filter(it => it === "unstable").length);
    // the runs made again have a purpose in the maker log's count of ticks
    expect(count!.rows.length).toBeGreaterThan(0);
    expect(count!.rows.filter(row => row.purpose === "no_purpose")).toEqual([]);
});

test.skipIf(coreMissing() !== undefined)("verdict trials skip output hands and the primary clock still reports them", async () => {
    const config = await parseConfig(JSON.stringify(gearBuild()));
    const core = currentRunBackend()!.core;
    const run = core.run, batch = core.batch;
    const omitted = new Map<string, string>();
    const check = (request: string, response: string) => {
        const parsed = JSON.parse(request) as Request;
        if (parsed.members?.output_lines === false) omitted.set(request, response);
    };
    core.run = request => {
        const response = run(request);
        check(request, response);
        return response;
    };
    if (batch !== undefined) {
        core.batch = requests => {
            const response = batch(requests);
            requests.forEach((request, index) => check(request, response.answers[index]));
            return response;
        };
    }
    try {
        const { primary } = planClockAlternatives(config, { logger: quiet });
        const clock_run = primary?.alternatives[0]?.result.clock_only_run;
        expect(clock_run && outputLinesOfRun(clock_run)?.statuses).toEqual([
            expect.objectContaining({ inserter: 2, status: "graph" }),
            expect.objectContaining({ inserter: 3, status: "graph" }),
        ]);
        let measured_traces = 0;
        let recorded_hands = 0;
        for (const [request, response] of omitted) {
            const parsed = JSON.parse(request) as Request;
            const { output_lines, loop_ledger: _measured_work, ...measured } = JSON.parse(run(JSON.stringify({
                ...parsed, members: { ...parsed.members, output_lines: true },
            })));
            if (output_lines !== undefined) {
                measured_traces++;
                recorded_hands += output_lines.hands.length;
            }
            const { loop_ledger: _original_work, ...original } = JSON.parse(response);
            expect(original).toStrictEqual(measured);
        }
        expect(measured_traces).toBeGreaterThan(1);
        expect(recorded_hands).toBeGreaterThan(0);
    } finally {
        core.run = run;
        core.batch = batch;
    }
});
