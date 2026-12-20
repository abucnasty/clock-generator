import { describe, expect, it } from 'vitest';
import type { InserterCoverageIssue, InserterFixOption } from 'clock-generator/browser';
import { ChestType, itemRef, entityLabel } from 'clock-generator/light';
import { belt, build, inserter, machine } from '../../test/fixtures';
import { DROP_BELT_READ_ONLY } from '../inserterMetadata';
import * as edits from './edits';
import { updateBelt, updateInserter, updateMachine } from '@/features/configuration/editor';
import type { ConfigFormData, InserterFormData } from './formData';
import { applyInserterFix, inserterFixProblem } from './inserterFix';

const issue = (kind: InserterCoverageIssue['kind'], machine_id = 2): InserterCoverageIssue =>
    ({ kind, machine_id, recipe: { name: 'electronic-circuit', quality: 'normal' as const }, item_name: { name: "copper-cable", quality: "normal" }, fix_options: [] });
const missing_input = issue('missing_input_inserter');

const from_machine: InserterFixOption = { type: 'machine_to_machine', source_machine_id: 1, item_name: { name: "copper-cable", quality: "normal" } };
const new_belt: InserterFixOption = { type: 'new_belt', item_name: { name: "copper-cable", quality: "normal" } };
const new_chest: InserterFixOption = { type: 'infinity_chest', item_name: { name: "copper-cable", quality: "normal" } };
const addLane = (belt_id: number): InserterFixOption => ({ type: 'fill_empty_lane', belt_id, item_name: { name: "copper-cable", quality: "normal" } });

/** Machine 2 making electronic circuits, two fast belts (the second of iron plates in stacks of 2) and a turbo one, and two inserters of stack size 12 */
const form = () => build({
    machines: [machine(1), machine(2, { recipe: { name: 'electronic-circuit', quality: 'normal' as const } })],
    belts: [belt(1, { type: 'fast-transport-belt' }), belt(2, { type: 'fast-transport-belt', lanes: [{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 2 }, { ingredient: null, stack_size: 2 }] }), belt(3)],
    inserters: [1, 2].map(id => inserter(id, { sink: { type: 'belt', id: 1 }, stack_size: 12 })),
});

it('does not add a second route for a separately decoded copy of the same item', () => {
    const item = itemRef('copper-cable', 'uncommon');
    const fix: InserterFixOption = { type: 'new_belt', item_name: item };
    const once = applyInserterFix(form(), missing_input, fix);
    expect(applyInserterFix(once, missing_input, { ...fix, item_name: { ...item } })).toBe(once);
});

describe('putting the missing item on the empty lane of a belt', () => {
    const fill = (belt_id: number): InserterFixOption => ({ type: 'fill_empty_lane', belt_id, item_name: itemRef('copper-cable') });
    const lanes = (one: string, two: string): ConfigFormData['belts'][number]['lanes'] => [
        { ingredient: one ? itemRef(one) : null, stack_size: 2 },
        { ingredient: two ? itemRef(two) : null, stack_size: 2 },
    ];
    const withLanes = (one: string, two: string) => build({
        machines: [machine(1), machine(2, { recipe: { name: 'electronic-circuit', quality: 'normal' as const } })],
        belts: [belt(2, { type: 'fast-transport-belt', lanes: lanes(one, two) })],
    });

    it('sets the first empty lane to the item', () => {
        expect(applyInserterFix(withLanes('iron-plate', ''), missing_input, fill(2)).belts[0].lanes).toEqual(lanes('iron-plate', 'copper-cable'));
        expect(applyInserterFix(withLanes('', 'iron-plate'), missing_input, fill(2)).belts[0].lanes).toEqual(lanes('copper-cable', 'iron-plate'));
    });

    it('changes nothing where no lane is empty', () => {
        const full = withLanes('iron-plate', 'iron-plate');
        expect(applyInserterFix(full, missing_input, fill(2))).toBe(full);
    });

    it('adds a new input belt with the item on lane 1 and lane 2 empty', () => {
        const added = applyInserterFix(form(), missing_input, new_belt).belts.at(-1)!;
        expect(added.lanes).toEqual([{ ingredient: { name: "copper-cable", quality: "normal" }, stack_size: 4 }, { ingredient: null, stack_size: 4 }]);
    });
});

describe('applyInserterFix', () => {
    it('ignores duplicate machine connections and redundant entities during stale coverage', () => {
        const once = applyInserterFix(form(), missing_input, from_machine);
        expect(applyInserterFix(once, missing_input, from_machine)).toBe(once);

        for (const kind of ['missing_input_inserter', 'missing_output_inserter'] as const) {
            const missing = issue(kind);
            for (const first of [new_belt, new_chest]) {
                const once = applyInserterFix(form(), missing, first);
                expect(applyInserterFix(once, missing, new_belt)).toBe(once);
                expect(applyInserterFix(once, missing, new_chest)).toBe(once);
            }
        }
    });

    it('still repairs an item excluded by an existing connection’s filters', () => {
        const once = applyInserterFix(form(), missing_input, new_belt);
        const filtered = updateInserter(once, once.inserters.length - 1, { filters: [{ name: "iron-plate", quality: "normal" }] });
        expect(applyInserterFix(filtered, missing_input, new_belt).inserters).toHaveLength(filtered.inserters.length + 1);
    });

    it('reads the polarity of a belt pickup before adding a replacement route', () => {
        const once = applyInserterFix(form(), missing_input, new_belt);
        const index = once.inserters.length - 1;
        const permitted = updateInserter(once, index, { filters: [{ name: "iron-plate", quality: "normal" }], filter_mode: 'blacklist' });
        expect(applyInserterFix(permitted, missing_input, new_belt)).toBe(permitted);
        const excluded = updateInserter(once, index, { filters: [{ name: "copper-cable", quality: "normal" }], filter_mode: 'blacklist' });
        expect(applyInserterFix(excluded, missing_input, new_belt).inserters).toHaveLength(excluded.inserters.length + 1);
    });

    it('ignores old repair options after removal or a target recipe change', () => {
        const before = form();
        expect(applyInserterFix(before, missing_input, { type: 'machine_to_machine', source_machine_id: 99, item_name: { name: "copper-cable", quality: "normal" } })).toBe(before);
        for (const fix of [new_belt, new_chest]) expect(applyInserterFix(before, issue('missing_input_inserter', 99), fix)).toBe(before);

        const changed_recipe = updateMachine(form(), 1, 'recipe', { name: 'advanced-circuit', quality: 'normal' });
        expect(applyInserterFix(changed_recipe, missing_input, new_belt)).toBe(changed_recipe);
    });

    it('adds missing inserters with the most common stack size', () => {
        const cases: [string, InserterCoverageIssue['kind'], InserterFixOption, Pick<InserterFormData, 'source' | 'sink'>][] = [
            ['between two machines', 'missing_input_inserter', from_machine, { source: { type: 'machine', id: 1 }, sink: { type: 'machine', id: 2 } }],
            ['from a new belt', 'missing_input_inserter', new_belt, { source: { type: 'belt', id: 4 }, sink: { type: 'machine', id: 2 } }],
            ['onto a new belt', 'missing_output_inserter', new_belt, { source: { type: 'machine', id: 2 }, sink: { type: 'belt', id: 4 } }],
            ['from a new infinity chest', 'missing_input_inserter', new_chest, { source: { type: 'chest', id: 1 }, sink: { type: 'machine', id: 2 } }],
            ['into a new infinity chest', 'missing_output_inserter', new_chest, { source: { type: 'machine', id: 2 }, sink: { type: 'chest', id: 1 } }],
        ];
        for (const [, kind, fix, route] of cases) {
            expect(applyInserterFix(form(), issue(kind), fix).inserters[2]).toEqual({ id: 3, _uuid: expect.any(String), ...route, stack_size: 12 });
        }
    });

    it('adds a belt of the most common type with a lane of the item, and an infinity chest asking for 100 of it', () => {
        expect(applyInserterFix(form(), missing_input, new_belt).belts[3]).toEqual({
            id: 4, _uuid: expect.any(String), type: 'fast-transport-belt', lanes: [{ ingredient: { name: "copper-cable", quality: "normal" }, stack_size: 4 }, { ingredient: null, stack_size: 4 }],
        });
        expect(applyInserterFix(form(), missing_input, new_chest).chests).toEqual([
            { type: ChestType.INFINITY_CHEST, id: 1, _uuid: expect.any(String), item_filter: [{ item_name: { name: "copper-cable", quality: "normal" }, request_count: 100 }] },
        ]);
    });

    it('puts the item on the empty lane of a belt, at that lane\'s stack size', () => {
        const config = applyInserterFix(form(), missing_input, addLane(2));
        expect(config.belts[1].lanes).toEqual([{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 2 }, { ingredient: { name: "copper-cable", quality: "normal" }, stack_size: 2 }]);
        expect(config.inserters).toEqual(form().inserters);
    });

    it('leaves the form as it is when the belt is gone or has no empty lane', () => {
        const before = form();
        expect(applyInserterFix(before, missing_input, addLane(9))).toBe(before);
        const full = updateBelt(before, 0, { lanes: [{ ingredient: { name: "a", quality: "normal" }, stack_size: 4 }, { ingredient: { name: "b", quality: "normal" }, stack_size: 4 }] });
        expect(applyInserterFix(full, missing_input, addLane(1))).toBe(full);
        const protected_form = form();
        protected_form.inserters[0].sink = { type: 'belt', id: 2, drop: { lane: 1, position: 0.5 } };
        expect(inserterFixProblem(protected_form, addLane(2))).toBe(`${entityLabel('belt', 2)}: ${DROP_BELT_READ_ONLY}`);
        expect(applyInserterFix(protected_form, missing_input, addLane(2))).toBe(protected_form);
        const with_belt = applyInserterFix(protected_form, missing_input, new_belt);
        const with_chest = applyInserterFix(protected_form, missing_input, new_chest);
        expect(with_belt.belts).toHaveLength(protected_form.belts.length + 1);
        expect(with_chest.chests).toHaveLength(1);
        expect(with_belt.inserters[0]).toEqual(protected_form.inserters[0]);
        expect(with_chest.inserters[0]).toEqual(protected_form.inserters[0]);
    });

    it('adds a turbo belt and an inserter of stack size 4 to a form without belts or inserters', () => {
        const config = applyInserterFix(build({ machines: [machine(1, { recipe: { name: 'electronic-circuit', quality: 'normal' as const } })] }), issue('missing_input_inserter', 1), new_belt);
        expect(config.belts[0].type).toBe('turbo-transport-belt');
        expect(config.inserters[0]).toMatchObject({ id: 1, source: { type: 'belt', id: 1 }, stack_size: 4 });
    });

    it('numbers what it adds one past the highest id left after a remove', () => {
        let config = edits.removeChest(edits.addChest(form()), 0);
        config = edits.removeBelt(edits.removeInserter(config, 1), 2);
        const with_belt = applyInserterFix(config, missing_input, new_belt);
        expect(with_belt.belts.at(-1)!.id).toBe(3);
        expect(with_belt.inserters.at(-1)!.id).toBe(2);
        expect(applyInserterFix(with_belt, missing_input, from_machine).inserters.at(-1)!.id).toBe(3);
        const with_chest = applyInserterFix(config, missing_input, new_chest);
        expect(with_chest.chests.at(-1)!.id).toBe(1);
        expect(with_chest.inserters.at(-1)!.id).toBe(2);
    });
});
