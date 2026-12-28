// The compact members of an answer (`line_events`, `flat_copies`, `copies_belt`, `flat_drops`: contracts/request.rs) read against
// the whole ones on real runs: each run that a judged clock asks for is asked again without them, on a job of its own that gets the
// same requests in the same order. All that the readers take from the two has to be the same, and all else in the answers too, the
// loop ledger included, which shows that both jobs kept the same warm-ups and answers.
import { isDeepStrictEqual } from 'node:util';
import { expect, test } from 'vitest';
import type { Config } from '../../src/config/schema';
import type { OutputLines } from '../../src/config/output-lines';
import { quiet } from '../../src/crafting/generate-blueprint-test-helpers';
import { aloneReadOf, copiesTakesOf, outputBeltOf, outputLinesEvidenceOf, queuedHandsOf } from '../../src/crafting/plan/core-result';
import { currentRunBackend } from '../../src/crafting/plan/run-backend';
import { judgeSharedLanes, ladderInputsOf } from '../../src/crafting/shared-lanes/shared-lane-verdict';
import { sharedLaneRunsOf } from '../../src/crafting/shared-lanes/shared-lane-layout';
import { copiesSpanOf } from '../../src/crafting/shared-lanes/shared-lane-verdict-runs';
import type { ItemRef } from '../../src/data/item-ref';
import { loadCore, openCoreJob } from '../../src/node';
import { automationRow } from '../../src/test-data/automation-row';
import { coreAddonFile } from './core-backend';

type Request = { config: string; options: string; copies?: string; members: Record<string, boolean> };
interface Asked { request: Request; compact: any; whole: any }

const COMPACT = ['line_events', 'flat_copies', 'copies_belt', 'flat_drops'];
const withoutCompact = (request: Request): Request =>
    ({ ...request, members: Object.fromEntries(Object.entries(request.members).filter(([name]) => !COMPACT.includes(name))) });

/** The runs that `work` asks for with a compact member, each with its answer and the one without */
function askedBothWays(work: () => void): Asked[] {
    const backend = currentRunBackend()!;
    const original = backend.core;
    const [compact_job, whole_job] = [openCoreJob(loadCore(coreAddonFile())), openCoreJob(loadCore(coreAddonFile()))];
    const asked: Asked[] = [];
    backend.core = { run: text => {
        const answer = compact_job.call.run(text);
        const request: Request = { members: {}, ...JSON.parse(text) };
        const whole = whole_job.call.run(JSON.stringify(withoutCompact(request)));
        if (COMPACT.some(name => request.members[name])) asked.push({ request, compact: JSON.parse(answer), whole: JSON.parse(whole) });
        return answer;
    } };
    try {
        work();
    } finally {
        backend.core = original;
        compact_job.close();
        whole_job.close();
    }
    return asked;
}

const OUTPUT_INSERTERS = [2, 4, 6];
const MACHINES = 3, PITCH = 9, TILE = 256;

/** Two copies of three assemblers. Each copy's output side-loads onto one line, which takes less than both make: hands wait there */
function mergingLines() {
    const buffer = MACHINES * PITCH * TILE;
    return {
        lines: [
            ...[1, 2].map(copy => ({ id: `buffer ${copy}`, length: buffer })),
            { id: 'line 1', length: TILE, feeds: 'line 2' },
            { id: 'line 2', length: TILE, feeds: 'drain' },
            { id: 'drain', length: 128, end: 'loader' },
        ],
        side_loads: [1, 2].map(copy => ({ sender: `buffer ${copy}`, receiver: `line ${copy}`, side: 'downstream' as const, onto: 'belt' as const })),
        splitters: [],
        drops: [1, 2].flatMap(copy => OUTPUT_INSERTERS.map((inserter, place) =>
            ({ inserter, copy, entity: null, line: `buffer ${copy}`, spot: buffer - TILE / 2 - place * PITCH * TILE }))),
        terminal_lanes: [{ line: 'drain', belt: 2, lane: 1, physical: 1 }],
        copies: 2,
        fallbacks: [],
    } satisfies OutputLines;
}

function twoCopies(output_lines?: OutputLines): Config {
    const row = automationRow({ machines: MACHINES, pitch: PITCH, copies: 2, copy_offset: { x: MACHINES * PITCH, y: 0 }, items_per_second: 160,
        input: { belt: 'turbo-transport-belt', lane_end: 'infinite' } });
    return { ...row, overrides: { terminal_swing_count: 1 }, ...(output_lines && { output_lines }) } as Config;
}

const WINDOW_CYCLE = 72;
const windows = Object.fromEntries([
    ...[1, 3, 5].map(id => [`inserter:${id}`, [{ start: 1, end: 24 }]] as const),
    ...OUTPUT_INSERTERS.map(id => [`inserter:${id}`, [{ start: 0, end: 3 }, { start: 36, end: 39 }]] as const),
]);

/** `toStrictEqual`, whose own comparison is slow, asked only for values that differ: it then says where */
function expectSame(compact: unknown, whole: unknown) {
    if (!isDeepStrictEqual(compact, whole)) expect(compact).toStrictEqual(whole);
}

/** The pairs of output lines that read the same: several runs give the same pair, and one reading of it says all */
const same_lines = new Set<string>();

/** Both readings of the output lines, over windows that begin and end at, before and after the hands' own events */
function expectSameLines(compact: any, whole: any) {
    const pair = JSON.stringify([compact, whole]);
    if (same_lines.has(pair)) return;
    expect(compact.window).toEqual(whole.window);
    const to = whole.window[1];
    const ticks: number[] = whole.hands.flatMap((hand: any) => [hand.arrival, hand.last, hand.queued, hand.held, hand.crossed,
        ...hand.stacks.flatMap((stack: any) => [stack.put, stack.merged])]).filter((tick: number | null) => tick !== null);
    const cuts = [...new Set([0, 1, to, ...ticks.flatMap(tick => [tick, tick + 1])])].filter(tick => tick <= to).sort((a, b) => a - b);
    // every early cut (no hand yet, one hand), and of the later ones a spread
    const read = cuts.filter((_, at) => at < 20 || at % 97 === 0 || at === cuts.length - 1);
    const reading = { infer_misses_from_waits: true, rateOf: () => ({ items_per_second: 26, hand: 16 }) };
    for (const cut of read) {
        expectSame(queuedHandsOf(compact, cut), queuedHandsOf(whole, cut));
        for (const from of [0, Math.floor(cut / 2), cut]) {
            expectSame(outputLinesEvidenceOf(compact, [from, cut], reading), outputLinesEvidenceOf(whole, [from, cut], reading));
        }
    }
    same_lines.add(pair);
}

/** The drops of the inserters named, their hands for each of the items included */
const aloneOf = (answer: any, ids: string[], items: ItemRef[]) => {
    const { recorders, last_tick, handOf } = aloneReadOf(answer, ids, ids);
    return { recorders, last_tick, hands: ids.map(id => items.map(item => handOf(id, item))) };
};
/** The belt's hands in place of the reading's functions */
const takesOf = (copies: any) => {
    const { output_belt, ...taken } = copiesTakesOf(copies);
    return { ...taken, output_belt: output_belt?.hands };
};

function expectSameValues({ request, compact, whole }: Asked) {
    expect(compact.ok).toBe(true);
    const { copies, output_lines, drops, ...rest } = compact;
    const { copies: whole_copies, output_lines: whole_lines, drops: whole_drops, ...whole_rest } = whole;
    expect(rest).toEqual(whole_rest);
    expect([copies, output_lines, drops].map(it => it === undefined)).toEqual([whole_copies, whole_lines, whole_drops].map(it => it === undefined));
    if (whole_drops !== undefined) {
        const ids = whole_drops.map((row: any) => row.id), items = whole_drops[0].hand_sizes.map(([item]: [ItemRef]) => item);
        expect(aloneOf(compact, ids, items)).toStrictEqual(aloneOf(whole, ids, items));
    }
    if (whole_lines !== undefined && request.members.line_events) expectSameLines(output_lines, whole_lines);
    if (whole_copies === undefined) return;
    if (request.members.copies_belt) {
        expect(Object.keys(copies)).toEqual(whole_copies.output_belt === undefined ? [] : ['output_belt']);
        if (whole_copies.output_belt !== undefined) expect(outputBeltOf(copies.output_belt).hands).toStrictEqual(outputBeltOf(whole_copies.output_belt).hands);
    } else {
        expect(takesOf(copies)).toStrictEqual(takesOf(whole_copies));
        expect(copies.run_last_tick).toBe(whole_copies.run_last_tick);
    }
}

test.each([
    ['output lines whose hands wait at a merge', mergingLines(), ['line_events', 'flat_copies', 'copies_belt', 'flat_drops']],
    ['no output lines', undefined, ['flat_copies', 'flat_drops']],
] as const)('a judged clock of two copies on a shared lane reads the same from compact answers: %s', (_name, lines, members) => {
    const asked = askedBothWays(() => {
        for (const by_rate of [false, true]) judgeSharedLanes(twoCopies(lines), windows, WINDOW_CYCLE, quiet, { by_rate });
    });
    expect([...new Set(asked.flatMap(({ request }) => COMPACT.filter(name => request.members[name])))].sort()).toEqual([...members].sort());
    asked.forEach(expectSameValues);
    // the runs hold what the forms differ in: hands taken from the shared lane, ticks stopped, and with the lines
    // hands held at a merge and hands still in their queue at the end
    const read = asked.filter(it => it.request.members.flat_copies).map(it => it.whole);
    expect(read.some(answer => answer.copies.taker_hands.some(([, hands]: [string, unknown[]]) => hands.length > 0))).toBe(true);
    expect(read.some(answer => answer.copies.stops.some((stop: any) => stop.stopped.length > 0))).toBe(true);
    if (lines !== undefined) {
        const hands = read.flatMap(answer => answer.output_lines?.hands ?? []);
        expect(hands.some(hand => hand.held !== null && hand.crossed !== null)).toBe(true);
        expect(hands.some(hand => hand.queued !== null && hand.crossed === null)).toBe(true);
    }
});

test('lines that no run installs give no hand in either form', () => {
    const lines = mergingLines();
    const unended = { ...lines, lines: lines.lines.map(line => ({ ...line, end: undefined })) };
    const config = twoCopies(unended);
    const input = ladderInputsOf(config, windows, WINDOW_CYCLE);
    const asked = askedBothWays(() => {
        copiesSpanOf(config, sharedLaneRunsOf(config).readings[0].layouts[0], input.windows, WINDOW_CYCLE, input.window_cycles, quiet, input.ends);
    });
    expect(asked).toHaveLength(1);
    expect(asked[0].whole.output_lines.hands).toEqual([]);
    expect(asked[0].compact.output_lines.events).toEqual([]);
    asked.forEach(expectSameValues);
});

test('a run from a kept warm-up reads the same in both forms, whichever of them made the warm-up', () => {
    const [{ request }] = askedBothWays(() => {
        const config = twoCopies(mergingLines());
        const input = ladderInputsOf(config, windows, WINDOW_CYCLE);
        copiesSpanOf(config, sharedLaneRunsOf(config).readings[0].layouts[0], input.windows, WINDOW_CYCLE, input.window_cycles, quiet, input.ends);
    });
    const [compact_text, whole_text] = [JSON.stringify(request), JSON.stringify(withoutCompact(request))];
    const both = (first: string, second: string) => {
        const job = openCoreJob(loadCore(coreAddonFile()));
        try {
            return [first, second].map(text => JSON.parse(job.call.run(text)));
        } finally {
            job.close();
        }
    };
    const [compact, whole_after] = both(compact_text, whole_text);
    const [whole, compact_after] = both(whole_text, compact_text);
    for (const [made, reused] of [[compact, whole_after], [whole, compact_after]]) {
        expect(made.loop_ledger.warm_up.warmup_reused).toBeUndefined();
        expect(reused.loop_ledger.warm_up.warmup_reused).toBe(made.loop_ledger.warm_up.stepped);
    }
    expectSameValues({ request, compact, whole });
    expectSameValues({ request, compact: compact_after, whole: whole_after });
    expectSameValues({ request, compact: { ...compact_after, loop_ledger: compact.loop_ledger }, whole });
});
