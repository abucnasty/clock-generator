// @vitest-environment happy-dom
import { itemRef as fixtureItem } from "clock-generator/light";
import { installBrowserSimulatorForTests } from '@/test/browserSimulator';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installRunBackend, applyResearch, encodeBlueprintFileBrowser, FactorioDataService, planRepeatedUnitConversion, validateConfig, type Config, type RepeatedUnitConversionPlan, type ResearchBlock } from 'clock-generator/browser';
import { useState } from 'react';
import factorioData from 'clock-generator/resources/data-filtered.json?raw';
import type { CheckedRepeatedUnitConversion, EngineQuery } from '@/worker/types';
import { PlanAs } from './PlanAs';
import { planUnitOutline, usePlanAs } from './planAsState';
import { researchForPlan } from '@/utils/importReduction';
import { configToFormData } from '@/utils/configForm/configMapping';
import { LayoutView } from '@/components/LayoutView';
import { ImportSimplification } from './ImportSimplification';
import { ConfigImportExport } from '../ConfigImportExport';
import type { BuildEntryHandle } from '../configImportExportHelpers';
import { createDefaultConfig, type ConfigFormData } from '@/utils/configForm/formData';
import { workerAnswerOf } from '@/test/madeBuild';
import { page_local } from '@/hooks/browserStorage';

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

describe('values typed in the import dialog', () => {
    const at = (entity_number: number, name: string, x: number, y: number, more: object = {}) => ({ entity_number, name, position: { x, y }, ...more });
    /** Machines that stand alone, numbered from 1 in this order: each a recipe and the machine that makes it */
    const row = (...machines: [recipe: string, name?: string][]) => machines.map(([recipe, name = 'assembling-machine-2'], i) => at(i + 1, name, i * 5 + 1.5, 1.5, { recipe }));
    const gears = (count: number) => row(...Array.from({ length: count }, (): [string] => ['iron-gear-wheel']));
    /** Two gear machines between the same two belts, a circuit filter on what feeds them, and a machine that uses gears */
    const fed = [
        ...Array.from({ length: 12 }, (_, i) => [at(100 + i, 'transport-belt', i + 0.5, 0.5, { direction: 4 }), at(200 + i, 'transport-belt', i + 0.5, 6.5, { direction: 4 })]).flat(),
        at(1, 'infinity-chest', 0.5, -1.5, { infinity_settings: { filters: [{ index: 1, name: 'iron-plate', count: 50, mode: 'at-least' }] } }),
        at(2, 'fast-inserter', 0.5, -0.5, { direction: 0, use_filters: true, filters: [{ index: 1, name: 'iron-plate' }, { index: 2, name: 'stone' }], control_behavior: { circuit_set_filters: true } }),
        ...[10, 20].flatMap((n, i) => [at(n, 'assembling-machine-2', i * 5 + 3.5, 3.5, { recipe: 'iron-gear-wheel' }),
            at(n + 1, 'fast-inserter', i * 5 + 3.5, 1.5, { direction: 0 }), at(n + 2, 'fast-inserter', i * 5 + 3.5, 5.5, { direction: 0 })]),
        at(40, 'assembling-machine-2', 30.5, 1.5, { recipe: 'transport-belt' }),
    ];
    /** `fed` with its belts as turbo belts, which give a faster rate */
    const fast = fed.map(entity => ('name' in entity && entity.name === 'transport-belt' ? { ...entity, name: 'turbo-transport-belt' } : entity));
    let imported: ReturnType<typeof vi.fn<(form: ConfigFormData) => void>>;
    let refused_rate: number | null;
    let hold_until: Promise<void> | null;
    let hold_blueprint: Promise<void> | null;
    const blueprint_texts = new Map<string, string>();
    const blueprint_answers = new Map<string, ReturnType<typeof workerAnswerOf>>();
    let timeout_spy: ReturnType<typeof vi.spyOn> | null = null;
    beforeEach(() => {
        window.localStorage.clear();
        imported = vi.fn();
        refused_rate = null;
        hold_until = null;
        hold_blueprint = null;
        // Skip the 200 ms Plan as debounce in value-retention cases (the dedicated debounce test above uses fake timers).
        const realSetTimeout = globalThis.setTimeout;
        timeout_spy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: TimerHandler, ms?: number, ...args: unknown[]) =>
            realSetTimeout(fn, ms === 200 && new Error().stack?.includes('planAsState.ts') ? 0 : ms, ...args)) as typeof globalThis.setTimeout);
        ask.mockImplementation(async (query: EngineQuery) => {
            if (query.kind === 'pasted-blueprint') {
                if (hold_blueprint) await hold_blueprint;
                const key = JSON.stringify([query.text, query.inputs]);
                const cached = blueprint_answers.get(key) ?? workerAnswerOf(query.text, query.inputs, query.inputs.research);
                blueprint_answers.set(key, cached);
                return structuredClone(cached);
            }
            if (query.kind !== 'repeated-unit-conversion') return query.kind === 'paste-refusals' ? [] : null;
            if (hold_until) await hold_until;
            const plan = planRepeatedUnitConversion(query.config);
            if (plan.kind !== 'available') return { ...plan, stage: 'proof', repeatedGroups: 1 };
            if (query.config.setpoint.items_per_second === refused_rate) {
                return { kind: 'unavailable', stage: 'check', repeatedGroups: 2, reason: { code: 'candidate-check-failed', message: 'Too fast.' } };
            }
            return { kind: 'available', plan, validation: {}, splits: [2, 3, 6].filter(split => plan.multiplicity % split === 0)
                .map(split => ({ split, kind: 'available', plan: planRepeatedUnitConversion(query.config, { split }), validation: {} })) };
        });
    });
    afterEach(() => {
        timeout_spy?.mockRestore();
        timeout_spy = null;
    });

    const entry: { current: BuildEntryHandle | null } = { current: null };
    async function paste(entities: object[]) {
        const key = JSON.stringify(entities);
        const text = blueprint_texts.get(key) ?? encodeBlueprintFileBrowser({ blueprint: { item: 'blueprint', version: 562949954076673, entities } } as never);
        blueprint_texts.set(key, text);
        await navigator.clipboard.writeText(text);
        act(() => entry.current!.pasteFromFactorio());
        await screen.findByRole('dialog', { name: 'Confirm Import from Factorio' });
    }
    async function open(entities: object[]) {
        const user = userEvent.setup(), form = createDefaultConfig();
        render(<ConfigImportExport ref={entry} profile_storage={page_local} config={null} current_form={form} target={form.setpoint} onImport={vi.fn()} onApplyPaste={imported}
            onReset={vi.fn()} onBuildReplaced={vi.fn()} onUndoable={vi.fn()} onShowIntro={vi.fn()} paste_is_next_step={false} build_title="Test build" item_names={['iron-plate', 'stone']} />);
        await paste(entities);
        return user;
    }
    type User = Awaited<ReturnType<typeof open>>;
    type Field = 'Speed' | 'Productivity';
    const FORM_FIELD = { Speed: 'crafting_speed', Productivity: 'productivity' } as const;
    const settings = () => {
        const button = screen.getByRole('button', { name: /^Import settings/ });
        if (button.getAttribute('aria-pressed') !== 'true') fireEvent.click(button);
    };
    const values = (field: Field) => screen.getAllByRole<HTMLInputElement>('spinbutton', { name: new RegExp(`^${field}, `) }).map(input => Number(input.value));
    const type = (name: string, value: string, role = 'spinbutton') => {
        const input = screen.getByRole(role, { name });
        fireEvent.change(input, { target: { value } });
        fireEvent.blur(input);
    };
    const ready = () => waitFor(() => expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Import Selected' }).disabled).toBe(false));
    /** Presses Import Selected and gives the values of the machines it imports */
    async function importedValues(user: User, field: Field) {
        await ready();
        await user.click(screen.getByRole('button', { name: 'Import Selected' }));
        return imported.mock.calls[0][0].machines.map(machine => machine[FORM_FIELD[field]]);
    }
    /** Picks the plan by its label, types a value for some of its machines, and goes back to Whole build */
    async function typeUnderPlan(user: User, plan: string, field: Field, typed: Record<number, string>) {
        settings();
        await user.click(await screen.findByRole('radio', { name: plan }));
        for (const [machine, value] of Object.entries(typed)) type(`${field}, Machine ${machine}`, value);
        await user.click(screen.getByRole('radio', { name: /^Whole build/ }));
    }

    const LINES = '2 groups × 2 copies: 2 machines';
    it.each<[string, object[], string, Field, Record<number, string>, number[]]>([
        ['both of 2 x 2', gears(4), LINES, 'Speed', { 1: '5', 2: '3' }, [5, 3, 5, 3]],
        ['one of 2 x 2', gears(4), LINES, 'Speed', { 1: '5' }, [5, 0.75, 5, 0.75]],
        ['productivity of 2 x 2', gears(4), LINES, 'Productivity', { 1: '20', 2: '10' }, [20, 10, 20, 10]],
        ['2 x 3', gears(6), '2 groups × 3 copies: 2 machines', 'Speed', { 1: '5', 2: '3' }, [5, 3, 5, 3, 5, 3]],
        ['3 x 2', gears(6), '3 groups × 2 copies: 3 machines', 'Speed', { 1: '5', 3: '3' }, [5, 0.75, 3, 5, 0.75, 3]],
        // the same recipe in two kinds of machine, which are no copies of each other, in the order 1, 2, 2, 1
        ['two kinds in another order', row(['iron-gear-wheel'], ['iron-gear-wheel', 'assembling-machine-3'], ['iron-gear-wheel', 'assembling-machine-3'], ['iron-gear-wheel']),
            LINES, 'Speed', { 1: '5', 2: '3' }, [5, 3, 3, 5]],
    ])('go to the copies of their own machine on Whole build: %s', async (_name, entities, plan, field, typed, expected) => {
        const user = await open(entities);
        await typeUnderPlan(user, plan, field, typed);
        await waitFor(() => expect(values(field)).toEqual(expected));
        expect(await importedValues(user, field)).toEqual(expected);
    });

    it.each<[Field, Record<number, string>, number[]]>([
        ['Speed', { 1: '5', 2: '3' }, [5, 3, 5, 3]],
        ['Productivity', { 1: '20', 2: '10' }, [20, 10, 20, 10]],
    ])('keep their values through a change of the rate on Whole build: %s', async (field, typed, expected) => {
        const user = await open(gears(4));
        await typeUnderPlan(user, LINES, field, typed);
        type('Items per Second', '1.5', 'textbox');
        await waitFor(() => expect(values(field)).toEqual(expected));
        expect(await importedValues(user, field)).toEqual(expected);
    });

    const COPIES = '1 group × 2 copies: 1 machines';
    /** Picks what to clock and waits for the copies that the dialog offers for it from the start */
    async function pick(user: User, name: RegExp) {
        const change = screen.queryByRole('button', { name: 'Change the section to clock' });
        if (screen.queryByRole('radio', { name }) === null && change !== null) await user.click(change);
        await user.click(screen.getByRole('radio', { name }));
        await ready();
        settings();
        expect(screen.getByRole<HTMLInputElement>('radio', { name: COPIES }).checked).toBe(true);
    }
    const changes: Record<string, (user: User) => Promise<void> | void> = {
        rate: () => type('Items per Second', '1.5', 'textbox'),
        filter: () => { fireEvent.contextMenu(screen.getByRole('button', { name: /^Filter 2: stone/i })); },
        research: async user => {
            await user.click(screen.getByRole('combobox', { name: 'Research profile' }));
            await user.click(within(screen.getByRole('listbox')).getByRole('option', { name: /^No research/ }));
        },
        answer: async user => {
            await user.click(screen.getByRole('button', { name: 'Change the section to clock' }));
            type('Supply of Belt 1, lane 2', '7');
        },
    };
    const blueprintAsks = () => ask.mock.calls.filter(([query]) => query.kind === 'pasted-blueprint').length;

    it.each(Object.keys(changes).flatMap(change => [[change, 'Speed', 5], [change, 'Productivity', 20]] as const))(
        'stay after a change of the %s: %s', async (change, field, value) => {
            const user = await open(fed);
            await pick(user, /^Section 1/);
            type(`${field}, Machine 1`, String(value));
            const asks = blueprintAsks();
            await changes[change](user);
            if (change !== 'rate') expect(blueprintAsks()).toBeGreaterThan(asks);
            await ready();
            settings();
            expect(screen.getByRole<HTMLInputElement>('radio', { name: COPIES }).checked).toBe(true);
            expect(values(field)).toEqual([value]);
            expect(await importedValues(user, field)).toEqual([value]);
            expect(imported.mock.calls[0][0].setpoint.copies).toBe(2);
        });

    it('stay through a change, take another value beside them, and go to both copies on Whole build', async () => {
        const user = await open(fed);
        await pick(user, /^Section 1/);
        type('Speed, Machine 1', '5');
        changes.rate(user);
        await ready();
        type('Productivity, Machine 1', '20');
        expect([values('Speed'), values('Productivity')]).toEqual([[5], [20]]);
        await user.click(screen.getByRole('radio', { name: /^Whole build/ }));
        await waitFor(() => expect([values('Speed'), values('Productivity')]).toEqual([[5, 5], [20, 20]]));
    });

    it('stay with their machines when a change ends the split that was offered', async () => {
        refused_rate = 1.5;
        const user = await open(fed);
        await pick(user, /^Section 1/);
        type('Speed, Machine 1', '5');
        changes.rate(user);
        await screen.findByText(/^The copies split did not pass Check\./);
        expect(values('Speed')).toEqual([5, 5]);
        type('Items per Second', '1', 'textbox');
        await ready();
        expect(values('Speed')).toEqual([5]);
    });

    it('keep a value typed while the check of a changed rate is out', async () => {
        const user = await open(fed);
        await pick(user, /^Section 1/);
        type('Speed, Machine 1', '5');
        let release!: () => void;
        hold_until = new Promise<void>(resolve => { release = resolve; });
        changes.rate(user);
        type('Speed, Machine 1', '0.6');
        expect(values('Speed')).toEqual([0.6, 5]);
        release();
        await ready();
        settings();
        expect(values('Speed')).toEqual([0.6]);
        expect(await importedValues(user, 'Speed')).toEqual([0.6]);
    });

    it.each([
        ['section', row(['iron-gear-wheel'], ['iron-gear-wheel'], ['transport-belt'], ['transport-belt']), /^Section 1/, /^Section 2/],
        ['product', row(['iron-gear-wheel'], ['iron-gear-wheel'], ['electronic-circuit'], ['electronic-circuit']), /^iron.gear.wheel$/i, /^electronic.circuit$/i],
    ])('belong to their own machine when another %s is chosen', async (_name, entities, first, second) => {
        const user = await open(entities);
        await pick(user, first);
        type('Speed, Machine 1', '5');
        expect(values('Speed')).toEqual([5]);
        await pick(user, second);
        expect(values('Speed')).toEqual([0.75]);
        await pick(user, first);
        expect(await importedValues(user, 'Speed')).toEqual([5]);
    });

    /** Holds the answers of the copies check until `release` is called */
    const holdCheck = () => {
        let release!: () => void;
        hold_until = new Promise<void>(resolve => { release = resolve; });
        return () => release();
    };

    it('carry a speed typed during the check of a changed rate to every copy', async () => {
        const user = await open(fast);
        await pick(user, /^Section 1/);
        type('Speed, Machine 1', '5');
        const release = holdCheck();
        changes.rate(user);
        type('Speed, Machine 1', '6');
        expect(values('Speed')).toEqual([6, 5]);
        release();
        await ready();
        settings();
        expect(values('Speed')).toEqual([6]);
        expect(await importedValues(user, 'Speed')).toEqual([6]);
        expect(imported.mock.calls[0][0].setpoint.copies).toBe(2);
    });

    it('carry a speed typed during the first check of a section to every copy', async () => {
        const user = await open(fast);
        const release = holdCheck();
        const change = screen.queryByRole('button', { name: 'Change the section to clock' });
        if (change !== null) await user.click(change);
        await user.click(screen.getByRole('radio', { name: /^Section 1/ }));
        settings();
        type('Speed, Machine 1', '6');
        expect(values('Speed')).toEqual([6, 0.75]);
        release();
        await ready();
        settings();
        expect(values('Speed')).toEqual([6]);
        expect(await importedValues(user, 'Speed')).toEqual([6]);
    });

    it('keep the slower machine when both machines are typed during the check', async () => {
        const user = await open(fast);
        await pick(user, /^Section 1/);
        type('Speed, Machine 1', '5');
        const release = holdCheck();
        changes.rate(user);
        type('Speed, Machine 1', '6');
        type('Speed, Machine 2', '3');
        release();
        await ready();
        settings();
        expect(values('Speed')).toEqual([3]);
        expect(await importedValues(user, 'Speed')).toEqual([3]);
    });

    it('carry the typed speed to every copy after another section was chosen and the first again', async () => {
        const user = await open(row(['iron-gear-wheel'], ['iron-gear-wheel'], ['transport-belt'], ['transport-belt']));
        await pick(user, /^Section 1/);
        type('Speed, Machine 1', '5');
        const release = holdCheck();
        changes.rate(user);
        type('Speed, Machine 1', '6');
        release();
        await ready();
        await pick(user, /^Section 2/);
        await pick(user, /^Section 1/);
        expect(values('Speed')).toEqual([6]);
        expect(await importedValues(user, 'Speed')).toEqual([6]);
    });

    it('show the whole section, with the values as typed, when a productivity typed during the check leaves no copies', async () => {
        const user = await open(fast);
        await pick(user, /^Section 1/);
        type('Speed, Machine 1', '5');
        const release = holdCheck();
        changes.rate(user);
        type('Productivity, Machine 1', '20');
        release();
        await ready();
        settings();
        expect(screen.getByText(/The copies split did not pass Check\. This section will import with all its machines\./)).toBeTruthy();
        expect(values('Speed')).toEqual([5, 5]);
        expect(values('Productivity')).toEqual([20, 0]);
        expect(await importedValues(user, 'Productivity')).toEqual([20, 0]);
    });

    it('carry a speed typed while the import answer for a changed filter is out', async () => {
        const user = await open(fast);
        await pick(user, /^Section 1/);
        type('Speed, Machine 1', '5');
        let release!: () => void;
        hold_blueprint = new Promise<void>(resolve => { release = resolve; });
        changes.filter(user);
        type('Speed, Machine 1', '6');
        release();
        await ready();
        settings();
        expect(values('Speed')).toEqual([6]);
        expect(await importedValues(user, 'Speed')).toEqual([6]);
    });

    /** Picks a section whose copies may be refused: the dialog waits for the check, then shows what it says */
    async function choose(user: User, name: RegExp) {
        const change = screen.queryByRole('button', { name: 'Change the section to clock' });
        if (screen.queryByRole('radio', { name }) === null && change !== null) await user.click(change);
        await user.click(screen.getByRole('radio', { name }));
        settings();
    }
    const REFUSED = /^The copies split did not pass Check\./;
    const setRate = async (rate: string) => { type('Items per Second', rate, 'textbox'); await ready(); };

    it('keep speeds typed for single machines when the copies come back and are refused again', async () => {
        refused_rate = 4;
        const user = await open(fast);
        await choose(user, /^Section 1/);
        await setRate('4');
        await screen.findByText(REFUSED);
        type('Speed, Machine 1', '2');
        type('Speed, Machine 2', '0.8');
        await setRate('1.5');
        await setRate('4');
        await screen.findByText(REFUSED);
        await ready();
        expect(values('Speed')).toEqual([2, 0.8]);
        expect(await importedValues(user, 'Speed')).toEqual([2, 0.8]);
    });

    it('keep speeds typed for single machines when Whole build is chosen after the copies come back', async () => {
        refused_rate = 4;
        const user = await open(fast);
        await choose(user, /^Section 1/);
        await setRate('4');
        await screen.findByText(REFUSED);
        type('Speed, Machine 1', '2');
        type('Speed, Machine 2', '0.8');
        await setRate('1.5');
        await user.click(screen.getByRole('radio', { name: /^Whole build/ }));
        await ready();
        expect(values('Speed')).toEqual([2, 0.8]);
        expect(await importedValues(user, 'Speed')).toEqual([2, 0.8]);
    });

    it('keep only the machine typed for single machines when the copies come back and Whole build is chosen', async () => {
        refused_rate = 4;
        const user = await open(fast);
        await choose(user, /^Section 1/);
        await setRate('4');
        await screen.findByText(REFUSED);
        type('Speed, Machine 1', '2');
        await setRate('1.5');
        await user.click(screen.getByRole('radio', { name: /^Whole build/ }));
        await ready();
        expect(values('Speed')).toEqual([2, 0.75]);
        expect(await importedValues(user, 'Speed')).toEqual([2, 0.75]);
    });

    it('keep a speed typed for a single machine while the copies are awaited again', async () => {
        refused_rate = 4;
        const user = await open(fast);
        await choose(user, /^Section 1/);
        await setRate('4');
        await screen.findByText(REFUSED);
        type('Speed, Machine 1', '2');
        const release = holdCheck();
        type('Items per Second', '1.5', 'textbox');
        type('Speed, Machine 2', '0.8');
        release();
        await setRate('4');
        await screen.findByText(REFUSED);
        await ready();
        expect(values('Speed')).toEqual([2, 0.8]);
        expect(await importedValues(user, 'Speed')).toEqual([2, 0.8]);
    });

    it('carry speeds typed under a split to every copy when the copies are awaited again', async () => {
        refused_rate = 4;
        const user = await open(fast);
        await pick(user, /^Section 1/);
        type('Speed, Machine 1', '5');
        await setRate('4');
        await screen.findByText(REFUSED);
        await ready();
        expect(values('Speed')).toEqual([5, 5]);
        const release = holdCheck();
        type('Items per Second', '1.5', 'textbox');
        type('Speed, Machine 1', '6');
        release();
        await ready();
        settings();
        expect(values('Speed')).toEqual([6]);
        await user.click(screen.getByRole('radio', { name: /^Whole build/ }));
        await waitFor(() => expect(values('Speed')).toEqual([6, 6]));
    });

    it('go when the dialog is closed', async () => {
        const user = await open(fed);
        await pick(user, /^Section 1/);
        type('Speed, Machine 1', '5');
        await user.click(screen.getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        await paste(fed);
        await pick(user, /^Section 1/);
        expect(await importedValues(user, 'Speed')).toEqual([0.75]);
    });
});
