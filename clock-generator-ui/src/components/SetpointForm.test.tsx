// @vitest-environment happy-dom
import { cleanup, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { names, show } from '../test/fixtures';
import { SetpointForm } from './SetpointForm';
import { TARGET_RECIPE_NAME } from '../utils/a11yLabels';
import type { CopyOffset } from '../utils/copyOffset';
import { ELEMENT_IDS } from '../utils/firstProblem';
import { COUNTS_TEXT } from '../utils/targetCounts';
import { FactorioDataService, setpointOutputOf, type FactorioData } from 'clock-generator/browser';
import factorioData from '../../../clock-generator/resources/data-filtered.json?raw';
import type { SetpointOutput } from 'clock-generator/light';

type Props = Parameters<typeof SetpointForm>[0];
const props: Props = { recipe: 'grenade', itemsPerSecond: 240, copies: 7, counts: 'made', machinesMax: null, recipeNames: ['grenade'],
    onRecipeChange: () => {}, onItemsPerSecondChange: () => {}, onCountsChange: () => {}, onCopiesChange: () => {} };
const form = (overrides: Partial<Props> = {}) => show(<SetpointForm {...props} {...overrides} />);
const countsField = () => screen.getByRole('combobox', { name: COUNTS_TEXT.label });

describe('what the rate counts', () => {
    it('chooses molten iron or stone for a lava recipe and shows the selected product’s units', async () => {
        const data = JSON.parse(factorioData) as FactorioData;
        FactorioDataService.initialize(data);
        function Editor() {
            const [item, setItem] = useState('stone');
            return <SetpointForm {...props} recipe={item} copies={1} itemsPerSecond={37.5}
                recipeNames={['molten-iron-from-lava']} machineRecipes={['molten-iron-from-lava']}
                recipeOutputOf={setpointOutputOf} onRecipeChange={setItem} />;
        }
        const { user } = show(<Editor />, { names: data.names! });
        const output = screen.queryByRole('combobox', { name: 'Output' });
        expect(output?.textContent).toBe('Stone');
        await user.click(output!);
        await user.click(screen.getByRole('option', { name: 'Molten iron' }));
        expect(screen.getByRole('textbox', { name: 'Fluid per Second' })).toBeDefined();
        expect(screen.getByText('The clock assumes fluid can always leave the machine.')).toBeDefined();
        await user.click(output!);
        await user.click(screen.getByRole('option', { name: 'Stone' }));
        expect(screen.getByRole('textbox', { name: 'Items per Second' })).toBeDefined();
    });

    it('labels the fluid rate and shows the product and flow assumption for a made fluid', () => {
        show(<SetpointForm {...props} recipe="molten-iron" itemsPerSecond={75} copies={1}
            recipeNames={['iron-ore-melting']} machineRecipes={['iron-ore-melting']}
            recipeOutputOf={() => ({ kind: 'output', item: 'molten-iron', choices: ['molten-iron'], product_kind: 'fluid' })} />, {
            names: names({ 'molten-iron': 'Molten iron' }, { 'iron-ore-melting': 'Iron ore melting' }),
        });
        expect.soft(screen.queryByText('Fluid per Second', { selector: 'label' })).not.toBeNull();
        expect.soft(screen.queryByRole<HTMLInputElement>('textbox', { name: 'Fluid per Second' })?.value).toBe('75');
        expect.soft(screen.queryByText('Molten iron', { exact: true })).not.toBeNull();
        expect.soft(screen.queryByText('The clock assumes fluid can always leave the machine.', { exact: true })).not.toBeNull();
    });

    it('chooses the item destroyed from what the machines take in, not from the recipes (scrap is no recipe\'s product)', async () => {
        const gameNames = names({ scrap: 'Scrap' }, { 'scrap-recycling': 'Scrap recycling', 'iron-gear-wheel': 'Iron gear wheel' });
        const target = { recipe: 'scrap', itemsPerSecond: 2, copies: 1, recipeNames: ['scrap-recycling', 'iron-gear-wheel'], destroyedItemNames: ['scrap'] };
        const { user, rerender } = show(<SetpointForm {...props} {...target} counts="destroyed" />, { names: gameNames });
        await user.click(screen.getByRole('combobox', { name: TARGET_RECIPE_NAME }));
        expect(screen.getAllByRole('option').map(option => option.textContent)).toEqual(['Scrap']);

        rerender(<SetpointForm {...props} {...target} recipe="" counts="made" />);
        await user.click(screen.getByRole('button', { name: TARGET_RECIPE_NAME }));
        const picker = screen.getByRole('dialog', { name: `Choose a recipe for ${TARGET_RECIPE_NAME}` });
        expect(within(picker).getAllByRole('tab').map(tab => tab.getAttribute('aria-label'))).toEqual(['Intermediate products']);
        expect(within(within(picker).getByRole('group', { name: 'Choose a recipe' })).getAllByRole('button').map(recipe => recipe.getAttribute('aria-label')))
            .toEqual(['Iron gear wheel', 'Scrap recycling']);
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

    const max = { machineIds: [1], perCopy: 405, perCopyRatio: { numerator: 405, denominator: 1 } };
    it.each([
        { counts: 'destroyed', itemsPerSecond: 500, line: /^At most 405\/s: Machine 1 destroys 405\/s\./ },
        { counts: 'made', itemsPerSecond: 500, line: /^At most 405\/s: Machine 1 makes 405\/s\./ },
        { counts: 'destroyed', itemsPerSecond: 400, line: /e.g. 2, 2.5 or 16\/7/ },
    ] as const)('says what the machines make or destroy in the problem line under Items per Second, past what they can ($counts, $itemsPerSecond/s)', ({ counts, itemsPerSecond, line }) => {
        form({ recipe: 'iron-ore', itemsPerSecond, copies: 1, counts, machinesMax: max });
        // the line is read with the field
        expect(screen.getByRole('textbox', { name: 'Items per Second', description: line })).toBeDefined();
    });
});

describe('the gap between copies', () => {
    const note = 'At about 112 ticks a period, the hands of the 7 copies fit between each other on belt 1.';
    it.each([
        { when: 'they do, the engine saying nothing', overrides: { showCopyOffset: true, onCopyOffsetChange: () => {}, copyOffsetNote: null }, asked: true, says: null },
        { when: 'they do not, whatever the engine says', overrides: { showCopyOffset: false, onCopyOffsetChange: () => {}, copyOffsetNote: note }, asked: false, says: null },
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
        const { user } = form({ showCopyOffset: true, onCopyOffsetChange, copyOffset: { x: 12, y: 0 } });
        await user.click(screen.getByRole('combobox', { name: 'Side of the next copy' }));
        await user.click(screen.getByRole('option', { name: 'north' }));
        expect(onCopyOffsetChange).toHaveBeenCalledExactlyOnceWith({ x: 0, y: -12 });
    });

    /** The form as the page holds it: the gap it reports is the gap it shows next */
    function Gap({ initial, onCopyOffsetChange }: { initial: CopyOffset; onCopyOffsetChange: (value: CopyOffset | undefined) => void }) {
        const [copyOffset, setCopyOffset] = useState<CopyOffset | undefined>(initial);
        return <SetpointForm {...props} showCopyOffset copyOffset={copyOffset} onCopyOffsetChange={value => { setCopyOffset(value); onCopyOffsetChange(value); }} />;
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
        const [rate, setRate] = useState<Props['itemsPerSecond']>(3);
        const [copies, setCopies] = useState(1);
        return <SetpointForm {...props} itemsPerSecond={rate} copies={copies} onCopiesChange={setCopies} onItemsPerSecondChange={setRate} />;
    }
    const { user } = show(<Editor />);
    const input = screen.getByRole('textbox', { name: /Items per Second/ }) as HTMLInputElement;
    await user.clear(input);
    await user.type(input, '32 / 14');
    await user.tab();
    expect(input.value).toBe('16/7');
    const copies = screen.getByRole<HTMLInputElement>('textbox', { name: 'Copies' });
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
            const [rate, setRate] = useState<Props['itemsPerSecond']>({ numerator: 16, denominator: 7 });
            return <SetpointForm {...props} itemsPerSecond={rate} onItemsPerSecondChange={next => { setRate(next); changed(next); }} />;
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
            const [rate, setRate] = useState<Props['itemsPerSecond']>(3);
            return <SetpointForm {...props} itemsPerSecond={rate} onItemsPerSecondChange={next => { setRate(next); changed(next); }} />;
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
    form({ itemsPerSecond: 0 });
    const field = screen.getByRole<HTMLInputElement>('textbox', { name: 'Items per Second' });
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('Rate must be more than 0.')).toBeDefined();
});

it.each([
    ['No room, so no spacing of the copies fits: some hands always wait for room.', 'No spacing fits — hands wait for room', 'Details'],
    ['Some of them wait for room. They would fit with 14 tiles.', 'Hands wait for room at this spacing', 'Details'],
    ['At about 112 ticks a period, the hands of the copies fit.', null, 'Belt spacing note'],
] as const)('folds the belt spacing explanation: %s', async (copyOffsetNote, warning, label) => {
    const { user } = form({ showCopyOffset: true, onCopyOffsetChange: () => {}, copyOffsetNote });
    if (warning) expect(screen.getByRole('status').textContent).toBe(warning);
    const details = screen.getByRole('button', { name: label, expanded: false });
    await user.click(details);
    expect(screen.getByRole('button', { name: label, expanded: true })).toBe(details);
    expect(screen.getByText(copyOffsetNote)).toBeDefined();
    await user.click(details);
    expect(screen.getByRole('button', { name: label, expanded: false })).toBe(details);
});

describe("Setpoint recipe and product picker", () => {
    /** What the engine's rule gives for the recipes a test picks from (the lookups of the page carry it) */
    const OUTPUTS: Record<string, SetpointOutput> = {
        'jellynut-processing': { kind: 'output', item: 'jelly', choices: ['jellynut-seed', 'jelly'] },
        'iron-gear-wheel': { kind: 'output', item: 'iron-gear-wheel', choices: ['iron-gear-wheel'] },
        'iron-bacteria-cultivation': { kind: 'output', item: 'iron-bacteria', choices: ['iron-bacteria'] },
        'kovarex-enrichment-process': { kind: 'output', item: 'uranium-235', choices: [] },
        'sulfuric-acid': { kind: 'none' },
    };
    const gameNames = names(
        { jelly: 'Jelly', 'jellynut-seed': 'Jellynut seed', 'iron-gear-wheel': 'Iron gear wheel', 'uranium-235': 'Uranium-235' },
        { 'jellynut-processing': 'Jellynut processing', 'iron-gear-wheel': 'Iron gear wheel', 'iron-bacteria-cultivation': 'Iron bacteria cultivation',
            'kovarex-enrichment-process': 'Kovarex enrichment process', 'sulfuric-acid': 'Sulfuric acid' },
    );
    type Props = Parameters<typeof SetpointForm>[0];
    const props: Props = { recipe: 'iron-gear-wheel', itemsPerSecond: 1, copies: 1, counts: 'made', machinesMax: null,
        recipeNames: Object.keys(OUTPUTS), recipeOutputOf: recipe => OUTPUTS[recipe] ?? null, machineRecipes: ['iron-gear-wheel'],
        onRecipeChange: () => {}, onItemsPerSecondChange: () => {}, onCountsChange: () => {}, onCopiesChange: () => {} };
    /** The page holds the setpoint's item, which the form reports changes of */
    function Page(given: Props) {
        const [item, setItem] = useState(given.recipe);
        return <SetpointForm {...given} recipe={item} onRecipeChange={value => { setItem(value); given.onRecipeChange(value); }} />;
    }
    const form = (overrides: Partial<Props> = {}) => show(<Page {...props} {...overrides} />, { names: gameNames });
    const recipeField = () => screen.getByRole('button', { name: TARGET_RECIPE_NAME }) as HTMLInputElement;
    const outputField = () => screen.queryByRole('combobox', { name: 'Output' });

    /** Opens the recipe picker, finds the recipe by its name, and applies it */
    async function pick(user: ReturnType<typeof form>['user'], recipe: string) {
        await user.click(recipeField());
        const dialog = screen.getByRole('dialog', { name: `Choose a recipe for ${TARGET_RECIPE_NAME}` });
        const name = gameNames.recipe[recipe] ?? recipe;
        await user.type(within(dialog).getByRole('textbox'), name);
        await user.click(within(dialog).getByRole('button', { name }));
        await user.click(within(dialog).getByRole('button', { name: 'Apply' }));
    }

    describe('the setpoint picker, for a recipe with several outputs', () => {
        it('shows a second choice of the outputs, the one the engine counts selected, and saves that item, with no machine of the recipe in the build', async () => {
            const onRecipeChange = vi.fn();
            const { user } = form({ onRecipeChange });
            expect(outputField()).toBeNull();
            await pick(user, 'jellynut-processing');
            expect(onRecipeChange).toHaveBeenLastCalledWith('jelly');
            expect(recipeField().value).toBe('Jellynut processing');
            await user.click(outputField()!);
            expect(screen.getAllByRole('option').map(option => option.textContent)).toEqual(['Jellynut seed', 'Jelly']);
            expect(screen.getByRole('option', { selected: true }).textContent).toBe('Jelly');
        });

        it('says what the engine does not count yet for another choice, and saves no item for it', async () => {
            const onRecipeChange = vi.fn();
            const { user } = form({ onRecipeChange });
            await pick(user, 'jellynut-processing');
            onRecipeChange.mockClear();
            await user.click(outputField()!);
            await user.click(screen.getByRole('option', { name: 'Jellynut seed' }));
            expect(onRecipeChange).not.toHaveBeenCalled();
            expect(screen.getByText('jellynut-seed is not counted yet; choose jelly')).toBeDefined();
            // choosing the output the engine counts clears the words and saves it
            await user.click(outputField()!);
            await user.click(screen.getByRole('option', { name: 'Jelly' }));
            expect(onRecipeChange).toHaveBeenCalledExactlyOnceWith('jelly');
            expect(screen.queryByText('jellynut-seed is not counted yet; choose jelly')).toBeNull();
        });

        it('opens a saved config with the recipe of the machine that makes its item, and its choice set', () => {
            form({ recipe: 'jelly', machineRecipes: ['iron-gear-wheel', 'jellynut-processing'] });
            expect(recipeField().value).toBe('Jellynut processing');
            expect(outputField()!.textContent).toBe('Jelly');
        });
    });

    describe('the setpoint picker, for a recipe with one output or none to choose', () => {

        it('says a recipe with no item result has no output a setpoint can count, and saves nothing', async () => {
            const onRecipeChange = vi.fn();
            const { user } = form({ onRecipeChange });
            await pick(user, 'sulfuric-acid');
            expect(onRecipeChange).not.toHaveBeenCalled();
            expect(outputField()).toBeNull();
            expect(screen.getByText('sulfuric-acid has no output a setpoint can count; choose another recipe')).toBeDefined();
        });

        it('saves the name as typed for a recipe the lookups do not know', async () => {
            const onRecipeChange = vi.fn();
            const { user } = form({ onRecipeChange, recipeNames: ['grenade'], recipeOutputOf: () => null });
            await pick(user, 'grenade');
            expect(onRecipeChange).toHaveBeenCalledExactlyOnceWith('grenade');
        });
    });

    describe('the setpoint picker, for a saved item it cannot place', () => {
        it('shows an item that no machine makes as it is, with no choice', () => {
            form({ recipe: 'jelly', machineRecipes: ['iron-gear-wheel'] });
            expect(recipeField().value).toBe('Jelly');
            expect(outputField()).toBeNull();
        });

    });

    describe('the setpoint picker, for a saved or pasted setpoint the engine refuses', () => {
        it('says what the engine does not count yet for an output of a recipe of the build that is not the one it counts', () => {
            form({ recipe: 'jellynut-seed', machineRecipes: ['jellynut-processing'] });
            expect(screen.getByText('jellynut-seed is not counted yet; choose jelly')).toBeDefined();
            expect(recipeField().value).toBe('Jellynut seed');
            expect(outputField()).toBeNull();
        });

        it('says a recipe with no item result has no output a setpoint can count', () => {
            form({ recipe: 'sulfuric-acid', machineRecipes: ['iron-gear-wheel'] });
            expect(screen.getByText('sulfuric-acid has no output a setpoint can count; choose another recipe')).toBeDefined();
        });

    });
});
