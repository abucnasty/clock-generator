import { itemRef as fixtureItem, type ItemRef } from 'clock-generator/light';
import { describe, expect, it } from 'vitest';
import type { Config } from 'clock-generator/browser';
import { formDataToConfig } from './configForm/configMapping';
import { updateOverrides } from './configForm/edits';
import { belt, build, drill, inserter, machine } from '@/test/fixtures';
import type { ConfigFormData } from './configForm/formData';
import { buildChangesOf, buildChangesText } from './buildChanges';
import { itemName, type GameNames } from './gameNames';

/** A build as the page holds it: a target, a machine, three inserters and a belt */
function form(): ConfigFormData {
    return build({
        setpoint: { item: fixtureItem('logistic-science-pack'), items_per_second: 240, copies: 1 },
        machines: [machine(1, { recipe: { name: 'logistic-science-pack', quality: 'normal' } })],
        inserters: [inserter(1), inserter(2), inserter(3)],
        belts: [belt(1)],
    });
}

type Edit = (config: ConfigFormData) => ConfigFormData;

type Lanes = ConfigFormData['belts'][number]['lanes'];
const withSetpoint = <K extends keyof ConfigFormData['setpoint']>(field: K, value: ConfigFormData['setpoint'][K]): Edit =>
    (config) => ({ ...config, setpoint: { ...config.setpoint, [field]: value } });
const withBelt = (index: number, patch: Partial<ConfigFormData['belts'][number]>): Edit =>
    (config) => ({ ...config, belts: config.belts.map((row, i) => i === index ? { ...row, ...patch } : row) });
const withInserter = (index: number, patch: Partial<ConfigFormData['inserters'][number]>): Edit =>
    (config) => ({ ...config, inserters: config.inserters.map((row, i) => i === index ? { ...row, ...patch } : row) });

/** A build of `form()` whose belt carries iron gear wheels on one lane and iron plates on the other */
const twoLanes: Edit = withBelt(0, { lanes: [{ ingredient: { name: "iron-gear-wheel", quality: "normal" }, stack_size: 4 }, { ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 4 }] as Lanes });
/** The edit that states `kind` as the end of lane `lane` of belt `belt` (undefined: states none) */
const endOf = (belt_index: number, lane: number, kind?: 'dead_end' | 'infinite'): Edit => (config) => withBelt(belt_index, {
    lanes: config.belts[belt_index].lanes.map((it, index) => index !== lane ? it
        : kind === undefined ? { ingredient: it.ingredient, stack_size: it.stack_size } : { ...it, lane_end: { kind } }) as Lanes })(config);
const gameItems = (item: ItemRef) => ({ 'iron-gear-wheel': 'Iron gear wheel', 'iron-plate': 'Iron plate' }[item.name] ?? item.name);

/** The changes from the build `base` (by default `form()`) to the build `edit` makes of it */
const changes = (edit: Edit, base = form(), itemLabel?: (item: ItemRef) => string) =>
    buildChangesOf(formDataToConfig(base), formDataToConfig(edit(base)), itemLabel);

/** The same changes from `form()`, as the stale banner lists them */
const text = (edit: Edit) => buildChangesText(formDataToConfig(form()), formDataToConfig(edit(form())));

describe('buildChangesOf', () => {
    it('compares cloned items by value and still reports a lane end change', () => {
        const item = { name: 'iron-plate', quality: 'normal' };
        const generated = {
            setpoint: { item, items_per_second: 1, copies: 1 },
            machines: [], inserters: [],
            belts: [{ id: 1, type: 'turbo-transport-belt', lanes: [{ ingredient: item, stack_size: 4 }, { ingredient: null, stack_size: 4 }] }],
        } as unknown as Config;
        const current = structuredClone(generated);
        expect(buildChangesOf(generated, current)).toEqual([]);
        current.belts[0].lanes[0].lane_end = { kind: 'dead_end' };
        expect(buildChangesOf(generated, current, gameItems))
            .toEqual(['Lane end of the iron plate lane (not set → Dead end)']);
    });

    const toAutomation: Edit = withSetpoint('item', fixtureItem('automation-science-pack'));

    const nextCopyAt = (copy_offset: { x: number; y: number }): Edit => withSetpoint('copy_offset', copy_offset);

    it('calls a part of the setpoint with no words of its own "other settings", once', () => {
        const generated = formDataToConfig(form());
        const current = { ...generated, setpoint: { ...generated.setpoint, later_part: 1 } } as Config;
        expect(buildChangesOf(generated, current)).toEqual(['other settings']);
        expect(buildChangesOf(generated, { ...current, research: { profile: 'other' } } as unknown as Config)).toEqual(['other settings']);
    });

    // what it lists, the edit made to the build (`form()`, or the build given last), and the changes listed
    it('reports changes to settings that affect the clock', () => {
        const with_drill: ConfigFormData = { ...form(), drills: { configs: [drill(1)] } };
        const cases: [string, Edit, string[], ConfigFormData?][] = [
            ['is nothing for the same build', (config) => config, []],
            ['names the rate with its values', withSetpoint('items_per_second', 200), ['Items per second (240 → 200)']],
            ['names the item', toAutomation, ['Item (logistic-science-pack → automation-science-pack)']],
            ['names the copies', withSetpoint('copies', 2), ['Copies (1 → 2)']],
            ['names the distance of the next copy', nextCopyAt({ x: 0, y: 4 }), ['Next copy stands (3 tiles south → 4 tiles south)'], nextCopyAt({ x: 0, y: 3 })(form())],
            ['says that no distance was stated', nextCopyAt({ x: -3, y: 4 }), ['Next copy stands (not set → 3 tiles west and 4 tiles south)']],
            ['counts the inserters when one was added', (config) => ({ ...config, inserters: [...config.inserters, inserter(4)] }), ['Inserters (3 → 4)']],
            ['names one edited inserter by its label', withInserter(2, { stack_size: 12 }), ['Inserter 3']],
            ['names two edited inserters together',
                (config) => withInserter(2, { stack_size: 12 })(withInserter(0, { stack_size: 7 })(config)), ['Inserters 1, 3']],
            ['names the deeper-search switch', (config) => updateOverrides(config, 'search_for_fewer_wake_ups', true), ['Search for fewer wakeups (off → on)']],
            ['calls any other override "Advanced Overrides"', (config) => updateOverrides(config, 'terminal_swing_count', 3), ['Advanced Overrides']],
            ['names the drill whose productivity changed', (config) => ({ ...config, drills: { configs: [{ ...config.drills!.configs[0], productivity: 30 }] } }), ['Drill 1'], with_drill],
        ];
        for (const [, edit, expected, base] of cases) {
            expect(changes(edit, base)).toEqual(expected);
        }
    });

    it('reports differences in individual build rows', () => {
        const cases: [string, Edit, ConfigFormData, string[]][] = [
            ['names a lane end stated where none was, by the lane\'s item, and not the belt again', endOf(0, 0, 'infinite'), twoLanes(form()),
                ['Lane end of the iron gear wheel lane (not set → Infinite)']],
            ['names a lane end that changed', endOf(0, 1, 'infinite'), endOf(0, 1, 'dead_end')(twoLanes(form())),
                ['Lane end of the iron plate lane (Dead end → Infinite)']],
            ['names a lane end taken back', endOf(0, 1), endOf(0, 1, 'dead_end')(twoLanes(form())),
                ['Lane end of the iron plate lane (Dead end → not set)']],
            ['names the belt as well where something else of it changed', (config) => endOf(0, 0, 'dead_end')(withBelt(0, { type: 'fast-transport-belt' })(config)),
                twoLanes(form()), ['Belt 1', 'Lane end of the iron gear wheel lane (not set → Dead end)']],
            ['names the belt of a lane whose item is on another lane too', endOf(1, 0, 'dead_end'),
                { ...twoLanes(form()), belts: [...twoLanes(form()).belts, belt(2, { lanes: [{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 4 }, { ingredient: null, stack_size: 4 }] as Lanes })] },
                ['Lane end of the iron plate lane of Belt 2 (not set → Dead end)']],
        ];
        for (const [, edit, base, expected] of cases) {
            expect(changes(edit, base, gameItems)).toEqual(expected);
        }
    });

    it('names the item by its game name when given one', () => {
        const gameName = (item: ItemRef) => (item.name === 'automation-science-pack' ? 'Automation science pack' : 'Logistic science pack');
        expect(changes(toAutomation, form(), gameName)).toEqual(['Item (logistic science pack → automation science pack)']);
    });

    const names: GameNames = { item: { 'logistic-science-pack': 'Logistic science pack' }, recipe: {} };
    const cleared: Edit = withSetpoint('item', null);
    describe.each([
        { by: 'the default names', itemLabel: undefined, name: 'logistic-science-pack' },
        { by: 'the names as App.tsx passes them', itemLabel: (item: ItemRef) => itemName(names, item), name: 'logistic science pack' },
    ])('with $by', ({ itemLabel, name }) => {
        it('names the item cleared', () => {
            expect(changes(cleared, form(), itemLabel)).toEqual([`Item (${name} → none)`]);
        });

        it('names the item set again', () => {
            const set: Edit = withSetpoint('item', fixtureItem('logistic-science-pack'));
            expect(changes(set, cleared(form()), itemLabel)).toEqual([`Item (none → ${name})`]);
        });
    });

    it('lists the changes in the form\'s order, the same each time', () => {
        const edit = (config: ConfigFormData) => updateOverrides(
            withInserter(1, { stack_size: 3 })(withSetpoint('items_per_second', 200)({ ...config, belts: [...config.belts, belt(2)] })),
            'terminal_swing_count',
            3,
        );
        const expected = ['Items per second (240 → 200)', 'Inserter 2', 'Belts (1 → 2)', 'Advanced Overrides'];
        expect(changes(edit)).toEqual(expected);
        expect(changes(edit)).toEqual(expected);
    });
});

describe('buildChangesText', () => {
    const five: Edit = (config) => updateOverrides(
        updateOverrides(
            withSetpoint('copies', 2)(withSetpoint('items_per_second', 200)({ ...config, inserters: [...config.inserters, inserter(4)] })),
            'terminal_swing_count',
            3,
        ),
        'search_for_fewer_wake_ups',
        true,
    );

    // what it lists, the edit made to `form()`, and the lines listed
    it('formats change lists and truncates beyond three changes', () => {
        const cases: [string, Edit, string[]][] = [
            ['lists five changes as three, the last with "and 2 more"', five, ['Items per second (240 → 200)', 'Copies (1 → 2)', 'Inserters (3 → 4) and 2 more changes']],
            ['lists one change as it is', withSetpoint('copies', 2), ['Copies (1 → 2)']],
            ['lists nothing for the same build', (config) => config, []],
        ];
        for (const [, edit, expected] of cases) {
            expect(text(edit)).toEqual(expected);
        }
    });
});

it('keeps small positive setpoint rates visible in build changes', () => {
    expect(changes(withSetpoint('items_per_second', 0.00012)))
        .toContain('Items per second (240 → 0.00012)');
});

it('shows both units when a setpoint changes from an item to a fluid', () => {
    expect(changes(config => withSetpoint('items_per_second', 25)(withSetpoint('item', fixtureItem('steam'))(config))))
        .toContain('Rate (240/s → 25 fluid/s)');
});
