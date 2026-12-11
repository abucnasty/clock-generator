// @vitest-environment happy-dom
import { screen, within } from '@testing-library/react';
import type { Config, TimelineRecording } from 'clock-generator/browser';
import { portableFromSerializable } from 'clock-generator/light';
import { describe, expect, it } from 'vitest';
import { show } from '../test/fixtures';
import { defaultBuildViewContext } from '../utils/buildViewContext';
import { DEFAULT_INSPECTION } from '../utils/timelineInspection';
import type { ClockAlternativeView, FuelViewData } from '../worker/types';
import { ClockTimelineWorkspace, type ClockTimelineWorkspaceProps } from './ClockTimelineWorkspace';
import { DetailsPanel } from './DetailsPanel';
import { FlowReplay } from './FlowReplay';

const pictures = (root: Element) => [...root.querySelectorAll('img')].map(img => img.getAttribute('src'));
const assetOf = (kind: string, grade: string) => [`/icons/${kind}.png`, `/images/inserter-preview/badge-${grade}.png`];
const fastRare = assetOf('fast-inserter', 'rare');
// The second row has no ID in the saved build, so it is inserter 2.
const route = { source: { type: 'chest', id: 1 }, sink: { type: 'machine', id: 1 } } as const;
const config: Config = {
    setpoint: { item: 'iron-gear-wheel', items_per_second: 1, copies: 1 },
    machines: [{ id: 1, recipe: 'iron-gear-wheel', crafting_speed: 1, productivity: 0 }],
    belts: [],
    chests: [{ id: 1, type: 'infinity-chest', item_filter: [{ item_name: 'iron-plate', request_count: 100 }] }],
    inserters: [{ ...route, id: 9, quality: 'epic' }, { ...route, prototype: 'fast-inserter', quality: 'rare' }],
};

const recording: TimelineRecording = {
    version: 1, mode: 'plan', start_tick: 0, end_tick: 120, window_cycle_ticks: 120, requested_ticks: 120,
    ticks_before_recording: 0, ticks_per_second: 60, copies: 1, truncated: false, events: [],
    entities: [{ id: 'inserter:2', type: 'inserter', items: [], signals: [] }],
};
const fuel: FuelViewData = {
    plan: {
        window_cycle_ticks: 120, merged_clock_ticks: 600,
        machines: [{ machine_id: 'machine:1', machine_number: 1, recipe: 'iron-gear-wheel', output_item: 'iron-gear-wheel',
            fuel_item: 'nutrients', burn_rate_per_second: 1, crafting_share: 0.4, effective_burn_rate_per_second: 0.4,
            burned_per_window_cycle: 0.8, insertion_limit: 4, insertion_limit_lasts_ticks: 600, energy_consumption_bonus: 0 }],
        inserters: [{ inserter_id: 'inserter:2', inserter_number: 2, machine_id: 'machine:1', machine_number: 1, fuel_item: 'nutrients',
            hand_size: 4, hand_lasts_ticks: 600, modulus: 600, window: { start: 0, end: 1 },
            enables_per_minute: 6, expected_swings_per_minute: 6, swing_share: 1 }],
    },
    run: { window_cycles: 10, durationTicks: 1200, fuelSwingsRecorded: false, ranOutOfFuel: false, levels: [], swings: {} },
};

function showTimeline(changes: Partial<ClockTimelineWorkspaceProps> = {}) {
    const stateTransitionHistory = portableFromSerializable({ entities: [], total_duration_ticks: 120 });
    // A saved clock without exact fuel-clock replay data still offers its entity picker and histories.
    const selected = { cycleTicks: 120, simulationDurationTicks: 120, stateTransitionHistory, fuelView: fuel,
        ranking: { meets_target_rate: false } } as ClockAlternativeView;
    return show(<ClockTimelineWorkspace config={config} selected={selected}
        timeline={{ ...defaultBuildViewContext().timeline, inspection: { ...DEFAULT_INSPECTION, view: 'activity' } }} onTimelineChange={() => {}}
        wakeAsTable={false} onWakeAsTableChange={() => {}}
        transferHistory={null} stateTransitionHistory={null} clockWindows={null} {...changes} />);
}

describe("a run's saved inserters", () => {
    it('draws the replay node from the saved config', async () => {
        show(<FlowReplay config={config} recording={recording} tick={0} inspection={{ ...DEFAULT_INSPECTION, view: 'flow' }}
            cycleTicks={120} onTick={() => {}} onChange={() => {}} onInspectActivity={() => {}} />);
        expect(pictures((await screen.findByText('Inserter 2')).parentElement!)).toEqual(fastRare);
    });

    it('draws the saved Fast and Rare badge in the Timeline entity menu and selected value', async () => {
        const { user } = showTimeline();
        const picker = screen.getByRole('combobox', { name: 'Inspect entity' });
        await user.click(picker);
        const option = await screen.findByRole('option', { name: /^Inserter 2\b/ });
        const menuBadge = pictures(option).slice(0, 2);
        await user.click(option);
        expect([menuBadge, pictures(picker.parentElement!).slice(0, 2)]).toEqual([fastRare, fastRare]);
    });

    it('shows transferred items for a blacklisted belt pickup absent from the saved state history', async () => {
        const saved = { ...config, inserters: config.inserters.map((arm, index) => index === 0 ? arm : {
            ...arm, source: { type: 'belt' as const, id: 1 }, filter_mode: 'blacklist' as const, filters: ['copper-plate'],
        }) };
        const stateTransitionHistory = portableFromSerializable({ entities: [], total_duration_ticks: 120 });
        const selected = { cycleTicks: 120, simulationDurationTicks: 120, stateTransitionHistory, fuelView: fuel,
            ranking: { meets_target_rate: false }, transferHistory: { total_duration_ticks: 120, entities: [{
                entity_id: 'inserter:2', entity_type: 'inserter', label: 'Recorded transfers',
                transfers: [{ item_name: 'iron-plate', start_tick: 0, end_tick: 10, amount: 4 }],
            }] } } as ClockAlternativeView;
        const { user } = showTimeline({ config: saved, selected });
        await user.click(screen.getByRole('combobox', { name: 'Inspect entity' }));
        const option = await screen.findByRole('option', { name: /^Inserter 2\b/ });
        expect(pictures(option)).toContain('/icons/iron-plate.png');
        expect(pictures(option)).not.toContain('/icons/copper-plate.png');
    });

    it.each([
        { id: 2, shown: fastRare },
        { id: 9, shown: assetOf('stack-inserter', 'epic') },
        { id: 3, shown: assetOf('stack-inserter', 'legendary') },
    ])('draws the original history row of inserter $id', async ({ id, shown }) => {
        const entity = { entity_id: `inserter:${id}`, entity_type: 'inserter' as const, label: `Recorded inserter ${id}` };
        const stateTransitionHistory = portableFromSerializable({ total_duration_ticks: 120, entities: [{
            ...entity, items: [], initial_status: 'PICKUP', initial_factorio_state: 'working', factorio_states: [], transitions: [],
        }] });
        const { user } = showTimeline({ stateTransitionHistory });
        await user.click(screen.getByText('Original full histories & planning ranges'));
        await user.click(screen.getByRole('button', { name: 'Load full histories' }));
        expect(pictures((await screen.findByText(entity.label)).parentElement!).slice(0, 2)).toEqual(shown);
    });

    it('draws the planning-transfer row from the saved config', async () => {
        const { user } = showTimeline({ transferHistory: { total_duration_ticks: 120, entities: [{
            entity_id: 'inserter:2', entity_type: 'inserter', label: 'Recorded transfers',
            transfers: [{ item_name: 'iron-plate', start_tick: 0, end_tick: 10, amount: 4 }],
        }] } });
        await user.click(screen.getByText('Original full histories & planning ranges'));
        await user.click(screen.getByRole('button', { name: 'Load full histories' }));
        expect(pictures((await screen.findByText('Recorded transfers')).parentElement!).slice(0, 2)).toEqual(fastRare);
    });

    it("draws the fuel timeline row by the fuel plan's inserter number", async () => {
        const { user } = show(<DetailsPanel insights={[]} shiftOptions={null} swingBackoffReport={null}
            fuelView={fuel} inserters={config.inserters} />);
        await user.click(screen.getByText('Fuel use'));
        const timeline = within(screen.getByRole('region', { name: 'Fuel timeline' }));
        expect(pictures(timeline.getByText('Inserter 2').parentElement!).slice(0, 2)).toEqual(fastRare);
    });
});
