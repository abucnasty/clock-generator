// The frozen answers (tests/core/frozen/, README.md): the core asked again for each frozen request, its answer compared with the
// frozen one by value (the run codec's values: run-corpus.ts `decodeCorpus`, `sameCodecValue`). It says whether a change moved an
// answer; it does not say whether an answer is right (the replays of the game recordings do).
// Crafting before the drill refills adds a prepare tick to the electric-furnace and stone-brick answers that prepare stock.
// Drills into a chest that act after the inserters add a prepare tick to 28 answers of the iron plate car and steel plate wagon builds.
// Single-swing machine-to-machine input windows on subtick clocks open for two ticks instead of one, moving seven answers.
// Delivering machine-pass input notices last-visited first and output notices first-visited first moves seven answers.
// Counting output transfers on non-orbit repeats when record_histories is false moves 24 repeat_output_items from 0 to their true count.
// Recording export-belt filler transfers when record_histories is false clears 12 bogus export_shortfalls (0/s) on PROCESSING_UNIT_80_CIRCUIT_EXPORT runs.
// Holding a recycler's finished craft until every result has room moves only pickups_from_the_take, in 19 answers of the recycler-fed electromagnetic build.
// A job keeps finished warm-ups: a run that starts from one steps none of its fill and warm-up, and its ledger says how many ticks it
// took over (`warmup_reused`). That count has to be what the frozen run stepped; the row is then read as if the run had made it.
// The splitter__ jobs run all copies of a build with a splitter (`copies`: the copies record). They were frozen after the core got the
// recorded rule for a front stack that waits for its full priority output, and a core without that rule gives other answers.
// Landing a side load at an underground entrance after a run of belts moves three answers of splitter__config-LOGISTIC_SCIENCE_240.
// Waking an inserter that sleeps on a told output list and a told input list with the outputs moves thirteen answers of the recycler-fed
// electromagnetic build, IRON_ORE_VOIDER_400_EXACT_SPEED, the circuit export builds and UTILITY_SCIENCE_480_LDS_FOUNDRY_CHAIN.
// Taking a by-product before more than one hand of it builds up moves eleven answers of config-ELECTROMAGNETIC_SCIENCE_240_RECYCLER_BELT_FED.
// Asking each inserter only for the items it brings into a container halves the period of the two steel plate wagon builds, and with it what
// is counted by the period in twelve answers.
// The state a failed loss trial saves (`failure`, execution/loss_failure.rs) is no result and is left out of the comparison.
//
//   CLOCK_FROZEN_LINES=<a new folder>  also writes frozen.txt and now.txt there, a line a run (job TAB seq TAB answer text), for
//                                      `python3 -I clock-generator-core/scripts/answers_equal.py --lines frozen.txt now.txt`
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { expect, test } from 'vitest';
import { loadCore, openCoreJob } from '../../src/node';
import { decodeCorpus } from '../../src/crafting/plan/run-corpus';
import { coreAddonFile, coreMissing } from './core-backend';
import { firstDifference } from './first-difference';

const FROZEN = path.join(__dirname, 'frozen');

const unpacked = (file: string): string => zlib.zstdDecompressSync(fs.readFileSync(path.join(FROZEN, file))).toString('utf8');
const linesOf = (text: string): string[] => text.split('\n').filter(line => line.length > 0);

test.skipIf(coreMissing() !== undefined)('the core gives every frozen answer again, the same by value', () => {
    const texts = new Map<string, string>();
    const requests: { job: string; seq: number; config: string; copies?: string; options: string }[] = [];
    for (const line of linesOf(unpacked('requests.jsonl.zst'))) {
        const record = JSON.parse(line);
        if (record.sha256 !== undefined) texts.set(record.sha256, record.text);
        else requests.push(record);
    }
    const frozen = linesOf(unpacked('answers.txt.zst'));
    const request_keys = requests.map(row => `${row.job}\t${row.seq}`);
    const frozen_keys = frozen.map(line => line.split('\t', 2).join('\t'));
    expect(request_keys).toHaveLength(593);
    expect(frozen_keys).toHaveLength(593);
    expect(new Set(request_keys).size).toBe(593);
    expect(new Set(frozen_keys)).toEqual(new Set(request_keys));
    const binding = loadCore(coreAddonFile());
    const core = openCoreJob(binding);
    const no_jump = openCoreJob(binding);
    const lines_dir = process.env.CLOCK_FROZEN_LINES;
    if (lines_dir !== undefined) fs.mkdirSync(lines_dir);
    const now_lines: string[] = [];
    const differ: string[] = [];
    const different_with_jump: string[] = [];
    const withoutLedger = (text: string) => {
        const answer = decodeCorpus(text) as Record<string, unknown>;
        delete answer.loop_ledger;
        return answer;
    };
    const withoutFailures = (text: string) => {
        const answer = decodeCorpus(text) as { fields?: { disturbance_trial?: { trials: { failure?: unknown }[] } } };
        for (const trial of answer.fields?.disturbance_trial?.trials ?? []) delete trial.failure;
        return answer;
    };
    type LoopRow = { stepped: number; warmup_reused?: number } | null;
    type Ledger = { loop_ledger?: Record<string, LoopRow> };
    let reused_warm_ups = 0;
    const withWarmUpsMade = (frozen_answer: unknown, answer: unknown) => {
        const was = (frozen_answer as Ledger).loop_ledger;
        const is = (answer as Ledger).loop_ledger;
        for (const loop of ['fill', 'warm_up']) {
            const row = is?.[loop];
            const frozen_row = was?.[loop];
            if (row?.warmup_reused === undefined || !frozen_row || row.stepped !== 0 || row.warmup_reused !== frozen_row.stepped) continue;
            is![loop] = frozen_row;
            reused_warm_ups++;
        }
        return answer;
    };
    let losses = 0;
    try {
        requests.forEach((request, index) => {
            const [job, seq, frozen_text] = frozen[index].split('\t');
            expect(`${job}\t${seq}`).toBe(`${request.job}\t${request.seq}`);
            const config = texts.get(request.config)!;
            const copies = request.copies && texts.get(request.copies);
            const text = core.call.run(JSON.stringify({ config, options: request.options, copies }));
            const options = JSON.parse(request.options);
            if (options.disturbance_trial && options.disturbance_trial["~"] !== "u") {
                losses++;
                const off = no_jump.call.run(JSON.stringify({ config, options: JSON.stringify({ ...options, cut_wait_jump: false }), copies }));
                const change = firstDifference(withoutLedger(off), withoutLedger(text));
                if (change !== undefined) different_with_jump.push(`${job} seq ${seq}: ${change}`);
            }
            now_lines.push(`${job}\t${seq}\t${text}`);
            const frozen_answer = decodeCorpus(frozen_text);
            const found = firstDifference(frozen_answer, withWarmUpsMade(frozen_answer, withoutFailures(text)));
            if (found !== undefined) differ.push(`${job} seq ${seq}: ${found}`);
        });
    } finally {
        core.close();
        no_jump.close();
    }
    if (lines_dir !== undefined) {
        fs.writeFileSync(path.join(lines_dir, 'frozen.txt'), frozen.join('\n') + '\n');
        fs.writeFileSync(path.join(lines_dir, 'now.txt'), now_lines.join('\n') + '\n');
    }
    expect(different_with_jump.slice(0, 5)).toEqual([]);
    expect(losses).toBeGreaterThan(0);
    expect(differ.slice(0, 5)).toEqual([]);
    expect(requests.length).toBeGreaterThan(0);
    expect(reused_warm_ups).toBeGreaterThan(0);
});

// "Exclude from LCM" was retired: its job left the record, and its requests and answers left the corpus with it. A period
// set in a request's config text (`lcm`) is the core's own input, set by the planner, and stays.
test('no frozen request carries the retired exclusion from the window cycle', () => {
    const excluded = linesOf(unpacked('requests.jsonl.zst')).map(line => JSON.parse(line))
        .filter(record => record.sha256 !== undefined && JSON.parse(record.text).overrides?.ignored_lcm_ingredients !== undefined);
    expect(excluded).toEqual([]);
});
