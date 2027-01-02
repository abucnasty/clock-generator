import { describe, expect, it } from 'vitest';
import type { TimelineSeries } from 'clock-generator/browser';
import { timelineValueAt, validInspection } from './timelineInspection';
const series: TimelineSeries = { id: 'stock', label: 'Stock', group: 'inventory', unit: 'items', ticks: [0, 10, 11, 12, 30], values: [4, 5, 100, 0, 9] };

describe('timeline inspection', () => {
    it('reads the value carried to a tick', () => {
        expect(timelineValueAt(series, 11)).toBe(100);
        expect(timelineValueAt(series, 29)).toBe(0);
    });
    it('migrates unknown persisted inspection choices safely and separates plan/clock ranges', () => {
        expect(validInspection({ view: 'broken', tick: Infinity, entityId: 'anything', signals: ['inventory', 'evil', 'inventory'], ranges: { plan: { start: 10, end: 20 }, clock: { start: -1, end: 30 } } })).toMatchObject({
            view: 'windows', tick: 0, entityId: null, signals: ['inventory'], ranges: { plan: { start: 10, end: 20 } },
        });
    });
});

it('migrates saved Entity states views to the Activity states-only preset without losing context', () => {
    expect(validInspection({ view: 'states', signals: ['inventory', 'transfers'], entityId: 'inserter:12', tick: 235, run: 'plan', ranges: { plan: { start: 220, end: 253 } } })).toMatchObject({
        view: 'activity', signals: ['state'], entityId: 'inserter:12', tick: 235, run: 'plan', ranges: { plan: { start: 220, end: 253 } },
    });
});

it('discards legacy A/B choices while retaining workspace context', () => {
    const saved = { view: 'activity', run: 'clock', entityId: 'inserter:5', tick: 235, signals: ['state', 'hand'], showConnections: true, ranges: { clock: { start: 220, end: 253 } }, comparisonId: 'swings-2' };
    const restored = validInspection(saved);
    expect(restored).toEqual({ view: 'activity', run: 'clock', entityId: 'inserter:5', tick: 235, signals: ['state', 'hand'], showConnections: true, ranges: { clock: { start: 220, end: 253 } } });
    expect(restored).not.toHaveProperty('comparisonId');
});

it('persists planned output-cycle navigation without altering normal timeline ranges', () => {
    const saved = validInspection({ view: 'cycles', cycleIndex: 4, tick: 384, ranges: { windows: { start: 10, end: 60 } } });
    expect(saved).toMatchObject({ view: 'cycles', cycleIndex: 4, tick: 384, ranges: { windows: { start: 10, end: 60 } } });
    expect(validInspection({ cycleIndex: -1 })).not.toHaveProperty('cycleIndex');
});

it('migrates a remembered Flow replay view to Enable windows and drops Flow replay settings without error', () => {
    const saved = validInspection({
        view: 'flow',
        tick: 42,
        entityId: 'inserter:1',
        replaySpeed: 4,
        replayCycleOnly: true,
        replayFocus: true,
        replayTransferScope: 'selection',
        replayViewport: { x: 20, y: -30, zoom: 0.8 },
    });
    expect(saved).toMatchObject({ view: 'windows', tick: 42, entityId: 'inserter:1' });
    for (const key of ['replaySpeed', 'replayCycleOnly', 'replayFocus', 'replayTransferScope', 'replayViewport']) {
        expect(saved).not.toHaveProperty(key);
    }
});
