import { itemRef as fixtureItem } from 'clock-generator/light';
import type { Config, ConfigValidation } from 'clock-generator/browser';
import { describe, expect, it } from 'vitest';
import type { ValidationState } from '@/features/generation';
import {
    CHECK_TEXT,
    PendingChecks,
    afterCheck,
    checkChipOf,
    checkKeyOf,
    checkStatusOf,
    decideCheckOnly,
    decideGenerate,
    startsRun,
    type CheckOutcome,
    type CheckStatus,
} from './checkThenGenerate';
import { formDataToConfig } from './configForm/configMapping';
import * as edits from './configForm/edits';
import { updateInserter, updateMachine, updateSetpoint } from '@/features/configuration/editor';
import { createDefaultConfig, type ConfigFormData } from './configForm/formData';
import { PROBLEM_TEXT, type Problem } from './firstProblem';
import factorioData from 'clock-generator/resources/data-filtered.json';
import { ENGINE_DATA_SECTIONS, bugReportText, missingDataSections } from './internalError';
import { pendingStartupStep, startupFailureText, startupTimeoutText, type StartupProgress } from './startupSteps';

/** A build as the page holds it: a target, a machine, and two inserters */
function form(): ConfigFormData {
    let config = createDefaultConfig();
    config = updateSetpoint(config, 'item', fixtureItem('logistic-science-pack'));
    config = updateSetpoint(config, 'items_per_second', 240);
    config = updateMachine(config, 0, 'recipe', { name: 'logistic-science-pack', quality: 'normal' });
    return edits.addInserter(edits.addInserter(config));
}

type Edit = (config: ConfigFormData) => ConfigFormData;
type Overrides = NonNullable<ConfigFormData['overrides']>;

const configOf = (edit: Edit = (c) => c): Config => formDataToConfig(edit(form()));
const keyOf = (edit?: Edit) => checkKeyOf(configOf(edit));

/** An edit setting these overrides, in this order */
const withOverrides = (overrides: Overrides): Edit => (config) =>
    Object.entries(overrides).reduce((c, [field, value]) => edits.updateOverrides(c, field as keyof Overrides, value), config);

const problems = (...texts: string[]): Problem[] => texts.map((text) => ({ text, target: { kind: 'target-item' } }));

const idle = { initialized: true, generating: false, check_status: 'none' as CheckStatus, problems: [] as Problem[] };

describe('decideGenerate and decideCheckOnly', () => {
    it('waits for pending work even with problems', () => {
        const cases = [
            ['the page starts', { initialized: false }],
            ['a generation runs', { generating: true }],
            ['a check runs', { check_status: 'running' }],
        ] as const;
        for (const [, running] of cases) {
            for (const listed of [[], problems('a')]) {
                expect(decideGenerate({ ...idle, ...running, problems: listed })).toEqual({ kind: 'wait' });
                expect(decideCheckOnly({ ...idle, ...running, problems: listed })).toEqual({ kind: 'wait' });
            }
        }
    });

    const rate_above_max: Problem = { text: PROBLEM_TEXT.rateAboveMax(252.656), target: { kind: 'target-rate' } };
    it('sends Generate to the problem and lets Check show it', () => {
        const cases = [
            ['the first problem', problems('first', 'second')],
            ['Items per Second for a target more than the machines can make', [rate_above_max]],
        ] satisfies [unknown, unknown, ...unknown[]][];
        for (const [, listed] of cases) {
            for (const check_status of ['none', 'valid', 'invalid', 'out-of-date'] as const) {
                expect(decideGenerate({ ...idle, check_status, problems: listed })).toEqual({ kind: 'go-to-problem', problem: listed[0] });
                expect(decideCheckOnly({ ...idle, check_status, problems: listed })).toEqual({ kind: 'show-problems' });
            }
        }
    });

    // with no problems; Check only checks again whatever the last check said, a passed one or a crash included
    it('chooses the next generation action from the Check state', () => {
        const cases = [
            ['no check for this build', { check_status: 'none' }, 'check-first'],
            ['an out-of-date check', { check_status: 'out-of-date' }, 'check-first'],
            ['a passed check for this build', { check_status: 'valid' }, 'generate'],
            ['a failed check', { check_status: 'invalid' }, 'go-to-check-error'],
            ['a failed check whose worker did not crash', { check_status: 'invalid', last_check_crashed: false }, 'go-to-check-error'],
            ['a check whose worker crashed', { check_status: 'invalid', last_check_crashed: true }, 'check-first'],
        ] as const;
        for (const [, check, kind] of cases) {
            expect(decideGenerate({ ...idle, ...check })).toEqual({ kind });
            expect(decideCheckOnly({ ...idle, ...check })).toEqual({ kind: 'check' });
        }
    });
});

describe('startsRun', () => {
    // every kind of both decisions, made the way a press makes it; a new kind that `startsRun` does not classify fails
    // the build (its table is typed by both decisions' kinds), and belongs in this list
    it('matches the action to the current and pending Check results', () => {
        const cases = [
            ['Generate', 'generate', decideGenerate({ ...idle, check_status: 'valid' }), true],
            ['Generate', 'check-first (no check)', decideGenerate({ ...idle, check_status: 'none' }), true],
            ['Generate', 'wait (generating)', decideGenerate({ ...idle, generating: true }), false],
            ['Generate', 'go-to-problem', decideGenerate({ ...idle, problems: problems('a') }), false],
            ['Generate', 'go-to-check-error', decideGenerate({ ...idle, check_status: 'invalid' }), false],
            ['Check only', 'check', decideCheckOnly({ ...idle, check_status: 'valid' }), true],
            ['Check only', 'show-problems', decideCheckOnly({ ...idle, problems: problems('a') }), false],
        ] as const;
        for (const [, , decision, expected] of cases) {
            expect(startsRun(decision)).toBe(expected);
        }
    });
});

describe('afterCheck', () => {
    it('generates after a pass, goes to the reason after a failure, and stops when the check was dropped', () => {
        expect(afterCheck({ kind: 'valid', validation: {} as ConfigValidation })).toBe('generate');
        expect(afterCheck({ kind: 'invalid', message: 'no' })).toBe('go-to-check-error');
        expect(afterCheck({ kind: 'dropped' })).toBe('stop');
    });
});

describe('checkKeyOf', () => {
    const base = keyOf();

    it('ignores only generation-only flags when identifying a Check', () => {
        const searched = configOf(withOverrides({ search_for_fewer_wake_ups: true }));
        expect(searched.overrides).toBeDefined();
        expect(checkKeyOf(searched)).toBe(base);
        expect(configOf().overrides).toBeUndefined();

        expect(keyOf(withOverrides({ search_for_fewer_wake_ups: true, terminal_swing_count: 3 }))).toBe(keyOf(withOverrides({ terminal_swing_count: 3 })));
    });

    it('changes the Check key after a relevant edit', () => {
        const cases: [string, Edit][] = [
            ['the forced output swings', withOverrides({ terminal_swing_count: 3 })],
            ['a machine recipe', (c) => updateMachine(c, 0, 'recipe', { name: 'automation-science-pack', quality: 'normal' })],
            ['the target rate', (c) => updateSetpoint(c, 'items_per_second', 200)],
            ['an inserter enable rule', (c) => updateInserter(c, 0, { overrides: { enable_control: { mode: 'ALWAYS' } } })],
        ];
        for (const [, edit] of cases) {
            expect(keyOf(edit)).not.toBe(base);
        }
    });

    it('does not change the config it is given', () => {
        const config = configOf(withOverrides({ terminal_swing_count: 3, search_for_fewer_wake_ups: true }));
        const before = structuredClone(config);
        checkKeyOf(config);
        expect(config).toEqual(before);
    });
});

describe('checkStatusOf', () => {
    const config = configOf();
    const key = checkKeyOf(config);
    const valid: ValidationState = { status: 'valid', config, validation: {} as ConfigValidation };
    const invalid: ValidationState = { status: 'invalid', config, message: 'no' };

    it('uses a settled Check only for the build it checked', () => {
        expect(checkStatusOf({ status: 'none' }, key)).toBe('none');
        expect(checkStatusOf({ status: 'running', config }, key)).toBe('running');
        expect(checkStatusOf(valid, key)).toBe('valid');
        expect(checkStatusOf(invalid, key)).toBe('invalid');

        const edited = keyOf((c) => updateSetpoint(c, 'items_per_second', 200));
        expect(checkStatusOf(valid, edited)).toBe('out-of-date');
        expect(checkStatusOf(invalid, edited)).toBe('out-of-date');

        expect(checkStatusOf(valid, keyOf(withOverrides({ search_for_fewer_wake_ups: true })))).toBe('valid');
    });
});

describe('checkChipOf', () => {
    it('shows a failed check, and a passed one only while no clocks for this build are on screen', () => {
        expect(checkChipOf({ check_status: 'invalid', clocks_are_for_this_build: false })).toEqual({ label: CHECK_TEXT.chipFailed, color: 'error' });
        expect(checkChipOf({ check_status: 'valid', clocks_are_for_this_build: false })).toEqual({ label: CHECK_TEXT.chipPassed, color: 'success' });
        expect(checkChipOf({ check_status: 'valid', clocks_are_for_this_build: true })).toBeNull();
        for (const check_status of ['none', 'running', 'out-of-date'] as const) {
            expect(checkChipOf({ check_status, clocks_are_for_this_build: false })).toBeNull();
        }
    });
});

describe('PendingChecks', () => {
    const passed: CheckOutcome = { kind: 'valid', validation: {} as ConfigValidation };
    const dropped: CheckOutcome = { kind: 'dropped' };

    it('resolves a check with its outcome, and ignores an unknown or already settled id', async () => {
        const pending = new PendingChecks<string>();
        expect(() => pending.settle('owner', 7, passed)).not.toThrow();
        const check = pending.begin('owner', configOf()).outcome;
        pending.settle('owner', 1, passed);
        expect(() => pending.settle('owner', 1, { kind: 'invalid', message: 'again' })).not.toThrow();
        await expect(check).resolves.toEqual(passed);
    });

    it('drops an earlier check when a newer one begins', async () => {
        const pending = new PendingChecks<string>();
        const first = pending.begin('owner', configOf()).outcome;
        const second = pending.begin('owner', configOf()).outcome;
        pending.settle('owner', 1, { kind: 'invalid', message: 'late' });
        pending.settle('owner', 2, passed);
        await expect(first).resolves.toEqual(dropped);
        await expect(second).resolves.toEqual(passed);
    });

    it('keeps the current check pending when an unrelated answer arrives', async () => {
        const pending = new PendingChecks<string>();
        const config = configOf();
        const passedBy = (used_lcm: number): CheckOutcome => ({ kind: 'valid', validation: { used_lcm } as ConfigValidation });
        let settled = false;
        const check = pending.begin('owner', config).outcome.then(outcome => { settled = true; return outcome; });
        pending.settle('owner', 2, passed);
        expect(pending.transfer('owner')).toBeNull();
        expect(pending.transfer('replacement')).toMatchObject({ worker: 'replacement', request_id: 1 });
        // the worker that was replaced has the right number, but no longer the check
        expect(pending.settle('owner', 1, passedBy(1))).toBeUndefined();
        expect(pending.settle('owner', 1, { kind: 'invalid', message: CHECK_TEXT.crashText })).toBeUndefined();
        await Promise.resolve();
        expect(settled).toBe(false);
        expect(pending.settle('replacement', 1, passedBy(2))).toBe(config);
        expect(pending.settle('replacement', 1, passedBy(3))).toBeUndefined();
        expect(pending.transfer('owner')).toBeNull();
        await expect(check).resolves.toEqual(passedBy(2));
    });

    it('resolves a cancelled check as dropped, and ignores its late answer', async () => {
        const pending = new PendingChecks<string>();
        const check = pending.begin('owner', configOf()).outcome;
        pending.dropAll();
        pending.settle('owner', 1, passed);
        await expect(check).resolves.toEqual(dropped);
        expect(afterCheck(await check)).toBe('stop');
    });

    it('resolves cancelled and failed checks without rejecting', async () => {
        const pending = new PendingChecks<string>();
        const crashed: CheckOutcome = { kind: 'invalid', message: CHECK_TEXT.crashText };
        const first = pending.begin('owner', configOf()).outcome;
        pending.dropAll();
        const second = pending.begin('owner', configOf()).outcome;
        pending.settle('owner', 2, crashed);
        const third = pending.begin('owner', configOf()).outcome;
        pending.dropAll();
        expect(await Promise.allSettled([first, second, third])).toEqual([dropped, crashed, dropped].map((value) => ({ status: 'fulfilled', value })));
    });
});

describe('CHECK_TEXT', () => {
    it('uses Check for actions, names Build check as the failure destination, and uses three dots while busy', () => {
        for (const text of Object.values(CHECK_TEXT)) {
            expect(text).not.toMatch(/\b(?:validate|validated|valid)\b/i);
        }
        expect(CHECK_TEXT.planFailed).toContain('Build check');
        expect(CHECK_TEXT.checking).toBe('Checking...');
        expect(CHECK_TEXT.generating).toBe('Generating...');
        expect(CHECK_TEXT.cancel).toBe('Cancel');
        expect(PROBLEM_TEXT.validationFailed).not.toMatch(/valid/i);
    });
});

it('lists exactly the sections of the committed game data', () => {
    expect([...ENGINE_DATA_SECTIONS].sort()).toEqual(Object.keys(factorioData).sort());
    expect(missingDataSections(factorioData)).toEqual([]);
});

it('names the sections an older data file lacks', () => {
    const older: Record<string, unknown> = { ...factorioData };
    delete older.item_weight;
    delete older.names;
    expect(missingDataSections(older)).toEqual(['item_weight', 'names']);
    expect(missingDataSections(null)).toHaveLength(ENGINE_DATA_SECTIONS.length);
});

it('puts the error, its stack and the page version in the bug report', () => {
    expect(bugReportText({ message: 'boom', stack: 'at x', dataMismatch: false }, '1.2.3')).toBe('boom\nat x\nPage version: 1.2.3');
});

const ALL_DONE: StartupProgress = { data_loaded: true, engine_ready: true, workers_ready: true, config_loaded: true, store_opened: true, results_restored: true };

describe('pendingStartupStep', () => {
    it('finds the first unfinished startup step among those listed', () => {
        expect(pendingStartupStep({ ...ALL_DONE, data_loaded: false, store_opened: false })).toBe('loading the game data');
        expect(pendingStartupStep({ ...ALL_DONE, engine_ready: false, results_restored: false })).toBe('starting the engine');
        expect(pendingStartupStep({ ...ALL_DONE, store_opened: false, results_restored: false })).toBe('opening the kept clocks');
        expect(pendingStartupStep({ ...ALL_DONE, results_restored: false })).toBe('restoring the kept clocks');

        expect(pendingStartupStep(ALL_DONE)).toBeNull();

        expect(pendingStartupStep({ data_loaded: true, engine_ready: true, workers_ready: false })).toBe('starting the simulator workers');
        expect(pendingStartupStep({ data_loaded: true, engine_ready: true, workers_ready: true })).toBeNull();
    });
});

describe('the startup alert texts', () => {
    it('says what failed and in which step', () => {
        expect(startupFailureText('The simulator stopped unexpectedly', 'starting the simulator workers'))
            .toBe('The simulator stopped unexpectedly (while starting the simulator workers)');
        expect(startupFailureText('Failed to initialize', null)).toBe('Failed to initialize');
    });

    it('names the step that did not answer, and the time waited', () => {
        expect(startupTimeoutText('starting the engine', 60_000)).toBe('starting the engine did not finish in 60 seconds');
    });
});
