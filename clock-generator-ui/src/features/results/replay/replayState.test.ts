// @vitest-environment happy-dom
import * as engine from 'clock-generator/browser';
import { installRunBackend, type TimelineEvent } from 'clock-generator/browser';
import factorioDataRaw from 'clock-generator/resources/data-filtered.json?raw';
import accumulatorScaffold from 'clock-generator/resources/config-samples/intermediates/accumulator/accumulator-320.scaffold?raw';
import chemicalScaffold from 'clock-generator/resources/config-samples/science/chemical/chemical-240-shared-foundry.scaffold?raw';
import allResearch from 'clock-generator/test-data/import/parts/all-research.json';
import { describe, expect, it } from 'vitest';
import { installBrowserSimulatorForTests } from '@/test/browserSimulator';
import { cableLayout } from '@/test/layoutBuild';
import { buildPictureOf, keptPictureOf } from '@/utils/layoutBuildPicture';
import { timelineValueAt } from '@/utils/timelineInspection';
import { armAngleAt, armRunsOf, createLayoutReplayIndex, entityStateAt, inserterRotationTicks } from './replayState';

installBrowserSimulatorForTests(installRunBackend);

const factorio_data = JSON.parse(factorioDataRaw) as engine.FactorioData;
engine.FactorioDataService.initialize(factorio_data);

describe('inserterRotationTicks', () => {
    it('matches the real simulator pickup-to-drop turn time for every supported prototype and quality', () => {
        const { build: cableBuild } = cableLayout(engine);
        const read = engine.readLayoutBuild(cableBuild(0.5), factorio_data);
        if (read.kind !== 'read' || read.status !== 'ready') throw new Error('expected ready cable build');
        const base_config = read.config;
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
    it('returns 0 at every pickup and 1 at every drop, shortens when events are closer than a turn, and is identical forwards, backwards and after jumps', () => {
        const events: TimelineEvent[] = [
            { tick: 10, entity_id: 'inserter:1', kind: 'pickup', amount: 4 },
            { tick: 11, entity_id: 'inserter:1', kind: 'pickup', amount: 4 },
            { tick: 20, entity_id: 'inserter:1', kind: 'drop', amount: 4 },
            { tick: 22, entity_id: 'inserter:1', kind: 'drop', amount: 4 },
            { tick: 24, entity_id: 'inserter:1', kind: 'pickup', amount: 4 }, // gap 2 < rotation 5 -> shortened
            { tick: 26, entity_id: 'inserter:1', kind: 'drop', amount: 4 },   // gap 2 < rotation 5 -> shortened
        ];
        const runs = armRunsOf(events);
        const opts = { period: 40, wrap: false };
        // At pickup runs: 0; rests at pickup until d_start - turn = 15; turns 15..20 -> 0..1
        expect(armAngleAt(runs, 5, 10, opts)).toBe(0);
        expect(armAngleAt(runs, 5, 11, opts)).toBe(0);
        expect(armAngleAt(runs, 5, 15, opts)).toBe(0);
        expect(armAngleAt(runs, 5, 17.5, opts)).toBeCloseTo(0.5, 6);
        expect(armAngleAt(runs, 5, 20, opts)).toBe(1);
        expect(armAngleAt(runs, 5, 22, opts)).toBe(1);
        // Shortened return 22..24 -> mid is 0.5, 24 is 0
        expect(armAngleAt(runs, 5, 23, opts)).toBeCloseTo(0.5, 6);
        expect(armAngleAt(runs, 5, 24, opts)).toBe(0);
        // Shortened swing 24..26 -> mid is 0.5, 26 is 1
        expect(armAngleAt(runs, 5, 25, opts)).toBeCloseTo(0.5, 6);
        expect(armAngleAt(runs, 5, 26, opts)).toBe(1);
        // Trailing return 26..31 -> 1..0, then rests at 0
        expect(armAngleAt(runs, 5, 28.5, opts)).toBeCloseTo(0.5, 6);
        expect(armAngleAt(runs, 5, 31, opts)).toBe(0);
        expect(armAngleAt(runs, 5, 39, opts)).toBe(0);
    });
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
        const counts = { recorded: 0, belt: 0, 'outside-supply': 0, 'other-section': 0, 'not-clocked': 0 };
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
        for (const event of chem.recording.events.filter(e => e.kind === 'pickup' || e.kind === 'drop')) {
            const key = chem.picture.keys.get(event.entity_id)![0];
            const state = entityStateAt(chem.index, key, event.tick);
            expect(state.kind === 'recorded' && state.arm_angle).toBe(event.kind === 'pickup' ? 0 : 1);
        }
    });
});
