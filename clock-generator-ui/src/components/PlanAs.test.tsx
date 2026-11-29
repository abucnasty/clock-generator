// @vitest-environment happy-dom
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { FactorioDataService, planRepeatedUnitConversion, validateConfig, type Config, type RepeatedUnitConversionPlan } from 'clock-generator/browser';
import { useState } from 'react';
import factorioData from '../../../clock-generator/resources/data-filtered.json?raw';
import type { CheckedRepeatedUnitConversion } from '../worker/types';
import { PlanAs } from './PlanAs';
import { usePlanAs } from './planAsState';
import { ImportSimplification } from './ImportSimplification';

const ask = vi.hoisted(() => vi.fn());
vi.mock('../worker/engineClient', () => ({ askEngine: (query: unknown) => ask(query) }));
beforeAll(() => FactorioDataService.initialize(JSON.parse(factorioData)));
beforeEach(() => ask.mockReset());

const source: Config = {
    setpoint: { item: 'iron-gear-wheel', items_per_second: 1, copies: 1 },
    machines: Array.from({ length: 4 }, (_, i) => ({ id: i + 1, recipe: 'iron-gear-wheel', crafting_speed: 1, productivity: 0 })),
    inserters: Array.from({ length: 4 }, (_, i) => [
        { id: i * 2 + 1, source: { type: 'belt' as const, id: 1 }, sink: { type: 'machine' as const, id: i + 1 }, stack_size: 1, filters: ['iron-plate'] },
        { id: i * 2 + 2, source: { type: 'machine' as const, id: i + 1 }, sink: { type: 'belt' as const, id: 2 }, stack_size: 1, filters: ['iron-gear-wheel'] },
    ]).flat(),
    belts: [{ id: 1, type: 'transport-belt', lanes: [{ ingredient: 'iron-plate', stack_size: 1 }] },
        { id: 2, type: 'transport-belt', lanes: [{ ingredient: 'iron-gear-wheel', stack_size: 1 }] }],
    chests: [], overrides: { check_start_dependence: false, kick_start_items: 0 },
};
function planAt(split: number) {
    const plan = planRepeatedUnitConversion(source, { split });
    if (plan.kind !== 'available') throw new Error(plan.reason.message);
    return plan;
}
function Checked({ config }: { config: Config }) {
    const answer = usePlanAs(config);
    const [selected, setSelected] = useState<RepeatedUnitConversionPlan | null>(null);
    return answer ? <PlanAs config={config} checked={answer} selected={selected} onSelect={setSelected} /> : <span>Waiting for the check</span>;
}

it('offers only worker-approved splits and explains a divisor refused by Check', async () => {
    const plan = planAt(4), half = planAt(2);
    const validation = validateConfig(plan.candidate);
    const checked: CheckedRepeatedUnitConversion = { kind: 'available', plan, validation, splits: [
        { kind: 'available', split: 2, plan: half, validation },
        { kind: 'unavailable', split: 4, stage: 'check', reason: { code: 'candidate-check-failed', message: 'Unit 1 cannot reach the selected target.' } },
    ] };
    const onSelect = vi.fn();
    render(<PlanAs config={source} checked={checked} selected={null} onSelect={onSelect} />);
    expect(screen.getAllByRole('radio').map(radio => radio.getAttribute('value'))).toEqual(['1', '2']);
    expect(screen.getByText('4 copies: Unit 1 cannot reach the selected target.')).toBeDefined();
    await userEvent.setup().click(screen.getByRole('radio', { name: '2 units × 2 copies: 2 machines' }));
    expect(onSelect).toHaveBeenCalledWith(half);
});

it('shows a named refusal even with gcd one, as its own sentence', () => {
    render(<PlanAs config={source} selected={null} onSelect={() => {}} checked={{ kind: 'unavailable', stage: 'proof', repeatedGroups: 1,
        reason: { code: 'near-lane-differs', message: 'Unit 3 picks up from a different near lane.', units: [{ number: 3, machines: [25] }] } }} />);
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.getByText('Plan as: whole build only')).toBeDefined();
    expect(screen.getByText('Unit 3 picks up from a different near lane.')).toBeDefined();
    expect(screen.getByText(/The units it names are outlined/)).toBeDefined();
});

it('hides the choice for a build with no split, and describes only named belt highlights', () => {
    const view = render(<PlanAs config={source} selected={null} onSelect={() => {}} checked={{ kind: 'unavailable', stage: 'proof', repeatedGroups: 1,
        reason: { code: 'not-repeated', message: 'No complete repeated modeled copy was found.' } }} />);
    expect(screen.queryByText(/Plan as/)).toBeNull();
    view.rerender(<PlanAs config={source} selected={null} onSelect={() => {}} checked={{ kind: 'unavailable', stage: 'proof', repeatedGroups: 1,
        reason: { code: 'unassigned-entities', message: 'Belts 7 and 9 are filled from chests, and no unit takes from them.', belts: [7, 9] } }} />);
    expect(screen.getByText(/The belts it names are outlined/)).toBeDefined();
});

it('keeps the existing Sidecar simplification refusal wording', async () => {
    ask.mockResolvedValue({ kind: 'unavailable', stage: 'proof', repeatedGroups: 4,
        reason: { code: 'unsupported-boundary', message: 'Export belts have fixed external demand and cannot be converted automatically.' } });
    render(<ImportSimplification config={source} onSimplify={() => {}} onRestore={() => {}} onRepeated={() => {}} />);
    expect(await screen.findByText('Imported as one build')).toBeDefined();
    expect(screen.getByText(/This export holds 4 identical copies of a build/)).toBeDefined();
    expect(screen.queryByText(/Plan as/)).toBeNull();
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
