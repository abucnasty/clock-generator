// @vitest-environment happy-dom
import { act, screen, within } from '@testing-library/react';
import type { Config, TimelineRecording } from 'clock-generator/browser';
import { describe, expect, it } from 'vitest';
import { show } from '@/test/fixtures';
import { DEFAULT_INSPECTION } from '@/utils/timelineInspection';
import type { ClockAlternativeView, FuelViewData } from '@/worker/resultTypes';
import { AUTOMATION_240, viewsOf } from '@/test/checkedLanesFixtures';
import { TimingResults } from './TimingResults';
import { DetailsPanel } from '../details/DetailsPanel';
import { FlowReplay } from './FlowReplay';

/** Presses the right arrow on the page, which moves the timeline one tick (15 with Shift), as a key press does with a user */
const pressRight = (shift: boolean) => act(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: shift, bubbles: true, cancelable: true })); });
/** Moves the timeline forward by `ticks`: Shift steps of 15 first, then single ticks */
const moveRight = (ticks: number) => {
    for (let left = ticks; left >= 15; left -= 15) pressRight(true);
    for (let left = ticks % 15; left > 0; left--) pressRight(false);
};
const pictures = (root: Element) => [...root.querySelectorAll('img')].map(img => img.getAttribute('src'));
const assetOf = (kind: string, grade: string) => [`/icons/${kind}.png`, `/images/inserter-preview/badge-${grade}.png`];
const fast_rare = assetOf('fast-inserter', 'rare');
// The second row has no ID in the saved build, so it is inserter 2.
const route = { source: { type: 'chest', id: 1 }, sink: { type: 'machine', id: 1 } } as const;
const config: Config = {
    setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 1, copies: 1 },
    machines: [{ id: 1, recipe: { name: 'iron-gear-wheel', quality: 'normal' as const }, crafting_speed: 1, productivity: 0 }],
    belts: [],
    chests: [{ id: 1, type: 'infinity-chest', item_filter: [{ item_name: { name: "iron-plate", quality: "normal" }, request_count: 100 }] }],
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
        machines: [{ machine_id: 'machine:1', machine_number: 1, recipe: 'iron-gear-wheel', output_item: { name: "iron-gear-wheel", quality: "normal" },
            fuel_item: { name: "nutrients", quality: "normal" }, burn_rate_per_second: 1, crafting_share: 0.4, effective_burn_rate_per_second: 0.4,
            burned_per_window_cycle: 0.8, insertion_limit: 4, insertion_limit_lasts_ticks: 600, energy_consumption_bonus: 0 }],
        inserters: [{ inserter_id: 'inserter:2', inserter_number: 2, machine_id: 'machine:1', machine_number: 1, fuel_item: { name: "nutrients", quality: "normal" },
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
    return show(<TimingResults active config={build} alternatives={[selected]} selected_index={0} onSelect={() => {}}
        recommended_index={0} running={false} details={null} search={null} pending={[]} />);
}

describe("a run's saved inserters", () => {
    it('draws the replay node from the saved config', async () => {
        show(<FlowReplay config={config} recording={recording} tick={0} inspection={{ ...DEFAULT_INSPECTION, view: 'flow' }}
            cycle_ticks={120} onTick={() => {}} onChange={() => {}} />);
        expect(pictures((await screen.findByText('Inserter 2')).parentElement!)).toEqual(fast_rare);
    });

    it.each([
        { id: 2, shown: fast_rare },
        { id: 9, shown: assetOf('stack-inserter', 'epic') },
        { id: 3, shown: assetOf('stack-inserter', 'legendary') },
    ])('draws the saved or default badge on the row of inserter $id', ({ id, shown }) => {
        const clock_windows = { 'inserter:2': [{ start: 1, end: 4 }], 'inserter:3': [{ start: 6, end: 9 }] };
        const { container } = showTimeline(config, { clockWindows: clock_windows });
        const row = container.querySelector('[data-row="inserter:' + id + '"]')!;
        expect(pictures(row).slice(0, 2)).toEqual(shown);
    });

    it.each(['fuel', 'own-windows'] as const)('lists an inserter on a clock of its own (%s) as on only while its window is open', async kind => {
        const { user } = showTimeline(config, { clockWindows: { 'inserter:9': [{ start: 0, end: 119 }] },
            inserterClocks: { 'inserter:2': { kind, modulus: 7, own_clock: true, window: { start: 3, end: 4 } } } });
        const texts: string[] = [];
        for (let tick = 0; tick < 12; tick++) {
            texts.push(document.querySelector('[data-on-now]')!.textContent!.replace(/^On at tick \d+: /, ''));
            await user.keyboard('{ArrowRight}');
        }
        expect(texts.flatMap((text, tick) => text === 'Inserters 2, 9' ? [tick] : [])).toEqual([3, 4, 10, 11]);
        expect(new Set(texts)).toEqual(new Set(['Inserters 9', 'Inserters 2, 9']));
    });

    it('repeats a clock of its own of the compared clock past the end of its shorter window cycle', async () => {
        const base = viewsOf(AUTOMATION_240)[AUTOMATION_240.selected_index];
        const made = (id: string, ticks: number, inserter_clocks: ClockAlternativeView['inserterClocks']): ClockAlternativeView => ({
            ...base, id, simulationDurationTicks: ticks, clockWindows: { 'inserter:2': [{ start: 0, end: 9 }], 'inserter:9': [{ start: 0, end: 0 }] },
            stateTransitionHistory: { entities: [], reasons: [], total_duration_ticks: ticks }, transferHistory: { entities: [], total_duration_ticks: ticks }, inserterClocks: inserter_clocks,
        });
        const { user } = show(<TimingResults active config={config} selected_index={0} onSelect={() => {}} recommended_index={0} running={false} details={null}
            search={null} pending={[]} alternatives={[made(base.id, 144, undefined),
                made('other', 72, { 'inserter:2': { kind: 'own-windows', modulus: 120, own_clock: true, window: { start: 0, end: 9 } } })]} />);
        await user.click(document.querySelector('[data-compare-button]')!);
        await user.click(screen.getAllByRole('menuitem')[0]);
        // Each tick where a window opens or closes, with its neighbors, of the 144 ticks; the others repeat their state.
        const checked = [0, 1, 9, 10, 71, 72, 73, 119, 120, 129, 130, 143];
        const on = new Map<number, string>();
        let at = 0;
        for (const tick of checked) {
            moveRight(tick - at);
            at = tick;
            on.set(tick, document.querySelector('[data-on-now]')!.textContent!.split(' · ')[1]);
        }
        const ticksWith = (inserter: string) => checked.filter(tick => new RegExp(`Inserters .*\\b${inserter}\\b`).test(on.get(tick)!));
        expect(ticksWith('2')).toEqual([0, 1, 9, 120, 129]);
        // one on the clock's own counter starts again with it
        expect(ticksWith('9')).toEqual([0, 72]);
    });

    it.each(['metadata', 'legacy'] as const)('shows transferred items for a blacklisted belt pickup without state history (%s)', format => {
        const saved: Config = { ...config, inserters: config.inserters.map((arm, index) => index === 0 ? arm : {
            ...arm, source: { type: 'belt', id: 1 }, filter_mode: 'blacklist', filters: [{ name: "copper-plate", quality: "normal" }],
        }) };
        const { container } = showTimeline(saved, format === 'metadata' ? {
            timing: { entities: [], transferred: [{ entity_id: 'inserter:2', items: [{ name: 'iron-plate', quality: 'normal' }] }] },
        } : { transferHistory: { total_duration_ticks: 120, entities: [{
            entity_id: 'inserter:2', entity_type: 'inserter', label: 'Recorded transfers',
            transfers: [{ item_name: { name: "iron-plate", quality: "normal" }, start_tick: 0, end_tick: 10, amount: 4 }],
        }] } });
        const row = container.querySelector('[data-row="inserter:2"]')!;
        expect(pictures(row)).toContain('/icons/iron-plate.png');
        expect(pictures(row)).not.toContain('/icons/copper-plate.png');
    });

    it('shows the item legend of the transfers with a pip and a plain name', () => {
        const ore = { name: 'iron-plate', quality: 'uncommon' } as const;
        const saved: Config = { ...config, inserters: config.inserters.map(arm => ({ ...arm, filters: [ore] })) };
        showTimeline(saved);
        const legend = screen.getByRole('list', { name: 'Item legend' });
        const label = within(legend).queryByText('iron-plate');
        expect.soft(label?.getAttribute('aria-hidden')).toBe('true');
        expect.soft(legend.querySelector('img[src$="/badge-uncommon.png"]')).not.toBeNull();
        expect.soft(within(legend).queryByTitle('Uncommon iron-plate (iron-plate)')).not.toBeNull();
    });

    it("draws the fuel timeline row by the fuel plan's inserter number", async () => {
        const { user } = show(<DetailsPanel insights={[]} shift_options={null} swing_backoff_report={null}
            fuel_view={fuel} inserters={config.inserters} />);
        await user.click(screen.getByText('Fuel use'));
        const timeline = within(screen.getByRole('region', { name: 'Fuel timeline' }));
        expect(pictures(timeline.getByText('Inserter 2').parentElement!).slice(0, 2)).toEqual(fast_rare);
    });
});
