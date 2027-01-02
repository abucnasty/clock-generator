import { itemRef, type ItemRef } from 'clock-generator/light';
import { describe, expect, it } from 'vitest';
import { build, inserter, machine } from '@/test/fixtures';
import { configToFormData, formDataToConfig } from './configForm/configMapping';
import { updateOverrides } from './configForm/edits';
import type { ConfigFormData } from './configForm/formData';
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

/** A build as the page holds it: a target, a machine, and two inserters that differ */
function form(): ConfigFormData {
    return build({
        setpoint: { item: itemRef('logistic-science-pack'), items_per_second: 240, copies: 1 },
        machines: [machine(1, { recipe: { name: 'logistic-science-pack', quality: 'normal' } })],
        inserters: [inserter(1), inserter(2, { stack_size: 12 })],
    });
}

const withSetpoint = <K extends keyof ConfigFormData['setpoint']>(config: ConfigFormData, field: K, value: ConfigFormData['setpoint'][K]): ConfigFormData =>
    ({ ...config, setpoint: { ...config.setpoint, [field]: value } });
const withInserter = (config: ConfigFormData, index: number, patch: Partial<ConfigFormData['inserters'][number]>): ConfigFormData =>
    ({ ...config, inserters: config.inserters.map((row, i) => i === index ? { ...row, ...patch } : row) });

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
            ['the target rate goes from 240 to 200', (config) => withSetpoint(config, 'items_per_second', 200)],
            ['the recipe changes', (config) => withSetpoint(config, 'item', itemRef('automation-science-pack'))],
            ['a machine is added', (config) => ({ ...config, machines: [...config.machines, machine(2)] })],
            ['the inserters are reordered', (config) => ({ ...config, inserters: [config.inserters[1], config.inserters[0]] })],
            ['an override changes', (config) => updateOverrides(config, 'terminal_swing_count', 3)],
        ];
        for (const [, edit] of cases) {
            expect(isStale(generatedOf(form()), keyOf(edit(form())))).toBe(true);
        }
    });

    it('recognizes a return to the generated build', () => {
        const cases: [string, Edit][] = [
            ['an edit is put back', (config) => withSetpoint(withSetpoint(config, 'items_per_second', 200), 'items_per_second', 240)],
            ['a machine is added and removed again, since the form\'s own ids are not in the key', (config) => {
                const added = { ...config, machines: [...config.machines, machine(2, { _uuid: 'added-machine' })] };
                return { ...added, machines: added.machines.slice(0, -1) };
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
        config = withSetpoint(config, 'items_per_second', 200);
        config = withSetpoint(config, 'item', itemRef('automation-science-pack'));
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
        let original = withSetpoint(form(), 'copies', 0.0625);
        original = withInserter(original, 0, { prototype: 'stack-inserter', quality: 'normal', stack_size: undefined });
        const generated = generatedOf(original);
        const variants = [
            withSetpoint(original, 'copies', 0.5),
            withInserter(original, 0, { prototype: 'fast-inserter' }),
            withInserter(original, 0, { quality: 'legendary' }),
            withInserter(original, 0, { stack_size: 16 }),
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
