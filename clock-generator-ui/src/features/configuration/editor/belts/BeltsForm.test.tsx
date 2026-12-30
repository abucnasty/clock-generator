// @vitest-environment happy-dom
import { itemRef as fixtureItem } from 'clock-generator/light';
import data from 'clock-generator/resources/data-filtered.json?raw';
import { screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { beltPickupSinkRefusal, beltsReadForSharing, ConfigSchema, FactorioDataService, byProductRuleOf, laneFactsOfConfig } from 'clock-generator/browser';
import { fluidRateBeltConfig } from 'clock-generator/test-data';
import automation from 'clock-generator/resources/config-samples/science/automation/automation-240.json';
import metallurgic from 'clock-generator/resources/config-samples/science/metallurgic/metallurgic-45.json';
import military from 'clock-generator/resources/config-samples/science/military/military-240.json';
import { belt as beltRow, build, containerChest, inserter, machine, names, show } from '@/test/fixtures';
import { configToFormData, formDataToConfig } from '@/utils/configForm/configMapping';
import { addBelt } from '@/utils/configForm/edits';
import { LANE_CONSUMPTION_TOOLTIP, type BeltFormData, type ConfigFormData, type InserterFormData } from '@/utils/configForm/formData';
import { byProductForm } from '@/test/byProductBuild';
import { configurationActions, configured } from '@/test/configured';
import { suppliedBeltConfig } from '@/test/suppliedBelt';
import { draftLaneFactsOf, formLaneFactsOf, type FormLaneFacts } from '@/utils/laneFacts';
import { laneRolesAnswer } from '@/worker/laneRoles';
import { ChestsForm } from '../../list/ChestsForm';
import { BeltLaneFields } from '@/components/fields/BeltFields';
import { BeltsForm } from './BeltsForm';

FactorioDataService.initialize(JSON.parse(data));

it('uses the same row labels in a belt-to-wagon refusal and the rendered forms', () => {
    const form = build({
        belts: [beltRow(2)],
        chests: [containerChest(2, 'cargo-wagon'), containerChest(3, 'cargo-wagon')],
        inserters: [inserter(3, { source: { type: 'belt', id: 2 }, sink: { type: 'chest', id: 2 } })],
    });
    show(configured(<>
        <BeltsForm belts={form.belts} inserters={form.inserters} item_names={[]} copies={form.setpoint.copies} />
        <ChestsForm chests={form.chests} item_names={[]} />
    </>, { config: form }));
    expect(screen.getByRole('button', { name: 'Entity details for Belt 2' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Entity details for Cargo wagon 2' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Entity details for Cargo wagon 3' })).toBeDefined();
    expect(beltPickupSinkRefusal(formDataToConfig(form))?.message).toBe(
        'Inserter 3 takes from Belt 2 and drops into Cargo wagon 2. A belt pickup can drop into a machine or into a plain chest, '
        + 'and nowhere else, so this build cannot be clocked. Make that inserter drop into a machine or into a plain chest.');
});

const exampleForm = (sample: unknown) => configToFormData(ConfigSchema.parse(sample));
const AUTOMATION = automation;
const MILITARY = military;
/** The facts as the page has them: none of the engine's where it throws (a machine with no recipe) */
const pageFactsOf = (form: ConfigFormData) => {
    const config = formDataToConfig(form);
    try {
        return formLaneFactsOf(config, laneRolesAnswer(config, laneFactsOfConfig(config), undefined, beltsReadForSharing(config)));
    } catch {
        return formLaneFactsOf(config, null);
    }
};
/** The facts the page shows: the roles as the worker answers them, the rest from the light entry */
const factsOf = (form: ConfigFormData) => {
    const config = formDataToConfig(form);
    return formLaneFactsOf(config, laneRolesAnswer(config, laneFactsOfConfig(config), undefined, beltsReadForSharing(config)));
};
const withoutEnds = (form: ConfigFormData): ConfigFormData => ({ ...form, belts: form.belts.map(belt => ({ ...belt,
    lanes: belt.lanes.map(({ lane_end: _end, ...lane }) => { void _end; return lane; }) as BeltFormData['lanes'] })) });

function showBelts(form: ConfigFormData, facts: FormLaneFacts | null = factsOf(form)) {
    const onUpdate = vi.fn();
    // no inserter drops onto a belt here: every belt's lanes stay editable
    const view = show(configured(<BeltsForm belts={form.belts} inserters={[]} item_names={[]} lane_facts={facts}
        copies={form.setpoint.copies} output_belt={form.output_belt} />, { config: form, actions: { ...configurationActions(), updateBelt: onUpdate } }));
    return { ...view, onUpdate };
}
async function openLanes(user: ReturnType<typeof show>['user'], belt: number) {
    await user.click(screen.getByRole('button', { name: `Entity details for Belt ${belt}` }));
    const panel = document.getElementById(screen.getByRole('button', { name: `Entity details for Belt ${belt}` }).getAttribute('aria-controls')!)!;
    await user.click(within(panel).getByRole('tab', { name: 'Lanes' }));
    return panel;
}
const combo = (name: string) => screen.queryByRole('combobox', { name });

describe('the Belts section', () => {
    it('shows No item in the empty lane of a read-only belt row', () => {
        const belt = beltRow(2, { lanes: [{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 4 }, { ingredient: null, stack_size: 4 }] });
        // an imported drop position onto belt 2 keeps its lanes read-only
        const drop = inserter(1, { sink: { type: 'belt', id: 2, drop: { lane: 1, position: 0.5 } } } as Partial<InserterFormData>);
        show(configured(<BeltsForm belts={[belt]} inserters={[drop]} item_names={[]} />));
        expect(screen.getByRole('textbox', { name: 'Ingredient, Belt 2, lane 2' }).getAttribute('placeholder')).toBe('No item');
    });

    it('counts the input lanes by the end the engine reads, with no belt setting, and says what the output belt states', () => {
        showBelts(exampleForm(AUTOMATION));
        expect(screen.getByText('Input lanes').parentElement!.textContent).toContain('2 dead ends · 0 infinite');
        expect(screen.queryByRole('group', { name: 'At your input pickups, items are:' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Moving' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Backed up' })).toBeNull();
        const output_belt = screen.getByRole('note');
        expect(output_belt.textContent).toBe('Output belt: stated in the file.5 stretches, 1 splitter, 1 infinite end. The page keeps it as it is stated. Change it in the configuration file.');
        expect(within(output_belt).queryByRole('textbox')).toBeNull();
        expect(within(output_belt).queryByRole('spinbutton')).toBeNull();
    });

    it('shows each taken lane\'s stated end, its capacity in grey, and the sharing of 9 copies; a lane the build only drops onto has no end or supply field', async () => {
        const { user } = showBelts(exampleForm(AUTOMATION));
        await openLanes(user, 1);
        expect(combo('Lane end, Belt 1, lane 1')!.textContent).toBe('Dead end');
        expect(combo('Lane end, Belt 1, lane 2')!.textContent).toBe('Dead end');
        expect(screen.getByRole('spinbutton', { name: 'Supply rate /s, Belt 1, lane 1' }).getAttribute('placeholder')).toBe('120');
        expect(combo('Sharing, Belt 1, lane 1')!.textContent).toBe('Shared, not stated');
        await openLanes(user, 2);
        expect(combo('Lane end, Belt 2, lane 1')).toBeNull();
        expect(screen.queryByRole('spinbutton', { name: 'Supply rate /s, Belt 2, lane 1' })).toBeNull();
        expect(combo('Sharing, Belt 2, lane 1')).not.toBeNull();
    });

    it('shows the engine\'s end in grey on a taken lane that states none, and writes nothing until a value is chosen', async () => {
        const form = withoutEnds(exampleForm(AUTOMATION));
        const { user, onUpdate } = showBelts(form);
        await openLanes(user, 1);
        expect(combo('Lane end, Belt 1, lane 1')!.textContent).toBe('Dead end, not stated');
        // opening and closing the settings and the tab writes nothing
        await user.click(screen.getByRole('button', { name: 'Entity details for Belt 1' }));
        expect(onUpdate).not.toHaveBeenCalled();
    });

    it('asks a flow direction of each belt, and writes the one chosen', async () => {
        const form = exampleForm(AUTOMATION);
        const { user, onUpdate } = showBelts(form);
        await openLanes(user, 2);
        const field = combo('Flow direction (the way items pass the copies), Belt 2')!;
        expect(field.textContent).toBe('Not stated');
        await user.click(field);
        await user.click(screen.getByRole('option', { name: 'South' }));
        expect(onUpdate).toHaveBeenLastCalledWith(1, { flow_direction: 8 });
    });

    it('takes a stated flow direction away for not stated', async () => {
        const form = exampleForm(AUTOMATION);
        expect(form.belts[0].flow_direction).toBe(4);
        const { user, onUpdate } = showBelts(form);
        await openLanes(user, 1);
        const field = combo('Flow direction (the way items pass the copies), Belt 1')!;
        expect(field.textContent).toBe('East');
        await user.click(field);
        await user.click(screen.getByRole('option', { name: 'Not stated' }));
        expect(onUpdate).toHaveBeenLastCalledWith(0, { flow_direction: undefined });
    });

    it('shows the stated ends, with no grey value and no count, before the engine has given the roles', async () => {
        const form = exampleForm(AUTOMATION);
        const { user } = showBelts(form, formLaneFactsOf(formDataToConfig(form), null));
        expect(screen.queryByText('Input lanes')).toBeNull();
        await openLanes(user, 1);
        expect(combo('Lane end, Belt 1, lane 1')!.textContent).toBe('Dead end');
        expect(screen.queryByRole('spinbutton', { name: 'Supply rate /s, Belt 1, lane 1' })).toBeNull();
        expect(screen.getAllByRole('spinbutton', { name: 'Stack size' })).toHaveLength(2);
    });
});

describe('the Lane end field', () => {
    it('writes the end chosen by keyboard', async () => {
        const form = withoutEnds(exampleForm(AUTOMATION));
        const { user, onUpdate } = showBelts(form);
        await openLanes(user, 1);
        combo('Lane end, Belt 1, lane 1')!.focus();
        await user.keyboard('{Enter}');
        expect(screen.getAllByRole('option').map(option => option.textContent)).toEqual(['Not stated (Dead end)', 'Dead end', 'Infinite']);
        await user.keyboard('{ArrowDown}{ArrowDown}{Enter}');
        const written = onUpdate.mock.lastCall![1].lanes[0];
        expect(written).toEqual({ ...form.belts[0].lanes[0], lane_end: { kind: 'infinite' } });
    });

    it('takes a stated end away for not stated, leaving no key', async () => {
        const form = exampleForm(AUTOMATION);
        const { user, onUpdate } = showBelts(form);
        await openLanes(user, 1);
        await user.click(combo('Lane end, Belt 1, lane 1')!);
        await user.click(screen.getByRole('option', { name: /^Not stated/ }));
        const written = onUpdate.mock.lastCall![1].lanes[0];
        expect('lane_end' in written).toBe(false);
        // the sample's supply length and underground entrances, which have no field, stay
        expect(written).toEqual({ ingredient: { name: "iron-gear-wheel", quality: "normal" }, stack_size: 4, supply_tiles: 11, underground_entrances: [-7, 1, 10, 19, 28, 37, 46, 55, 64] });
    });

    it('shows a pasted unknown end, which cannot be chosen, with its sentence, until another end is chosen', async () => {
        const form = exampleForm(AUTOMATION);
        form.belts[0].lanes[0] = { ...form.belts[0].lanes[0], lane_end: { kind: 'unknown' } };
        const { user, onUpdate } = showBelts(form);
        await openLanes(user, 1);
        const field = combo('Lane end, Belt 1, lane 1')!;
        expect(field.textContent).toBe('Unknown: set the end');
        expect(screen.getByText('The blueprint did not tell this lane\'s end.')).toBeDefined();
        expect(field.getAttribute('aria-describedby')).toBe(screen.getByText('The blueprint did not tell this lane\'s end.').id);
        expect(screen.getByText('Input lanes').parentElement!.textContent).toContain('1 dead end · 0 infinite · 1 unknown');
        await user.click(field);
        expect(screen.getByRole('option', { name: 'Unknown: set the end' }).getAttribute('aria-disabled')).toBe('true');
        expect(onUpdate).not.toHaveBeenCalled();
        await user.click(screen.getByRole('option', { name: 'Dead end' }));
        expect(onUpdate.mock.lastCall![1].lanes[0].lane_end).toEqual({ kind: 'dead_end' });
    });
});

describe('the Supply rate and Sharing fields', () => {
    it('stores a pasted fraction as a numeric supply rate', async () => {
        const form = exampleForm(AUTOMATION);
        const { user, onUpdate } = showBelts(form);
        await openLanes(user, 1);
        const field = screen.getByRole('spinbutton', { name: 'Supply rate /s, Belt 1, lane 1' });
        await user.click(field);
        await user.paste('16/7');
        await user.tab();
        expect(onUpdate.mock.lastCall![1].lanes[0].supply_rate).toBe(16 / 7);
        const saved = formDataToConfig({ ...form, belts: [onUpdate.mock.lastCall![1], ...form.belts.slice(1)] });
        expect(saved.belts[0].lanes?.[0].supply_rate).toBe(16 / 7);
    });

    it('write the sharing chosen', async () => {
        const form = exampleForm(AUTOMATION);
        const { user, onUpdate } = showBelts(form);
        await openLanes(user, 1);
        await user.click(combo('Sharing, Belt 1, lane 2')!);
        await user.click(screen.getByRole('option', { name: 'Per copy' }));
        expect(onUpdate.mock.lastCall![1].lanes[1]).toEqual({ ...form.belts[0].lanes[1], sharing: 'per_copy' });
    });
});

describe('the sharing of an empty lane', () => {
    const fluidForm = (empty_sharing?: 'shared') => exampleForm(fluidRateBeltConfig([{ ore: true, sharing: 'per_copy' }, { ore: false, sharing: empty_sharing }]));

    it('is not asked, and the belt is each copy\'s own by its ore lane', async () => {
        const { user } = showBelts(fluidForm());
        await openLanes(user, 1);
        expect(combo('Sharing, Belt 1, lane 1')!.textContent).toBe('Per copy');
        expect(combo('Sharing, Belt 1, lane 2')).toBeNull();
        expect(screen.getByText('input belt · each copy has its own')).toBeDefined();
    });

    it('shows where the lane states it', async () => {
        const { user } = showBelts(fluidForm('shared'));
        await openLanes(user, 1);
        expect(combo('Sharing, Belt 1, lane 2')!.textContent).toBe('Shared');
    });

    it('is asked where the build drops onto the belt, whose drop spacing reads it', async () => {
        const form = exampleForm(AUTOMATION);
        form.belts[1].lanes[1] = { ...form.belts[1].lanes[1]!, ingredient: null };
        const { user } = showBelts(form);
        await openLanes(user, 2);
        expect(combo('Sharing, Belt 2, lane 2')).not.toBeNull();
    });

    it('is asked where an inserter from outside the build drops straight onto an input belt, and the belt is shared until it is per copy', async () => {
        const { user, unmount } = showBelts(configToFormData(suppliedBeltConfig()));
        expect(screen.getByText('input belt · the 2 copies share lane 2, each copy has its own lane 1')).toBeDefined();
        await openLanes(user, 1);
        expect(combo('Sharing, Belt 1, lane 2')!.textContent).toBe('Shared, not stated');
        unmount();
        const { user: other } = showBelts(configToFormData(suppliedBeltConfig({ empty_sharing: 'per_copy' })));
        expect(screen.getByText('input belt · each copy has its own')).toBeDefined();
        await openLanes(other, 1);
        expect(combo('Sharing, Belt 1, lane 2')!.textContent).toBe('Per copy');
    });

    it('is not asked on the same belt when it is only taken from', async () => {
        const { user } = showBelts(configToFormData(suppliedBeltConfig({ supplied: false })));
        expect(screen.getByText('input belt · each copy has its own')).toBeDefined();
        await openLanes(user, 1);
        expect(combo('Sharing, Belt 1, lane 1')).not.toBeNull();
        expect(combo('Sharing, Belt 1, lane 2')).toBeNull();
    });
});

describe('a stated value is never hidden', () => {
    it('shows a lane the build only drops onto with the end it states, and no field where it states none', async () => {
        const { user, unmount } = showBelts(exampleForm(MILITARY));
        await openLanes(user, 1);
        expect(combo('Lane end, Belt 1, lane 1')!.textContent).toBe('Infinite');
        expect(screen.queryByRole('spinbutton', { name: 'Supply rate /s, Belt 1, lane 1' })).toBeNull();
        unmount();
        const { user: other } = showBelts(exampleForm(AUTOMATION));
        await openLanes(other, 2);
        expect(combo('Lane end, Belt 2, lane 1')).toBeNull();
    });

    it('shows every stated end, supply rate and sharing where the engine cannot give the roles, with no grey default and no count', async () => {
        const form = exampleForm(AUTOMATION);
        form.machines.push({ ...form.machines[0], id: 9, _uuid: 'm9', recipe: null });
        form.belts[0].lanes[1] = { ...form.belts[0].lanes[1]!, supply_rate: 30 };
        expect(() => laneFactsOfConfig(formDataToConfig(form))).toThrow();
        const { user } = showBelts(form, pageFactsOf(form));
        expect(screen.queryByText('Input lanes')).toBeNull();
        expect(screen.queryByText(/^input belt/)).toBeNull();
        await openLanes(user, 1);
        expect(combo('Lane end, Belt 1, lane 1')!.textContent).toBe('Dead end');
        expect(screen.queryByRole('spinbutton', { name: 'Supply rate /s, Belt 1, lane 1' })).toBeNull();
        const supply = screen.getByRole('spinbutton', { name: 'Supply rate /s, Belt 1, lane 2' }) as HTMLInputElement;
        expect([supply.value, supply.getAttribute('placeholder')]).toEqual(['30', null]);
        // a lane that states no sharing has no Sharing field, which would be empty
        expect(combo('Sharing, Belt 1, lane 1')).toBeNull();
    });

    it('shows no Lane end on a lane with a consumption rate, whose end is infinite', async () => {
        const form = exampleForm(AUTOMATION);
        form.belts[1] = { ...form.belts[1], strategy: 'export', lanes: [{ ...form.belts[1].lanes[0], consumption_per_second: 5 }, form.belts[1].lanes[1]] };
        const { user } = showBelts(form);
        await openLanes(user, 2);
        expect(combo('Lane end, Belt 2, lane 1')).toBeNull();
        expect(screen.getAllByRole('spinbutton', { name: 'Consumed /s' })).toHaveLength(2);
    });
});

function beltLanes(one: string, two: string): BeltFormData['lanes'] {
    return [{ ingredient: one ? fixtureItem(one) : null, stack_size: 4 }, { ingredient: two ? fixtureItem(two) : null, stack_size: 4 }];
}

describe('a half-filled form', () => {
    const lanes = beltLanes;
    const takes = (fields = {}) => inserter(1, { source: { type: 'belt', id: 1 }, sink: { type: 'machine', id: 1 }, ...fields });
    it.each([
        ['a lane with no item', build({ machines: [machine(1, { recipe: { name: 'iron-gear-wheel', quality: 'normal' as const } })], belts: [beltRow(1, { lanes: lanes('', '') })], inserters: [takes()] })],
        ['a machine with no recipe', build({ machines: [machine(1, { recipe: null })], belts: [beltRow(1, { lanes: lanes('iron-plate', '') })], inserters: [takes()] })],
    ])('%s: the Belts section renders, with no role and no grey default where the engine cannot tell', async (_name, form) => {
        const { user } = showBelts(form, pageFactsOf(form));
        expect(screen.getByRole('heading', { name: 'Belts (1)' })).toBeDefined();
        expect(screen.queryByText(/belt ·|^input belt$|^lane 1/)).toBeNull();
        await openLanes(user, 1);
        // no inserter takes this lane's item, or the engine cannot tell: no Lane end and no grey value
        expect(combo('Lane end, Belt 1, lane 1')).toBeNull();
        expect(screen.queryByRole('spinbutton', { name: 'Supply rate /s, Belt 1, lane 1' })).toBeNull();
    });
});

describe('lane fields follow the engine across different belt setups', () => {
    const EXAMPLES = { automation, military, metallurgic };
    const ENDS = { dead_end: 'Dead end', infinite: 'Infinite', unknown: 'Unknown: set the end' } as const;
    it('uses engine lane roles for lane end and supply fields on each example', () => {
        const cases = Object.entries(EXAMPLES).flatMap(([name, sample]) => [[name, sample, 'as stated'], [name, sample, 'with no end stated']] as const);
        for (const [, sample, variant] of cases) {
            const form = variant === 'as stated' ? exampleForm(sample) : withoutEnds(exampleForm(sample));
            const config = formDataToConfig(form);
            const engine = laneFactsOfConfig(config);
            const facts = factsOf(form);
            for (const belt of form.belts) {
                const { unmount } = show(<BeltLaneFields belt={belt} item_names={[]} read_only={false} facts={facts} copies={form.setpoint.copies} onChange={vi.fn()} />);
                belt.lanes.forEach((lane, index) => {
                    const fact = engine.of(belt.id, index + 1 as 1 | 2);
                    const taken = fact.role === 'input' || fact.role === 'buffer';
                    const owner = `Belt ${belt.id}, lane ${index + 1}`;
                    const end = combo(`Lane end, ${owner}`);
                    expect(end !== null).toBe(lane.consumption_per_second === undefined && (taken || lane.lane_end !== undefined));
                    if (end !== null) {
                        expect(end.textContent).toBe(lane.lane_end !== undefined ? ENDS[lane.lane_end.kind] : `${ENDS[fact.lane_end.kind]}, not stated`);
                    }
                    expect(screen.queryByRole('spinbutton', { name: `Supply rate /s, ${owner}` }) !== null).toBe(taken || lane.supply_rate !== undefined);
                });
                unmount();
            }
        }
    });
});

describe('no control of the Lanes tab is empty', () => {
    it.each([
        ['the engine gives the facts', false],
        ['a machine has no recipe, so the engine gives no facts', true],
    ])('%s: every field shows a value, a grey default or "Not stated"', async (_name, no_recipe) => {
        const form = withoutEnds(exampleForm(AUTOMATION));
        form.belts[0].lanes[1] = { ...form.belts[0].lanes[1]!, sharing: 'per_copy', lane_end: { kind: 'dead_end' } };
        form.belts[1] = { ...form.belts[1], flow_direction: undefined };
        if (no_recipe) form.machines.push({ ...form.machines[0], id: 9, _uuid: 'm9', recipe: null });
        const { user } = showBelts(form, pageFactsOf(form));
        for (const belt of [1, 2]) {
            const panel = await openLanes(user, belt);
            for (const field of within(panel).getAllByRole('combobox')) {
                expect(field.textContent!.trim(), field.getAttribute('aria-label')!).not.toBe('');
            }
            for (const field of [...within(panel).getAllByRole('spinbutton'), ...within(panel).queryAllByRole('textbox')]) {
                const input = field as HTMLInputElement;
                expect(input.value !== '' || (input.getAttribute('placeholder') ?? '') !== '', input.getAttribute('aria-label') ?? input.id).toBe(true);
            }
        }
        if (no_recipe) {
            expect(combo('Sharing, Belt 1, lane 1')).toBeNull();
            expect(combo('Sharing, Belt 1, lane 2')!.textContent).toBe('Per copy');
            expect(combo('Flow direction (the way items pass the copies), Belt 2')!.textContent).toBe('Not stated');
        }
    });
});

describe('every belt row shows both lanes', () => {
    const lanes = beltLanes;
    const form = () => {
        const added = addBelt(build({ belts: [beltRow(1, { lanes: lanes('iron-plate', '') }), beltRow(2, { lanes: lanes('', 'copper-plate') })] }));
        return added;
    };

    const picker = (name: string) => screen.queryByRole('button', { name });

    it('gives a new belt two empty lanes', () => {
        expect(form().belts[2].lanes).toEqual(lanes('', ''));
    });

    it('shows the Lane 1 and Lane 2 pickers on a new belt, a belt with lane 1 picked and one with lane 2 picked, and no button that adds or removes a lane', async () => {
        const { user } = showBelts(form(), null);
        for (const id of [1, 2, 3]) {
            for (const lane of [1, 2]) expect(picker(`Ingredient, Belt ${id}, lane ${lane}`), `Belt ${id}, lane ${lane}`).not.toBeNull();
            const panel = await openLanes(user, id);
            expect(within(panel).queryByRole('button', { name: /Add Lane|Add Second Lane|Remove lane|Delete lane/ })).toBeNull();
        }
        expect(screen.queryByRole('button', { name: /Add Lane|Add Second Lane/ })).toBeNull();
    });

    it('empties a lane that is cleared', async () => {
        const { user, onUpdate } = showBelts(form(), null);
        await user.pointer({ keys: '[MouseRight]', target: picker('Ingredient, Belt 1, lane 1')! });
        expect(onUpdate).toHaveBeenLastCalledWith(0, { lanes: lanes('', '') });
    });
});

describe('the item+quality picker on a belt row', () => {
    const lanes = beltLanes;

    it('writes uncommon iron ore picked on lane 1 with its quality', async () => {
        const onUpdate = vi.fn();
        const { user } = show(configured(<BeltsForm belts={[beltRow(1, { lanes: lanes('', '') })]} inserters={[]} item_names={['iron-ore', 'iron-plate']}
            copies={1} />, { actions: { ...configurationActions(), updateBelt: onUpdate } }),
        { names: names({ 'iron-ore': 'Iron ore', 'iron-plate': 'Iron plate' }) });
        await user.click(screen.getByRole('button', { name: 'Ingredient, Belt 1, lane 1' }));
        const picker = screen.getByRole('dialog');
        await user.click(within(picker).getByRole('button', { name: 'Iron ore' }));
        await user.click(within(picker).getByRole('radio', { name: 'Uncommon' }));
        await user.click(within(picker).getByRole('button', { name: 'Apply' }));
        expect(onUpdate).toHaveBeenLastCalledWith(0, { lanes: [{ ingredient: fixtureItem('iron-ore', 'uncommon'), stack_size: 4 }, lanes('', '')[1]] });
    });

    it('shows no Normal chip for the default strategy, and the Export chip for an export belt', () => {
        const rowText = (id: number) => screen.getByRole('button', { name: `Entity details for Belt ${id}` }).closest('[id^="entity-belt-"]')!.textContent;
        showBelts(build({ belts: [beltRow(1), beltRow(2, { strategy: 'export' })] }), null);
        expect(rowText(1)).not.toMatch(/Normal/);
        expect(rowText(2)).toMatch(/Export/);
    });

    it('says in the row of an export belt what each lane consumes, automatic where no rate is set', () => {
        const [lane] = beltRow(1).lanes;
        showBelts(build({ belts: [beltRow(1, { strategy: 'export', lanes: [{ ...lane, consumption_per_second: 7.5 }, lane] })] }), null);
        const shown = screen.getAllByText(/^L\d stack/).map(chip => chip.textContent.split(' · ')[1]);
        expect(shown).toEqual(['Consumed 7.5/s', 'Consumption automatic']);
    });
});

describe('the rate of a by-product on an export belt', () => {
    const NOTE = 'Consumed /s has no effect here: Jellynut seed is a by-product.';
    const rolesOf = (form: ConfigFormData) => {
        const config = formDataToConfig(form);
        return laneRolesAnswer(config, laneFactsOfConfig(config), byProductRuleOf(config, config.setpoint.item!));
    };
    /** Belt 4 of the build, in the row of the list or in the dialog, with the facts the page has there */
    const showLanes = (form: ConfigFormData, dialog: boolean, roles: ReturnType<typeof rolesOf> | null = rolesOf(form)) => {
        const belt = form.belts[3];
        const facts = dialog ? draftLaneFactsOf(belt, form.belts, roles, undefined) : formLaneFactsOf(formDataToConfig(form), roles);
        return show(<BeltLaneFields belt={belt} item_names={[]} read_only={false} dialog={dialog} facts={facts} onChange={vi.fn()} />,
            { names: names({ 'jellynut-seed': 'Jellynut seed', jelly: 'Jelly' }) });
    };
    const rates = () => screen.getAllByRole('spinbutton', { name: 'Consumed /s' });
    /** For each rate field, whether hovering it shows what the rate is for */
    const explained = () => rates().map(field => field.closest(`[title="${LANE_CONSUMPTION_TOOLTIP}"]`) !== null);

    it.each([false, true])('says that it has no effect, on that lane only, and not what a rate is for (dialog: %s)', dialog => {
        showLanes(byProductForm(), dialog);
        expect(screen.getAllByText(/has no effect here/).map(note => note.textContent)).toEqual([NOTE]);
        // the field and its rate stay, and are read with the sentence
        expect(rates().map(field => (field as HTMLInputElement).value)).toEqual(['7.5', '']);
        expect(screen.getByRole('spinbutton', { name: 'Consumed /s', description: NOTE })).toBe(rates()[0]);
        expect(explained()).toEqual([false, true]);
    });

    it('says so before a rate is typed in', () => {
        const form = byProductForm();
        delete form.belts[3].lanes[0].consumption_per_second;
        showLanes(form, false);
        expect(screen.getByText(NOTE)).toBeDefined();
    });

    it.each([
        ['the setpoint is the item itself', () => showLanes(byProductForm(fixtureItem('jellynut-seed')), false), [true, true]],
        ['the engine has not told yet', () => showLanes(byProductForm(), false, null), [true, true]],
        ['the belt is no export belt', () => {
            const form = byProductForm();
            form.belts[3] = { ...form.belts[3], strategy: undefined, lanes: beltLanes('jellynut-seed', '') };
            showLanes(form, false);
        }, []],
    ])('says nothing where %s', (_when, showIt, tooltips) => {
        showIt();
        expect(screen.queryByText(/has no effect here/)).toBeNull();
        expect(screen.queryAllByRole('spinbutton', { name: 'Consumed /s' })).toHaveLength(tooltips.length);
        if (tooltips.length > 0) expect(explained()).toEqual(tooltips);
    });
});
