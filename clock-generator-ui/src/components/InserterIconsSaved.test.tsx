// @vitest-environment happy-dom
import { screen, within } from '@testing-library/react';
import type { Config, TimelineRecording } from 'clock-generator/browser';
import { describe, expect, it } from 'vitest';
import { show } from '../test/fixtures';
import { DEFAULT_INSPECTION } from '../utils/timelineInspection';
import type { ClockAlternativeView, FuelViewData } from '../worker/types';
import { AUTOMATION_240, viewsOf } from '../test/checkedLanesFixtures';
import { TimingResults } from './timing/TimingResults';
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

function showTimeline(build: Config = config, changes: Partial<ClockAlternativeView> = {}) {
    const selected: ClockAlternativeView = {
        ...viewsOf(AUTOMATION_240)[AUTOMATION_240.selected_index],
        simulationDurationTicks: 120, clockWindows: { 'inserter:2': [{ start: 1, end: 4 }] }, fuelView: fuel,
        stateTransitionHistory: { entities: [], reasons: [], total_duration_ticks: 120 },
        transferHistory: { entities: [], total_duration_ticks: 120 }, ...changes,
    };
    return show(<TimingResults config={build} alternatives={[selected]} selectedIndex={0} onSelect={() => {}}
        recommendedIndex={0} running={false} details={null} search={null} pending={[]} />);
}

describe("a run's saved inserters", () => {
    it('draws the replay node from the saved config', async () => {
        show(<FlowReplay config={config} recording={recording} tick={0} inspection={{ ...DEFAULT_INSPECTION, view: 'flow' }}
            cycleTicks={120} onTick={() => {}} onChange={() => {}} onInspectActivity={() => {}} />);
        expect(pictures((await screen.findByText('Inserter 2')).parentElement!)).toEqual(fastRare);
    });

    it.each([
        { id: 2, shown: fastRare },
        { id: 9, shown: assetOf('stack-inserter', 'epic') },
        { id: 3, shown: assetOf('stack-inserter', 'legendary') },
    ])('draws the saved or default badge on the row of inserter $id', ({ id, shown }) => {
        const clockWindows = { 'inserter:2': [{ start: 1, end: 4 }], 'inserter:3': [{ start: 6, end: 9 }] };
        const { container } = showTimeline(config, { clockWindows });
        const row = container.querySelector('[data-row="inserter:' + id + '"]')!;
        expect(pictures(row).slice(0, 2)).toEqual(shown);
    });

    it('shows transferred items for a blacklisted belt pickup absent from the saved state history', () => {
        const saved: Config = { ...config, inserters: config.inserters.map((arm, index) => index === 0 ? arm : {
            ...arm, source: { type: 'belt', id: 1 }, filter_mode: 'blacklist', filters: ['copper-plate'],
        }) };
        const { container } = showTimeline(saved, { transferHistory: { total_duration_ticks: 120, entities: [{
            entity_id: 'inserter:2', entity_type: 'inserter', label: 'Recorded transfers',
            transfers: [{ item_name: 'iron-plate', start_tick: 0, end_tick: 10, amount: 4 }],
        }] } });
        const row = container.querySelector('[data-row="inserter:2"]')!;
        expect(pictures(row)).toContain('/icons/iron-plate.png');
        expect(pictures(row)).not.toContain('/icons/copper-plate.png');
    });

    it("draws the fuel timeline row by the fuel plan's inserter number", async () => {
        const { user } = show(<DetailsPanel insights={[]} shiftOptions={null} swingBackoffReport={null}
            fuelView={fuel} inserters={config.inserters} />);
        await user.click(screen.getByText('Fuel use'));
        const timeline = within(screen.getByRole('region', { name: 'Fuel timeline' }));
        expect(pictures(timeline.getByText('Inserter 2').parentElement!).slice(0, 2)).toEqual(fastRare);
    });
});
