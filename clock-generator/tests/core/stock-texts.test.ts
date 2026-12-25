// The stock of a run with each series as a text (the member `stock_texts`: clock-generator-core contracts/response/stock.rs), which
// is parsed at the series' first read, against the same recording in the forms that are read at once: every series has to be the same.
import { expect, test } from 'vitest';
import { config_paths } from '../../src/config/config-paths';
import { loadConfigFromFile } from '../../src/config/loader';
import { windowMap } from '../../src/crafting/installation';
import { quiet } from '../../src/crafting/generate-blueprint-test-helpers';
import type { StockDetail, StockRecording } from '../../src/crafting/machine-stock';
import { decoded, membersAsked, verifiedStockOf } from '../../src/crafting/plan/core-result-stock';
import { currentRunBackend, SimulatorExecutionError } from '../../src/crafting/plan/run-backend';
import { runBuild } from '../../src/crafting/plan/unclocked-run-build';
import { FREE_RUNNING_CHECK_TICKS, longRunInputsOf, longRunOfFreeRunningBuild } from '../../src/crafting/trial-long-run';
import { loadCore, openCoreJob } from '../../src/node';
import { recordedClockOf } from '../configs/recorded-clock';
import { coreAddonFile } from './core-backend';

const FORMS = {
    texts: { stock_periods: true, stock_texts: true },
    periods: { stock_periods: true },
    runs: { stock_runs: true },
    whole: {},
};

/** The first long run of a recorded clock, its stock in every form */
async function recordingOf(name: keyof typeof config_paths, detail: StockDetail): Promise<Record<keyof typeof FORMS, any>> {
    const { windows, window_cycle_ticks } = recordedClockOf(`config-${name}`);
    const config = await loadConfigFromFile(config_paths[name]);
    const backend = currentRunBackend()!;
    const original = backend.core;
    const requests: any[] = [];
    backend.core = { run: text => { requests.push(JSON.parse(text)); return original.run(text); } };
    try {
        longRunOfFreeRunningBuild(config, windowMap(windows), window_cycle_ticks, 1, quiet, FREE_RUNNING_CHECK_TICKS, {}, detail);
    } finally { backend.core = original; }
    const request = requests.find(it => it.members?.stock);
    const job = openCoreJob(loadCore(coreAddonFile()));
    try {
        const stocks = Object.entries(FORMS).map(([form, members]) => {
            const answer = JSON.parse(job.call.run(JSON.stringify({ ...request, members: { stock: true, ...members } })));
            expect(answer.refused).toBeUndefined();
            return [form, answer.stock];
        });
        return Object.fromEntries(stocks);
    } finally { job.close(); }
}

/** The reads of every series of a recording by their names, none of them made yet. Without a name it reads the member as it is. */
function readsOf(stock: StockRecording): Map<string, () => unknown> {
    const reads = new Map<string, () => unknown>();
    for (const machine of stock.machines) {
        for (const side of ['inputs', 'outputs'] as const) {
            machine[side].forEach((row, at) => reads.set(`${machine.machine_id} ${side} ${at} ${JSON.stringify(row.item)}`, () => row.series));
        }
    }
    for (const [entity, id] of [...stock.machines.map(it => [it, it.machine_id] as const), ...stock.inserters.map(it => [it, it.inserter_id] as const)]) {
        for (const key of Object.keys(entity)) {
            if (key !== 'inputs' && key !== 'outputs') reads.set(`${id} ${key}`, () => entity[key as keyof typeof entity]);
        }
    }
    return reads;
}

const valuesOf = (stock: StockRecording) => new Map([...readsOf(stock)].map(([name, read]) => [name, read()]));

/** The texts of the series of an answer's stock, by the member each is of */
function textsOf(stock: any): [string, string][] {
    return [...stock.machines, ...stock.inserters].flatMap((entity: any) => Object.entries(entity).flatMap(([key, member]): [string, unknown][] =>
        Array.isArray(member) ? member.map(row => [key, row.series]) : member === null || ['machine_id', 'recipe', 'inserter_id'].includes(key) ? [] : [[key, member]]))
        .map(([key, text]) => { expect(text, key).toBeTypeOf('string'); return [key, text as string]; });
}

test('a host that takes the periodic form is sent the texts', () => {
    expect(membersAsked({ machine_stock: true }, false, true)).toMatchObject({ stock: true, ...FORMS.texts });
    expect(membersAsked({ machine_stock: true }, false, false)).not.toHaveProperty('stock_texts');
});

const MACHINE = ['status', 'products_finished', 'crafts_started', 'crafting_progress', 'bonus_progress'];
const INSERTER = ['held', 'held_item', 'factorio_state', 'at_pickup'];

test.each<[keyof typeof config_paths, StockDetail, string[]]>([
    ['AUTOMATION_SCIENCE_240', 'full', ['inputs', 'outputs', ...MACHINE, ...INSERTER]],
    ['AGRICULTURAL_SCIENCE_250', 'full', ['inputs', 'outputs', 'fuel', 'fuel_taken', 'fuel_put_in', ...MACHINE, ...INSERTER]],
    ['IRON_ORE_VOIDER_400_EXACT_SPEED', 'wake-ups', ['results_placed']],
    ['INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK', 'hand-items', ['held', 'held_item']],
])('every series read from its text is the series of the other forms: %s, %s', async (name, detail, expected_members) => {
    const { texts, periods, runs, whole } = await recordingOf(name, detail);
    // the recording has what the case is for: these members, a series that repeats and an empty one
    const series = textsOf(texts).map(([key, text]) => ({ key, series: JSON.parse(text) }));
    expect([...new Set(series.filter(it => it.series.length > 0).map(it => it.key))]).toEqual(expect.arrayContaining(expected_members));
    expect(series.some(it => it.series[2] > 1)).toBe(true);
    if (detail !== 'full') expect(series.some(it => it.series.length === 0)).toBe(true);

    const { ticks } = texts;
    for (const through of [undefined, ticks, ticks - 1, Math.floor(ticks / 3), 1]) {
        const want = valuesOf(verifiedStockOf(periods, through));
        expect(want.size).toBeGreaterThan(0);
        const late = verifiedStockOf(texts, through);
        expect({ ...late, machines: [], inserters: [] }).toEqual({ ...verifiedStockOf(periods, through), machines: [], inserters: [] });
        const got = valuesOf(late);
        expect(got).toStrictEqual(want);
        expect(valuesOf(verifiedStockOf(runs, through))).toStrictEqual(want);
        // another order of reading, and every series twice
        const reads = [...readsOf(verifiedStockOf(texts, through))].reverse();
        for (const [key, read] of reads) {
            const first = read();
            expect(first, key).toStrictEqual(want.get(key));
            expect(read(), key).toBe(first);
        }
        for (const [key, read] of reads.filter((_, at) => at % 3 === 0)) expect(read(), key).toStrictEqual(want.get(key));
    }
    // the ordinary form, which has every tick's value written out
    const late = verifiedStockOf(texts);
    const ordinary = decoded(whole) as StockRecording;
    for (const [got, want] of [[late.machines, ordinary.machines], [late.inserters, ordinary.inserters]] as const) {
        expect(got.length).toBe(want.length);
        want.forEach((entity: any, at) => {
            for (const [key, value] of Object.entries(entity)) {
                // a recording of the hands alone refuses to give its inserters' states, whatever the form
                if (detail !== 'hand-items' || key === 'held' || key === 'held_item') expect((got[at] as any)[key] ?? null, key).toEqual(value ?? null);
            }
        });
    }
});

test('a run refuses a broken series as a malformed result, at its first read where it is a text', async () => {
    const { windows, window_cycle_ticks } = recordedClockOf('config-AUTOMATION_SCIENCE_240');
    const config = await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_240);
    const { built, first } = longRunInputsOf(config, windowMap(windows), window_cycle_ticks, quiet, FREE_RUNNING_CHECK_TICKS, {}, 'full')!;
    const backend = currentRunBackend()!;
    const original = backend.core;
    const runWith = (members: object, broken: unknown) => {
        backend.core = { run: text => {
            const request = JSON.parse(text);
            const { stock_runs: _, ...asked } = request.members;
            const answer = JSON.parse(original.run(JSON.stringify({ ...request, members: { ...asked, ...members } })));
            answer.stock.inserters[0].held = broken;
            return JSON.stringify(answer);
        } };
        try { return runBuild(built, first); } finally { backend.core = original; }
    };
    const broken = [[1, 0], [], 0, 0, []];
    const refusal = new SimulatorExecutionError("Malformed simulator result: the core's stock: inserters[0].held.prelude has a run count 0");
    const thrownBy = (read: () => unknown): unknown => { try { read(); } catch (error) { return error; } return undefined; };
    const at_once = thrownBy(() => runWith(FORMS.periods, broken));
    const run = runWith(FORMS.texts, JSON.stringify(broken));
    for (const refused of [at_once, thrownBy(() => run.machine_stock!.inserters[0].held), thrownBy(() => run.machine_stock!.inserters[0].held)]) {
        expect(refused).toBeInstanceOf(SimulatorExecutionError);
        expect(refused).toEqual(refusal);
    }
    expect(run.machine_stock!.inserters[0].held_item.length).toBe(run.machine_stock!.ticks);
});
