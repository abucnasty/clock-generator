// @vitest-environment happy-dom
import { itemRef as fixtureItem } from 'clock-generator/light';
import { cleanup, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { configurationActions, configured } from '@/test/configured';
import { build, names, show } from '@/test/fixtures';
import { TARGET_ITEM_NAME } from '@/utils/a11yLabels';
import { formDataToConfig } from '@/utils/configForm/configMapping';
import type { ConfigFormData } from '@/utils/configForm/formData';
import type { CopyOffset } from '@/utils/copyOffset';
import { ELEMENT_IDS } from '@/utils/firstProblem';
import { FLUID_SETPOINT_CAPTION, MODELED_FLUID_SETPOINT_CAPTION } from '@/utils/pasteTarget';
import { COUNTS_TEXT } from '@/utils/targetCounts';
import type { LiveCoverage } from '@/worker/types';
import { SetpointForm } from './SetpointForm';
import type { ConfigurationActions, ConfigurationState } from './configurationTypes';
import { updateSetpoint } from './editor/setpointEdits';

const base_setpoint: ConfigFormData['setpoint'] = { item: { name: 'grenade', quality: 'normal' }, items_per_second: 240, copies: 7 };
interface FormOptions {
    setpoint?: Partial<ConfigFormData['setpoint']>;
    state?: Partial<ConfigurationState>;
    updateSetpoint?: ConfigurationActions['updateSetpoint'];
}
const form = ({ setpoint, state, updateSetpoint: onEdit = vi.fn() }: FormOptions = {}, context?: Parameters<typeof show>[1]) =>
    show(configured(<SetpointForm />, {
        config: build({ setpoint: { ...base_setpoint, ...setpoint } }),
        state: { item_names_composite: ['grenade'], ...state },
        actions: { ...configurationActions(), updateSetpoint: onEdit },
    }), context);
const countsField = () => screen.getByRole('combobox', { name: COUNTS_TEXT.label });

/** The form as the page holds it: each edit goes through `updateSetpoint` and renders back through the provider. */
function StatefulSetpoint({ initial, onEdit, item_names = ['grenade'], machines_max = null }: {
    initial?: Partial<ConfigFormData['setpoint']>;
    onEdit?: ConfigurationActions['updateSetpoint'];
    item_names?: string[];
    machines_max?: ConfigurationState['machines_max'];
}) {
    const [config, setConfig] = useState(() => build({ setpoint: { ...base_setpoint, ...initial } }));
    return configured(<SetpointForm />, {
        config,
        state: { item_names_composite: item_names, machines_max },
        actions: {
            ...configurationActions(),
            updateSetpoint: (field, value) => {
                setConfig(prev => updateSetpoint(prev, field, value));
                onEdit?.(field, value);
            },
            undoable: { setRate: rate => setConfig(prev => updateSetpoint(prev, 'items_per_second', rate)) },
        },
    });
}

describe('what the rate counts', () => {
    it('labels the fluid rate and shows the product and flow assumption for a made fluid', () => {
        form({ setpoint: { item: { name: 'molten-iron', quality: 'normal' }, items_per_second: 75, copies: 1 } }, {
            names: names({ 'molten-iron': 'Molten iron' }),
        });
        expect.soft(screen.queryByText('Fluid per Second', { selector: 'label' })).not.toBeNull();
        expect.soft(screen.queryByRole<HTMLInputElement>('textbox', { name: 'Fluid per Second' })?.value).toBe('75');
        expect.soft(screen.queryByRole<HTMLInputElement>('button', { name: TARGET_ITEM_NAME })?.value).toBe('Molten iron');
        expect.soft(screen.queryByText(FLUID_SETPOINT_CAPTION, { exact: true })).not.toBeNull();
    });

    it('shows the modeled fluid caption when engine fluid topology models the chosen fluid', () => {
        const capacity = { kind: 'known' as const, volume: 200, source: 'prototype' as const };
        const topology: NonNullable<ConfigurationState['engine_config']['fluid_topology']> = {
            prototype_version: '2.1.24', prototype_build: 87808, blueprint_version: '2.1.24.0',
            machines: [{
                entity_number: 1, machine_id: 1, prototype: 'foundry', recipe: 'iron-ore-melting',
                quality: 'normal', recipe_quality: 'normal', crafting_speed: 1, productivity: 0,
                position: { x: 0, y: 0 }, direction: 0, mirror: false,
                boxes: [{
                    id: 'box-1', index: 1, role: 'output', fluid: 'molten-iron', amount: 250, multiplier: 1,
                    prototype_volumes: [200], live_ports: 1, system: 'sys-1', segments: ['seg-1'], ports: [], capacity,
                }],
            }],
            systems: [{ id: 'sys-1', fluid: 'molten-iron', segments: ['seg-1'] }],
            segments: [{ id: 'seg-1', system: 'sys-1', fluid: 'molten-iron', boxes: ['box-1'], storage: [], capacity }],
            connections: [], pumps: [],
            boundaries: [{ entity_number: 2, kind: 'infinity-pipe', segment: 'seg-1' }],
            diagnostics: [],
        };
        const config = build({ setpoint: { item: fixtureItem('molten-iron'), items_per_second: 75, copies: 1 } });
        show(configured(<SetpointForm />, {
            config,
            state: { engine_config: { ...formDataToConfig(config), fluid_topology: topology } },
        }), { names: names({ 'molten-iron': 'Molten iron' }) });
        expect(screen.getByText(MODELED_FLUID_SETPOINT_CAPTION, { exact: true })).toBeDefined();
    });

    it('chooses the item destroyed from every item, the items the machines take in first, and offers no fluids', async () => {
        const game_names = names({ scrap: 'Scrap', 'iron-gear-wheel': 'Iron gear wheel' });
        const { user } = form({
            setpoint: { item: { name: 'scrap', quality: 'normal' }, items_per_second: 2, copies: 1, counts: 'destroyed' },
            state: { item_names_composite: ['scrap', 'iron-gear-wheel'], destroyed_item_names: [{ name: 'scrap', quality: 'normal' }] },
        }, { names: game_names });
        await user.click(screen.getByRole('button', { name: TARGET_ITEM_NAME }));
        const picker = screen.getByRole('dialog', { name: `Choose an item for ${TARGET_ITEM_NAME}` });
        expect(within(picker).getAllByRole('tab').map(tab => tab.getAttribute('aria-label'))).toEqual(['Used by this build', 'Intermediate products']);
    });

    it.each([
        { shown: 'made', picked: 'destroyed' },
        { shown: 'destroyed', picked: 'made' },
    ] as const)('offers Items made, the default, then Items destroyed, and reports the one picked ($picked)', async ({ shown, picked }) => {
        const onEdit = vi.fn();
        const { user } = form({ setpoint: { counts: shown === 'made' ? undefined : shown }, updateSetpoint: onEdit });
        await user.click(countsField());
        expect(screen.getAllByRole('option').map(option => option.textContent)).toEqual([COUNTS_TEXT.made, COUNTS_TEXT.destroyed]);
        expect(screen.getByRole('option', { selected: true }).textContent).toBe(COUNTS_TEXT[shown]);
        await user.click(screen.getByRole('option', { name: COUNTS_TEXT[picked] }));
        expect(onEdit).toHaveBeenCalledExactlyOnceWith('counts', picked);
    });

    it('clears a fluid setpoint in one edit when switching Counts to Items destroyed', async () => {
        const onEdit = vi.fn();
        const { user } = show(
            <StatefulSetpoint initial={{ item: fixtureItem('molten-iron'), items_per_second: 75, copies: 1 }} onEdit={onEdit} />,
            { names: names({ 'molten-iron': 'Molten iron' }) },
        );
        expect(screen.getByRole('textbox', { name: 'Fluid per Second' })).toBeDefined();
        await user.click(countsField());
        await user.click(screen.getByRole('option', { name: COUNTS_TEXT.destroyed }));
        expect(onEdit).toHaveBeenCalledExactlyOnceWith('counts', 'destroyed');
        expect(screen.getByRole<HTMLInputElement>('button', { name: TARGET_ITEM_NAME }).value).toBe('');
        expect(screen.getByRole('textbox', { name: 'Items per Second' })).toBeDefined();
    });

    const max = { machine_ids: [1], per_copy: 405, per_copy_ratio: { numerator: 405, denominator: 1 } };
    it.each([
        { counts: 'destroyed', itemsPerSecond: 500, line: /^At most 405\/s: Machine 1 destroys 405\/s\./ },
        { counts: 'made', itemsPerSecond: 500, line: /^At most 405\/s: Machine 1 makes 405\/s\./ },
        { counts: 'destroyed', itemsPerSecond: 400, line: /e.g. 2, 2.5 or 16\/7/ },
    ] as const)('says what the machines make or destroy in the problem line under Items per Second, past what they can ($counts, $itemsPerSecond/s)', ({ counts, itemsPerSecond, line }) => {
        form({
            setpoint: { item: { name: 'iron-ore', quality: 'normal' }, items_per_second: itemsPerSecond, copies: 1, counts: counts === 'made' ? undefined : counts },
            state: { machines_max: max },
        });
        // the line is read with the field
        expect(screen.getByRole('textbox', { name: 'Items per Second', description: line })).toBeDefined();
    });
});

describe('the button for the highest rounded setpoint', () => {
    const makes = (per_copy: number, more: Partial<NonNullable<ConfigurationState['machines_max']>> = {}) => ({ machine_ids: [1], per_copy, ...more });
    const offer = () => screen.queryByRole('button', { name: /^Use / });
    const rateField = (name = 'Items per Second') => screen.getByRole<HTMLInputElement>('textbox', { name });

    it.each([
        { case: 'an item', initial: { copies: 1 }, max: makes(121.33), typed: '500', most: 'At most 121.33/s', label: 'Use 121/s', rate: '121' },
        { case: 'a fluid', initial: { item: fixtureItem('molten-iron'), copies: 1 }, max: makes(121.33), typed: '500', most: 'At most 121.33 fluid/s', label: 'Use 121 fluid/s', rate: '121' },
        { case: 'several copies', initial: { copies: 7 }, max: makes(1.3), typed: '1000/3', most: 'At most 9.1/s', label: 'Use 9.1/s', rate: '9.1' },
        { case: 'a very small most', initial: { copies: 1 }, max: makes(0.00999), typed: '1', most: 'At most 0.0099/s', label: 'Use 0.0099/s', rate: '0.0099' },
        { case: 'an item destroyed', initial: { copies: 1, counts: 'destroyed' as const }, max: makes(40.5), typed: '50', most: 'At most 40.5/s', label: 'Use 40/s', rate: '40' },
        { case: 'another limit than the machines', initial: { copies: 1 }, max: makes(60.5, { other_limit: 'The belt is full.' }), typed: '61', most: 'At most 60.5/s: The belt is full.', label: 'Use 60/s', rate: '60' },
    ])('sets it by one press, and gives the focus to the rate field: $case', async ({ initial, max, typed, most, label, rate }) => {
        const { user } = show(<StatefulSetpoint initial={{ ...initial, items_per_second: 0.001 }} machines_max={max} />, { names: names({ 'molten-iron': 'Molten iron' }) });
        const field = rateField(label.endsWith('fluid/s') ? 'Fluid per Second' : undefined);
        expect(offer()).toBeNull();
        await user.clear(field);
        await user.type(field, typed);
        expect(screen.getByText(text => text.startsWith(most))).toBeDefined();
        expect(offer()?.textContent).toBe(label);
        await user.click(offer()!);
        expect(field.value).toBe(rate);
        expect(screen.queryByText(/^At most/)).toBeNull();
        expect(offer()).toBeNull();
        expect(document.activeElement).toBe(field);
    });

    it.each([
        { most: 0, line: 'At most 0/s: Machine 1 makes 0/s.' },
        { most: 0.00999, line: 'At most 0.0099/s: Machine 1 makes 0.0099/s.' },
    ])('stands beside a most that is a number and not less than it: $most', ({ most, line }) => {
        form({ setpoint: { items_per_second: 5, copies: 1 }, state: { machines_max: makes(most) } });
        expect(screen.getByText(text => text.startsWith(line))).toBeDefined();
    });

    it('is reached and pressed by the keyboard from the rate field', async () => {
        const { user } = show(<StatefulSetpoint initial={{ items_per_second: 500, copies: 1 }} machines_max={makes(121.33)} />);
        await user.click(rateField());
        await user.tab();
        expect(document.activeElement).toBe(offer());
        await user.keyboard('{Enter}');
        expect(rateField().value).toBe('121');
        expect(document.activeElement).toBe(rateField());
    });

    it.each([
        ['the limit is 0', { items_per_second: 5, copies: 1 }, makes(0)],
        ['the limit is below 0', { items_per_second: 5, copies: 1 }, makes(-1)],
        ['the rate is the most', { items_per_second: 121.33, copies: 1 }, makes(121.33)],
        ['the most is not known', { items_per_second: 500, copies: 1 }, null],
        ['another problem of the rate is shown', { items_per_second: { numerator: 9007199254740991, denominator: 2 }, copies: 2.25 }, makes(121.33)],
    ])('is not there while %s', (_when, setpoint, machines_max) => {
        form({ setpoint, state: { machines_max } });
        expect(offer()).toBeNull();
    });
});

describe('the gap between copies', () => {
    const note = 'At about 112 ticks a period, the hands of the 7 copies fit between each other on belt 1.';
    it.each([
        { when: 'they do, the engine saying nothing', overrides: { setpoint: { copies: 7 }, state: { checked_coverage: null } }, asked: true, says: null },
        { when: 'they do not, whatever the engine says', overrides: { setpoint: { copies: 1 }, state: { checked_coverage: { dropRoom: note } as LiveCoverage } }, asked: false, says: null },
    ] satisfies { when: string; overrides: FormOptions; asked: boolean; says: string | null }[])(
        'is asked for beside Copies when the copies drop onto a belt from inserters with places, with the engine\'s word on the fit under it: $when', async ({ overrides, asked, says }) => {
            const { user } = form(overrides);
            expect(screen.queryByText('Next copy stands') !== null).toBe(asked);
            expect(screen.queryByText('of this one') !== null).toBe(asked);
            expect(screen.queryByRole('status')).toBeNull();
            if (says) await user.click(screen.getByRole('button', { name: 'Belt spacing note' }));
            expect(screen.queryByRole('status')?.textContent ?? null).toBe(says);
        });

    it.each([
        ['on a diagonal, as text', { x: 4, y: 6 }, 'Next copy stands4 tiles east and 6 tiles southof this one'],
        ['in one direction, as fields', { x: 12, y: 0 }, 'Next copy standstileseastof this one'],
    ])('says "tiles" once for a next copy %s', (_where, copy_offset, says) => {
        form({ setpoint: { copies: 7, copy_offset } });
        expect(screen.getByText('Next copy stands').parentElement!.textContent.replace(/\u200b/g, '')).toBe(says);
    });

    const tilesField = () => document.getElementById(ELEMENT_IDS.targetCopyOffset);

    it('reports the side picked in the field named for it', async () => {
        const onEdit = vi.fn();
        const { user } = form({ setpoint: { copies: 7, copy_offset: { x: 12, y: 0 } }, updateSetpoint: onEdit });
        await user.click(screen.getByRole('combobox', { name: 'Side of the next copy' }));
        await user.click(screen.getByRole('option', { name: 'north' }));
        expect(onEdit).toHaveBeenCalledExactlyOnceWith('copy_offset', { x: 0, y: -12 });
    });

    /** The gap field of a form at `initial`, focused; the arrow keys step it as its buttons do */
    const gap = async (initial: CopyOffset) => {
        const onEdit = vi.fn();
        const view = show(<StatefulSetpoint initial={{ copies: 7, copy_offset: initial }} onEdit={onEdit} />);
        const field = tilesField()!;
        await view.user.click(field);
        return { ...view, field, onEdit };
    };

    it('steps up and down from a typed value, and never empties by stepping', async () => {
        const east = await gap({ x: 12, y: 0 });
        await east.user.clear(east.field);
        await east.user.type(east.field, '11');
        expect(east.onEdit).toHaveBeenLastCalledWith('copy_offset', { x: 11, y: 0 });
        await east.user.keyboard('{ArrowUp}');
        expect(east.onEdit).toHaveBeenLastCalledWith('copy_offset', { x: 12, y: 0 });
        await east.user.keyboard('{ArrowDown}');
        expect(east.onEdit).toHaveBeenLastCalledWith('copy_offset', { x: 11, y: 0 });
        east.unmount();

        // down from 3 stops at 1 tile: 0 tiles is the empty field, which the up arrow could not leave
        const north = await gap({ x: 0, y: -3 });
        await north.user.keyboard('{ArrowDown}'.repeat(5));
        expect(north.onEdit).toHaveBeenLastCalledWith('copy_offset', { x: 0, y: -1 });
        expect((north.field as HTMLInputElement).value).toBe('1');
        await north.user.keyboard('{ArrowUp}');
        expect(north.onEdit).toHaveBeenLastCalledWith('copy_offset', { x: 0, y: -2 });
    });

    it('steps up from an empty field to 1 tile, on the side it shows', async () => {
        const { user, field, onEdit } = await gap({ x: 12, y: 0 });
        await user.clear(field);
        expect(onEdit).toHaveBeenLastCalledWith('copy_offset', undefined);
        expect(screen.getByText('east')).toBeDefined();
        await user.keyboard('{ArrowUp}');
        expect(onEdit).toHaveBeenLastCalledWith('copy_offset', { x: 1, y: 0 });
    });
});

it('keeps slash entry editable and commits its reduced total independently of Copies', async () => {
    const { user } = show(<StatefulSetpoint initial={{ items_per_second: 3, copies: 1 }} />);
    const input = screen.getByRole('textbox', { name: /Items per Second/ }) as HTMLInputElement;
    await user.clear(input);
    await user.type(input, '32 / 14');
    await user.tab();
    expect(input.value).toBe('16/7');
    const copies = screen.getByRole<HTMLInputElement>('spinbutton', { name: 'Copies' });
    await user.clear(copies);
    await user.type(copies, '2.25{Tab}');
    expect(input.value).toBe('16/7');
    expect(screen.getByText('64/63 items/s per copy')).toBeDefined();
    await user.clear(input);
    await user.type(input, '16/0{Enter}');
    expect(input.value).toBe('16/0');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('Denominator must be more than 0.')).toBeDefined();
    await user.keyboard('{End}{Backspace}7{Tab}');
    expect(input.value).toBe('16/7');
});

it('keeps invalid pasted rates editable and clears the previously checked rate', async () => {
    const cases = [
        '', '0', '1/0', '1/2/3', '9007199254740992/2', '١٫٢٬٣٤٥',
    ];
    for (const text of cases) {
        const changed = vi.fn();
        const { user } = show(<StatefulSetpoint initial={{ items_per_second: { numerator: 16, denominator: 7 } }} onEdit={changed} />);
        const field = screen.getByRole<HTMLInputElement>('textbox', { name: 'Items per Second' });
        await user.clear(field);
        if (text) await user.paste(text);
        await user.keyboard('{Enter}');
        expect(changed).toHaveBeenLastCalledWith('items_per_second', 0);
        expect(field.value).toBe(text);
        expect(field.getAttribute('aria-invalid')).toBe('true');
        cleanup();
    }
});

it('commits decimal, localized and fractional rate input in the corresponding wire format', async () => {
    const cases = [
        ['2.5', 2.5], ['١٬٢٣٤٫٥', 1234.5],
        ['000000000000000016 / 0008', { numerator: 2, denominator: 1 }],
    ] as const;
    for (const [text, expected] of cases) {
        const changed = vi.fn();
        const { user } = show(<StatefulSetpoint initial={{ items_per_second: 3 }} onEdit={changed} />);
        const field = screen.getByRole<HTMLInputElement>('textbox', { name: 'Items per Second' });
        await user.click(field);
        await user.keyboard('{Control>}a{/Control}');
        await user.paste(text);
        await user.tab();
        expect(changed).toHaveBeenLastCalledWith('items_per_second', expected);
        expect(field.getAttribute('aria-invalid')).toBe('false');
        cleanup();
    }
});

it('marks a reopened zero draft as invalid on its rate field', () => {
    form({ setpoint: { items_per_second: 0 } });
    const field = screen.getByRole<HTMLInputElement>('textbox', { name: 'Items per Second' });
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('Rate must be more than 0.')).toBeDefined();
});

it.each([
    ['No room, so no spacing of the copies fits: some hands always wait for room.', 'No spacing fits — hands wait for room', 'Details'],
    ['Some of them wait for room. They would fit with 14 tiles.', 'Hands wait for room at this spacing', 'Details'],
    ['At about 112 ticks a period, the hands of the copies fit.', null, 'Belt spacing note'],
] as const)('folds the belt spacing explanation: %s', async (copy_offset_note, warning, label) => {
    const { user } = form({ setpoint: { copies: 7 }, state: { checked_coverage: { dropRoom: copy_offset_note } as LiveCoverage } });
    if (warning) expect(screen.getByRole('status').textContent).toBe(warning);
    const details = screen.getByRole('button', { name: label, expanded: false });
    await user.click(details);
    expect(screen.getByRole('button', { name: label, expanded: true })).toBe(details);
    expect(screen.getByText(copy_offset_note)).toBeDefined();
    await user.click(details);
    expect(screen.getByRole('button', { name: label, expanded: false })).toBe(details);
});

describe('the Setpoint item picker', () => {
    const game_names = names({ 'advanced-circuit': 'Advanced circuit', 'iron-plate': 'Iron plate', 'molten-iron': 'Molten iron',
        jelly: 'Jelly', 'jellynut-seed': 'Jellynut seed' });
    const uncommon_circuit: FormOptions = {
        setpoint: { item: fixtureItem('advanced-circuit', 'uncommon') },
        state: { item_names_composite: ['advanced-circuit', 'iron-plate'], eligible_outputs: [fixtureItem('advanced-circuit', 'uncommon')] },
    };
    const itemField = () => screen.getByRole<HTMLInputElement>('button', { name: TARGET_ITEM_NAME });

    it('shows the item the build makes at its quality, with its pip, labelled Item; no Recipe field and no Output choice', () => {
        form(uncommon_circuit, { names: game_names });
        expect([itemField().value, itemField().closest('[title]')?.getAttribute('title')]).toEqual(['Advanced circuit', 'Uncommon advanced circuit']);
        expect(itemField().closest('.MuiInputBase-root')!.querySelector('img[src$="badge-uncommon.png"]')).not.toBeNull();
        expect(screen.getByText('Item', { selector: 'label' })).toBeDefined();
        expect(screen.queryByText('Recipe', { selector: 'label' })).toBeNull();
        expect(screen.queryByRole('combobox', { name: 'Output' })).toBeNull();
    });

    it('offers what the build makes first, then the item groups and Fluids, and no recipe', async () => {
        const { user } = form(uncommon_circuit, { names: game_names });
        await user.click(itemField());
        const picker = screen.getByRole('dialog', { name: `Choose an item or fluid for ${TARGET_ITEM_NAME}` });
        expect(within(picker).getAllByRole('tab').map(tab => tab.getAttribute('aria-label'))).toEqual(['Made by this build', 'Intermediate products', 'Fluids']);
        expect(within(picker).getByRole('tab', { name: 'Made by this build' }).getAttribute('aria-selected')).toBe('true');
    });

    it('writes a fluid picked as the setpoint item', async () => {
        const onEdit = vi.fn();
        const { user } = form({ ...uncommon_circuit, updateSetpoint: onEdit }, { names: game_names });
        await user.click(itemField());
        const picker = screen.getByRole('dialog');
        await user.click(within(picker).getByRole('tab', { name: 'Fluids' }));
        await user.click(within(picker).getByRole('button', { name: 'Molten iron' }));
        await user.click(within(picker).getByRole('button', { name: 'Apply' }));
        expect(onEdit).toHaveBeenCalledExactlyOnceWith('item', fixtureItem('molten-iron'));
    });

    it('shows an empty Item field for no item', () => {
        form({ setpoint: { item: null } }, { names: game_names });
        expect(itemField().value).toBe('');
        expect(itemField().placeholder).toBe('Choose an item or fluid');
    });

    it('says what the engine does not count yet for an item of the build that is not the one it counts', () => {
        form({
            setpoint: { item: { name: 'jellynut-seed', quality: 'normal' } },
            state: { setpoint_reason: { code: 'not-counted-yet', item: { name: 'jellynut-seed', quality: 'normal' }, choice: { name: 'jelly', quality: 'normal' } } },
        }, { names: game_names });
        expect(screen.getByText('Jellynut seed is not counted yet; choose Jelly')).toBeDefined();
        expect(itemField().value).toBe('Jellynut seed');
    });
});
