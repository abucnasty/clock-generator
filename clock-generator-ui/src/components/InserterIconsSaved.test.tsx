// @vitest-environment happy-dom
import { screen, within } from '@testing-library/react';
import type { Config, TimelineRecording } from 'clock-generator/browser';
import { describe, expect, it } from 'vitest';
import { show, inserter, machine } from '../test/fixtures';
import { DEFAULT_INSPECTION } from '../utils/timelineInspection';
import type { ClockAlternativeView, FuelViewData } from '../worker/types';
import { AUTOMATION_240, viewsOf } from '../test/checkedLanesFixtures';
import { TimingResults } from './timing/TimingResults';
import { DetailsPanel } from './DetailsPanel';
import { FlowReplay } from './FlowReplay';
import { ReactFlowProvider } from '@xyflow/react';
import { buildValidationIssues } from '../utils/buildValidation';
import type { Advisory } from '../utils/advisory';
import { AdvisoryLine } from './AdvisoryLine';
import { BlueprintNotes } from './BlueprintImportPanel';
import { InserterFlowNode } from './InserterFlowNode';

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
            cycle_ticks={120} onTick={() => {}} onChange={() => {}} onInspectActivity={() => {}} />);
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

    it('shows transferred items for a blacklisted belt pickup absent from the saved state history', () => {
        const saved: Config = { ...config, inserters: config.inserters.map((arm, index) => index === 0 ? arm : {
            ...arm, source: { type: 'belt', id: 1 }, filter_mode: 'blacklist', filters: [{ name: "copper-plate", quality: "normal" }],
        }) };
        const { container } = showTimeline(saved, { transferHistory: { total_duration_ticks: 120, entities: [{
            entity_id: 'inserter:2', entity_type: 'inserter', label: 'Recorded transfers',
            transfers: [{ item_name: { name: "iron-plate", quality: "normal" }, start_tick: 0, end_tick: 10, amount: 4 }],
        }] } });
        const row = container.querySelector('[data-row="inserter:2"]')!;
        expect(pictures(row)).toContain('/icons/iron-plate.png');
        expect(pictures(row)).not.toContain('/icons/copper-plate.png');
    });

    it('shows the Swing Plan item legend with a pip and a plain name', () => {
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

const ROWS = [inserter(1), inserter(2, { prototype: 'fast-inserter', quality: 'rare' }), inserter(3, { prototype: 'bulk-inserter', quality: 'epic' }), inserter(4, { quality: 'uncommon' })];

describe('the Diagram', () => {

    it.each([
        { name: 'a fast inserter of Rare quality', data: { prototype: 'fast-inserter', quality: 'rare' }, shown: assetOf('fast-inserter', 'rare') },
        { name: 'Automatic', data: {}, shown: assetOf('stack-inserter', 'legendary') },
    ])('draws its node as $name', ({ data, shown }) => {
        const { container } = show(<ReactFlowProvider><InserterFlowNode {...{ data: { inserterId: 2, stackSize: 4, ...data } } as unknown as Parameters<typeof InserterFlowNode>[0]} /></ReactFlowProvider>);
        expect(pictures(container).slice(0, 2)).toEqual(shown);
    });
});

describe('the Build check', () => {
    const side_loaded: Advisory = { kind: 'side-loaded-drop', drops: [{ inserter_id: 2, tiles: 2 }, { inserter_id: 3, tiles: 2 }] } as Advisory;

    it('keeps an inserter sprite without emitting a broken pip for an unknown quality', async () => {
        const rows = [inserter(2, { prototype: 'fast-inserter', quality: 'unknown' as never }), inserter(3)];
        const { user } = show(<AdvisoryLine advisory={side_loaded} severity="info" inserters={rows} machines={[]} />);
        await user.click(screen.getByRole('button', { name: /Details/ }));
        const drawing = screen.getByRole('img', { name: /side-load|Inserters? 2/i });
        const mark = drawing.querySelector('[data-kind="fast-inserter"]')!;
        expect([...mark.querySelectorAll('image')].map(image => image.getAttribute('href'))).toEqual(['/icons/fast-inserter.png']);
    });

    it('renders a fallback reason without a side-load drawing', async () => {
        const reason = 'The cover of an underground belt blocks the lane where these drops feed onto it from the side.';
        const issues = buildValidationIssues({ field_problems: [], coverage: [], chest_issues: [], machines: [], chests: [], inserters: [], coverageText: () => "",
            output_line_fallbacks: [{ inserter: 2, copy: 1, kind: 'shut-lane' }] });
        const advice = issues.find(issue => issue.advisory?.kind === 'output-line-blocked')?.advisory;
        expect(advice).toBeDefined();
        const { user } = show(<AdvisoryLine advisory={advice!} severity="warning" inserters={ROWS} machines={[machine()]} />);
        await user.click(screen.getByRole('button', { name: /Details/ }));
        expect(screen.getByText(reason)).toBeDefined();
        expect(screen.queryByRole('img', { name: /side-load/i })).toBeNull();
    });

    it('draws a mixed group in the side-load drawing with its own kinds and pips, and the other inserters as a schematic mark', async () => {
        const { user } = show(<AdvisoryLine advisory={side_loaded} severity="info" inserters={ROWS} machines={[machine()]} />);
        await user.click(screen.getByRole('button', { name: /Details/ }));
        const drawing = screen.getByRole('img', { name: /side-load|Inserters? 2/i });
        const kinds = [...drawing.querySelectorAll('[data-kind]')].map(mark => mark.getAttribute('data-kind'));
        expect(kinds).toEqual(['fast-inserter', 'bulk-inserter', 'schematic']);
        expect([...drawing.querySelectorAll('image')].map(image => image.getAttribute('href')))
            .toEqual([...assetOf('fast-inserter', 'rare'), ...assetOf('bulk-inserter', 'epic')]);
    });
});

describe('the blueprint confirmation notes', () => {
    it('draws a kept inserter and an inserter left out with their own qualities', () => {
        const pasted = {
            entities: [{ entity_number: 3, name: 'fast-inserter', quality: 'rare', row: { list: 'inserters', id: 1 } }, { entity_number: 9, name: 'bulk-inserter', quality: 'normal' }],
            notes: [{ code: 'flow:no-pickup', entity_number: 3 }, { code: 'flow:no-pickup', entity_number: 9 }],
        };
        show(<BlueprintNotes pasted={pasted as never} />);
        const lines = within(screen.getByRole('region')).getAllByRole('listitem');
        expect(lines.map(line => pictures(line))).toEqual([assetOf('fast-inserter', 'rare'), assetOf('bulk-inserter', 'normal')]);
    });
});
