import { exactRateUnits, fraction, rateText } from 'clock-generator/light';
import type { SetpointRate } from 'clock-generator/light';
import { copiesProblem } from './copiesProblem';

/**
 * How a number reads on the page, and the words that go with the numbers of the target output and the clocks table.
 * The one place that rounds a number for display; the stored values are never rounded.
 */

/** Decimals of a rate (items per second) */
const RATE_DECIMALS = 2;
/** Decimals of a tick count, and of the other small facts of a machine */
export const TICK_DECIMALS = 3;
/** Decimals a number field shows while it is not focused */
export const FIELD_DECIMALS = 3;

/** A share in a sentence: "2.32%", or "under 0.01%" below the unrounded threshold. */
export function sentencePercent(share: number): string {
    return share * 100 < 0.005 ? 'under 0.01%' : `${Number((share * 100).toFixed(2))}%`;
}

/** Base UI uses fraction digits for validation and significant digits for lossless controlled-value text. */
export const NUMBER_FIELD_INPUT_FORMAT: Intl.NumberFormatOptions = {
    maximumFractionDigits: 20,
    maximumSignificantDigits: 21,
    useGrouping: false,
};

/** Full precision text for a numeric input. */
export function formatNumberInput(value: number, locale?: Intl.LocalesArgument): string {
    return new Intl.NumberFormat(locale, NUMBER_FIELD_INPUT_FORMAT).format(value);
}

function normalizeLocaleDigits(text: string, locale?: Intl.LocalesArgument): string {
    const format = new Intl.NumberFormat(locale, NUMBER_FIELD_INPUT_FORMAT);
    const digits = new Map(Array.from({ length: 10 }, (_, index) => [format.format(index), String(index)]));
    return [...text].map(digit => digits.get(digit) ?? digit).join('');
}

const decimalDigits = new Map<string, string>([['〇', '0']]);
for (const system of ['０１２３４５６７８９', '٠١٢٣٤٥٦٧٨٩', '۰۱۲۳۴۵۶۷۸۹', '零一二三四五六七八九']) {
    [...system].forEach((digit, index) => decimalDigits.set(digit, String(index)));
}

/** Normalize decimal numerals and punctuation. The caller checks the complete token against its grammar. */
export function decimalInputToken(text: string, locale?: Intl.LocalesArgument): string {
    const format = new Intl.NumberFormat(locale, NUMBER_FIELD_INPUT_FORMAT);
    const decimal = format.formatToParts(0.5).find(part => part.type === 'decimal')?.value ?? '.';
    const token = [...normalizeLocaleDigits(text, locale)].map(digit => decimalDigits.get(digit) ?? digit).join('')
        .replace(/\p{Cf}/gu, '').replace(/[−－‒–—﹣]/g, '-').replace(/[＋﹢]/g, '+')
        .replace(/[٫．]/g, '.').replace(decimal, '.');
    // Arabic and fullwidth separators need complete groups of three digits.
    return /^[+-]?\d{1,3}([٬，])\d{3}(?:\1\d{3})*(?:\.\d*)?$/.test(token)
        ? token.replace(/[٬，]/g, '') : token;
}

type ReadRate = { value: SetpointRate } | { error: string };

function operand(text: string, name: string): number | string {
    const trimmed = text.trim().replace(/^0+(?=\d)/, '');
    if (!trimmed) return `Enter a ${name.toLowerCase()}.`;
    if (!/^\d+$/.test(trimmed)) return `${name} must be a whole number.`;
    if (trimmed === '0') return `${name} must be more than 0.`;
    if (trimmed.length > 16 || !Number.isSafeInteger(Number(trimmed))) return `${name} is too large.`;
    return Number(trimmed);
}

/** The rate grammar shared by setpoint and lane inputs. */
export function readRate(text: string): ReadRate {
    const parts = text.trim().split('/');
    if (parts.length > 2) return { error: 'Use one slash, as in 16/7.' };
    if (parts.length === 2) {
        const n = operand(normalizeLocaleDigits(parts[0]), 'Numerator'), d = operand(normalizeLocaleDigits(parts[1]), 'Denominator');
        if (typeof n === 'string') return { error: n };
        if (typeof d === 'string') return { error: d };
        const reduced = fraction(n, d);
        return { value: { numerator: reduced.getNumerator, denominator: reduced.getDenominator } };
    }
    const token = decimalInputToken(parts[0]);
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(token)) return { error: 'Enter a whole number, decimal or fraction.' };
    const value = Number(token);
    if (!Number.isFinite(value)) return { error: 'Enter a finite rate.' };
    return value > 0 ? { value } : { error: 'Rate must be more than 0.' };
}

/** Do not commit Base UI's blur-only precision rounding when the user has not edited a controlled value. */
export function isUneditedPrecisionLoss(args: {
    value: number | null | undefined;
    nextValue: number | null;
    reason: string;
    edited: boolean;
    customFormat: boolean;
    min?: number;
    max?: number;
}): boolean {
    const { value, nextValue, reason, edited, customFormat, min, max } = args;
    return !customFormat && reason === 'input-blur' && !edited
        && typeof value === 'number' && Number.isFinite(value)
        && (min === undefined || value >= min) && (max === undefined || value <= max)
        && nextValue !== value && nextValue === Number(value.toFixed(20));
}

interface NumberTextOptions {
    /** At most this many decimals; trailing zeros are dropped. Defaults to the decimals of a rate */
    maxDecimals?: number;
    /** Always show all decimals, including trailing zeros. */
    fixedDecimals?: boolean;
    /** Defaults to the browser's, as the number fields use */
    locale?: Intl.LocalesArgument;
    useGrouping?: boolean;
}

/**
 * `value` rounded to at most `maxDecimals` decimals, without trailing zeros or grouping ("5.2", "63", "12345.68").
 * Unless decimals are fixed, a value too small to show at those decimals is shown to 2 significant digits instead.
 */
export function formatNumberText(value: number, options: NumberTextOptions = {}): string {
    if (!Number.isFinite(value)) {
        return String(value);
    }
    if (value === 0 && !options.fixedDecimals) {
        return '0';
    }
    const maxDecimals = options.maxDecimals ?? RATE_DECIMALS;
    const useGrouping = options.useGrouping ?? false;
    const tooSmall = !options.fixedDecimals && Math.abs(value) < 0.5 * 10 ** -maxDecimals;
    const format: Intl.NumberFormatOptions = tooSmall
        ? { maximumSignificantDigits: 2, useGrouping }
        : { maximumFractionDigits: maxDecimals, minimumFractionDigits: options.fixedDecimals ? maxDecimals : 0, useGrouping };
    return new Intl.NumberFormat(options.locale, format).format(value);
}

/** The value of a rate, with exact fractions intact. */
export function formatRateValue(rate: SetpointRate, options: NumberTextOptions = {}): string {
    return typeof rate === 'number' ? formatNumberText(rate, options) : rateText(rate);
}

/** A displayed rate with its product unit when known. */
export function formatRateText(rate: SetpointRate, options: NumberTextOptions & { productKind?: 'fluid' } = {}): string {
    const exact = typeof rate !== 'number';
    const value = formatRateValue(rate, options);
    const unit = options.productKind === 'fluid' ? ' fluid/s' : exact ? ' items/s' : '/s';
    return value + unit;
}

/** Preserve the precision of supported copies, including fractions like 1/512. */
export function formatCopies(copies: number, locale?: Intl.LocalesArgument): string {
    return formatNumberText(copies, { maxDecimals: 9, locale });
}

export function copiesText(copies: number, locale?: Intl.LocalesArgument): string {
    return `${formatCopies(copies, locale)} ${copies === 1 ? 'copy' : 'copies'}`;
}

/**
 * The text a number field shows: what is typed while it is focused (the full value), the value rounded while it is not.
 * A field that is cleared or does not hold a number shows what is typed.
 */
export function shownNumberText(args: {
    focused: boolean;
    preserveInputOnBlur?: boolean;
    value: number | null;
    inputValue: string;
    maxDecimals: number;
    locale?: Intl.LocalesArgument;
}): string {
    const { focused, preserveInputOnBlur = false, value, inputValue, maxDecimals, locale } = args;
    if (focused || preserveInputOnBlur || value === null || !Number.isFinite(value)) {
        return inputValue;
    }
    return formatNumberText(value, { maxDecimals, locale });
}

/** The most a machine can make: "max 22.97/s" */
export function maxRateLabel(rate: number, locale?: Intl.LocalesArgument, productKind?: 'fluid'): string {
    return `max ${formatRateText(rate, { locale, productKind })}`;
}

/** Under Items per Second: the target is the total for every copy, and what one copy makes of it */
export function itemsPerSecondHelper(itemsPerSecond: SetpointRate, copies: number, locale?: Intl.LocalesArgument): string {
    if (typeof itemsPerSecond !== 'number') {
        if (copiesProblem(copies)) return '';
        try {
            const per_copy = exactRateUnits(itemsPerSecond, copies).copy_second;
            if (copies === 1) return 'Total for the build';
            const value = rateText({ numerator: per_copy.getNumerator, denominator: per_copy.getDenominator }, { whole: true });
            return `${value} items/s per copy`;
        } catch { return ''; }
    }
    const shared = copies !== 1 && !copiesProblem(copies) && itemsPerSecond > 0 && Number.isFinite(itemsPerSecond);
    if (!shared) {
        return 'Total for the build';
    }
    return `Total for all ${copiesText(copies, locale)} (${formatNumberText(itemsPerSecond / copies, { locale })}/s each)`;
}

export function secondsText(ticks: number, { locale, space = false, fixedDecimals }: {
    locale?: Intl.LocalesArgument;
    space?: boolean;
    fixedDecimals?: boolean;
} = {}): string {
    return `${formatNumberText(ticks / 60, { locale, fixedDecimals })}${space ? '\u00a0' : ''}s`;
}

/** A stretch of time as Results prints every one: "240 ticks (4 s)", "1.5 ticks (0.03 s)" */
export function durationText(ticks: number, locale?: Intl.LocalesArgument): string {
    return `${formatNumberText(ticks, { maxDecimals: TICK_DECIMALS, locale })} ticks (${secondsText(ticks, { locale, space: true })})`;
}

/** The diagram machine node's last line: "5.224t craft · insertion limit ×15", the ticks at the precision Machine Facts uses */
export function machineNodeCraftLine(ticksPerCraft: number, overloadMultiplier: number, locale?: Intl.LocalesArgument): string {
    const ticks = formatNumberText(ticksPerCraft, { maxDecimals: TICK_DECIMALS, locale });
    return `${ticks}t craft · insertion limit ×${formatNumberText(overloadMultiplier, { locale })}`;
}
