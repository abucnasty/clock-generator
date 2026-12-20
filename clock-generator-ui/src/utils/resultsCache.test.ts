import { pickOf, selectionAfterRun } from '@/features/results/selection';
import { itemRef, type ItemRef } from 'clock-generator/light';
import { describe, expect, it } from 'vitest';
import type { ClockAlternativeView } from '../worker/resultTypes';
import {
    afterCancel,
    ORDINARY_FORMAT,
    estimateKeptBytes,
    evictionOrder,
    keyToShow,
    leanResults,
    RECORD_BYTES_CAP,
    RESULTS_SCHEMA_VERSION,
    shouldReplace,
    usableEntry,
    type KeptResults,
    type ShownResults,
} from './resultsCache';
import { configToFormData, formDataToConfig } from './configForm/configMapping';
import * as edits from './configForm/edits';
import { updateInserter, updateMachine } from '@/features/configuration/editor';
import { createDefaultConfig, type ConfigFormData } from './configForm/formData';
import {
    configKeyOf,
    generatedForOf,
    generatedForText,
    isStale,
    madeAtText,
    staleCopyMessage,
    staleResultsMessage,
    type GeneratedFor,
} from './resultsStaleness';

/** A clock with `entries` transfers and as many transitions, and a blueprint of `blueprint` characters */
function fakeClock(id: string, { entries = 0, blueprint = 100 }: { entries?: number; blueprint?: number } = {}): ClockAlternativeView {
    const transfers = Array.from({ length: entries }, (_, i) => ({ item_name: itemRef('iron-plate'), start_tick: i, end_tick: i + 1, amount: 1 }));
    const columns = { tick: new Int32Array(entries), from: new Uint8Array(entries), to: new Uint8Array(entries), reason: new Uint32Array(entries),
        state_tick: new Int32Array(0), state: new Uint8Array(0) };
    return {
        id,
        label: id,
        blueprintString: 'x'.repeat(blueprint),
        transferHistory: { total_duration_ticks: 60, entities: [{ entity_id: 'inserter:1', entity_type: 'inserter', label: 'Inserter 1', transfers }] },
        stateTransitionHistory: {
            total_duration_ticks: 60,
            entities: [{ entity_id: 'inserter:1', entity_type: 'inserter', label: 'Inserter 1', items: [], initial_status: 'IDLE', initial_factorio_state: 'working', columns }],
            reasons: [''],
        },
        clockWindows: { 'inserter:1': [] },
        fuelView: null,
    } as unknown as ClockAlternativeView;
}

function fakeResults(key: string, { stopped = false, clocks = [fakeClock('a'), fakeClock('b')] }: { stopped?: boolean; clocks?: ClockAlternativeView[] } = {}): KeptResults {
    return {
        generatedFor: { key, item: itemRef('r'), itemsPerSecond: 1, generatedAt: 0 },
        generationAssumptions: { startDependenceRequested: false, complete: !stopped },
        alternatives: clocks,
        pickRule: null,
        skippedSearches: [],
        searchedDeeper: false,
        stopped,
        lean: false,
    };
}

const shown = (key: string, stopped = false): ShownResults => ({ results: fakeResults(key, { stopped }), pick: pickOf(fakeClock('b'), 'B') });

describe('afterCancel', () => {
    const same = shown('k');
    const other = shown('other');
    const stopped = shown('k', true);

    it('restores previous results or keeps partial clocks after a cancel', () => {
        const cases = [
            ['brings back complete results for the same build', 3, same, { kind: 'previous', shown: same }],
            ['keeps the clocks made so far when what was on screen was for another build', 2, other, { kind: 'partial' }],
            ['keeps the clocks made so far over a stopped run of the same build', 1, stopped, { kind: 'partial' }],
            ['brings back what was on screen for another build when no clock was made', 0, other, { kind: 'previous', shown: other }],
            ['brings back a stopped run of the same build when no clock was made', 0, stopped, { kind: 'previous', shown: stopped }],
            ['leaves nothing when nothing was made and nothing was on screen', 0, null, { kind: 'none' }],
        ] satisfies [unknown, unknown, unknown, unknown, ...unknown[]][];
        for (const [, clocks_made, previous, left] of cases) {
            expect(afterCancel({ run_key: 'k', clocks_made, previous })).toEqual(left);
        }
    });
});

describe('shouldReplace', () => {
    it('keeps a complete generation over a stopped replacement', () => {
        expect(shouldReplace(null, { stopped: false })).toBe(true);
        expect(shouldReplace({ stopped: true }, { stopped: false })).toBe(true);
        expect(shouldReplace({ stopped: false }, { stopped: false })).toBe(true);

        expect(shouldReplace(undefined, { stopped: true })).toBe(true);
        expect(shouldReplace({ stopped: true }, { stopped: true })).toBe(true);
        expect(shouldReplace({ stopped: false }, { stopped: true })).toBe(false);
    });
});

describe('evictionOrder', () => {
    const entries = [
        { key: 'c', shownAt: 3, bytes: 10 },
        { key: 'a', shownAt: 1, bytes: 10 },
        { key: 'b', shownAt: 2, bytes: 10 },
    ];

    it('keeps only entries that fit the cache limits', () => {
        const cases: [string, string[], number, number, string[]][] = [
            ['removes nothing when both limits hold', [], 3, 30, []],
            ['removes the least recently shown beyond the count', [], 2, 1000, ['a']],
            ['removes the least recently shown beyond the count', [], 1, 1000, ['a', 'b']],
            ['removes the least recently shown until the sizes fit', [], 10, 15, ['a', 'b']],
            ['never removes a kept key', ['a'], 2, 1000, ['b']],
            ['never removes a kept key', ['a', 'b', 'c'], 0, 0, []],
        ];
        for (const [, keep, max_kept, total_bytes, removed] of cases) {
            expect(evictionOrder(entries, { keep, max_kept, total_bytes })).toEqual(removed);
        }
    });
});

describe('estimateKeptBytes and leanResults', () => {
    it('grows with the histories and the blueprints', () => {
        const small = estimateKeptBytes(fakeResults('k', { clocks: [fakeClock('a')] }));
        expect(estimateKeptBytes(fakeResults('k', { clocks: [fakeClock('a', { entries: 100 })] }))).toBeGreaterThan(small);
        expect(estimateKeptBytes(fakeResults('k', { clocks: [fakeClock('a', { blueprint: 10_000 })] }))).toBeGreaterThan(small);
    });

    it('empties the histories, keeps the enable windows, blueprints and fuel, and fits a big record under the cap', () => {
        // 45 000 entries in each of two histories, 100 bytes each: about 9 MB per clock
        const big = fakeResults('k', { clocks: [fakeClock('a', { entries: 45_000 }), fakeClock('b', { entries: 45_000 })] });
        expect(estimateKeptBytes(big)).toBeGreaterThan(RECORD_BYTES_CAP);
        const lean = leanResults(big);
        expect(lean.lean).toBe(true);
        expect(estimateKeptBytes(lean)).toBeLessThan(RECORD_BYTES_CAP);
        const [clock] = lean.alternatives;
        expect(clock.transferHistory).toEqual({ total_duration_ticks: 60, entities: [] });
        expect(clock.stateTransitionHistory).toEqual({ total_duration_ticks: 60, entities: [], reasons: [] });
        expect(clock.clockWindows).toEqual(big.alternatives[0].clockWindows);
        expect(clock.blueprintString).toBe(big.alternatives[0].blueprintString);
        expect(clock.fuelView).toBe(big.alternatives[0].fuelView);
        expect(big.lean).toBe(false);
    });
});

describe('usableEntry', () => {
    it('is usable for this schema and app version only', () => {
        expect(usableEntry({ format: ORDINARY_FORMAT, schema: RESULTS_SCHEMA_VERSION, appVersion: '1.0.0' }, '1.0.0')).toBe(true);
        expect(usableEntry({ format: ORDINARY_FORMAT, schema: RESULTS_SCHEMA_VERSION + 1, appVersion: '1.0.0' }, '1.0.0')).toBe(false);
        expect(usableEntry({ format: ORDINARY_FORMAT, schema: RESULTS_SCHEMA_VERSION, appVersion: '0.9.0' }, '1.0.0')).toBe(false);
    });
});

describe('keyToShow', () => {
    const entries = [{ key: 'a', shownAt: 5 }, { key: 'b', shownAt: 9 }];

    // build 'c', replacing, with nothing set aside, unless the row says otherwise
    it('chooses a visible result from its generation and stale state', () => {
        const cases: [string, Partial<Parameters<typeof keyToShow>[0]>, ReturnType<typeof keyToShow>][] = [
            ['takes the results kept for the build over the ones set aside', { current_key: 'a', dropped: { form_key: 'a' } }, { from: 'kept', key: 'a' }],
            ['takes the ones set aside for the build they were set aside from', { dropped: { form_key: 'c' } }, { from: 'dropped' }],
            ['takes the ones set aside only for the build they were set aside from', { dropped: { form_key: 'd' } }, null],
            ['falls back on load to the ones on screen when the page was left', { mode: 'load', shown_key: 'a' }, { from: 'kept', key: 'a' }],
            ['falls back on load only to the ones still kept', { mode: 'load', entries: [], shown_key: 'a' }, null],
            ['shows nothing on load when nothing was on screen (after Reset, New build, or a build never generated)', { mode: 'load', shown_key: null }, null],
            ['shows nothing on load when nothing was on screen, by default', { mode: 'load' }, null],
            ['does not fall back when replacing', { shown_key: 'a' }, null],
        ];
        for (const [, args, shown] of cases) {
            expect(keyToShow({ current_key: 'c', mode: 'replace', entries, dropped: null, ...args })).toEqual(shown);
        }
    });
});

describe('selectionAfterRun', () => {
    const clocks = [fakeClock('a'), fakeClock('b'), fakeClock('c')];

    it('selects the picked or recommended clock after a run and reports when the pick is gone', () => {
        const legacy = { ...pickOf(clocks[2], 'C')! };
        delete legacy.planner;
        const cases = [
            ['keeps a saved pick without a planner tag after reordering', [clocks[1], clocks[2]], legacy, 0, { index: 1, pick_gone: false }],
            ['selects the pick when it was made', clocks, pickOf(clocks[2], 'C'), 0, { index: 2, pick_gone: false }],
            ['selects the recommended clock and says the pick is gone when it was not made', clocks, pickOf(fakeClock('z'), 'Z'), 1, { index: 1, pick_gone: true }],
            ['selects the recommended clock without a pick', clocks, null, 1, { index: 1, pick_gone: false }],
            ['selects the first clock without a pick or a recommended one', [], null, null, { index: 0, pick_gone: false }],
        ] satisfies [unknown, unknown, unknown, unknown, unknown, ...unknown[]][];
        for (const [, alternatives, pick, recommended, selection] of cases) {
            expect(selectionAfterRun(alternatives, pick, recommended)).toEqual(selection);
        }
    });
});

/** A build as the page holds it: a target, a machine, and two inserters that differ */
function form(): ConfigFormData {
    let config = createDefaultConfig();
    config = edits.updateSetpoint(config, 'item', itemRef('logistic-science-pack'));
    config = edits.updateSetpoint(config, 'items_per_second', 240);
    config = updateMachine(config, 0, 'recipe', { name: 'logistic-science-pack', quality: 'normal' });
    config = edits.addInserter(edits.addInserter(config));
    return updateInserter(config, 1, { stack_size: 12 });
}

const keyOf = (config: ConfigFormData) => configKeyOf(formDataToConfig(config));
/** What a Generate of the form keeps */
const generatedOf = (config: ConfigFormData) => generatedForOf(formDataToConfig(config));
type Edit = (config: ConfigFormData) => ConfigFormData;

describe('isStale', () => {
    it('keeps an equivalent configuration fresh while handling an empty cache', () => {
        expect(isStale(null, keyOf(form()))).toBe(false);
        expect(isStale(null, '')).toBe(false);

        const generated = form();
        const shown = structuredClone(generated);
        expect(shown).not.toBe(generated);
        expect(keyOf(shown)).toBe(keyOf(generated));
        expect(isStale(generatedOf(generated), keyOf(shown))).toBe(false);
    });

    it('marks results stale after edits to the generated build', () => {
        const cases: [string, Edit][] = [
            ['the target rate goes from 240 to 200', (config) => edits.updateSetpoint(config, 'items_per_second', 200)],
            ['the recipe changes', (config) => edits.updateSetpoint(config, 'item', itemRef('automation-science-pack'))],
            ['a machine is added', (config) => edits.addMachine(config)],
            ['the inserters are reordered', (config) => edits.reorderInserters(config, 0, 1)],
            ['an override changes', (config) => edits.updateOverrides(config, 'terminal_swing_count', 3)],
        ];
        for (const [, edit] of cases) {
            expect(isStale(generatedOf(form()), keyOf(edit(form())))).toBe(true);
        }
    });

    it('recognizes a return to the generated build', () => {
        const cases: [string, Edit][] = [
            ['an edit is put back', (config) => edits.updateSetpoint(edits.updateSetpoint(config, 'items_per_second', 200), 'items_per_second', 240)],
            ['a machine is added and removed again, since the form\'s own ids are not in the key', (config) => {
                const added = edits.addMachine(config);
                return edits.removeMachine(added, added.machines.length - 1);
            }],
        ];
        for (const [, edit] of cases) {
            expect(isStale(generatedOf(form()), keyOf(edit(form())))).toBe(false);
        }
    });
});

describe('generatedForOf', () => {
    it('keeps the recipe, rate and key of the config it was given, whatever the form does later', () => {
        let config = form();
        const snapshot = formDataToConfig(config);
        const generated_for = generatedForOf(snapshot, 1_000);
        const key = keyOf(config);
        config = edits.updateSetpoint(config, 'items_per_second', 200);
        config = edits.updateSetpoint(config, 'item', itemRef('automation-science-pack'));
        expect(generated_for).toEqual({
            key,
            config: snapshot,
            item: itemRef('logistic-science-pack'),
            itemsPerSecond: 240,
            generatedAt: 1_000,
        });
        expect(keyOf(config)).not.toBe(key);
    });

    it('is made now when not told when', () => {
        const before = Date.now();
        const { generatedAt } = generatedOf(form());
        expect(generatedAt).toBeGreaterThanOrEqual(before);
        expect(generatedAt).toBeLessThanOrEqual(Date.now());
    });
});

// 12 Oct 2026, 14:02 and 16:30 local time
const MADE = new Date(2026, 9, 12, 14, 2).getTime();
const LATER_THAT_DAY = new Date(2026, 9, 12, 16, 30).getTime();
const NEXT_DAY = new Date(2026, 9, 13, 9, 0).getTime();

/** Clocks made at 14:02 for 240 logistic science packs a second */
const madeFor = (fields: Partial<GeneratedFor> = {}): GeneratedFor =>
    ({ key: '', item: itemRef('logistic-science-pack'), itemsPerSecond: 240, generatedAt: MADE, ...fields });

describe('madeAtText', () => {
    it('formats when the result was made', () => {
        const cases = [
            ['the time for clocks made today', LATER_THAT_DAY, 'made at 14:02'],
            ['the day for clocks made before today', NEXT_DAY, 'made on 12 Oct'],
        ] satisfies [unknown, unknown, unknown, ...unknown[]][];
        for (const [, now, text] of cases) {
            expect(madeAtText(MADE, now, 'en-GB')).toBe(text);
        }
    });
});

describe('staleResultsMessage', () => {
    const options = { now: LATER_THAT_DAY, locale: 'en-GB' };
    const message = (items_per_second: number, changes: string[] = []) => staleResultsMessage(madeFor({ itemsPerSecond: items_per_second }), changes, options);

    it('formats the stale-results message with the changes since generation', () => {
        const cases: [string, string[], string][] = [
            ['says what the clocks are for, when they were made, and that the build has changed', [], 'Your build has changed since.'],
            ['lists the one change since', ['Items per second (240 → 200)'], 'Since then you changed Items per second (240 → 200).'],
            ['joins two changes with and', ['Items per second (240 → 200)', 'Inserter 3'], 'Since then you changed Items per second (240 → 200) and Inserter 3.'],
            ['joins the last of three changes with and', ['Recipe', 'Copies (1 → 2)', 'Inserter 3'], 'Since then you changed Recipe, Copies (1 → 2) and Inserter 3.'],
            ['joins a list that ends in how many more changes with commas only', ['Recipe', 'Copies (1 → 2)', 'Inserter 3 and 2 more changes'],
                'Since then you changed Recipe, Copies (1 → 2), Inserter 3 and 2 more changes.'],
            ['joins a list that ends in one more change with commas only', ['Recipe', 'Copies (1 → 2)', 'Inserter 3 and 1 more change'],
                'Since then you changed Recipe, Copies (1 → 2), Inserter 3 and 1 more change.'],
        ];
        for (const [, changes, since] of cases) {
            expect(message(240, changes)).toBe(`These clocks are for logistic-science-pack at 240/s, made at 14:02. ${since}`);
        }
    });

    it('says the recipe by its game name when given a label function', () => {
        const label = (item: ItemRef) => item.name === 'logistic-science-pack' ? 'Logistic science pack' : item.name;
        expect(staleResultsMessage(madeFor(), [], { ...options, itemLabel: label })).toBe(
            'These clocks are for logistic science pack at 240/s, made at 14:02. Your build has changed since.');
        expect(generatedForText(madeFor(), label)).toBe('logistic science pack at 240/s');
    });

    it('prints the rate with at most two decimals', () => {
        expect(message(12.5)).toContain('at 12.5/s,');
        expect(message(0.333333)).toContain('at 0.33/s,');
    });

});

describe('staleCopyMessage', () => {
    it('includes generation time in stale messages', () => {
        const cases: [string, string[], number, string][] = [
            ['lists the same changes as the banner', ['Items per second (240 → 200)'], NEXT_DAY, 'made on 12 Oct. Since then you changed Items per second (240 → 200), so'],
            ['says the build has changed when no change is listed', [], LATER_THAT_DAY, 'made at 14:02. Your build has changed since, so'],
        ];
        for (const [, changes, now, since] of cases) {
            expect(staleCopyMessage(madeFor({ item: itemRef('r') }), changes, { now, locale: 'en-GB' })).toBe(
                `This blueprint is for r at 240/s, ${since} this clock may not work in your build. Generate again to get a clock for the build you have now.`);
        }
    });
});

describe('configKeyOf', () => {
    it('reuses the generation key for unchanged build data', () => {
        const cases: [string, Edit][] = [
            ['for a form exported twice, so a build is not stale right after Generate', (config) => config],
            ['after the config goes back into a form and out again, as on Import', (config) => configToFormData(formDataToConfig(config))],
        ];
        for (const [, again] of cases) {
            const config = form();
            expect(keyOf(again(config))).toBe(keyOf(config));
        }
    });
});

describe('fractional and metadata identity', () => {
    it('keeps omitted and explicit stack, type, quality and Copies distinct', () => {
        let original = edits.updateSetpoint(form(), 'copies', 0.0625);
        original = updateInserter(original, 0, { prototype: 'stack-inserter', quality: 'normal', stack_size: undefined });
        const generated = generatedOf(original);
        const variants = [
            edits.updateSetpoint(original, 'copies', 0.5),
            updateInserter(original, 0, { prototype: 'fast-inserter' }),
            updateInserter(original, 0, { quality: 'legendary' }),
            updateInserter(original, 0, { stack_size: 16 }),
        ];
        expect(new Set([keyOf(original), ...variants.map(keyOf)]).size).toBe(5);
        for (const variant of variants) expect(isStale(generated, keyOf(variant))).toBe(true);
        expect(keyOf(configToFormData(formDataToConfig(original)))).toBe(keyOf(original));
    });
});

it('matches fractions by value and names the previous rate after a real edit', () => {
    const entered = form();
    entered.setpoint.items_per_second = { denominator: 7, numerator: 16 };
    const saved = generatedOf(entered);
    expect(generatedForText(saved)).toContain('16/7');
    const reopened = structuredClone(entered);
    reopened.setpoint.items_per_second = { numerator: 16, denominator: 7 };
    expect(isStale(saved, keyOf(reopened))).toBe(false);
    reopened.setpoint.items_per_second = { numerator: 17, denominator: 7 };
    expect(isStale(saved, keyOf(reopened))).toBe(true);
});
