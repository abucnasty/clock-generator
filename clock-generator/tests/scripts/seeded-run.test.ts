// scripts/seeded-run.js: seeding a clock-only simulator run from a recording's machine stock and inserter hands.
import { describe, expect, it } from 'vitest';
import { config_paths } from '../../src/config/config-paths';
import { loadConfigFromFile } from '../../src/config/loader';
import type { Config } from '../../src/config/schema';
import { generateClockForConfig } from '../../src/crafting/generate/generate-clock';
import { quiet } from '../../src/crafting/generate-blueprint-test-helpers';
import { matchRecordingToConfig } from '../../src/verification/entity-matching';
import type { Recording } from '../../src/verification/recording';
import { simulateRecording } from '../../src/verification/simulated-recording';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const seeded_run = require('../../scripts/seeded-run') as {
    default_sim_offset: number;
    seedOfRecording: (game: Recording, gameMatch: ReturnType<typeof matchRecordingToConfig>, config: Config, clock: { windows: unknown; period: number; clock_ticks: number }, options?: { staged?: boolean; how?: 'settled' | 'first' }) => {
        seed: {
            applied: boolean;
            complete: boolean;
            sample: number;
            position: number;
            start_stock: Record<string, unknown>;
            start_hands: Record<string, unknown>;
            hands_not_empty: number;
            not_seeded: string[];
        };
        settling: unknown;
    };
    seedInput: (seed: unknown) => { sample: number; position: number; start_stock: Record<string, unknown>; start_hands: Record<string, unknown> };
    simulateRun: (config: Config, clock: { windows: unknown; period: number; clock_ticks: number }, options: { periods: number; seed?: unknown; offset: number; staged?: boolean }) => Recording & { wake_ticks: Record<string, number[]> };
    judgedWakeUps: (config: Config, game: Recording, gameMatch: ReturnType<typeof matchRecordingToConfig>, clock: { windows: unknown; period: number; clock_ticks: number }, options?: { offset?: number }) => {
        judged_run: 'seeded' | 'cold';
        wake_ups_per_minute: number | undefined;
        seed: { applied: boolean; complete: boolean | null; sample: number | null; reason: string | null };
    };
};

function shiftChangeList<T>(list: [number, T][], from: number): [number, T][] {
    const out: [number, T][] = [];
    for (const [index, value] of list) {
        if (index <= from) {
            if (out.length) out.pop();
            out.push([0, value]);
        } else {
            out.push([index - from, value]);
        }
    }
    return out;
}

function sliceRecording(recording: Recording, from: number): Recording {
    return {
        ...recording,
        sample_count: recording.sample_count - from,
        clock: recording.clock ? { values: recording.clock.values.slice(from) } : undefined,
        machines: recording.machines.map(machine => ({
            ...machine,
            samples: {
                ...machine.samples,
                status: shiftChangeList(machine.samples.status, from),
                crafting_progress: machine.samples.crafting_progress.slice(from),
                bonus_progress: machine.samples.bonus_progress.slice(from),
                products_finished: machine.samples.products_finished.slice(from),
                inputs: Object.fromEntries(Object.entries(machine.samples.inputs).map(([item, series]) => [item, series.slice(from)])),
                outputs: Object.fromEntries(Object.entries(machine.samples.outputs).map(([item, series]) => [item, series.slice(from)])),
            },
        })),
        inserters: recording.inserters.map(inserter => ({
            ...inserter,
            samples: {
                ...inserter.samples,
                held_count: inserter.samples.held_count.slice(from),
                held_item: shiftChangeList(inserter.samples.held_item, from),
                status: shiftChangeList(inserter.samples.status, from),
            },
        })),
    };
}

function withRareQuality(config: Config): Config {
    const rewrite = (value: unknown): unknown => {
        if (Array.isArray(value)) return value.map(rewrite);
        if (value === null || typeof value !== 'object') return value;
        const record = value as Record<string, unknown>;
        if (typeof record.name === 'string' && record.quality === 'normal' && Object.keys(record).length === 2) {
            return { name: record.name, quality: 'rare' };
        }
        return Object.fromEntries(Object.entries(record).map(([key, entry]) => [key, rewrite(entry)]));
    };
    return rewrite(config) as Config;
}

describe('scripts/seeded-run.js', () => {
    it('runs a seeded simulation with machine stock and held inserter hands through the simulator', async () => {
        const config = await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_240);
        const generated = generateClockForConfig(config, { logger: quiet });
        const period = generated.simulation_duration.ticks;
        const clock = { windows: generated.clock_windows, period, clock_ticks: period };
        const full = simulateRecording(config, generated.clock_windows, period, period * 6, period);
        // Pick a sample where at least one inserter holds items so both start_stock and start_hands are sent to the core.
        const held_sample = full.inserters
            .flatMap(ins => ins.samples.held_count.map((count, index) => count > 0 ? index : -1))
            .find(index => index > 0 && index < period * 2);
        expect(held_sample, 'expected a sample with a non-empty inserter hand').toBeDefined();

        const recording = sliceRecording(full, held_sample!);
        const match = matchRecordingToConfig(recording, config);
        const { seed } = seeded_run.seedOfRecording(recording, match, config, clock, { how: 'first' });

        expect(seed.applied).toBe(true);
        expect(seed.complete).toBe(true);
        expect(seed.hands_not_empty).toBeGreaterThan(0);
        expect(seed.not_seeded[0]).not.toContain('undefined');

        const simulated = seeded_run.simulateRun(config, clock, {
            periods: 2,
            seed: JSON.parse(JSON.stringify(seeded_run.seedInput(seed))),
            offset: seeded_run.default_sim_offset,
        });
        expect(simulated.sample_count).toBeGreaterThan(0);

        const judged = seeded_run.judgedWakeUps(config, recording, match, clock);
        expect(judged.judged_run).toBe('seeded');
        expect(judged.wake_ups_per_minute).toBeTypeOf('number');
        expect(Number.isFinite(judged.wake_ups_per_minute)).toBe(true);
    });

    it('resolves non-normal item qualities from the config when seeding a quality build', async () => {
        const config = withRareQuality(await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_240));
        const generated = generateClockForConfig(config, { logger: quiet });
        const period = generated.simulation_duration.ticks;
        const clock = { windows: generated.clock_windows, period, clock_ticks: period };
        const full = simulateRecording(config, generated.clock_windows, period, period * 4, period);
        const held_sample = full.inserters
            .flatMap(ins => ins.samples.held_count.map((count, index) => count > 0 ? index : -1))
            .find(index => index > 0 && index < period * 2);
        expect(held_sample, 'expected a sample with a non-empty inserter hand').toBeDefined();

        const recording = sliceRecording(full, held_sample!);
        const match = matchRecordingToConfig(recording, config);
        const { seed } = seeded_run.seedOfRecording(recording, match, config, clock, { how: 'first' });

        expect(seed.hands_not_empty).toBeGreaterThan(0);
        const simulated = seeded_run.simulateRun(config, clock, {
            periods: 2,
            seed: JSON.parse(JSON.stringify(seeded_run.seedInput(seed))),
            offset: seeded_run.default_sim_offset,
        });
        expect(simulated.sample_count).toBeGreaterThan(0);
    });
});
