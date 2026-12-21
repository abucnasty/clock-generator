import { itemRef as fixtureItem } from 'clock-generator/light';
import type { InserterCoverageIssue } from 'clock-generator/browser';
import { describe, expect, it } from 'vitest';
import { createDefaultConfig, type ConfigFormData } from './configForm/formData';
import { updateSetpoint } from '@/features/configuration/editor';
import {
    ELEMENT_IDS,
    PROBLEM_TEXT,
    barNoteOf,
    coverageIssueElementId,
    focusIdOf,
    machineRecipeElementId,
    needsListView,
    problemCountLabel,
    problemsOf,
    type FocusTarget,
    type Problem,
} from './firstProblem';
import { nextStepOf, type NextStepInput } from './nextStep';

type Input = Parameters<typeof problemsOf>[0];
type Overrides = Omit<Partial<Input>, 'setpoint'> & { setpoint?: Partial<Input['setpoint']> };

/** A build with no field problem; `setpoint` changes only the fields it gives */
const filledIn = ({ setpoint, ...overrides }: Overrides = {}): Input => ({
    setpoint: { item: { name: "logistic-science-pack", quality: "normal" }, items_per_second: 240, copies: 1, ...setpoint },
    machines: [{ id: 1, recipe: { name: 'logistic-science-pack', quality: 'normal' as const } }],
    ...overrides,
});

const problemsIn = (config: ConfigFormData) => problemsOf({ setpoint: config.setpoint, machines: config.machines });

const recipe_problem: Problem = { text: PROBLEM_TEXT.noItem, target: { kind: 'target-item' } };
const rate_problem: Problem = { text: PROBLEM_TEXT.noRate, target: { kind: 'target-rate' } };
const machineProblem = (machine_id: number): Problem => ({ text: PROBLEM_TEXT.machineWithoutRecipe(machine_id), target: { kind: 'machine-recipe', machine_id } });

describe('problemsOf', () => {
    it('finds no field problems in a filled-in build', () => {
        expect(problemsOf(filledIn())).toEqual([]);
    });

    it('defers unsupported target arithmetic to worker validation', () => {
        const cases = [[1, 1e-23], [1e308, 1]] satisfies [unknown, unknown, ...unknown[]][];
        for (const [copies, items_per_second] of cases) {
            const machines_max = { machine_ids: [1], per_copy: 2, per_copy_ratio: { numerator: 2, denominator: 1 } };
            expect(problemsOf(filledIn({ machines_max, setpoint: { copies, items_per_second } }))).toEqual([]);
        }
    });

    it('finds two problems in the default build: the target recipe, then the machine recipe', () => {
        expect(problemsIn(createDefaultConfig())).toEqual([recipe_problem, machineProblem(1)]);
    });

    it('fixing the target recipe of the default build leaves the machine recipe first', () => {
        const [first] = problemsIn(updateSetpoint(createDefaultConfig(), 'item', fixtureItem('logistic-science-pack')));
        expect(first).toEqual(machineProblem(1));
    });

    it('identifies invalid overrides and their fields', () => {
        const cases: [string, Overrides, Problem][] = [
            ['a target without a recipe', { setpoint: { item: null } }, recipe_problem],
            ['a rate of 0', { setpoint: { items_per_second: 0 } }, rate_problem],
            ['a rate below 0', { setpoint: { items_per_second: -3 } }, rate_problem],
            ['0 copies', { setpoint: { copies: 0 } }, { text: PROBLEM_TEXT.noCopies, target: { kind: 'target-copies' } }],
            ['no machine', { machines: [] }, { text: PROBLEM_TEXT.noMachines, target: { kind: 'add-machine' } }],
        ];
        for (const [, overrides, problem] of cases) {
            expect(problemsOf(filledIn(overrides))).toEqual([problem]);
        }
    });

    it('puts the target first, then each machine without a recipe, in machine order', () => {
        const machines = [{ id: 1, recipe: { name: 'a', quality: 'normal' as const } }, { id: 2, recipe: null }, { id: 3, recipe: null }];
        expect(problemsOf(filledIn({ setpoint: { item: null, items_per_second: 0 }, machines })))
            .toEqual([recipe_problem, rate_problem, machineProblem(2), machineProblem(3)]);
    });
});

describe('a target more than the machines can make', () => {
    // Machine 1 of the logistic science sample: 11 copies make 252.656…/s, printed rounded down as 252.65
    const machines_max = { machine_ids: [1], per_copy: 22.96874920527133 };
    const at = (items_per_second: number) => filledIn({ setpoint: { items_per_second, copies: 11 }, machines_max });
    const too_high = at(240200);
    const above_max: Problem = { text: 'Items per Second is more than the machines can make (at most 252.65/s)', target: { kind: 'target-rate' } };

    it('comes after missing machine recipes', () => {
        const machines = [{ id: 1, recipe: { name: 'logistic-science-pack', quality: 'normal' as const } }, { id: 2, recipe: null }];
        expect(problemsOf({ ...too_high, machines })).toEqual([machineProblem(2), above_max]);
    });

    it('is a problem that goes to Items per Second, not there for a target the copies make (252.65 is, 252.66 is not), or while the most is not known', () => {
        expect(problemsOf(too_high)).toEqual([above_max]);
        expect(problemsOf(at(240))).toEqual([]);
        expect(problemsOf(at(252.65))).toEqual([]);
        expect(problemsOf(at(252.66))).toEqual([above_max]);
        expect(problemsOf({ ...too_high, machines_max: null })).toEqual([]);
        expect(problemsOf({ ...too_high, machines_max: undefined })).toEqual([]);
    });
});

describe('a target that counts the item destroyed, more than the machines can destroy', () => {
    // Machine 1 of the exact-speed ore voider: 540 crafts a second, a quarter of an ore given back by each
    const machines_max = { machine_ids: [1], per_copy: 405, per_copy_ratio: { numerator: 405, denominator: 1 } };
    const at = (items_per_second: number) => filledIn({ setpoint: { item: { name: "iron-ore", quality: "normal" }, items_per_second, copies: 1, counts: 'destroyed' }, machines_max });

    it('says destroy, goes to Items per Second, and is not there for the 400 the sample asks', () => {
        expect(problemsOf(at(406))).toEqual([{ text: PROBLEM_TEXT.rateAboveMax(405, 'destroyed'), target: { kind: 'target-rate' } }]);
        expect(problemsOf(at(400))).toEqual([]);
        expect(problemsOf(at(405))).toEqual([]);
    });

    it('says make for a target that counts the item made, as before', () => {
        expect(PROBLEM_TEXT.rateAboveMax(405)).toBe('Items per Second is more than the machines can make (at most 405/s)');
        expect(PROBLEM_TEXT.rateAboveMax(405, 'made')).toBe('Items per Second is more than the machines can make (at most 405/s)');
        expect(PROBLEM_TEXT.rateAboveMax(480, 'destroyed', false)).toBe('Items per Second is more than the build can carry (at most 480/s)');
        expect(PROBLEM_TEXT.rateAboveMax(405, 'destroyed')).toBe('Items per Second is more than the machines can destroy (at most 405/s)');
    });

    it('gives a fluid ceiling in fluid units', () => {
        const build = filledIn({
            setpoint: { item: { name: "molten-iron", quality: "normal" }, copies: 1, items_per_second: 94 },
            machines_max: { machine_ids: [1], per_copy: 93.75 },
        });
        expect(problemsOf({ ...build, fluid: true })).toEqual([{
            text: 'Fluid per Second is more than the machines can make (at most 93.75 fluid/s)',
            target: { kind: 'target-rate' },
        }]);
    });
});

describe('barNoteOf', () => {
    type Bar = Parameters<typeof barNoteOf>[0];
    const bar = (fields: Partial<Bar>): Bar => ({ problems: [], busy: false, check_status: 'none', ...fields });
    const routes: Problem = { text: PROBLEM_TEXT.routes, target: null };
    const start: Problem = { text: PROBLEM_TEXT.start, target: { kind: 'target-item' } };
    const failed: Problem = { text: PROBLEM_TEXT.validationFailed, target: { kind: 'validation-error' } };

    it('decides when to show a problem, an entry route or a failed Check', () => {
        const cases: [string, Bar, Problem | null][] = [
            ['nothing while something runs, whatever else is wrong', bar({ problems: [recipe_problem], busy: true, check_status: 'invalid' }), null],
            ['nothing while something runs, after a failed check', bar({ busy: true, check_status: 'invalid' }), null],
            ['the first problem with its target', bar({ problems: [recipe_problem, rate_problem] }), recipe_problem],
            ['the first problem ahead of a failed check', bar({ problems: [rate_problem], check_status: 'invalid' }), rate_problem],
            // a blank build describes the entry routes until building by hand is chosen, then points to the recipe
            ['the entry routes on a blank build', bar({ problems: [rate_problem, recipe_problem], blank: true }), routes],
            ['the start once building by hand is chosen', bar({ problems: [rate_problem, recipe_problem], blank: true, entry_route: 'manual' }), start],
            ['nothing on a blank build while something runs', bar({ problems: [recipe_problem], busy: true, blank: true }), null],
            ['nothing on a blank build without a problem', bar({ blank: true }), null],
            ['the reason for a failed check when the build has no problem', bar({ check_status: 'invalid' }), failed],
            ['nothing for a check that is none', bar({ check_status: 'none' }), null],
            ['nothing for a check that is valid', bar({ check_status: 'valid' }), null],
            ['nothing for a check that is out-of-date', bar({ check_status: 'out-of-date' }), null],
            ['nothing for a check that is running', bar({ check_status: 'running' }), null],
        ];
        for (const [, input, note] of cases) {
            expect(barNoteOf(input)).toEqual(note);
        }
    });
});

describe('PROBLEM_TEXT', () => {
    it('words each problem and note as the tooltips and the bar say them', () => {
        expect(PROBLEM_TEXT).toMatchObject({
            noItem: 'Set the item in the Setpoint panel',
            noRate: 'Set Items per Second in the Setpoint panel to more than 0',
            noCopies: 'Set Copies to more than 0.',
            noMachines: 'Add a machine',
            validationFailed: 'The last check failed. Show why',
            routes: 'Start with Paste from Factorio, try an example, or build by hand.',
            start: 'Start: pick the item you want to make',
        });
        expect(PROBLEM_TEXT.machineWithoutRecipe(2)).toBe('Set the recipe of Machine 2');
    });
});

describe('focus targets', () => {
    const coverage_key = { kind: 'missing_output_inserter', machine_id: 4, item_name: fixtureItem('logistic-science-pack') } as const;
    const whole_issue: InserterCoverageIssue = { ...coverage_key, recipe: { name: 'some-recipe', quality: 'normal' as const }, fix_options: [] };
    const elements: [FocusTarget, string][] = [
        [{ kind: 'target-item' }, ELEMENT_IDS.targetItem],
        [{ kind: 'target-rate' }, ELEMENT_IDS.targetRate],
        [{ kind: 'target-copies' }, ELEMENT_IDS.targetCopies],
        [{ kind: 'add-machine' }, ELEMENT_IDS.addMachine],
        [{ kind: 'add-inserter' }, 'add-inserter'],
        [{ kind: 'machine-recipe', machine_id: 3 }, machineRecipeElementId(3)],
        [{ kind: 'machine-result-target', machine_id: 3 }, 'machine-result-target-3'],
        // the contract with MissingInserterAlert, which sets the row's id from the whole issue
        [{ kind: 'coverage-issue', issue: coverage_key }, coverageIssueElementId(whole_issue)],
        [{ kind: 'validation-error' }, ELEMENT_IDS.validationError],
    ];
    const targets = elements.map(([target]) => target);

    it('gives every target its own element', () => {
        expect(new Set(targets.map(focusIdOf)).size).toBe(targets.length);
    });

    it('maps each focus target to its form ID and panel anchor', () => {
        for (const [target, id] of elements) {
            expect(focusIdOf(target)).toBe(id);
        }
    });

    it('names a machine\'s recipe and a coverage issue by what tells them apart', () => {
        expect(machineRecipeElementId(3)).toBe('machine-recipe-3');
        expect(coverageIssueElementId(coverage_key)).toBe('coverage-issue-missing_output_inserter-4-logistic-science-pack-normal');
    });

    it('needs the List for machine fields and the Add Inserter action', () => {
        expect(targets.filter(needsListView).map((t) => t.kind)).toEqual(['add-machine', 'add-inserter', 'machine-recipe', 'machine-result-target']);
    });
});

describe('problemCountLabel', () => {
    it('pluralizes the problem count', () => {
        const cases = [[1, '1 problem'], [2, '2 problems'], [10, '10 problems']] satisfies [unknown, unknown, ...unknown[]][];
        for (const [count, words] of cases) {
            expect(problemCountLabel(count)).toBe(words);
        }
    });
});

it('offers Generate before Copy when there are problems or the build has changed', () => {
    const ready: NextStepInput = {
        problem_count: 0, is_running: false, has_blueprint: true, stale: false, view: 'results', page_has_copy: true,
    };
    expect(nextStepOf(ready)).toBe('copy-page');
    expect(nextStepOf({ ...ready, view: 'configure' })).toBe('copy-bar');
    expect(nextStepOf({ ...ready, problem_count: problemsIn(createDefaultConfig()).length })).toBe('generate');
    expect(nextStepOf({ ...ready, stale: true })).toBe('generate');
});
