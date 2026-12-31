// The install of `output_lines` in a run of one copy, on the iron plate sample (two output inserters, each on a lane of its
// own: two components of the lines): a component the run cannot take falls back with a `runtime-refused` record for each
// of its drops, the other installs; with every component refused the run goes on as one with no output section. The
// answer gives the lines' statuses in its member `output_lines`.
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { describe, expect, test } from 'vitest';
import { loadCore, openCoreJob } from '../../src/node';
import { decodeCorpus } from '../../src/crafting/plan/run-corpus';
import { coreAddonFile, coreMissing } from './core-backend';
import { firstDifference } from './first-difference';
import { parseConfig } from '../../src/config/loader';
import type { Config } from '../../src/config/schema';
import { quiet } from '../../src/crafting/generate-blueprint-test-helpers';
import { outputLinesOfRun } from '../../src/crafting/plan/core-result';
import { clockOnlyRunOf } from '../../src/crafting/plan/unclocked-run';
import { runBuild, trialRunOf } from '../../src/crafting/plan/unclocked-run-build';
import { copiesRequestOf } from '../../src/crafting/plan/run-backend';
import { ladderInputsOf } from '../../src/crafting/shared-lanes/shared-lane-verdict';
import { copiesSpanSeamInput } from '../../src/crafting/shared-lanes/shared-lane-model';
import { outputLinesEligibilityOf, plannedOutputLinesOf, registerOutputLinesPreflight } from '../../src/config/output-lines-plan';
import { laneCapacityIssues } from '../../src/config/lane-capacity-validator';
import { ConfigSchema } from '../../src/config/schema';
import { importBlueprint } from '../../src/import';
import { researchTemplateOf } from '../../src/import/research-templates';
import { generateClockAlternatives } from '../../src/crafting/alternatives/alternatives';

const ROOT = path.resolve(__dirname, '../..');
const SECTION = path.join(ROOT, 'src/entities/belt/join/fixtures/converted-output-lines/iron-plate-80-car-chest.json');
const RIGHT_LOADER = "the infinite end's loader, right lane";
const LEFT_LOADER = "the infinite end's loader, left lane";

/** The sample's first frozen run of one copy that puts in its output belt: its config and its options' text */
function frozenRun(job = 'config-IRON_PLATE_80_CAR_CHEST'): { config: Record<string, unknown>; options: string } {
    const unpacked = zlib.zstdDecompressSync(fs.readFileSync(path.join(__dirname, 'frozen', 'requests.jsonl.zst'))).toString('utf8');
    const configs = new Map<string, string>();
    const requests: { job: string; config: string; options: string }[] = [];
    for (const line of unpacked.split('\n').filter(it => it.length > 0)) {
        const record = JSON.parse(line);
        if (record.sha256 !== undefined) configs.set(record.sha256, record.text);
        else requests.push(record);
    }
    const request = requests.find(it => it.job.endsWith(job) && JSON.parse(it.options).output_belt === true
        && JSON.parse(configs.get(it.config)!).output_belt !== undefined)!;
    return { config: JSON.parse(configs.get(request.config)!), options: request.options };
}

/** The section with the loader lines named taken off their end: a line with no way on, which the model cannot run */
function broken(...loaders: string[]): Record<string, any> {
    const section = JSON.parse(fs.readFileSync(SECTION, 'utf8'));
    for (const id of loaders) delete section.lines.find((line: { id: string }) => line.id === id).end;
    return section;
}

function withSection(config: Record<string, unknown>, section: unknown): Record<string, unknown> {
    const { output_belt: _output_belt, ...without } = config;
    return section === undefined ? without : { ...without, output_lines: section };
}

const statusesOf = (member: any) => (member.statuses as { inserter: number; copy: number; status: string; rule?: string; reason?: string }[]);

test.skipIf(coreMissing() !== undefined)('a configured front drop falls back before output lines planning and keeps its local queue', () => {
    const { config, options } = frozenRun();
    const parsed = withSection(config, broken()) as unknown as Config;
    parsed.belts.push({ ...parsed.belts[0]!, id: 2 });
    parsed.inserters[2]!.sink = { type: 'belt', id: 2 };
    const fallback = {
        inserter: 3, copy: 1, rule: 'graph-refused',
        reason: expect.stringMatching(/Inserter 3 of copy 1.*sink\.drop\.front_end_position.*output_lines/),
    };

    const addon = loadCore(coreAddonFile());
    const preflight = () => JSON.parse(addon.outputLinesPreflight(JSON.stringify(parsed))).preflight;
    expect(preflight()).toEqual([{ inserter: 3, copy: 1, eligible: 'graph' }, { inserter: 4, copy: 1, eligible: 'graph' }]);
    parsed.inserters[2]!.sink = { type: 'belt', id: 2, drop: { lane: 1, position: 7.3, front_end_position: 8 } };
    expect(preflight()).toMatchObject([{ ...fallback, eligible: 'fallback' }, { inserter: 4, copy: 1, eligible: 'graph' }]);
    expect([...plannedOutputLinesOf(parsed)!.inserters]).toEqual([4]);

    const core = openCoreJob(addon);
    try {
        const answer = decodeCorpus(core.call.run(JSON.stringify({
            config: JSON.stringify(parsed),
            options: JSON.stringify({
                ...JSON.parse(options),
                fill_start: false,
                simulate_window_cycles: 5,
                timeline_recording: { window_cycle_ticks: 144, settle_ticks: 0 },
            }),
            members: { output_lines: true, timeline_recording: true },
        }))) as any;
        expect(answer.ok).toBe(true);
        expect(statusesOf(answer.output_lines)).toMatchObject([
            { ...fallback, status: 'fallback' },
            { inserter: 4, copy: 1, status: 'graph' },
        ]);
        const hands: { inserter: number; crossed: number | null }[] = answer.output_lines.hands;
        expect([...new Set(hands.map(hand => hand.inserter))]).toEqual([4]);
        expect(hands.some(hand => hand.crossed !== null)).toBe(true);
        const drops = answer.timeline_recording.events.filter((event: unknown[]) => event[0] === 'inserter:3' && event[1] === 'drop');
        expect(drops.map((event: unknown[]) => event[3])).toEqual([4, 4, 4, 4]);
    } finally {
        core.close();
    }
});

test.skipIf(coreMissing() !== undefined)('a component the run cannot take falls back with a runtime record; with none taken the run has no output section', () => {
    const { config, options } = frozenRun();
    const core = openCoreJob(loadCore(coreAddonFile()));
    try {
        const answer = (section: unknown) => decodeCorpus(core.call.run(JSON.stringify({ config: JSON.stringify(withSection(config, section)), options }))) as any;
        // the preflight through the add-on: each drop eligible for the lines, from the config alone
        const preflight = JSON.parse(loadCore(coreAddonFile()).outputLinesPreflight(JSON.stringify(withSection(config, broken(RIGHT_LOADER)))));
        expect(preflight).toEqual({ ok: true, preflight: [{ inserter: 3, copy: 1, eligible: 'graph' }, { inserter: 4, copy: 1, eligible: 'graph' }] });
        const whole = answer(broken());
        // the member's name on the wire, and what it holds
        expect(Object.keys(whole)).toContain('output_lines');
        expect(Object.keys(whole.output_lines).sort()).toEqual(['hands', 'statuses', 'window']);
        expect(statusesOf(whole.output_lines).map(it => [it.inserter, it.copy, it.status])).toEqual([[3, 1, 'graph'], [4, 1, 'graph']]);

        const one = answer(broken(RIGHT_LOADER));
        expect(one.ok).toBe(true);
        const [left, right] = statusesOf(one.output_lines);
        expect([left.inserter, left.status]).toEqual([3, 'graph']);
        expect([right.inserter, right.copy, right.status, right.rule]).toEqual([4, 1, 'fallback', 'runtime-refused']);
        expect(right.reason).toMatch(/^The model cannot run these output lines: line .* has no way on/);
        // each key in one place: the refused drop has no hand on the lines
        expect(statusesOf(one.output_lines)).toHaveLength(2);
        expect((one.output_lines.hands as { inserter: number }[]).some(hand => hand.inserter === 3)).toBe(true);
        expect((one.output_lines.hands as { inserter: number }[]).some(hand => hand.inserter === 4)).toBe(false);

        const none = answer(broken(RIGHT_LOADER, LEFT_LOADER));
        expect(statusesOf(none.output_lines).map(it => [it.inserter, it.status, it.rule])).toEqual([[3, 'fallback', 'runtime-refused'], [4, 'fallback', 'runtime-refused']]);
        expect(none.output_lines.hands).toEqual([]);
        const { output_lines: _member, ...rest } = none;
        expect(firstDifference(answer(undefined), rest)).toBeUndefined();
    } finally {
        core.close();
    }
});

test.skipIf(coreMissing() !== undefined)('a run of the hand section gives each installed drop the status hand where the member is asked, and its copies member as before', () => {
    const { config, options } = frozenRun();
    const core = openCoreJob(loadCore(coreAddonFile()));
    try {
        const ask = (members?: Record<string, boolean>) => decodeCorpus(core.call.run(JSON.stringify({ config: JSON.stringify(config), options, ...(members && { members }) }))) as any;
        const plain = ask();
        expect(plain.output_lines).toBeUndefined();
        const asked = ask({ output_lines: true });
        expect(statusesOf(asked.output_lines).map(it => [it.inserter, it.copy, it.status])).toEqual([[3, 1, 'hand'], [4, 1, 'hand']]);
        expect(asked.output_lines.hands).toEqual([]);
        const { output_lines: _member, loop_ledger: _asked_work, ...rest } = asked;
        const { loop_ledger: _plain_work, ...without_member } = plain;
        expect(firstDifference(without_member, rest)).toBeUndefined();
    } finally {
        core.close();
    }
});

test.skipIf(coreMissing() !== undefined)('the ordinary run of one copy carries the output lines member to its reader', async () => {
    const text = fs.readFileSync(path.join(ROOT, 'resources/config-samples/smelting/iron-plate/iron-plate-80-car-chest.json'), 'utf8');
    const config = await parseConfig(JSON.stringify(withSection(JSON.parse(text), broken()))) as Config;
    const run = runBuild(config, { logger: quiet, output_belt: true });
    const lines = outputLinesOfRun(run);
    expect(lines?.statuses.map(it => [it.inserter, it.copy, it.status])).toEqual([[3, 1, 'graph'], [4, 1, 'graph']]);
    expect(lines!.window[1]).toBeGreaterThan(lines!.window[0]);
    // the hands routed to the terminal lanes of the section, crossed in the window; no run without the lines judged misses
    expect(lines!.deliveries.length).toBeGreaterThan(0);
    expect(lines!.deliveries.every(delivery => delivery.crossed > 0 && delivery.belt !== undefined)).toBe(true);
    // each terminal with the hands the plan puts down there over the window: the planned transfers of its inserter
    // 80 a second from two output inserters, 40 each in hands of 16, over the window's 720 ticks: 30 hands at each terminal
    expect(lines!.window[1] - lines!.window[0]).toBe(720);
    expect(lines!.deliveries.map(delivery => [delivery.line, delivery.expected])).toEqual([[LEFT_LOADER, 30], [RIGHT_LOADER, 30]]);
    expect(lines!.misses).toBeNull();
    // Building the trial and the clock-only result keeps the one-copy evidence.
    expect(outputLinesOfRun(trialRunOf(run))).toEqual(lines);
    expect(outputLinesOfRun(clockOnlyRunOf(trialRunOf(run)))).toEqual(lines);
    // a run of the hand section has none
    expect(outputLinesOfRun(runBuild(await parseConfig(text), { logger: quiet, output_belt: true }))).toBeUndefined();
});

test.skipIf(coreMissing() !== undefined)('a request with a marked drop and neither section gives its status legacy where the member is asked', () => {
    const { config, options } = frozenRun('config-LITHIUM_PLATE_80_SILO_CHEST');
    const { output_belt: _output_belt, ...without } = config;
    const marked = (without.inserters as { id?: number; sink: { drop_capture?: unknown } }[]).flatMap((it, at) => it.sink.drop_capture !== undefined ? [it.id ?? at + 1] : []);
    expect(marked.length).toBeGreaterThan(0);
    const core = openCoreJob(loadCore(coreAddonFile()));
    try {
        const ask = (members?: Record<string, boolean>) => decodeCorpus(core.call.run(JSON.stringify({ config: JSON.stringify(without), options, ...(members && { members }) }))) as any;
        expect(ask().output_lines).toBeUndefined();
        const asked = ask({ output_lines: true });
        expect(asked.output_lines).toBeDefined();
        expect(statusesOf(asked.output_lines).map(it => [it.inserter, it.copy, it.status])).toEqual(marked.sort((a, b) => a - b).map(id => [id, 1, 'legacy']));
        expect(asked.output_lines.hands).toEqual([]);
    } finally {
        core.close();
    }
});

describe('the status gate of a run of the copies reads the config its install reads: the copies record\'s', () => {
    /** The sample's run of the copies (one copy, no lane shared), its seam input made from `config`, and the core's answer to it */
    async function copiesRunOf() {
        const text = fs.readFileSync(path.join(ROOT, 'resources/config-samples/smelting/iron-plate/iron-plate-80-car-chest.json'), 'utf8');
        const record = JSON.parse(fs.readFileSync(path.join(ROOT, 'record/config-IRON_PLATE_80_CAR_CHEST.json'), 'utf8'));
        const selected = (record.alternatives as { id: string; window_cycle_ticks: number }[]).find(it => it.id === record.selected)!;
        const windows = Object.fromEntries(Object.entries(record.selected_windows as Record<string, string>).map(([id, spans]) =>
            [id, spans === '' ? [] : spans.split(',').map(span => {
                const [start, end] = span.split('-').map(Number);
                return { start, end };
            })]));
        const by_hand = await parseConfig(text) as Config;
        const by_lines = await parseConfig(JSON.stringify(withSection(JSON.parse(text), JSON.parse(fs.readFileSync(SECTION, 'utf8'))))) as Config;
        const ticks = selected.window_cycle_ticks;
        const { windows: ranges, window_cycles } = ladderInputsOf(by_hand, windows, ticks);
        const seamOf = (config: Config) => copiesSpanSeamInput(config, ranges, ticks, { rows: [], copies: { later: [] } }, window_cycles, quiet);
        const core = openCoreJob(loadCore(coreAddonFile()));
        const answer = (input: ReturnType<typeof seamOf>, members: Record<string, boolean>) => decodeCorpus(core.call.run(copiesRequestOf(input, members).text)) as any;
        return { by_hand, by_lines, seamOf, answer, close: () => core.close() };
    }

    test.skipIf(coreMissing() !== undefined)('a run config with output lines and a record with the hand section: the hand statuses only where the member is asked', async () => {
        const { by_hand, by_lines, seamOf, answer, close } = await copiesRunOf();
        try {
            const input = { ...seamOf(by_lines), record_config: by_hand };
            const plain = answer(input, { copies: true, shadow: true });
            expect(plain.ok).toBe(true);
            expect(plain.output_lines).toBeUndefined();
            const asked = answer(input, { copies: true, shadow: true, output_lines: true });
            expect(statusesOf(asked.output_lines).map(it => [it.inserter, it.copy, it.status])).toEqual([[3, 1, 'hand'], [4, 1, 'hand']]);
        } finally {
            close();
        }
    });

    test.skipIf(coreMissing() !== undefined)('a run config with the hand section and a record with output lines: the lines\' statuses and hands, unasked', async () => {
        const { by_hand, by_lines, seamOf, answer, close } = await copiesRunOf();
        try {
            const input = { ...seamOf(by_hand), record_config: by_lines };
            const plain = answer(input, { copies: true, shadow: true });
            expect(plain.ok).toBe(true);
            expect(plain.output_lines).toBeDefined();
            expect(statusesOf(plain.output_lines).map(it => [it.inserter, it.copy, it.status])).toEqual([[3, 1, 'graph'], [4, 1, 'graph']]);
            expect(plain.output_lines.hands.length).toBeGreaterThan(0);
        } finally {
            close();
        }
    });
});

test.skipIf(coreMissing() !== undefined)('planning asks the add-on\'s preflight: eligibility, which a run can still refuse', async () => {
    const { config } = frozenRun();
    // the validator refuses a line with no way on: the config goes to the preflight as the run would get it
    const parsed = withSection(config, broken(RIGHT_LOADER)) as unknown as Config;
    // the core's preflight through the registered add-on: both drops eligible, from the config alone
    const planned = plannedOutputLinesOf(parsed)!;
    expect([planned.evidence, planned.drops.map(drop => drop.inserter), [...planned.inserters]]).toEqual(['preflight', [3, 4], [3, 4]]);
    // with copies other than the lines hold, the core refuses the config: no lines are planned
    expect(plannedOutputLinesOf({ ...parsed, setpoint: { ...parsed.setpoint, copies: 2 } })).toBeNull();
});

test.skipIf(coreMissing() !== undefined)('weighs a graph drop and a fallback drop that leave by one lane together, by the add-on\'s preflight', async () => {
    // the iron plate sample at 160 a second, both drops on the left lane: inserter 3 runs on the lines and drains by the
    // left lane, inserter 4 falls back and drops onto the same lane by its belt row; each is 80 of the lane's 120
    const sample = JSON.parse(fs.readFileSync(path.join(ROOT, 'resources/config-samples/smelting/iron-plate/iron-plate-80-car-chest.json'), 'utf8'));
    const { output_belt: _hand, ...without } = sample;
    const section = JSON.parse(fs.readFileSync(SECTION, 'utf8'));
    const config = await parseConfig(JSON.stringify({
        ...without,
        setpoint: { ...without.setpoint, items_per_second: 160 },
        inserters: without.inserters.map((inserter: Record<string, any>, index: number) =>
            index === 2 ? { ...inserter, sink: { ...inserter.sink, drop: { lane: 1, position: 0 } } }
                : index === 3 ? { ...inserter, sink: { ...inserter.sink, drop: { lane: 1, position: 1 } } } : inserter),
        output_lines: {
            lines: [{ id: 'drop', length: 256, feeds: 'drain' }, { id: 'drain', length: 128, end: 'loader' }], side_loads: [], splitters: [],
            drops: [{ ...section.drops[0], line: 'drop' }], terminal_lanes: [{ line: 'drain', belt: 1, lane: 1, physical: 1 }], copies: 1,
            fallbacks: [{ inserter: 4, copy: 1, entity: null, rule: 'drop-no-rule', reason: 'example' }],
        },
    })) as Config;
    expect(outputLinesEligibilityOf(config)!.map(it => [it.inserter, it.eligible])).toEqual([[3, 'graph'], [4, 'fallback']]);
    expect(laneCapacityIssues(config)).toEqual([{ kind: 'drop', belt_id: 1, lanes: [1], inserter_ids: [3, 4], items_per_second: 160, capacity_per_second: 120, copies: 1 }]);
});

test.skipIf(coreMissing() !== undefined)('generating a pasted two-unit gear build hits no preflight refusal from undefined members', () => {
    const unit = (dy: number, first: number) => [
        ...[0, 1, 2, 3, 4].map(k => ({ entity_number: first + k, name: 'turbo-transport-belt', position: { x: k + 0.5, y: dy + 0.5 }, direction: 4 })),
        { entity_number: first + 5, name: 'turbo-loader', position: { x: 6, y: dy + 0.5 }, direction: 4, type: 'input' },
        { entity_number: first + 6, name: 'infinity-chest', position: { x: 7.5, y: dy + 0.5 }, infinity_settings: { remove_unfiltered_items: true } },
        { entity_number: first + 7, name: 'turbo-transport-belt', position: { x: 2.5, y: dy + 1.5 }, direction: 0 },
        { entity_number: first + 8, name: 'stack-inserter', position: { x: 1.5, y: dy + 2.5 }, direction: 8 },
        { entity_number: first + 9, name: 'assembling-machine-3', position: { x: 1.5, y: dy + 4.5 }, recipe: 'iron-gear-wheel' },
        { entity_number: first + 10, name: 'fast-inserter', position: { x: 1.5, y: dy + 6.5 }, direction: 8 },
        { entity_number: first + 11, name: 'infinity-chest', position: { x: 1.5, y: dy + 7.5 }, infinity_settings: { remove_unfiltered_items: false, filters: [{ index: 1, name: 'iron-plate', count: 50, mode: 'exactly' }] } },
        { entity_number: first + 12, name: 'turbo-transport-belt', position: { x: 1.5, y: dy + 1.5 }, direction: 4 },
    ];
    const blueprint = '0' + zlib.deflateSync(JSON.stringify({ blueprint: { item: 'blueprint', entities: [...unit(0, 1), ...unit(10, 14)], version: 562949954076673 } })).toString('base64');
    const data = JSON.parse(fs.readFileSync(path.join(ROOT, 'resources/data-filtered.json'), 'utf8'));
    const all_research = researchTemplateOf('all-finite-research')!;
    const imported = importBlueprint(blueprint, { research: { profile: all_research.name, template: all_research.id, bonuses: all_research.bonuses }, answers: {} }, data);
    if (imported.kind !== 'build' || imported.suggested_target === null) throw new Error('expected an imported gear build');
    const config = ConfigSchema.parse({
        setpoint: imported.suggested_target.target,
        machines: imported.machines,
        inserters: imported.inserters,
        belts: imported.belts,
        chests: imported.chests,
        output_lines: imported.output_lines,
    });
    const addon = loadCore(coreAddonFile());
    const refusals: string[] = [];
    let calls = 0;
    registerOutputLinesPreflight(text => {
        calls++;
        const answer = addon.outputLinesPreflight(text);
        const parsed = JSON.parse(answer);
        if (parsed.ok !== true) refusals.push(String(parsed.refused));
        return answer;
    });
    try {
        generateClockAlternatives(config, { logger: quiet });
    } finally {
        registerOutputLinesPreflight(text => addon.outputLinesPreflight(text));
    }
    expect(calls).toBeGreaterThan(0);
    expect(refusals).toEqual([]);
});
