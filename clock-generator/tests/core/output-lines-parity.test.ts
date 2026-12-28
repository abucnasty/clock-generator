// The seven samples that state `output_belt`, each with its section written as `output_lines` (the converted sections of
// src/entities/belt/join/fixtures/converted-output-lines): every answer of the core and every judgement of the run of the
// copies equals the hand section's by value. The runs of one copy are the frozen requests of each sample (tests/core/frozen/,
// both install sites of a run of one copy); the runs of the copies are the verdict's (the install of the copies, the ladder
// of the rate judge included), with the sample's selected clock of the job record. The `output_lines` member, which only a
// config with output lines gets, is asserted on its own.
import fs from 'fs';
import path from 'path';
import { isDeepStrictEqual } from 'util';
import zlib from 'zlib';
import { describe, expect, test } from 'vitest';
import { loadCore, openCoreJob } from '../../src/node';
import type { Config } from '../../src/config/schema';
import { parseConfig } from '../../src/config/loader';
import type { SerializableClockWindows } from '../../src/crafting/clock/clock';
import { quiet } from '../../src/crafting/generate-blueprint-test-helpers';
import { decodeCorpus } from '../../src/crafting/plan/run-corpus';
import { checkedLanesOf } from '../../src/crafting/shared-lanes/checked-lanes';
import { judgeSharedLanes, ladderInputsOf } from '../../src/crafting/shared-lanes/shared-lane-verdict';
import { sharedLaneRunsOf, type SharedLaneLayout } from '../../src/crafting/shared-lanes/shared-lane-layout';
import { copyLaneTakes } from '../../src/crafting/shared-lanes/shared-lane-verdict-types';
import { currentRunBackend, installRunBackend, type RunBackend } from '../../src/crafting/plan/run-backend';
import { runBuild } from '../../src/crafting/plan/unclocked-run-build';
import { coreAddonFile, coreMissing } from './core-backend';
import { firstDifference } from './first-difference';

const ROOT = path.resolve(__dirname, '../..');
const CONVERTED = path.join(ROOT, 'src/entities/belt/join/fixtures/converted-output-lines');
const FROZEN = path.join(__dirname, 'frozen');

/** Each sample: its converted section, its config and the record of its job */
const SAMPLES = [
    { name: 'AUTOMATION_SCIENCE_240', section: 'automation-240.json', config: 'science/automation/automation-240.json' },
    { name: 'LOGISTIC_SCIENCE_240', section: 'logistic-240.json', config: 'science/logistic/logistic-240.json' },
    { name: 'MILITARY_SCIENCE_240', section: 'military-240.json', config: 'science/military/military-240.json' },
    { name: 'UTILITY_SCIENCE_120_PROCESSING_UNIT_AND_LDS_ON_ONE_BELT', section: 'utility-120-processing-unit-and-lds-on-one-belt.json',
        config: 'science/utility/utility-120-processing-unit-and-lds-on-one-belt.json' },
    { name: 'FLYING_ROBOT_FRAME_80', section: 'flying-robot-frame-80.json', config: 'intermediates/flying-robot-frame/flying-robot-frame-80.json' },
    { name: 'LITHIUM_PLATE_80_SILO_CHEST', section: 'lithium-plate-80-silo-chest.json', config: 'smelting/lithium-plate/lithium-plate-80-silo-chest.json' },
    { name: 'IRON_PLATE_80_CAR_CHEST', section: 'iron-plate-80-car-chest.json', config: 'smelting/iron-plate/iron-plate-80-car-chest.json' },
] as const;

const read = (file: string): any => JSON.parse(fs.readFileSync(file, 'utf8'));
const sectionOf = (sample: typeof SAMPLES[number]) => read(path.join(CONVERTED, sample.section));

/** The config value with its hand section swapped for the converted output lines */
function withLines(config: Record<string, unknown>, lines: unknown): Record<string, unknown> {
    const { output_belt: _output_belt, ...without } = config;
    return { ...without, output_lines: lines };
}

/** A value without its `output_lines` member, and the member */
function apart<T extends object>(value: T): { rest: T; member: unknown } {
    const { output_lines: member, ...rest } = value as T & { output_lines?: unknown };
    return { rest: withoutLinesProvenance(rest) as T, member };
}

/**
 * A judgement, or the lanes checked of it, with its provenance set apart, and the statuses of the output inserters on the lines:
 * the provenance names the section each run read (`output_belt` or `output_lines`), which differs by construction both ways
 */
function withoutLinesProvenance<T>(value: T): T {
    if (value === null || typeof value !== 'object') return value;
    const { output_lines_statuses: _statuses, provenance: _provenance, rows, ...rest } = value as Record<string, any>;
    return { ...rest, ...(rows !== undefined && { rows: rows.map((row: any) => withoutLinesProvenance(row)) }) } as T;
}

/** Every drop of the section has the status `graph` in a member */
function allGraph(member: any, section: any): void {
    expect(member).toBeDefined();
    const keys = (section.drops as { inserter: number; copy: number }[]).map(drop => `${drop.inserter}/${drop.copy}`).sort();
    expect((member.statuses as { inserter: number; copy: number; status: string }[]).map(it => `${it.inserter}/${it.copy}`).sort()).toEqual([...new Set(keys)]);
    expect((member.statuses as { status: string }[]).every(it => it.status === 'graph')).toBe(true);
}

/**
 * The raw answer of every call `work` makes to the core, decoded, its `output_lines` member set apart: the backend installed
 * while `work` runs passes each request on and keeps its answer
 */
function answersOf(work: () => void): { answers: unknown[]; members: unknown[] } {
    const real = currentRunBackend();
    if (real === undefined) throw new Error('no run backend');
    const answers: unknown[] = [], members: unknown[] = [];
    const core = new Proxy(real.core, {
        get(target, key) {
            const value = Reflect.get(target, key, target);
            if (key !== 'run') return typeof value === 'function' ? value.bind(target) : value;
            return (request: string) => {
                const text = (value as (request: string) => string).call(target, request);
                const { rest, member } = apart(decodeCorpus(text) as object);
                answers.push(rest);
                members.push(member);
                return text;
            };
        },
    });
    installRunBackend({ ...real, core } as RunBackend);
    try {
        work();
    } finally {
        installRunBackend(real);
    }
    return { answers, members };
}

/** The first difference of two lists of raw answers, call by call, or undefined where every answer is the same value */
function firstAnswerDifference(hand: unknown[], lines: unknown[]): string | undefined {
    if (hand.length !== lines.length) return `${hand.length} calls against ${lines.length}`;
    for (let at = 0; at < hand.length; at++) {
        const found = firstDifference(hand[at], lines[at]);
        if (found !== undefined) return `call ${at}: ${found}`;
    }
    return undefined;
}

describe('the samples with their hand section written as output_lines', () => {
    test.skipIf(coreMissing() !== undefined)('runs of one copy: every frozen request of each sample gives the same answer both ways', () => {
        const unpacked = zlib.zstdDecompressSync(fs.readFileSync(path.join(FROZEN, 'requests.jsonl.zst'))).toString('utf8');
        const configs = new Map<string, string>();
        const requests: { job: string; seq: number; config: string; options: string }[] = [];
        for (const line of unpacked.split('\n').filter(it => it.length > 0)) {
            const record = JSON.parse(line);
            if (record.sha256 !== undefined) configs.set(record.sha256, record.text);
            else requests.push(record);
        }
        const core = openCoreJob(loadCore(coreAddonFile()));
        const asked = new Map<string, number>();
        const installed = new Set<string>();
        const differ: string[] = [];
        try {
            for (const sample of SAMPLES) {
                const hand = read(path.join(ROOT, 'resources/config-samples', sample.config)).output_belt;
                const lines = sectionOf(sample);
                for (const request of requests.filter(it => it.job.endsWith(`config-${sample.name}`))) {
                    const config = JSON.parse(configs.get(request.config)!);
                    // a request of the sample's own section only (its keys in any order): a variant of it is another section
                    if (config.output_belt === undefined || !isDeepStrictEqual(config.output_belt, hand)) continue;
                    const options = JSON.parse(request.options) as Record<string, unknown>;
                    // a planned run (no cold start) asked with the output belt too: the install site of the planned run, as
                    // a run from a named start asks it (trial.ts)
                    const planned = options.cold_start === undefined && options.output_belt === undefined;
                    for (const asking of planned ? [options, { ...options, output_belt: true }] : [options]) {
                        const text = asking === options ? request.options : JSON.stringify(asking);
                        const answer = (of: unknown) => decodeCorpus(core.call.run(JSON.stringify({ config: JSON.stringify(of), options: text })));
                        const by_hand = answer(config);
                        const { rest, member } = apart(answer(withLines(config, lines)) as object);
                        const found = firstDifference(by_hand, rest);
                        if (found !== undefined) differ.push(`${sample.name} ${request.job} seq ${request.seq}${asking === options ? '' : ' with the output belt'}: ${found}`);
                        // a run of one copy installs output lines of one copy; of more it runs without them, as the hand section does
                        if (lines.copies === 1 && member !== undefined) {
                            allGraph(member, lines);
                            installed.add(`${sample.name} ${asking.cold_start === undefined ? 'planned' : 'cold'}`);
                        }
                        if (lines.copies > 1) expect(member).toBeUndefined();
                    }
                    asked.set(sample.name, (asked.get(sample.name) ?? 0) + 1);
                }
            }
        } finally {
            core.close();
        }
        expect(differ.slice(0, 5)).toEqual([]);
        // the frozen requests hold no run of the utility sample's section
        expect([...asked.keys()].sort()).toEqual(SAMPLES.map(it => it.name).filter(name => !name.startsWith('UTILITY')).sort());
        // both install sites of a run of one copy
        expect([...installed].sort()).toEqual(['IRON_PLATE_80_CAR_CHEST cold', 'IRON_PLATE_80_CAR_CHEST planned', 'LITHIUM_PLATE_80_SILO_CHEST cold', 'LITHIUM_PLATE_80_SILO_CHEST planned']);
    });

    test.each(SAMPLES)('$name: the run of the copies and every judgement of it are the same both ways', async sample => {
        const record = read(path.join(ROOT, 'record', `config-${sample.name}.json`));
        const selected = (record.alternatives as { id: string; window_cycle_ticks: number }[]).find(it => it.id === record.selected)!;
        const windows: SerializableClockWindows = Object.fromEntries(Object.entries(record.selected_windows as Record<string, string>).map(([id, spans]) =>
            [id, spans === '' ? [] : spans.split(',').map(span => {
                const [start, end] = span.split('-').map(Number);
                return { start, end };
            })]));
        const text = fs.readFileSync(path.join(ROOT, 'resources/config-samples', sample.config), 'utf8');
        const by_hand = await parseConfig(text);
        const lines = sectionOf(sample);
        const by_lines = await parseConfig(JSON.stringify(withLines(JSON.parse(text), lines))) as Config;
        const ticks = selected.window_cycle_ticks;
        for (const by_rate of [false, true]) {
            let hand!: ReturnType<typeof judgeSharedLanes>, judged!: ReturnType<typeof judgeSharedLanes>;
            // every raw answer of the core both ways, call by call: the copies member (its run_last_tick and output_belt hands
            // included), copies_at_ends at every end of the ladder, the runs alone and the reference runs
            const raw_hand = answersOf(() => { hand = judgeSharedLanes(by_hand, windows, ticks, quiet, { by_rate }); });
            const raw_lines = answersOf(() => { judged = judgeSharedLanes(by_lines, windows, ticks, quiet, { by_rate }); });
            expect(raw_hand.answers.length).toBeGreaterThan(0);
            expect(firstAnswerDifference(raw_hand.answers, raw_lines.answers)).toBeUndefined();
            expect(raw_hand.members.every(it => it === undefined)).toBe(true);
            const { rest, member } = apart(judged);
            expect(firstDifference(withoutLinesProvenance(hand), rest)).toBeUndefined();
            if (hand.simulated && lines.copies > 1) allGraph(member, lines);
            const checked = (config: Config, of: typeof hand) => checkedLanesOf({ config, holds: true, judged_config: { judged_config_sha256: "0".repeat(64) }, judged: of, window_cycle_ticks: ticks, copies_trial: null });
            const before = withoutLinesProvenance(checked(by_hand, hand)), after = withoutLinesProvenance(checked(by_lines, judged));
            const graph = judged.output_lines?.statuses.some(row => row.status === 'graph') === true;
            if (!graph) {
                expect(firstDifference(before, after)).toBeUndefined();
            } else {
                expect(after?.copies_made).toEqual(before?.copies_made);
                expect(after?.line.run_with_copies).toBe(true);
                expect(after?.line.output_belt).toBe(judged.output_lines!.waits.length > 0 ? 'waits_none_misses' : 'none_waits');
                for (const lane of lines.terminal_lanes) {
                    expect(after?.rows.find(row => row.belt_id === lane.belt && row.lane === lane.lane)?.state.kind).toBe('holds');
                }
            }
        }
        // the copies member of one run of the copies, every copy whole: the layout of the lanes they share, else none
        const { windows: ranges, window_cycles, ends } = ladderInputsOf(by_hand, windows, ticks);
        const runs = sharedLaneRunsOf(by_hand).readings[0];
        const layout: SharedLaneLayout = runs?.layouts[0] ?? { rows: [], copies: { later: Array.from({ length: by_hand.setpoint.copies - 1 }, () => 'whole' as const) } };
        const under = (config: Config) => runs === undefined ? config : ('output_lines' in config ? withLines(runs.under, lines) as Config : runs.under);
        const takes = (config: Config) => copyLaneTakes(under(config), ranges, ticks, layout, window_cycles, quiet, ends);
        const { rest, member } = apart(takes(by_lines));
        expect(firstDifference(withoutLinesProvenance(takes(by_hand)), rest)).toBeUndefined();
        if (lines.copies > 1) allGraph(member, lines);
        // the planned run of one copy with the output belt (a run from a named start, trial.ts): a sample of more copies
        // runs without either section in it (the hand section's number skip, the lines' copies skip), as Utility 120's does
        const one = (config: Config) => answersOf(() => { runBuild(config, { logger: quiet, output_belt: true }); });
        const [one_hand, one_lines] = [one(by_hand), one(by_lines)];
        expect(one_hand.answers.length).toBeGreaterThan(0);
        expect(firstAnswerDifference(one_hand.answers, one_lines.answers)).toBeUndefined();
        if (lines.copies > 1) expect(one_lines.members.every(it => it === undefined)).toBe(true);
        else one_lines.members.forEach(it => allGraph(it, lines));
    });
});
