// The output belt run's hand accounting with an inserter that puts down one item a drop: the iron plate sample's frozen
// run of one copy on its output lines, its two output inserters made bulk inserters with a hand of 12 on lanes of belt
// stack 4. A hand is done on its twelfth placement, not while the hand still holds items. The control is the same run
// with stack inserters of the same hand: three stacks a hand.
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { expect, test } from 'vitest';
import { loadCore, openCoreJob } from '../../src/core-node';
import { decodeCorpus } from '../../src/crafting/plan/run-corpus';
import { coreAddonFile, coreMissing } from './core-backend';

const ROOT = path.resolve(__dirname, '../..');
const SECTION = path.join(ROOT, 'src/entities/belt/join/fixtures/converted-output-lines/iron-plate-80-car-chest.json');
const OUTPUTS = [3, 4];

interface RunConfig {
    inserters: { id?: number; prototype?: string; quality?: string; stack_size?: number; sink: { type: string; id: number } }[];
    belts: { id: number; lanes: { stack_size: number }[] }[];
    output_belt?: unknown;
}

/** The sample's first frozen run of one copy that puts on its output belt: its config and its options' text */
function frozenRun(): { config: RunConfig; options: string } {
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

interface HandRecord { inserter: number; stacks: { put: number }[]; last: number | null }

/** The hands the run records on its output lines with both output inserters of that kind, a hand of 12 */
function handsOf(prototype: string): HandRecord[] {
    const { config, options } = frozenRun();
    const { output_belt: _output_belt, ...without } = config;
    const inserters = config.inserters.map((it, at) => OUTPUTS.includes(it.id ?? at + 1) ? { ...it, prototype, quality: 'legendary', stack_size: 12 } : it);
    for (const it of inserters.filter((it, at) => OUTPUTS.includes(it.id ?? at + 1))) {
        expect(it.sink.type).toBe('belt');
        expect(config.belts.find(belt => belt.id === it.sink.id)!.lanes.map(lane => lane.stack_size)).toEqual([4, 4]);
    }
    const core = openCoreJob(loadCore(coreAddonFile()));
    try {
        const answer = decodeCorpus(core.call.run(JSON.stringify({
            config: JSON.stringify({ ...without, inserters, output_lines: JSON.parse(fs.readFileSync(SECTION, 'utf8')) }), options,
        }))) as { ok: boolean; output_lines: { statuses: { inserter: number; status: string }[]; hands: HandRecord[] } };
        expect(answer.ok).toBe(true);
        expect(answer.output_lines.statuses.map(it => [it.inserter, it.status])).toEqual(OUTPUTS.map(id => [id, 'graph']));
        return answer.output_lines.hands;
    } finally {
        core.close();
    }
}

test.skipIf(coreMissing() !== undefined)('a bulk inserter with a hand of 12 on a lane of belt stack 4: a hand of the output belt run is done after 12 placements, on the tick of the last', () => {
    const done = handsOf('bulk-inserter').filter(hand => hand.last !== null);
    expect(done.length).toBeGreaterThan(0);
    expect(new Set(done.map(hand => hand.inserter))).toEqual(new Set(OUTPUTS));
    expect([...new Set(done.map(hand => hand.stacks.length))]).toEqual([12]);
    expect(done.every(hand => hand.last === hand.stacks[11]!.put && new Set(hand.stacks.map(stack => stack.put)).size === 12)).toBe(true);
});

test.skipIf(coreMissing() !== undefined)('the control: a stack inserter with the same hand is done after 3 stacks', () => {
    const done = handsOf('stack-inserter').filter(hand => hand.last !== null);
    expect(done.length).toBeGreaterThan(0);
    expect([...new Set(done.map(hand => hand.stacks.length))]).toEqual([3]);
    expect(done.every(hand => hand.last === hand.stacks[2]!.put)).toBe(true);
});
