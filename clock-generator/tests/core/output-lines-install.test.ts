// The install of `output_lines` in a run of one copy, on the iron plate sample (two output inserters, each on a lane of its
// own: two components of the lines): a component the run cannot take falls back with a `runtime-refused` record for each
// of its drops, the other installs; with every component refused the run goes on as one with no output section. The
// answer gives the lines' statuses in its member `output_lines`.
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { expect, test } from 'vitest';
import { loadCore, openCoreJob } from '../../src/core-node';
import { decodeCorpus } from '../../src/crafting/plan/run-corpus';
import { coreAddonFile, coreMissing } from './core-backend';
import { firstDifference } from './first-difference';
import { parseConfig } from '../../src/config/loader';
import type { Config } from '../../src/config/schema';
import { quiet } from '../../src/crafting/generate-blueprint-test-helpers';
import { outputLinesOfRun } from '../../src/crafting/plan/core-result';
import { runBuild } from '../../src/crafting/plan/unclocked-run';

const ROOT = path.resolve(__dirname, '../..');
const SECTION = path.join(ROOT, 'src/entities/belt/join/fixtures/converted-output-lines/iron-plate-80-car-chest.json');
const RIGHT_LOADER = "the infinite end's loader, right lane";
const LEFT_LOADER = "the infinite end's loader, left lane";

/** The sample's first frozen run of one copy that puts in its output belt: its config and its options' text */
function frozenRun(): { config: Record<string, unknown>; options: string } {
    const unpacked = zlib.zstdDecompressSync(fs.readFileSync(path.join(__dirname, 'frozen', 'requests.jsonl.zst'))).toString('utf8');
    const configs = new Map<string, string>();
    const requests: { job: string; config: string; options: string }[] = [];
    for (const line of unpacked.split('\n').filter(it => it.length > 0)) {
        const record = JSON.parse(line);
        if (record.sha256 !== undefined) configs.set(record.sha256, record.text);
        else requests.push(record);
    }
    const request = requests.find(it => it.job.endsWith('config-IRON_PLATE_80_CAR_CHEST') && JSON.parse(it.options).output_belt === true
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
        const { output_lines: _member, ...rest } = asked;
        expect(firstDifference(plain, rest)).toBeUndefined();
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
    expect(lines!.misses).toBeNull();
    // a run of the hand section has none
    expect(outputLinesOfRun(runBuild(await parseConfig(text), { logger: quiet, output_belt: true }))).toBeUndefined();
});
