import { describe, expect, it } from 'vitest';
import { ConfigSchema } from 'clock-generator/browser';
import factorioData from '../../../clock-generator/resources/data-filtered.json?raw';
import stoneBrick from '../../../clock-generator/resources/config-samples/smelting/stone-brick/stone-brick-120-drill-direct-insert.json?raw';
import { core_module } from '../test/coreWasm';
import { openCoreJob } from './coreSession';

function runTimeline(options: object, copies?: object) {
    const sample = JSON.parse(stoneBrick);
    const config = ConfigSchema.parse({
        ...sample,
        setpoint: { ...sample.setpoint, items_per_second: 20, copies: copies ? 2 : 1 },
        belts: sample.belts.map((belt: { lanes: object[] }) => ({
            ...belt, lanes: belt.lanes.map(lane => ({ ...lane, lane_end: { kind: 'infinite' } })),
        })),
        chests: [{ id: 1, type: 'infinity-chest', item_filter: [] }],
        inserters: [{ ...sample.inserters[0], overrides: { enable_control: { mode: 'ALWAYS' } } }],
        drills: { configs: [{ ...sample.drills.configs[0], overrides: { enable_control: { mode: 'ALWAYS' } } }] },
    });
    const job = openCoreJob(core_module, factorioData);
    try {
        const result = JSON.parse(job.run(JSON.stringify({
            config: JSON.stringify(config),
            options: JSON.stringify({ cold_start: true, warmup_window_cycles: 0, ...options }),
            members: { timeline_recording: true },
            ...(copies && { copies: JSON.stringify(copies) }),
        })));
        expect(result.ok, result.refused).toBe(true);
        return result.timeline_recording;
    } finally {
        job.close();
    }
}

describe('WASM timeline recording', () => {
    it('samples tick zero of a 10648/1 period', () => {
        const timeline = runTimeline({
            window_cycle_ticks: 10648,
            exact_window_cycle: { numerator: 10648, denominator: 1 },
            timeline_recording: { window_cycle_ticks: 10648, max_ticks: 0 },
        });
        expect(timeline).toMatchObject({ end_tick: 0, requested_ticks: 10648, truncated: true, events: [] });
        expect(timeline.entities[0]).toEqual(['machine:1', expect.arrayContaining([['state', [0], [expect.any(String)]]])]);
    });

    it('records a fractional period through the next whole tick', () => {
        const timeline = runTimeline({
            exact_window_cycle: { numerator: 640, denominator: 3 },
            timeline_recording: { window_cycle_ticks: 640 / 3 },
        });
        expect(timeline).toMatchObject({ end_tick: 214, requested_ticks: 640 / 3, truncated: false });
    });

    it('records entities and same-tick events in copy order', () => {
        const timeline = runTimeline({
            build_copies: 2,
            timeline_recording: { window_cycle_ticks: 480 },
        }, { rows: [], copies: { later: ['whole'] } });
        const ids = timeline.entities.map(([id]: [string, unknown]) => id);
        expect(ids).toEqual([
            'machine:1', 'chest:1', 'inserter:1', 'drill:1',
            'machine:100001', 'chest:100001', 'inserter:100001', 'drill:100001',
        ]);
        const by_tick = new Map<number, string[]>();
        for (const [id, , tick] of timeline.events) {
            const at = by_tick.get(tick) ?? [];
            at.push(id);
            by_tick.set(tick, at);
        }
        const tie = [...by_tick.values()].find(at => at.includes('inserter:1') && at.includes('machine:100001'));
        expect(tie).toBeDefined();
        expect(tie!.lastIndexOf('inserter:1')).toBeLessThan(tie!.indexOf('machine:100001'));
    });

    it('uses the run period for the span when the timeline names another period', () => {
        const timeline = runTimeline({
            window_cycle_ticks: 240,
            timeline_recording: { window_cycle_ticks: 120, settle_window_cycles: 2 },
        });
        expect(timeline).toMatchObject({ end_tick: 240, requested_ticks: 240, ticks_before_recording: 480 });
    });
});
