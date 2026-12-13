import factorioData from '../../../clock-generator/resources/data-filtered.json?raw';
import automation from '../../../clock-generator/record/config-AUTOMATION_SCIENCE_240.json';
import wagon from '../../../clock-generator/record/containers-container-wagon-legendary.json';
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

// UI-only CI builds WASM. With both bindings installed, every case must run.
it.skipIf(!process.getBuiltinModule('node:fs').existsSync(native.ADDON_FILE))(
    'answers identical orbit proofs, samples, and loss trials in Node and browser WASM', async () => {
        const { ConfigPaths } = fromEngine('./config/config-paths.js') as typeof import('../../../clock-generator/dist/config/config-paths');
        const { loadConfigFromFile, parseConfig } = fromEngine('./config/loader.js') as typeof import('../../../clock-generator/dist/config/loader');
        const { OpenRange } = fromEngine('./data-types/index.js') as typeof import('../../../clock-generator/dist/data-types');
        const { buildAsBuiltConfig } = fromEngine('./crafting/trial.js') as typeof import('../../../clock-generator/dist/crafting/trial');
        const { requestOf } = fromEngine('./crafting/plan/run-backend.js') as typeof import('../../../clock-generator/dist/crafting/plan/run-backend');
        fromEngine('./index.js');
        const loaded = await loadConfigFromFile(ConfigPaths.AUTOMATION_SCIENCE_240);
        const repeat_config = { ...loaded, overrides: { ...loaded.overrides, lcm: 2, terminal_swing_count: 1 } };
        const wagon_config = await parseConfig(JSON.stringify({
            setpoint: { item: 'iron-gear-wheel', items_per_second: 5, copies: 1 },
            machines: [{ id: 1, prototype: 'assembling-machine-3', recipe: 'iron-gear-wheel', crafting_speed: 3.125, productivity: 0 }],
            belts: [],
            chests: [
                { id: 1, type: 'cargo-wagon', quality: 'legendary' },
                { id: 2, type: 'infinity-chest', item_filter: [], remove_unfiltered_items: true },
                { id: 10, type: 'infinity-chest', item_filter: [{ item_name: 'iron-plate', request_count: 200 }] },
            ],
            inserters: [
                { id: 1, source: { type: 'chest', id: 10 }, sink: { type: 'chest', id: 1 }, stack_size: 16, filters: ['iron-plate'] },
                { id: 3, source: { type: 'chest', id: 1 }, sink: { type: 'machine', id: 1 }, stack_size: 16 },
                { id: 4, source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 2 }, stack_size: 16 },
            ],
        }));
        const windowsOf = (selected: Record<string, string>) => new Map(Object.entries(selected).map(([id, spec]) => [
            id, spec.split(',').map(part => {
                const [start, end] = part.split('-').map(Number);
                return OpenRange.from(start, end);
            }),
        ]));
        const selected = automation.alternatives.find(clock => clock.id === automation.selected)!;
        const period = selected.window_cycle_ticks;
        const proven = buildAsBuiltConfig(repeat_config, windowsOf(automation.selected_windows), period);
        const sampled = buildAsBuiltConfig(wagon_config, windowsOf(wagon.selected_windows), 192);
        const common = { orbit_judging: true, cold_start: true };
        const recorded = { ...common, detect_repeat: true, observation_ticks: 36_000, record_histories: false,
            simulate_window_cycles: 2, machine_stock: true, stock_detail: 'hands' as const };
        const node = native.openCoreJob(native.loadCore(native.ADDON_FILE));
        const wasm = openCoreJob(coreModule, factorioData);
        try {
            const both = (request: string) => {
                const answer = JSON.parse(node.call.run(request));
                expect(answer, JSON.stringify(answer).slice(0, 1000)).toMatchObject({ ok: true });
                expect(JSON.parse(wasm.run(request))).toEqual(answer);
                return answer;
            };
            const stock = { stock: true, stock_runs: true };
            const proof = both(requestOf(proven, { ...recorded, window_cycle_ticks: period }, stock).text);
            expect(proof.fields.state_repeat).toMatchObject({ bin_ticks: period, cycle_bins: expect.any(Number) });
            const sample = both(requestOf(sampled, { ...recorded, window_cycle_ticks: 192 }, stock).text);
            expect(sample.fields.state_repeat).toEqual({ '~': 'u' });
            expect(sample.fields['recorded_duration.ticks']).toBe(36_000);
            const loss = both(requestOf(proven, { ...common, window_cycle_ticks: period,
                disturbance_trial: { loss: { kind: 'output', item: 'automation-science-pack' }, window_cycle_ticks: period,
                    expected_output_items: period * selected.rate / (60 * 9), loss_limit_ticks: 2 * period, places: [0], shares: [1] },
            }, {}).text);
            expect(loss.fields.disturbance_trial.trials).toHaveLength(1);
            expect(loss.loops.loss).toBe(loss.fields.disturbance_trial.ticks);
        } finally {
            wasm.close();
            node.close();
        }
    },
);
