// @vitest-environment happy-dom
import { itemRef as fixtureItem } from 'clock-generator/light';
import { cleanup, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { names, show } from '../test/fixtures';
import { SetpointForm } from './SetpointForm';
import { TARGET_ITEM_NAME } from '../utils/a11yLabels';
import type { CopyOffset } from '../utils/copyOffset';
import { ELEMENT_IDS } from '../utils/firstProblem';
import { COUNTS_TEXT } from '../utils/targetCounts';

type Props = Parameters<typeof SetpointForm>[0];
const props: Props = { item: { name: "grenade", quality: "normal" }, items_per_second: 240, copies: 7, counts: 'made', machines_max: null, item_names: ['grenade'],
    onItemChange: () => {}, onItemsPerSecondChange: () => {}, onCountsChange: () => {}, onCopiesChange: () => {} };
const form = (overrides: Partial<Props> = {}) => show(<SetpointForm {...props} {...overrides} />);
const countsField = () => screen.getByRole('combobox', { name: COUNTS_TEXT.label });

describe('what the rate counts', () => {
    it('labels the fluid rate and shows the product and flow assumption for a made fluid', () => {
        show(<SetpointForm {...props} item={{ name: "molten-iron", quality: "normal" }} items_per_second={75} copies={1} fluid />, {
            names: names({ 'molten-iron': 'Molten iron' }),
        });
        expect.soft(screen.queryByText('Fluid per Second', { selector: 'label' })).not.toBeNull();
        expect.soft(screen.queryByRole<HTMLInputElement>('textbox', { name: 'Fluid per Second' })?.value).toBe('75');
        expect.soft(screen.queryByRole<HTMLInputElement>('button', { name: TARGET_ITEM_NAME })?.value).toBe('Molten iron');
        expect.soft(screen.queryByText('The clock assumes fluid can always leave the machine.', { exact: true })).not.toBeNull();
    });

    it('chooses the item destroyed from every item, the items the machines take in first, and offers no fluids', async () => {
        const game_names = names({ scrap: 'Scrap', 'iron-gear-wheel': 'Iron gear wheel' });
        const { user } = show(<SetpointForm {...props} item={{ name: "scrap", quality: "normal" }} items_per_second={2} copies={1} counts="destroyed"
            item_names={['scrap', 'iron-gear-wheel']} used_items={[{ name: "scrap", quality: "normal" }]} />, { names: game_names });
        await user.click(screen.getByRole('button', { name: TARGET_ITEM_NAME }));
        const picker = screen.getByRole('dialog', { name: `Choose an item for ${TARGET_ITEM_NAME}` });
        expect(within(picker).getAllByRole('tab').map(tab => tab.getAttribute('aria-label'))).toEqual(['Used by this build', 'Intermediate products']);
    });

    it.each([
        { shown: 'made', picked: 'destroyed' },
        { shown: 'destroyed', picked: 'made' },
    ] as const)('offers Items made, the default, then Items destroyed, and reports the one picked ($picked)', async ({ shown, picked }) => {
        const onCountsChange = vi.fn();
        const { user } = form({ counts: shown, onCountsChange });
        await user.click(countsField());
        expect(screen.getAllByRole('option').map(option => option.textContent)).toEqual([COUNTS_TEXT.made, COUNTS_TEXT.destroyed]);
        expect(screen.getByRole('option', { selected: true }).textContent).toBe(COUNTS_TEXT[shown]);
        await user.click(screen.getByRole('option', { name: COUNTS_TEXT[picked] }));
        expect(onCountsChange).toHaveBeenCalledExactlyOnceWith(picked);
    });

    const max = { machine_ids: [1], per_copy: 405, per_copy_ratio: { numerator: 405, denominator: 1 } };
    it.each([
        { counts: 'destroyed', itemsPerSecond: 500, line: /^At most 405\/s: Machine 1 destroys 405\/s\./ },
        { counts: 'made', itemsPerSecond: 500, line: /^At most 405\/s: Machine 1 makes 405\/s\./ },
        { counts: 'destroyed', itemsPerSecond: 400, line: /e.g. 2, 2.5 or 16\/7/ },
    ] as const)('says what the machines make or destroy in the problem line under Items per Second, past what they can ($counts, $itemsPerSecond/s)', ({ counts, itemsPerSecond, line }) => {
        form({ item: { name: "iron-ore", quality: "normal" }, items_per_second: itemsPerSecond, copies: 1, counts, machines_max: max });
        // the line is read with the field
        expect(screen.getByRole('textbox', { name: 'Items per Second', description: line })).toBeDefined();
    });
});

describe('the gap between copies', () => {
    const note = 'At about 112 ticks a period, the hands of the 7 copies fit between each other on belt 1.';
    it.each([
        { when: 'they do, the engine saying nothing', overrides: { show_copy_offset: true, onCopyOffsetChange: () => {}, copy_offset_note: null }, asked: true, says: null },
        { when: 'they do not, whatever the engine says', overrides: { show_copy_offset: false, onCopyOffsetChange: () => {}, copy_offset_note: note }, asked: false, says: null },
    ] satisfies { when: string; overrides: Partial<Props>; asked: boolean; says: string | null }[])(
        'is asked for beside Copies when the copies drop onto a belt from inserters with places, with the engine\'s word on the fit under it: $when', async ({ overrides, asked, says }) => {
            const { user } = form(overrides);
            expect(screen.queryByText('Next copy stands') !== null).toBe(asked);
            expect(screen.queryByText('of this one') !== null).toBe(asked);
            expect(screen.queryByRole('status')).toBeNull();
            if (says) await user.click(screen.getByRole('button', { name: 'Belt spacing note' }));
            expect(screen.queryByRole('status')?.textContent ?? null).toBe(says);
        });

    const tilesField = () => document.getElementById(ELEMENT_IDS.targetCopyOffset);

    it('reports the side picked in the field named for it', async () => {
        const onCopyOffsetChange = vi.fn();
        const { user } = form({ show_copy_offset: true, onCopyOffsetChange, copy_offset: { x: 12, y: 0 } });
        await user.click(screen.getByRole('combobox', { name: 'Side of the next copy' }));
        await user.click(screen.getByRole('option', { name: 'north' }));
        expect(onCopyOffsetChange).toHaveBeenCalledExactlyOnceWith({ x: 0, y: -12 });
    });

    /** The form as the page holds it: the gap it reports is the gap it shows next */
    function Gap({ initial, onCopyOffsetChange }: { initial: CopyOffset; onCopyOffsetChange: (value: CopyOffset | undefined) => void }) {
        const [copy_offset, setCopyOffset] = useState<CopyOffset | undefined>(initial);
        return <SetpointForm {...props} show_copy_offset copy_offset={copy_offset} onCopyOffsetChange={value => { setCopyOffset(value); onCopyOffsetChange(value); }} />;
    }
    /** The gap field of a form at `initial`, focused; the arrow keys step it as its buttons do */
    const gap = async (initial: CopyOffset) => {
        const onCopyOffsetChange = vi.fn();
        const view = show(<Gap initial={initial} onCopyOffsetChange={onCopyOffsetChange} />);
        const field = tilesField()!;
        await view.user.click(field);
        return { ...view, field, onCopyOffsetChange };
    };

    it('steps up and down from a typed value, and never empties by stepping', async () => {
        const east = await gap({ x: 12, y: 0 });
        await east.user.clear(east.field);
        await east.user.type(east.field, '11');
        expect(east.onCopyOffsetChange).toHaveBeenLastCalledWith({ x: 11, y: 0 });
        await east.user.keyboard('{ArrowUp}');
        expect(east.onCopyOffsetChange).toHaveBeenLastCalledWith({ x: 12, y: 0 });
        await east.user.keyboard('{ArrowDown}');
        expect(east.onCopyOffsetChange).toHaveBeenLastCalledWith({ x: 11, y: 0 });
        east.unmount();

        // down from 3 stops at 1 tile: 0 tiles is the empty field, which the up arrow could not leave
        const north = await gap({ x: 0, y: -3 });
        await north.user.keyboard('{ArrowDown}'.repeat(5));
        expect(north.onCopyOffsetChange).toHaveBeenLastCalledWith({ x: 0, y: -1 });
        expect((north.field as HTMLInputElement).value).toBe('1');
        await north.user.keyboard('{ArrowUp}');
        expect(north.onCopyOffsetChange).toHaveBeenLastCalledWith({ x: 0, y: -2 });
    });

    it('steps up from an empty field to 1 tile, on the side it shows', async () => {
        const { user, field, onCopyOffsetChange } = await gap({ x: 12, y: 0 });
        await user.clear(field);
        expect(onCopyOffsetChange).toHaveBeenLastCalledWith(undefined);
        expect(screen.getByText('east')).toBeDefined();
        await user.keyboard('{ArrowUp}');
        expect(onCopyOffsetChange).toHaveBeenLastCalledWith({ x: 1, y: 0 });
    });
});

it('keeps slash entry editable and commits its reduced total independently of Copies', async () => {
    function Editor() {
        const [rate, setRate] = useState<Props['items_per_second']>(3);
        const [copies, setCopies] = useState(1);
        return <SetpointForm {...props} items_per_second={rate} copies={copies} onCopiesChange={setCopies} onItemsPerSecondChange={setRate} />;
    }
    const { user } = show(<Editor />);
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
        function Editor() {
            const [rate, setRate] = useState<Props['items_per_second']>({ numerator: 16, denominator: 7 });
            return <SetpointForm {...props} items_per_second={rate} onItemsPerSecondChange={next => { setRate(next); changed(next); }} />;
        }
        const { user } = show(<Editor />);
        const field = screen.getByRole<HTMLInputElement>('textbox', { name: 'Items per Second' });
        await user.clear(field);
        if (text) await user.paste(text);
        await user.keyboard('{Enter}');
        expect(changed).toHaveBeenLastCalledWith(0);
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
        function Editor() {
            const [rate, setRate] = useState<Props['items_per_second']>(3);
            return <SetpointForm {...props} items_per_second={rate} onItemsPerSecondChange={next => { setRate(next); changed(next); }} />;
        }
        const { user } = show(<Editor />);
        const field = screen.getByRole<HTMLInputElement>('textbox', { name: 'Items per Second' });
        await user.click(field);
        await user.keyboard('{Control>}a{/Control}');
        await user.paste(text);
        await user.tab();
        expect(changed).toHaveBeenLastCalledWith(expected);
        expect(field.getAttribute('aria-invalid')).toBe('false');
        cleanup();
    }
});

it('marks a reopened zero draft as invalid on its rate field', () => {
    form({ items_per_second: 0 });
    const field = screen.getByRole<HTMLInputElement>('textbox', { name: 'Items per Second' });
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('Rate must be more than 0.')).toBeDefined();
});

it.each([
    ['No room, so no spacing of the copies fits: some hands always wait for room.', 'No spacing fits — hands wait for room', 'Details'],
    ['Some of them wait for room. They would fit with 14 tiles.', 'Hands wait for room at this spacing', 'Details'],
    ['At about 112 ticks a period, the hands of the copies fit.', null, 'Belt spacing note'],
] as const)('folds the belt spacing explanation: %s', async (copy_offset_note, warning, label) => {
    const { user } = form({ show_copy_offset: true, onCopyOffsetChange: () => {}, copy_offset_note });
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
    const uncommon_circuit = { item: fixtureItem('advanced-circuit', 'uncommon'), item_names: ['advanced-circuit', 'iron-plate'], made_items: [fixtureItem('advanced-circuit', 'uncommon')] };
    const itemField = () => screen.getByRole<HTMLInputElement>('button', { name: TARGET_ITEM_NAME });

    it('shows the item the build makes at its quality, with its pip, labelled Item; no Recipe field and no Output choice', () => {
        show(<SetpointForm {...props} {...uncommon_circuit} />, { names: game_names });
        expect([itemField().value, itemField().closest('[title]')?.getAttribute('title')]).toEqual(['Advanced circuit', 'Uncommon advanced circuit']);
        expect(itemField().closest('.MuiInputBase-root')!.querySelector('img[src$="badge-uncommon.png"]')).not.toBeNull();
        expect(screen.getByText('Item', { selector: 'label' })).toBeDefined();
        expect(screen.queryByText('Recipe', { selector: 'label' })).toBeNull();
        expect(screen.queryByRole('combobox', { name: 'Output' })).toBeNull();
    });

    it('offers what the build makes first, then the item groups and Fluids, and no recipe', async () => {
        const { user } = show(<SetpointForm {...props} {...uncommon_circuit} />, { names: game_names });
        await user.click(itemField());
        const picker = screen.getByRole('dialog', { name: `Choose an item or fluid for ${TARGET_ITEM_NAME}` });
        expect(within(picker).getAllByRole('tab').map(tab => tab.getAttribute('aria-label'))).toEqual(['Made by this build', 'Intermediate products', 'Fluids']);
        expect(within(picker).getByRole('tab', { name: 'Made by this build' }).getAttribute('aria-selected')).toBe('true');
    });

    it('writes a fluid picked as the setpoint item', async () => {
        const onItemChange = vi.fn();
        const { user } = show(<SetpointForm {...props} {...uncommon_circuit} onItemChange={onItemChange} />, { names: game_names });
        await user.click(itemField());
        const picker = screen.getByRole('dialog');
        await user.click(within(picker).getByRole('tab', { name: 'Fluids' }));
        await user.click(within(picker).getByRole('button', { name: 'Molten iron' }));
        await user.click(within(picker).getByRole('button', { name: 'Apply' }));
        expect(onItemChange).toHaveBeenCalledExactlyOnceWith(fixtureItem('molten-iron'));
    });

    it('shows an empty Item field for no item', () => {
        show(<SetpointForm {...props} item={null} />, { names: game_names });
        expect(itemField().value).toBe('');
        expect(itemField().placeholder).toBe('Choose an item or fluid');
    });

    it('says what the engine does not count yet for an item of the build that is not the one it counts', () => {
        show(<SetpointForm {...props} item={{ name: "jellynut-seed", quality: "normal" }} reason={{ code: 'not-counted-yet', item: { name: "jellynut-seed", quality: "normal" }, choice: { name: "jelly", quality: "normal" } }} />, { names: game_names });
        expect(screen.getByText('Jellynut seed is not counted yet; choose Jelly')).toBeDefined();
        expect(itemField().value).toBe('Jellynut seed');
    });
});
