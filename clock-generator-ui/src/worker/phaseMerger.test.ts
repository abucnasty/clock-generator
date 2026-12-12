import factorioData from '../../../clock-generator/resources/data-filtered.json?raw';
import automation from '../../../clock-generator/record/config-AUTOMATION_SCIENCE_240.json';
import chemical from '../../../clock-generator/record/config-CHEMICAL_SCIENCE_240_SHARED_FOUNDRY.json';
import { expect, it } from 'vitest';
import { coreModule } from '../test/coreWasm';
import { openCoreJob } from './coreSession';

const { process } = globalThis as unknown as {
    process: {
        getBuiltinModule(name: 'node:module'): { createRequire(url: string): { (file: string): unknown; resolve(file: string): string } };
        getBuiltinModule(name: 'node:fs'): { existsSync(file: string): boolean };
    };
};
const require = process.getBuiltinModule('node:module').createRequire(import.meta.url);
const fromEngine = process.getBuiltinModule('node:module').createRequire(require.resolve('clock-generator'));
const native = fromEngine('./core-node.js') as typeof import('../../../clock-generator/dist/core-node');

// The UI-only workflow builds WASM. Run host parity wherever both builds are present.
it.skipIf(!process.getBuiltinModule('node:fs').existsSync(native.ADDON_FILE)).each([
    { sample: 'AUTOMATION_SCIENCE_240', record: automation, period: 72, expected: 32, outputIds: ['inserter:2'] },
    { sample: 'CHEMICAL_SCIENCE_240_SHARED_FOUNDRY', record: chemical, period: 352, expected: 256,
        outputIds: ['inserter:1', 'inserter:2', 'inserter:3', 'inserter:4'] },
] as const)('answers identical Node and WASM phase proofs for $sample', async ({ sample, record, period, expected, outputIds }) => {
    fromEngine('./index.js');
    const { ConfigPaths } = fromEngine('./config/config-paths.js') as typeof import('../../../clock-generator/dist/config/config-paths');
    const { loadConfigFromFile } = fromEngine('./config/loader.js') as typeof import('../../../clock-generator/dist/config/loader');
    const { OpenRange } = fromEngine('./data-types/index.js') as typeof import('../../../clock-generator/dist/data-types');
    const { buildAsBuiltConfig } = fromEngine('./crafting/trial.js') as typeof import('../../../clock-generator/dist/crafting/trial');
    const { requestOf } = fromEngine('./crafting/plan/run-backend.js') as typeof import('../../../clock-generator/dist/crafting/plan/run-backend');
    const loaded = await loadConfigFromFile(ConfigPaths[sample]);
    const config = sample === 'AUTOMATION_SCIENCE_240' ?
        { ...loaded, overrides: { ...loaded.overrides, lcm: 2, terminal_swing_count: 1 } } : loaded;
    const windows = new Map(Object.entries(record.selected_windows).map(([id, spec]) => [
        id, spec.split(',').map(part => {
            const [start, end = start] = part.split('-').map(Number);
            return OpenRange.from(start, end);
        }),
    ]));
    const built = buildAsBuiltConfig(config, windows, period);
    const node = native.openCoreJob(native.loadCore(native.ADDON_FILE));
    const wasm = openCoreJob(coreModule, factorioData);
    try {
        for (const fill_start of [false, true]) {
            const encoded = requestOf(built, { cold_start: true, fill_start: fill_start || undefined }, {});
            const options = { ...JSON.parse(encoded.options_text), phase_merger: {
                counter_ticks: period, bin_ticks: period, max_crossings: 48, circuit_latency: 2,
                output_ids: outputIds, rotated_ids: [...windows.keys()],
                can_merge: true, expected_per_bin: expected, tolerance: 1, stride_window_cycles: 1,
            } };
            const request = JSON.stringify({ config: encoded.config_text, options: JSON.stringify(options), members: {} });
            const answer = JSON.parse(node.call.run(request));
            expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true, phase_merger: { holds: true, phases_checked: period } });
            expect(JSON.parse(wasm.run(request))).toEqual(answer);
        }
    } finally {
        wasm.close();
        node.close();
    }
});
