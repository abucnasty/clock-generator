// @vitest-environment happy-dom
import * as engine from 'clock-generator/browser';
import { installRunBackend, type TimelineEvent } from 'clock-generator/browser';
import factorioDataRaw from 'clock-generator/resources/data-filtered.json?raw';
import accumulatorScaffold from 'clock-generator/resources/config-samples/intermediates/accumulator/accumulator-320.scaffold?raw';
import chemicalScaffold from 'clock-generator/resources/config-samples/science/chemical/chemical-240-shared-foundry.scaffold?raw';
import automationBlueprint from 'clock-generator/resources/config-samples/science/automation/automation-240-build.blueprint?raw';
import automationAnswers from 'clock-generator/resources/config-samples/science/automation/automation-240-build.answers?raw';
import productionBlueprint from 'clock-generator/resources/config-samples/science/production/production-120-two-belts-build.blueprint?raw';
import productionAnswers from 'clock-generator/resources/config-samples/science/production/production-120-two-belts-build.answers?raw';
import agriculturalBlueprint from 'clock-generator/resources/config-samples/science/agricultural/agricultural-250-build.blueprint?raw';
import agriculturalAnswers from 'clock-generator/resources/config-samples/science/agricultural/agricultural-250-build.answers?raw';
import carChestConfigRaw from 'clock-generator/resources/config-samples/smelting/iron-plate/iron-plate-80-car-chest.json?raw';
import circuitChestConfigRaw from 'clock-generator/resources/config-samples/intermediates/electronic-circuit/electronic-circuit-2-belt-chest.json?raw';
import allResearch from 'clock-generator/test-data/import/parts/all-research.json';
import { describe, expect, it } from 'vitest';
import { installBrowserSimulatorForTests } from '@/test/browserSimulator';
import { cableLayout } from '@/test/layoutBuild';
import { buildPictureOf, keptPictureOf } from '@/utils/layoutBuildPicture';
import { timelineValueAt } from '@/utils/timelineInspection';
import { buildExampleLayout, type ExampleAnswers } from '../../../../scripts/example-layout';
import { armAngleAt, createLayoutReplayIndex, entityStateAt, inserterRotationTicks } from './replayState';

installBrowserSimulatorForTests(installRunBackend);

const factorio_data = JSON.parse(factorioDataRaw) as engine.FactorioData;
engine.FactorioDataService.initialize(factorio_data);

function once<T>(make: () => T): () => T {
    let cached: T | undefined;
    return () => (cached ??= make());
}

const cableHalfConfig = once(() => {
    const { build: cableBuild } = cableLayout(engine);
    const read = engine.readLayoutBuild(cableBuild(0.5), factorio_data);
    if (read.kind !== 'read' || read.status !== 'ready') throw new Error('expected ready cable build');
    return read.config;
});

describe('inserterRotationTicks', () => {
    it('matches the real simulator pickup-to-drop turn time for every supported prototype and quality', () => {
        const base_config = cableHalfConfig();
        // Take the output inserter (machine -> belt): pickup takes 1 tick from machine, then rotates rotationTicks to drop.
        const out_idx = base_config.inserters.findIndex(ins => ins.source.type === 'machine');
        expect(out_idx).toBeGreaterThanOrEqual(0);
        const out_id = `inserter:${base_config.inserters[out_idx].id ?? out_idx + 1}`;
        for (const [prototype, row] of Object.entries(factorio_data.inserter)) {
            if (row.energy_source.type === 'burner') continue;
            for (const quality of Object.keys(factorio_data.quality)) {
                const config: engine.Config = {
                    ...base_config,
                    inserters: base_config.inserters.map((ins, i) => i === out_idx
                        ? { ...ins, prototype: prototype as typeof ins.prototype, quality: quality as typeof ins.quality, stack_size: 1 }
                        : ins),
                };
                const recording = engine.recordSimulationTimeline({
                    config, mode: 'clock', window_cycle_ticks: 240, terminal_swing_count: 1, windows: {},
                });
                const events = recording.events.filter(e => e.entity_id === out_id && (e.kind === 'pickup' || e.kind === 'drop'));
                const pickup = events.find(e => e.kind === 'pickup')!;
                const drop = events.find(e => e.kind === 'drop' && e.tick > pickup.tick)!;
                expect(inserterRotationTicks(prototype, quality), `${prototype} ${quality}`).toBe(drop.tick - pickup.tick - 1);
            }
        }
    });
});

describe('armAngleAt', () => {
    it('moves full hands immediately to wait at destination, holds part hands at source, wraps split runs, and matches forwards, backwards and on jumps', () => {
        // Full hand: pickup at 10..11 (full), drop at 30..32 (waited over destination!), rotation 4 (turn_span = 5)
        const full_runs = [
            { kind: 'pickup' as const, start: 10, end: 11, full: true },
            { kind: 'drop' as const, start: 30, end: 32 },
            { kind: 'pickup' as const, start: 34, end: 34, full: true }, // gap 2 < turn_span 5 -> shortened
            { kind: 'drop' as const, start: 36, end: 36 },               // gap 2 < turn_span 5 -> shortened
        ];
        const opts = { period: 50, wrap: false, sink_can_wait_at_drop: true };
        // Full hand leaves immediately at 11 -> arrives at 11 + 5 = 16 -> waits at 1 through 30..32
        expect(armAngleAt(full_runs, 4, 10, opts)).toBe(0);
        expect(armAngleAt(full_runs, 4, 11, opts)).toBe(0);
        expect(armAngleAt(full_runs, 4, 13.5, opts)).toBeCloseTo(0.5, 6);
        expect(armAngleAt(full_runs, 4, 16, opts)).toBe(1);
        expect(armAngleAt(full_runs, 4, 25, opts)).toBe(1);
        expect(armAngleAt(full_runs, 4, 30, opts)).toBe(1);
        expect(armAngleAt(full_runs, 4, 32, opts)).toBe(1);
        // Shortened return 32..34 -> mid is 0.5, 34 is 0
        expect(armAngleAt(full_runs, 4, 33, opts)).toBeCloseTo(0.5, 6);
        expect(armAngleAt(full_runs, 4, 34, opts)).toBe(0);
        // Shortened swing 34..36 -> mid is 0.5, 36 is 1
        expect(armAngleAt(full_runs, 4, 35, opts)).toBeCloseTo(0.5, 6);
        expect(armAngleAt(full_runs, 4, 36, opts)).toBe(1);
        // Trailing return 36..41 -> 1..0, then rests at 0
        expect(armAngleAt(full_runs, 4, 38.5, opts)).toBeCloseTo(0.5, 6);
        expect(armAngleAt(full_runs, 4, 41, opts)).toBe(0);

        // Part hand waits at source until latest start (30 - 5 = 25)
        const part_runs = [
            { kind: 'pickup' as const, start: 10, end: 11, full: false },
            { kind: 'drop' as const, start: 30, end: 30 },
        ];
        expect(armAngleAt(part_runs, 4, 15, opts)).toBe(0);
        expect(armAngleAt(part_runs, 4, 25, opts)).toBe(0);
        expect(armAngleAt(part_runs, 4, 27.5, opts)).toBeCloseTo(0.5, 6);
        expect(armAngleAt(part_runs, 4, 30, opts)).toBe(1);

        // First and last run both drops across period end -> stays at drop (1) across 0 and end
        const split_drops = [
            { kind: 'drop' as const, start: 2, end: 3 },
            { kind: 'pickup' as const, start: 20, end: 20, full: true },
            { kind: 'drop' as const, start: 48, end: 49 },
        ];
        expect(armAngleAt(split_drops, 4, 0, { period: 50, wrap: true })).toBe(1);
        expect(armAngleAt(split_drops, 4, 1, { period: 50, wrap: true })).toBe(1);
        expect(armAngleAt(split_drops, 4, 49.5, { period: 50, wrap: true })).toBe(1);
        expect(armAngleAt(split_drops, 4, 50, { period: 50, wrap: true })).toBe(1);

        // First and last run both pickups across period end -> stays at pickup (0) across 0 and end
        const split_pickups = [
            { kind: 'pickup' as const, start: 1, end: 2, full: true },
            { kind: 'drop' as const, start: 20, end: 20 },
            { kind: 'pickup' as const, start: 48, end: 49, full: false },
        ];
        expect(armAngleAt(split_pickups, 4, 0, { period: 50, wrap: true })).toBe(0);
        expect(armAngleAt(split_pickups, 4, 49.5, { period: 50, wrap: true })).toBe(0);
        expect(armAngleAt(split_pickups, 4, 50, { period: 50, wrap: true })).toBe(0);

        // Truncated recording clipped mid-partial-drop (items still in hand) stays over drop (1)
        const clipped_partial_drop = [
            { kind: 'pickup' as const, start: 5, end: 6, full: true },
            { kind: 'drop' as const, start: 11, end: 11, emptied: false },
        ];
        expect(armAngleAt(clipped_partial_drop, 4, 25, { period: 30, wrap: false })).toBe(1);
    });
});

describe('armAngleAt against real engine InserterStatus across every tick', () => {
    it('agrees with engine phase transitions on chest-wait (full hand waiting before drop), split-drop wrap, machine sink-wait and clocked builds', () => {
        const silent = { log() {}, warn() {}, error() {}, debug() {} };
        const chest_wait_base = engine.parseConfigFromJson(circuitChestConfigRaw);
        const feeder = chest_wait_base.inserters.find(ins => ins.id === 1)!;
        const chest_split_config: engine.Config = {
            ...chest_wait_base,
            chests: chest_wait_base.chests?.map(c => c.type === 'buffer-chest' && c.id === 1 ? { ...c, storage_size: 1 } : c),
            inserters: chest_wait_base.inserters.map(ins => ins.id === 1
                ? { ...ins, overrides: { ...ins.overrides, enable_control: { mode: engine.EnableControlMode.ALWAYS } } }
                : ins.id === 2 ? { ...ins, prototype: 'bulk-inserter' as const, stack_size: 12 } : ins),
        };
        const chest_full_wait_config: engine.Config = {
            ...chest_split_config,
            // Second feeder into the same 1-slot buffer chest: arrives with a full hand after the chest fills, waits over the chest before its first drop.
            inserters: [
                ...chest_split_config.inserters,
                { ...feeder, id: 5, overrides: { ...feeder.overrides, enable_control: { mode: engine.EnableControlMode.ALWAYS } } },
            ],
        };
        const cable_base = cableHalfConfig();
        const machine_wait_config: engine.Config = {
            ...chest_wait_base,
            belts: chest_wait_base.belts.map(b => ({
                ...b, type: 'transport-belt' as const,
                lanes: [{ ...b.lanes[0], stack_size: 1 }, { ...b.lanes[1], stack_size: 1 }],
            })),
            chests: chest_wait_base.chests?.map(c => c.id === 1
                ? { id: 1, type: 'infinity-chest' as const, item_filter: [{ item_name: { name: 'iron-plate', quality: 'normal' as const }, request_count: 100 }] } : c),
            inserters: [
                ...chest_wait_base.inserters.filter(ins => ins.id !== 1).map(ins => ins.id === 2
                    ? { ...ins, overrides: { ...ins.overrides, enable_control: { mode: engine.EnableControlMode.ALWAYS } } } : ins),
                // Belt -> machine stack-inserter (ALWAYS on): chest inserter 2 fills machine:1 first, so this belt inserter waits with a part hand in WAITING_FOR_SINK.
                { ...feeder, id: 6, sink: { type: 'machine' as const, id: 1 }, overrides: { ...feeder.overrides, enable_control: { mode: engine.EnableControlMode.ALWAYS } } },
            ],
        };
        const samples = [
            ['car-chest', engine.parseConfigFromJson(carChestConfigRaw)],
            ['chest-split', chest_split_config],
            ['chest-full-wait', chest_full_wait_config],
            ['machine-sink-wait', machine_wait_config],
            ['copper-cable', cable_base],
        ] as const;

        let saw_chest_wait_before_drop = 0;
        let saw_split_drop_wrap = 0;
        let saw_waiting_for_sink = 0;
        let saw_swing = 0;
        let saw_drop = 0;
        let saw_source = 0;

        for (const [label, config] of samples) {
            const gen = engine.generateClockForConfig(config, { logger: silent, verify_as_built: true });
            const history = gen.clock_only_run!.state_transition_history;
            const period = history.total_duration_ticks;
            const as_built = gen.stability_check.as_built;
            const settle_ticks = as_built?.clock_tick_at_first_judged;
            const settle_cycles = settle_ticks === undefined ? Math.floor((as_built?.first_judged_tick ?? 0) / period) : 0;
            const recording = engine.recordSimulationTimeline({
                config,
                mode: 'clock',
                window_cycle_ticks: period,
                terminal_swing_count: gen.used_terminal_swing_count ?? config.overrides?.terminal_swing_count ?? 1,
                windows: gen.clock_windows,
                inserter_clocks: gen.unplanned_inserter_clocks,
                ...(settle_ticks !== undefined ? { settle_ticks } : settle_cycles > 0 ? { settle_window_cycles: settle_cycles } : {}),
            });
            const tag = `${label}:clock`;
            expect(recording.end_tick, tag).toBe(period);

            const rows = new Map(recording.entities.map(e => [e.id, e.id]));
            const keys = new Map(recording.entities.map(e => [e.id, [e.id]]));
            const picture = { scene: { items: [], lines: [], bounds: null }, rows, keys } as unknown as Parameters<typeof createLayoutReplayIndex>[0];
            const index = createLayoutReplayIndex(picture, recording, config);

            for (const entity of history.entities) {
                if (entity.entity_type !== 'inserter' || !index.arms.has(entity.entity_id)) continue;
                const transitions = engine.transitionsOf(history, entity).sort((a, b) => a.tick - b.tick);
                const drop_ticks = new Set(recording.events.filter(ev => ev.entity_id === entity.entity_id && ev.kind === 'drop').map(ev => ev.tick));
                // State transitions and timeline_recording share the exact same 1-indexed ticks (1..period).
                let status = entity.initial_status as engine.InserterStatus;
                if (status === engine.InserterStatus.DROP_OFF || status === engine.InserterStatus.TARGET_FULL) {
                    const first_state = entityStateAt(index, entity.entity_id, 0);
                    if (first_state.kind === 'recorded' && first_state.arm_angle === 1) saw_split_drop_wrap++;
                }
                let ti = 0;
                for (let t = 1; t <= period; t++) {
                    while (ti < transitions.length && transitions[ti].tick <= t) {
                        status = transitions[ti].to_status as engine.InserterStatus;
                        ti++;
                    }
                    const state = entityStateAt(index, entity.entity_id, t);
                    expect(state.kind).toBe('recorded');
                    if (state.kind !== 'recorded') continue;
                    const angle = state.arm_angle!;
                    const detail = () => {
                        const near_tr = transitions.filter(tr => Math.abs(tr.tick - t) <= 8).map(tr => `${tr.tick}:${tr.from_status}->${tr.to_status}`);
                        const near_ev = recording.events.filter(ev => ev.entity_id === entity.entity_id && Math.abs(ev.tick - t) <= 8).map(ev => `${ev.tick}:${ev.kind}`);
                        return `${tag} ${entity.entity_id} t=${t}/${period} ${status} state=${state.state} hand=${state.hand} tr=[${near_tr.join(',')}] ev=[${near_ev.join(',')}]`;
                    };
                    if (status === engine.InserterStatus.TARGET_FULL || status === engine.InserterStatus.DROP_OFF) {
                        saw_drop++;
                        if (state.state === 'waiting_for_space_in_destination' && !drop_ticks.has(t)) saw_chest_wait_before_drop++;
                        expect(angle, detail()).toBe(1);
                    } else if (status === engine.InserterStatus.SWING) {
                        saw_swing++;
                        expect(angle, detail()).toBeGreaterThan(0);
                        expect(angle, detail()).toBeLessThan(1);
                    } else if (status === engine.InserterStatus.IDLE || status === engine.InserterStatus.PICKUP || status === engine.InserterStatus.WAITING_FOR_SINK) {
                        if (status === engine.InserterStatus.WAITING_FOR_SINK) saw_waiting_for_sink++;
                        saw_source++;
                        expect(angle, detail()).toBe(0);
                    }
                }
            }
        }
        expect(saw_swing).toBeGreaterThan(50);
        expect(saw_drop).toBeGreaterThan(20);
        expect(saw_source).toBeGreaterThan(50);
        expect(saw_chest_wait_before_drop, `chest_wait=${saw_chest_wait_before_drop} split=${saw_split_drop_wrap} wfs=${saw_waiting_for_sink}`).toBeGreaterThan(100);
        expect(saw_split_drop_wrap, `split=${saw_split_drop_wrap}`).toBeGreaterThan(0);
        expect(saw_waiting_for_sink, `wfs=${saw_waiting_for_sink}`).toBeGreaterThan(0);
    }, 15_000);
});

describe('entityStateAt against real layout builds and recordings', () => {
    it('matches every recorded signal and event on the real copper-cable build, forwards, backwards and on jumps', () => {
        const { build: cableBuild } = cableLayout(engine);
        const build = cableBuild();
        const read = engine.readLayoutBuild(build, factorio_data);
        if (read.kind !== 'read' || read.status !== 'ready') throw new Error('expected ready cable build');
        const picture = buildPictureOf(keptPictureOf({ build, read }))!;
        const recording = engine.recordSimulationTimeline({
            config: read.config, mode: 'plan', window_cycle_ticks: 120, terminal_swing_count: 1, windows: {},
        });
        const index = createLayoutReplayIndex(picture, recording, read.config);

        // Every recorded pickup has arm_angle === 0 and every recorded drop has arm_angle === 1 (forwards, backwards, jumped).
        const transfer_events = recording.events.filter(e => e.kind === 'pickup' || e.kind === 'drop');
        expect(transfer_events.length).toBeGreaterThan(0);
        const checkEvents = (list: TimelineEvent[]) => {
            for (const event of list) {
                const key = picture.keys.get(event.entity_id)?.[0];
                expect(key, event.entity_id).toBeDefined();
                const state = entityStateAt(index, key!, event.tick);
                expect(state.kind).toBe('recorded');
                if (state.kind === 'recorded') {
                    expect(state.arm_angle, `${event.entity_id} ${event.kind}@${event.tick}`).toBe(event.kind === 'pickup' ? 0 : 1);
                }
            }
        };
        checkEvents(transfer_events);
        checkEvents([...transfer_events].reverse());
        const jumped = [transfer_events.at(-1)!, transfer_events[0], transfer_events[Math.floor(transfer_events.length / 2)]];
        checkEvents(jumped);

        // Machine and inserter signals match raw TimelineSeries values across sampled ticks.
        for (const tick of [0, 1, 5, 16, 20, 60, recording.end_tick]) {
            for (const entity of recording.entities) {
                const key = picture.keys.get(entity.id)?.[0];
                if (!key) continue;
                const state = entityStateAt(index, key, tick);
                if (entity.type === 'belt') {
                    expect(state.kind).toBe('belt');
                    continue;
                }
                expect(state.kind).toBe('recorded');
                if (state.kind !== 'recorded') continue;
                const sig = (id: string) => {
                    const series = entity.signals.find(s => s.id === id);
                    return series ? timelineValueAt(series, tick) : undefined;
                };
                expect(state.state).toBe(sig('state'));
                if (entity.type === 'machine') {
                    expect(state.craft).toBe(sig('craft'));
                    expect(state.bonus).toBe(sig('bonus'));
                    expect(state.produced).toBe(sig('produced'));
                } else if (entity.type === 'inserter') {
                    expect(state.enabled).toBe(Boolean(sig('enabled')));
                    expect(state.hand).toBe(sig('hand'));
                    expect(state.hand_item).toEqual(sig('hand-item') ?? null);
                }
                const expected_inv = entity.signals.filter(s => s.group === 'inventory').map(s => ({ item: s.item, value: timelineValueAt(s, tick) ?? 0 }));
                const expected_fuel = entity.signals.filter(s => s.group === 'fuel').map(s => ({ item: s.item, value: timelineValueAt(s, tick) ?? 0 }));
                expect(state.inventory.map(s => ({ item: s.item, value: s.value }))).toEqual(expected_inv);
                expect(state.fuel.map(s => ({ item: s.item, value: s.value }))).toEqual(expected_fuel);
            }
        }
    });

    it('classifies outside-supply, belts and non-clocked entities on the 814-entity accumulator and chemical scaffolds and holds 0/1 on every transfer event', () => {
        const { profile, template, bonuses } = allResearch as engine.ImportInputs['research'];
        const inputs: engine.ImportInputs = { research: { profile, template, bonuses }, answers: {}, setpoint: { copies: 1 } };

        const runSample = (raw: string, rate: number) => {
            const text = raw.trim();
            const pasted = engine.importBlueprint(text, inputs, factorio_data);
            if (pasted.kind === 'problem') throw new Error(pasted.problem);
            const stored = engine.layoutBuildOfPaste(
                text, { ...inputs, setpoint: { copies: 1, item: pasted.suggested_target!.target.item } }, pasted, factorio_data, { items_per_second: rate },
            );
            if ('kind' in stored) throw new Error(stored.problem);
            const read = engine.readLayoutBuild(stored, factorio_data);
            if (read.kind !== 'read' || read.status !== 'ready') throw new Error('expected ready build');
            const picture = buildPictureOf(keptPictureOf({ build: stored, read }))!;
            const recording = engine.recordSimulationTimeline({
                config: read.config, mode: 'plan', window_cycle_ticks: 240, terminal_swing_count: 1, windows: {},
            });
            return { stored, picture, recording, index: createLayoutReplayIndex(picture, recording, read.config) };
        };

        const acc = runSample(accumulatorScaffold, 320);
        expect(acc.stored.entities).toHaveLength(814);
        const acc_transfers = acc.recording.events.filter(e => e.kind === 'pickup' || e.kind === 'drop');
        expect(acc_transfers.length).toBeGreaterThan(500);
        for (const event of acc_transfers) {
            const key = acc.picture.keys.get(event.entity_id)![0];
            const state = entityStateAt(acc.index, key, event.tick);
            expect(state.kind === 'recorded' && state.arm_angle).toBe(event.kind === 'pickup' ? 0 : 1);
        }

        const chem = runSample(chemicalScaffold, 40);
        const counts = { recorded: 0, belt: 0, 'outside-supply': 0, 'other-section': 0, 'not-clocked': 0, unrecorded: 0 };
        for (const item of chem.picture.scene.items) {
            const state = entityStateAt(chem.index, item.key, 0);
            if (state.kind === 'recorded') counts.recorded++;
            else if (state.kind === 'belt') counts.belt++;
            else counts[state.reason]++;
        }
        expect(counts.recorded).toBeGreaterThan(20);
        expect(counts.belt).toBeGreaterThan(20);
        expect(counts['outside-supply']).toBeGreaterThan(0);
        expect(counts['not-clocked']).toBeGreaterThan(0);
        // On a whole build with no section cut, no entity may be misclassified as `other-section`.
        expect(counts['other-section']).toBe(0);
        expect(counts.unrecorded).toBe(0);
        for (const event of chem.recording.events.filter(e => e.kind === 'pickup' || e.kind === 'drop')) {
            const key = chem.picture.keys.get(event.entity_id)![0];
            const state = entityStateAt(chem.index, key, event.tick);
            expect(state.kind === 'recorded' && state.arm_angle).toBe(event.kind === 'pickup' ? 0 : 1);
        }
    });

    it('proves only withoutOutsideSupply drops config entities from a recording and classifies every unrecorded reason cleanly', () => {
        const rowIdsOf = (config: engine.Config) => new Set([
            ...config.machines.map(m => `machine:${m.id}`),
            ...config.inserters.map((ins, i) => `inserter:${ins.id ?? i + 1}`),
            ...config.belts.map(b => `belt:${b.id}`),
            ...(config.chests ?? []).map(c => `chest:${c.id}`),
            ...(config.drills?.configs ?? []).map(d => `drill:${d.id}`),
        ]);

        const auto = buildExampleLayout('automation-science', automationBlueprint, JSON.parse(automationAnswers) as ExampleAnswers, factorio_data);
        const prod = buildExampleLayout('production-science', productionBlueprint, JSON.parse(productionAnswers) as ExampleAnswers, factorio_data);
        const agri = buildExampleLayout('agriculture-science', agriculturalBlueprint, JSON.parse(agriculturalAnswers) as ExampleAnswers, factorio_data);

        const recorded = new Map<'automation' | 'production' | 'agriculture', {
            recording: ReturnType<typeof engine.recordSimulationTimeline>;
            picture: NonNullable<ReturnType<typeof buildPictureOf>>;
            index: ReturnType<typeof createLayoutReplayIndex>;
        }>();

        for (const [label, built] of [['automation', auto], ['production', prod], ['agriculture', agri]] as const) {
            const config_ids = rowIdsOf(built.read.config);
            const clocked_ids = rowIdsOf(engine.withoutOutsideSupply(engine.normalizePickupCaptureConfig(built.read.config) as engine.Config));
            const expected_dropped = [...config_ids].filter(id => !clocked_ids.has(id)).sort();
            const recording = engine.recordSimulationTimeline({
                config: built.read.config, mode: 'plan', window_cycle_ticks: 120, terminal_swing_count: 1, windows: {},
            });
            const recorded_ids = new Set(recording.entities.map(e => e.id));
            const actual_dropped = [...config_ids].filter(id => !recorded_ids.has(id)).sort();
            expect(actual_dropped, label).toEqual(expected_dropped);
            expect(actual_dropped.every(id => id.startsWith('inserter:') || id.startsWith('chest:')), label).toBe(true);

            const picture = buildPictureOf(keptPictureOf({ build: built.build, read: built.read }))!;
            const index = createLayoutReplayIndex(picture, recording, built.read.config);
            recorded.set(label, { recording, picture, index });
            const outside_keys = picture.scene.items.filter(item => {
                const st = entityStateAt(index, item.key, 0);
                return st.kind === 'unrecorded' && st.reason === 'outside-supply';
            }).map(item => picture.rows.get(item.key)!).sort();
            expect(outside_keys, `${label} outside-supply`).toEqual(expected_dropped);
        }

        // Legacy saved picture (without `outside_section`): non-belt, non-outside-supply unrecorded entities return `unrecorded`, never `not-clocked`.
        const auto_kept = keptPictureOf({ build: auto.build, read: auto.read })!;
        const legacy_kept = { ...auto_kept };
        delete legacy_kept.outside_section;
        const legacy_picture = buildPictureOf(legacy_kept)!;
        const { recording: auto_rec } = recorded.get('automation')!;
        const legacy_index = createLayoutReplayIndex(legacy_picture, auto_rec, auto.read.config);
        const legacy_reasons = new Set(legacy_picture.scene.items.map(item => {
            const st = entityStateAt(legacy_index, item.key, 0);
            return st.kind === 'unrecorded' ? st.reason : st.kind;
        }));
        expect(legacy_reasons.has('unrecorded')).toBe(true);
        expect(legacy_reasons.has('not-clocked')).toBe(false);
        expect(legacy_reasons.has('other-section')).toBe(false);
        expect(legacy_reasons.has('outside-supply')).toBe(true);
        expect(legacy_reasons.has('belt')).toBe(true);

        // Sectioned build: a belt piece inside `outside_section` reports `other-section`, never `belt`.
        const first_machine = auto.build.entities.find(e => e.kind === 'machine')!.entity_number;
        const sectioned_auto: engine.LayoutBuild = { ...auto.build, setpoint: { ...auto.build.setpoint, items_per_second: 20 }, section: { entities: [first_machine] } };
        const sectioned_read = engine.readLayoutBuild(sectioned_auto, factorio_data);
        if (sectioned_read.kind !== 'read' || sectioned_read.status !== 'ready') throw new Error(sectioned_read.kind);
        const sectioned_pic = buildPictureOf(keptPictureOf({ build: sectioned_auto, read: sectioned_read }))!;
        const sectioned_rec = engine.recordSimulationTimeline({
            config: sectioned_read.config, mode: 'plan', window_cycle_ticks: 120, terminal_swing_count: 1, windows: {},
        });
        const sectioned_idx = createLayoutReplayIndex(sectioned_pic, sectioned_rec, sectioned_read.config);
        const other_belt = sectioned_pic.scene.items.find(item => item.kind === 'piece' && sectioned_pic.outside_section!.has(item.key));
        if (other_belt) expect(entityStateAt(sectioned_idx, other_belt.key, 0)).toEqual({ kind: 'unrecorded', row_id: null, reason: 'other-section' });

        // Real drill (production), real burner fuel/MJ (agriculture), and all machine event kinds + connected belt transfers.
        const { recording: prod_rec, picture: prod_picture, index: prod_index } = recorded.get('production')!;
        const drill_key = prod_picture.keys.get('drill:1')![0];
        const drill_state = entityStateAt(prod_index, drill_key, 10);
        expect(drill_state.kind).toBe('recorded');
        if (drill_state.kind === 'recorded') {
            expect(drill_state.entity_type).toBe('drill');
            expect(drill_state.inventory.some(s => s.kind === 'buffer')).toBe(true);
            expect(drill_state.note).toMatch(/mining-progress/i);
        }
        const belt_transfer_ev = prod_rec.events.find(ev => (ev.kind === 'pickup' && ev.source?.startsWith('belt:')) || (ev.kind === 'drop' && ev.sink?.startsWith('belt:')))!;
        const belt_id = belt_transfer_ev.kind === 'pickup' ? belt_transfer_ev.source! : belt_transfer_ev.sink!;
        const belt_state = entityStateAt(prod_index, prod_picture.keys.get(belt_id)![0], belt_transfer_ev.tick);
        expect(belt_state.kind).toBe('belt');
        if (belt_state.kind === 'belt') expect(belt_state.transfers.length).toBeGreaterThan(0);

        // Local transfer scoping: a drop belongs only to its sink, never its source; a pickup belongs only to its source, never its sink.
        const remote_drop = prod_rec.events.find(ev => ev.kind === 'drop' && ev.source && ev.sink && ev.source !== ev.sink && prod_picture.keys.has(ev.source) && prod_picture.keys.has(ev.sink))!;
        const src_at_drop = entityStateAt(prod_index, prod_picture.keys.get(remote_drop.source!)![0], remote_drop.tick);
        const sink_at_drop = entityStateAt(prod_index, prod_picture.keys.get(remote_drop.sink!)![0], remote_drop.tick);
        if (src_at_drop.kind === 'recorded' || src_at_drop.kind === 'belt') {
            expect(src_at_drop.transfers.some(ev => ev === remote_drop)).toBe(false);
        }
        if (sink_at_drop.kind === 'recorded' || sink_at_drop.kind === 'belt') {
            expect(sink_at_drop.transfers.some(ev => ev === remote_drop)).toBe(true);
        }

        const { recording: agri_rec, picture: agri_picture, index: agri_index } = recorded.get('agriculture')!;
        const craft_ev = agri_rec.events.find(ev => ev.kind === 'craft-start' || ev.kind === 'craft-complete' || ev.kind === 'productivity-payout')!;
        const burner_key = agri_picture.keys.get(craft_ev.entity_id)![0];
        const burner_at_0 = entityStateAt(agri_index, burner_key, 0);
        expect(burner_at_0.kind).toBe('recorded');
        if (burner_at_0.kind === 'recorded') {
            expect(burner_at_0.inventory.length).toBeGreaterThan(0);
            expect(burner_at_0.fuel.some(f => f.unit === 'MJ' && typeof f.value === 'number' && f.value > 0)).toBe(true);
        }
        const burner_state = entityStateAt(agri_index, burner_key, craft_ev.tick);
        expect(burner_state.kind).toBe('recorded');
        if (burner_state.kind === 'recorded') {
            expect(burner_state.fuel.some(f => f.unit === 'MJ' && typeof f.value === 'number' && f.value > 0)).toBe(true);
            expect(burner_state.events.some(ev => ev.kind === craft_ev.kind)).toBe(true);
        }
    }, 15_000);
});
