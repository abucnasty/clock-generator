// @vitest-environment happy-dom
import { itemRef as fixtureItem } from "clock-generator/light";
import { installBrowserSimulatorForTests } from '@/test/browserSimulator';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { installRunBackend, applyResearch, FactorioDataService, planRepeatedUnitConversion, validateConfig, type Config, type RepeatedUnitConversionPlan, type ResearchBlock } from 'clock-generator/browser';
import { useState } from 'react';
import factorioData from 'clock-generator/resources/data-filtered.json?raw';
import type { CheckedRepeatedUnitConversion } from '@/worker/types';
import { PlanAs } from './PlanAs';
import { planUnitOutline, usePlanAs } from './planAsState';
import { researchForPlan } from '@/utils/importReduction';
import { configToFormData } from '@/utils/configForm/configMapping';
import { LayoutView } from '@/components/LayoutView';
import { ImportSimplification } from './ImportSimplification';

installBrowserSimulatorForTests(installRunBackend);

const ask = vi.hoisted(() => vi.fn());
vi.mock('@/worker/engineClient', () => ({ askEngine: (query: unknown) => ask(query) }));
vi.mock('@/hooks/useDisplayPreferences', () => ({ useDisplayPreferences: () => ({ scheme: 'dark', setScheme: vi.fn() }) }));
beforeAll(() => FactorioDataService.initialize(JSON.parse(factorioData)));
beforeEach(() => { ask.mockReset(); });

const source: Config = {
    setpoint: { item: fixtureItem("iron-gear-wheel"), items_per_second: 1, copies: 1 },
    machines: Array.from({ length: 4 }, (_, i) => ({ id: i + 1, recipe: { name: 'iron-gear-wheel', quality: 'normal' as const }, crafting_speed: 1, productivity: 0 })),
    inserters: Array.from({ length: 4 }, (_, i) => [
        { id: i * 2 + 1, source: { type: 'belt' as const, id: 1 }, sink: { type: 'machine' as const, id: i + 1 }, stack_size: 1, filters: [fixtureItem("iron-plate")] },
        { id: i * 2 + 2, source: { type: 'machine' as const, id: i + 1 }, sink: { type: 'belt' as const, id: 2 }, stack_size: 1, filters: [fixtureItem("iron-gear-wheel")] },
    ]).flat(),
    belts: [{ id: 1, type: 'transport-belt', lanes: [{ ingredient: fixtureItem("iron-plate"), stack_size: 1 }, { ingredient: null, stack_size: 1 }] },
        { id: 2, type: 'transport-belt', lanes: [{ ingredient: fixtureItem("iron-gear-wheel"), stack_size: 1 }, { ingredient: fixtureItem("iron-gear-wheel"), stack_size: 1 }] }],
    chests: [], overrides: { check_start_dependence: false, kick_start_items: 0 },
};
function planAt(split: number) {
    const plan = planRepeatedUnitConversion(source, { split });
    if (plan.kind !== 'available') throw new Error(plan.reason.message);
    return plan;
}
function Checked({ config }: { config: Config }) {
    const { answer } = usePlanAs(config);
    const [selected, setSelected] = useState<RepeatedUnitConversionPlan | null>(null);
    return answer ? <PlanAs config={config} checked={answer} selected={selected} onSelect={setSelected} /> : <span>Waiting for the check</span>;
}

it('offers only worker-approved splits and explains a divisor refused by Check', async () => {
    const plan = planAt(4), half = planAt(2);
    const validation = validateConfig(plan.candidate);
    const checked: CheckedRepeatedUnitConversion = { kind: 'available', plan, validation, splits: [
        { kind: 'available', split: 2, plan: half, validation },
        { kind: 'unavailable', split: 4, stage: 'check', reason: { code: 'candidate-check-failed', message: 'Group 1 cannot reach the selected target.' } },
    ] };
    const onSelect = vi.fn();
    render(<PlanAs config={source} checked={checked} selected={null} onSelect={onSelect} />);
    expect(screen.getAllByRole('radio').map(radio => radio.getAttribute('value'))).toEqual(['1', '2']);
    expect(screen.getByText('4 copies: Group 1 cannot reach the selected target.')).toBeDefined();
    await userEvent.setup().click(screen.getByRole('radio', { name: '2 groups × 2 copies: 2 machines' }));
    expect(onSelect).toHaveBeenCalledWith(half);
});

it('counts the two kept units framed by a composite plan instead of dividing its multiplicity', () => {
    const config = structuredClone(source);
    config.machines.forEach((machine, index) => { machine.crafting_speed = index < 2 ? 1 : 2; machine.position = { x: index * 8, y: 0 }; });
    const plan = planRepeatedUnitConversion(config);
    if (plan.kind !== 'available') throw new Error(plan.reason.message);
    const validation = validateConfig(plan.candidate);
    expect(plan.multiplicity).toBe(2);
    const checked: CheckedRepeatedUnitConversion = { kind: 'available', plan, validation, splits: [{ kind: 'available', split: 2, plan, validation }] };
    const form = configToFormData(config);
    const { container } = render(<><PlanAs config={config} selected={plan} onSelect={() => {}} checked={checked} />
        <LayoutView {...form} drills={[]} orbits={null} selection={null} onSelectionChange={() => {}} unit_outline={planUnitOutline(checked, plan)} /></>);
    expect.soft(screen.getByRole('radio', { name: '2 groups × 2 copies: 2 machines' })).toBeDefined();
    expect(container.querySelectorAll('[data-unit-frame][data-kept="true"]')).toHaveLength(2);
});

it('labels an individual refusal with the final attempted copies when the source already has copies', () => {
    const config = { ...source, setpoint: { ...source.setpoint, copies: 2 } };
    const plan = planRepeatedUnitConversion(config);
    if (plan.kind !== 'available') throw new Error(plan.reason.message);
    const validation = validateConfig(plan.candidate);
    render(<PlanAs config={config} selected={null} onSelect={() => {}} checked={{ kind: 'available', plan, validation, splits: [
        { kind: 'available', split: 4, plan, validation },
        { kind: 'unavailable', split: 2, stage: 'check', reason: { code: 'candidate-check-failed', message: 'Group 2 cannot reach the selected target.' } },
    ] }} />);
    expect(screen.getByText('4 copies: Group 2 cannot reach the selected target.')).toBeDefined();
});

it('preserves distinct research values through real contiguous composite maps and a later profile', () => {
    const config: Config = {
        setpoint: { item: fixtureItem("iron-plate"), items_per_second: 1, copies: 1 },
        machines: Array.from({ length: 6 }, (_, i) => ({ id: i + 1, recipe: { name: 'iron-plate', quality: 'normal' as const }, crafting_speed: i < 4 ? 1 : 2, productivity: 0, prototype: 'stone-furnace', fuel: fixtureItem("coal") })),
        chests: [...Array.from({ length: 6 }, (_, i) => ({ id: i + 1, type: 'buffer-chest' as const, storage_size: 2, item_filter: fixtureItem("iron-plate") })),
            { id: 7, type: 'infinity-chest', item_filter: [{ item_name: fixtureItem("coal"), request_count: 50 }] }],
        drills: { configs: Array.from({ length: 6 }, (_, i) => ({ id: i + 1, type: 'electric-mining-drill' as const, mined_item_name: fixtureItem("iron-ore"),
            speed_bonus: 0, productivity: 40, target: { type: 'machine' as const, id: i + 1 } })) },
        belts: [{ id: 1, type: 'transport-belt', lanes: [{ ingredient: fixtureItem("iron-plate"), stack_size: 1 }, { ingredient: fixtureItem("iron-plate"), stack_size: 1 }] }],
        inserters: Array.from({ length: 6 }, (_, i) => [
            { id: i * 3 + 1, source: { type: 'chest' as const, id: 7 }, sink: { type: 'machine' as const, id: i + 1 }, filters: [fixtureItem("coal")] },
            { id: i * 3 + 2, source: { type: 'machine' as const, id: i + 1 }, sink: { type: 'chest' as const, id: i + 1 }, filters: [fixtureItem("iron-plate")] },
            { id: i * 3 + 3, source: { type: 'chest' as const, id: i + 1 }, sink: { type: 'belt' as const, id: 1 }, filters: [fixtureItem("iron-plate")] },
        ]).flat(), overrides: { kick_start_items: 0 },
    };
    const plan = planRepeatedUnitConversion(config);
    if (plan.kind !== 'available') throw new Error(plan.reason.message);
    const bonuses = { mining_drill_productivity_bonus: 20, inserter_stack_size_bonus: 2, bulk_inserter_capacity_bonus: 3,
        belt_stack_size_bonus: 1, recipes: { 'iron-plate': { productivity_bonus: 15 } } };
    const base_rows = Array.from({ length: 6 }, (_, i) => ({ id: i + 1, recipe: 'iron-plate', productivity: (i + 1) * 10 }));
    const block: ResearchBlock = { profile: 'Original', template: null, bonuses, base: {
        machines: base_rows, drills: base_rows.map(({ id, productivity }) => ({ id, productivity })),
        // Silo bases use the retained chest namespace even when this fixture's chests are buffers.
        silos: base_rows, inserters: config.inserters.map(row => ({ id: row.id!, stack_size: row.id! })), belts: [{ id: 1 }],
    } };
    const mapped = researchForPlan(block, plan);
    expect(mapped.base.machines).toEqual([{ id: 1, recipe: 'iron-plate', productivity: 10 }, { id: 2, recipe: 'iron-plate', productivity: 20 }, { id: 3, recipe: 'iron-plate', productivity: 50 }]);
    expect(mapped.base.drills.map(row => [row.id, row.productivity])).toEqual([[1, 10], [2, 20], [3, 50]]);
    expect(mapped.base.silos).toEqual(mapped.base.machines);
    expect(mapped.base.inserters.map(row => [row.id, row.stack_size])).toEqual([[1, 1], [2, 2], [3, 3], [4, 4], [5, 5], [6, 6], [7, 13], [8, 14], [9, 15]]);
    expect(mapped.base.belts).toEqual([{ id: 1 }]);
    const later = applyResearch(plan.candidate, mapped.base, { profile: 'Later', template: null, bonuses }, JSON.parse(factorioData));
    expect(later.build.machines.map(row => row.productivity)).toEqual([25, 35, 65]);
    expect(later.build.drills!.configs.map(row => row.productivity)).toEqual([30, 40, 70]);
    expect(later.build.inserters.map(row => row.stack_size)).toEqual([1, 2, 3, 4, 5, 6, 8, 8, 8]);
    expect(later.build.belts[0].lanes[0].stack_size).toBe(2);
    expect(block.base.machines).toHaveLength(6);
});

it('shows a named refusal even with gcd one, as its own sentence', () => {
    render(<PlanAs config={source} selected={null} onSelect={() => {}} checked={{ kind: 'unavailable', stage: 'proof', repeatedGroups: 1,
        reason: { code: 'near-lane-differs', message: 'Group 3 picks up from a different near lane.', units: [{ number: 3, machines: [25] }] } }} />);
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.getByText('Plan as: whole build only')).toBeDefined();
    expect(screen.getByText('Group 3 picks up from a different near lane.')).toBeDefined();
    expect(screen.getByText(/The groups it names are outlined/)).toBeDefined();
});

it('keeps internal capitals in the Sidecar simplification refusal', async () => {
    ask.mockResolvedValue({ kind: 'unavailable', stage: 'proof', repeatedGroups: 4,
        reason: { code: 'copies-not-representable', message: 'The multiplied Copies value cannot be represented exactly.' } });
    render(<ImportSimplification config={source} onSimplify={() => {}} onRestore={() => {}} onRepeated={() => {}} />);
    expect(await screen.findByText('Imported as one build')).toBeDefined();
    expect(screen.getByText(/because the multiplied Copies value cannot be represented exactly/)).toBeDefined();
    expect(screen.queryByText(/Plan as/)).toBeNull();
});

it('waits 200 ms before asking the engine to plan, and cancels the wait when the config changes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
        ask.mockResolvedValue({ kind: 'unavailable', stage: 'proof', repeatedGroups: 1,
            reason: { code: 'not-repeated', message: 'No complete repeated modeled copy was found.' } });
        const view = render(<Checked config={source} />);
        await act(async () => { await vi.advanceTimersByTimeAsync(199); });
        expect(ask).not.toHaveBeenCalled();
        view.rerender(<Checked config={{ ...source, setpoint: { ...source.setpoint, copies: 2 } }} />);
        await act(async () => { await vi.advanceTimersByTimeAsync(199); });
        expect(ask).not.toHaveBeenCalled();
        await act(async () => { await vi.advanceTimersByTimeAsync(1); });
        expect(ask).toHaveBeenCalledTimes(1);
        expect(ask.mock.calls[0][0]).toMatchObject({ kind: 'repeated-unit-conversion', config: { setpoint: { copies: 2 } } });
    } finally {
        vi.useRealTimers();
    }
});

it('ignores a late worker reply after the exact preview changes', async () => {
    const plan = planAt(4), validation = validateConfig(plan.candidate);
    let release: ((answer: CheckedRepeatedUnitConversion) => void) | undefined;
    ask.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    ask.mockResolvedValue({ kind: 'unavailable', stage: 'proof', repeatedGroups: 1,
        reason: { code: 'not-repeated', message: 'No complete repeated modeled copy was found.' } });
    const view = render(<Checked config={source} />);
    await vi.waitFor(() => expect(release).toBeDefined());
    view.rerender(<Checked config={{ ...source, setpoint: { ...source.setpoint, copies: 2 } }} />);
    await act(async () => { release!({ kind: 'available', plan, validation, splits: [{ kind: 'available', split: 4, plan, validation }] }); });
    await act(async () => { await vi.waitFor(() => expect(ask).toHaveBeenCalledTimes(2)); });
    expect(screen.queryByRole('radio')).toBeNull();
});
