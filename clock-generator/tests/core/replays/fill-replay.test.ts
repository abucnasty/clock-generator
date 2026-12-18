import { describe, expect, it } from 'vitest';
import { loadConfigFromFile } from '../../../src/config/loader';
import { config_paths } from '../../../src/config/config-paths';
import type { Config } from '../../../src/config';
import { configForSimulator } from '../../../src/crafting/plan/core-config';
import { configOfLanePhaseControl, readControls, type LanePhaseConfig } from '../../game/builds/clock-controls';
import { askCorePart, type PartStep } from '../core-part';

const { over_hood_turbo_trace: native } = readControls<{ over_hood_turbo_trace: { config: LanePhaseConfig; terminal_swings: number } }>('lane-phase-controls.json');
const held = ['inserter:1', 'inserter:2'];
const fillOf = (config: Config, steps: PartStep[]) => askCorePart(configForSimulator(config), steps).answers;
type Fill = { tick: number; report: { ticks: number; end: 'repeat' | 'cap'; period: number | null; phase_ticks: number; changing?: string[] };
    orbit?: { distinct: number; returned: boolean } };
type Phase = { period: number; belts: string[][] };
function runLaneFill(belt: string) {
    const config: Config = {
        ...configOfLanePhaseControl(native.config),
        belts: native.config.belts.map(it => ({ ...it, type: belt })) as Config['belts'],
        overrides: { ...native.config.overrides, terminal_swing_count: native.terminal_swings },
    };
    const [cold, fill, final] = fillOf(config, [{ belt_phase: {} }, { fill: { held } }, { belt_phase: {} }]) as [Phase, Fill, Phase];
    return { cold, fill, final };
}

describe('the fill step', () => {
    it('ends at the lane phase the cold start has at its tick 0, whatever the belt\'s speed', () => {
        for (const [belt, ticks] of [['turbo-transport-belt', 2], ['express-transport-belt', 8], ['transport-belt', 8]] as const) {
            const { cold, fill, final } = runLaneFill(belt);
            expect(cold.period, belt).toBe(ticks);
            expect(fill.report.end, belt).toBe('repeat');
            expect(fill.tick % ticks, belt).toBe(0);
            expect(final.belts, belt).toEqual(cold.belts);
        }
    });

    it('ends where the lane stands as it did at tick 0 and not after a fixed pad: a basic belt takes more ticks than a turbo belt', () => {
        expect(runLaneFill('turbo-transport-belt').fill.tick % 2).toBe(0);
        expect(runLaneFill('transport-belt').fill.tick % 8).toBe(0);
    });

    it('ends a build whose unclocked part keeps flowing at its steady state, and not at the first still tick', async () => {
        const config = await loadConfigFromFile(config_paths.PROCESSING_UNIT_15_CHEST_FED);
        const [fill] = fillOf(config, [{ fill: { held: [], orbit: true } }]) as [Fill];
        expect(fill.report.end).toBe('repeat');
        expect(fill.report.period).toBeGreaterThan(1);
        expect(fill.orbit).toEqual({ distinct: fill.report.period, returned: true });
    });

    it('compares the state exactly: a build that never repeats is stopped at the cap and named, not rounded into a repeat', async () => {
        const config = await loadConfigFromFile(config_paths.LOGISTIC_SCIENCE_240);
        const [fill] = fillOf(config, [{ fill: { held: [] } }]) as [Fill];
        expect(fill.report).toEqual({ ticks: 100000, end: 'cap', period: null, phase_ticks: 0,
            changing: ['belt:1', 'machine:1', 'inserter:2', 'scheduling'] });
    });

    it('starts a machine that no inserter feeds full: a casting foundry on fluid has made all it holds', async () => {
        const config = await loadConfigFromFile(config_paths.PROCESSING_UNIT_80_CIRCUIT_EXPORT);
        const fed = new Set(config.inserters.filter(it => it.sink.type === 'machine').map(it => it.sink.id));
        const read = config.machines.map((machine, index) => machine.id ?? index + 1).filter(id => !fed.has(id))
            .map(id => ({ machine_outputs: { machine: `machine:${id}` } }));
        expect(read.length).toBeGreaterThan(0);
        const held = config.inserters.map((it, index) => `inserter:${it.id ?? index + 1}`);
        const result = fillOf(config, [...read, { fill: { held } }, ...read]);
        expect((result.slice(0, read.length) as number[][]).flat().every(count => count === 0)).toBe(true);
        expect((result[read.length] as Fill).report.end).toBe('repeat');
        expect((result.slice(read.length + 1) as number[][]).every(outputs => outputs.some(count => count > 0))).toBe(true);
    });
});
