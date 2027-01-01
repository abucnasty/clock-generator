import { rateText } from 'clock-generator/light';
import { describe, expect, it } from 'vitest';
import {
    TICK_DECIMALS,
    durationText,
    formatNumberText,
    itemsPerSecondHelper,
    machineNodeCraftLine,
    maxRateLabel,
    shownNumberText,
    formatRateText,
    secondsText,
    sentencePercent,
    NUMBER_FIELD_INPUT_FORMAT,
    isUneditedPrecisionLoss,
} from './numberText';

const locale = 'en-US';

describe('sentencePercent', () => {
    it('rounds percentages at the unrounded threshold', () => {
        const cases: [number, string][] = [
            [0.025, '2.5%'], [1, '100%'],
            [0.000049, 'under 0.01%'], [0.00005, '0.01%'], [0.000051, '0.01%'],
            [-0.025, 'under 0.01%'], [0, 'under 0.01%'], [-0, 'under 0.01%'],
            [NaN, 'NaN%'], [Infinity, 'Infinity%'], [-Infinity, 'under 0.01%'],
        ];
        for (const [share, text] of cases) {
            expect(sentencePercent(share)).toBe(text);
        }
    });
});

describe('formatRateText', () => {
    it('localizes decimal rates and keeps fractions intact', () => {
        expect(formatRateText(0.004, { locale: 'de-DE' })).toBe('0,004/s');
        expect(formatRateText(22.9687, { product_kind: 'fluid', locale: 'de-DE' })).toBe('22,97 fluid/s');
        expect(formatRateText({ numerator: 480, denominator: 11 }, { locale: 'de-DE' })).toBe('480/11 items/s');
    });
});

describe('formatNumberText', () => {
    it('formats rates at their requested precision', () => {
        const cases: [string, number, number | undefined, string][] = [
            ['rounds to 2 decimals by default', 22.96874920527133, undefined, '22.97'],
            ['rounds to the decimals asked for', 68.906247615814, 3, '68.906'],
            ['rounds a negative value the same', -68.906247615814, 3, '-68.906'],
            ['drops trailing zeros', 62.999999523163, undefined, '63'],
            ['drops trailing zeros', 5.2, undefined, '5.2'],
            ['drops trailing zeros', 0.9996, 3, '1'],
            ['rounds half up at the last decimal', 0.0005, 3, '0.001'],
            ['keeps a value just under the half', 0.00049999, 3, '0.0005'],
            ['does not group thousands', 12345.678, undefined, '12345.68'],
            ['gives a whole number with no decimals', 22.96874920527133, 0, '23'],
            ['gives 0 for 0', 0, undefined, '0'],
            ['gives 0 for -0', -0, undefined, '0'],
            ['gives non-finite values as they are', NaN, undefined, 'NaN'],
            ['gives non-finite values as they are', Infinity, undefined, 'Infinity'],
        ];
        for (const [, value, max_decimals, text] of cases) {
            expect(formatNumberText(value, { locale, ...(max_decimals !== undefined && { max_decimals }) })).toBe(text);
        }
    });

    it('preserves tiny nonzero rates at default and custom precision', () => {
        const cases: [number, string][] = [[0.0004, '0.0004'], [1e-7, '0.0000001'], [-0.0001, '-0.0001'], [0.004, '0.004']];
        for (const [value, text] of cases) {
            expect(formatNumberText(value, { max_decimals: 3, locale }), String(value)).toBe(text);
            expect(formatNumberText(value, { locale }), String(value)).toBe(text);
        }
    });

    it('uses the locale\'s decimal separator', () => {
        expect(formatNumberText(22.9687, { locale: 'de-DE' })).toBe('22,97');
    });
});

describe('shownNumberText', () => {
    const field = { input_value: '68.906247615814', value: 68.906247615814, max_decimals: 3, locale, focused: false };

    it('keeps typed input while focused and formats valid numbers on blur', () => {
        const cases = [
            ['what is typed while focused', { focused: true }, '68.906247615814'],
            ['the rounded value while not focused', {}, '68.906'],
            ['what is typed when the field is cleared', { value: null, input_value: '' }, ''],
            ['what is typed when the field holds no number', { value: NaN, input_value: 'abc' }, 'abc'],
            ['what is typed when the field holds no finite number', { value: Infinity, input_value: '1e400' }, '1e400'],
        ] satisfies [unknown, unknown, unknown, ...unknown[]][];
        for (const [, change, text] of cases) {
            expect(shownNumberText({ ...field, ...change })).toBe(text);
        }
    });

    it('keeps invalid input full when requested, retaining valid blurred rounding by default', () => {
        const third = { ...field, value: 0.3333333333333333, input_value: '0.3333333333333333' };
        expect(shownNumberText({ ...third, preserve_input_on_blur: true })).toBe('0.3333333333333333');
        expect(shownNumberText({ ...third, preserve_input_on_blur: false })).toBe('0.333');
        expect(shownNumberText(third)).toBe('0.333');
        expect(third.value).toBe(0.3333333333333333);
    });
});

describe('maxRateLabel', () => {
    it('rounds the maximum rate down to 2 decimals', () => {
        expect(maxRateLabel(22.96874920527133, locale)).toBe('max 22.96/s');
    });
});

describe('itemsPerSecondHelper', () => {
    it('shows a total and a share only when the output is shared', () => {
        expect(itemsPerSecondHelper(240, 11, locale)).toBe('Total for all 11 copies (21.82/s each)');
        expect(itemsPerSecondHelper(5, 0.5, locale)).toBe('Total for all 0.5 copies (10/s each)');

        expect(itemsPerSecondHelper(240, 1, locale)).toBe('Total for the build');
        expect(itemsPerSecondHelper(0, 5, locale)).toBe('Total for the build');
        expect(itemsPerSecondHelper(NaN, 2, locale)).toBe('Total for the build');
        expect(itemsPerSecondHelper(10, 0, locale)).toBe('Total for the build');
    });
});

describe('durationText', () => {
    it('gives the ticks and the seconds in one form', () => {
        expect(durationText(240, locale)).toBe('240 ticks (4\u00a0s)');
        expect(durationText(1234.5678, locale)).toBe('1234.568 ticks (20.58\u00a0s)');
        expect(durationText(1.5, locale)).toBe('1.5 ticks (0.03\u00a0s)');
    });
});

describe('secondsText', () => {
    it('includes trailing zeros when the timeline sizes its readout', () => {
        expect(secondsText(84, { locale })).toBe('1.4s');
        expect(secondsText(84, { locale, fixed_decimals: true })).toBe('1.40s');
        expect(secondsText(0, { locale, fixed_decimals: true })).toBe('0.00s');
        expect(secondsText(600, { locale: 'de-DE', fixed_decimals: true })).toBe('10,00s');
    });
});

describe('machineNodeCraftLine', () => {
    it('gives the craft ticks, rounded to the decimals Machine Facts shows them with, and the insertion limit', () => {
        expect(machineNodeCraftLine(5.2, 15, locale)).toBe('5.2t craft · insertion limit ×15');
        expect(machineNodeCraftLine(5.25, 15.5, locale)).toBe('5.25t craft · insertion limit ×15.5');
        expect(machineNodeCraftLine(5.2244897959, 15, locale)).toBe(`${formatNumberText(5.2244897959, { max_decimals: TICK_DECIMALS, locale })}t craft · insertion limit ×15`);
        expect(machineNodeCraftLine(5.2244897959, 15, locale)).toBe('5.224t craft · insertion limit ×15');
    });
});

describe('controlled NumberField precision', () => {
    it('retains precision in editable rate inputs', () => {
        for (const value of [1e-23, Number.MIN_VALUE, 0.3333333333333333, 0.0625, 68.906247615814, Number.MAX_VALUE]) {
                expect(NUMBER_FIELD_INPUT_FORMAT.maximumFractionDigits).toBe(20);
                expect(Number(new Intl.NumberFormat('en-US', NUMBER_FIELD_INPUT_FORMAT).format(value))).toBe(value);
        }
    });

    const blur = { value: 1e-23, next_value: 0, reason: 'input-blur', edited: false, custom_format: false };
    it('preserves an unedited tiny controlled value on blur', () => {
        expect(isUneditedPrecisionLoss(blur)).toBe(true);
        expect(isUneditedPrecisionLoss({ ...blur, value: Number.MIN_VALUE, min: 0 })).toBe(true);
    });

    it('leaves actual edits, steppers, clearing, normal numbers and supplied formats unchanged', () => {
        for (const change of [
            { edited: true }, { reason: 'input-change' }, { reason: 'increment-press' },
            { next_value: null }, { value: 0, next_value: 0 }, { value: 0.0625, next_value: 0.0625 },
            { value: 16, next_value: 17 }, { custom_format: true },
            { value: undefined }, { value: null }, { value: Infinity }, { value: NaN },
        ]) expect(isUneditedPrecisionLoss({ ...blur, ...change })).toBe(false);
    });

    it('does not mistake min/max clamping for precision rounding', () => {
        for (const change of [{ value: -1e-23, min: 0 }, { max: 0 }, { value: -1, min: 0 }, { value: 17, next_value: 16, max: 16 }]) {
            expect(isUneditedPrecisionLoss({ ...blur, ...change })).toBe(false);
        }
    });
});

it('can show a whole exact rate in a caption while keeping the fraction in the editor (23)', () => {
    const rate = { numerator: 3, denominator: 1 };
    expect(rateText(rate)).toBe('3/1');
    expect(rateText(rate, { whole: true })).toBe('3');
    expect(itemsPerSecondHelper(rate, 3)).toBe('1 items/s per copy');
});
