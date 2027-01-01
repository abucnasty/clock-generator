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
/** Decimals that print every digit of a rate, for a place that names the exact rate it sets or imports */
export const ALL_DECIMALS = 20;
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

const decimal_digits = new Map<string, string>([['〇', '0']]);
for (const system of ['０１２３４５６７８９', '٠١٢٣٤٥٦٧٨٩', '۰۱۲۳۴۵۶۷۸۹', '零一二三四五六七八九']) {
    [...system].forEach((digit, index) => decimal_digits.set(digit, String(index)));
}

/** Normalize decimal numerals and punctuation. The caller checks the complete token against its grammar. */
export function decimalInputToken(text: string, locale?: Intl.LocalesArgument): string {
    const format = new Intl.NumberFormat(locale, NUMBER_FIELD_INPUT_FORMAT);
    const decimal = format.formatToParts(0.5).find(part => part.type === 'decimal')?.value ?? '.';
    const token = [...normalizeLocaleDigits(text, locale)].map(digit => decimal_digits.get(digit) ?? digit).join('')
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
        return { value: { numerator: reduced.get_numerator, denominator: reduced.get_denominator } };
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
    next_value: number | null;
    reason: string;
    edited: boolean;
    custom_format: boolean;
    min?: number;
    max?: number;
}): boolean {
    const { value, next_value, reason, edited, custom_format, min, max } = args;
    return !custom_format && reason === 'input-blur' && !edited
        && typeof value === 'number' && Number.isFinite(value)
        && (min === undefined || value >= min) && (max === undefined || value <= max)
        && next_value !== value && next_value === Number(value.toFixed(20));
}

interface NumberTextOptions {
    /** At most this many decimals; trailing zeros are dropped. Defaults to the decimals of a rate */
    max_decimals?: number;
    /** Always show all decimals, including trailing zeros. */
    fixed_decimals?: boolean;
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
    if (value === 0 && !options.fixed_decimals) {
        return '0';
    }
    const max_decimals = options.max_decimals ?? RATE_DECIMALS;
    const use_grouping = options.useGrouping ?? false;
    const too_small = !options.fixed_decimals && Math.abs(value) < 0.5 * 10 ** -max_decimals;
    const format: Intl.NumberFormatOptions = too_small
        ? { maximumSignificantDigits: 2, useGrouping: use_grouping }
        : { maximumFractionDigits: max_decimals, minimumFractionDigits: options.fixed_decimals ? max_decimals : 0, useGrouping: use_grouping };
    return new Intl.NumberFormat(options.locale, format).format(value);
}

/** The value of a rate, with exact fractions intact. */
export function formatRateValue(rate: SetpointRate, options: NumberTextOptions = {}): string {
    return typeof rate === 'number' ? formatNumberText(rate, options) : rateText(rate);
}

/** A displayed rate with its product unit when known. */
export function formatRateText(rate: SetpointRate, options: NumberTextOptions & { product_kind?: 'fluid' } = {}): string {
    const exact = typeof rate !== 'number';
    const value = formatRateValue(rate, options);
    const unit = options.product_kind === 'fluid' ? ' fluid/s' : exact ? ' items/s' : '/s';
    return value + unit;
}

/** Preserve the precision of supported copies, including fractions like 1/512. */
export function formatCopies(copies: number, locale?: Intl.LocalesArgument): string {
    return formatNumberText(copies, { max_decimals: 9, locale });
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
    preserve_input_on_blur?: boolean;
    value: number | null;
    input_value: string;
    max_decimals: number;
    locale?: Intl.LocalesArgument;
}): string {
    const { focused, preserve_input_on_blur = false, value, input_value, max_decimals, locale } = args;
    if (focused || preserve_input_on_blur || value === null || !Number.isFinite(value)) {
        return input_value;
    }
    return formatNumberText(value, { max_decimals, locale });
}

/** Display-only nudge prevents a binary representation of 0.29 rounding down to 0.28. */
const FLOOR_EPSILON = 1e-9;

/** `rate` rounded down: to 2 decimals, or under 0.01 to 2 significant digits. 0 where it is not above 0. */
function roundedDown(rate: number): number {
    if (!(rate > 0)) return 0;
    const decimals = rate >= 0.01 ? 2 : 1 - Math.floor(Math.log10(rate));
    const scale = 10 ** decimals;
    // the nudge keeps 0.29, held as 0.28999…, at 0.29
    return Math.floor(rate * scale + FLOOR_EPSILON) / scale;
}

/** The numeric part of an upper limit, rounded down like `maxRateText`. */
export function maxRateValue(rate: number, locale?: Intl.LocalesArgument): string {
    // every digit left: rounding again would print 0.0099 as 0.01
    return formatNumberText(roundedDown(rate), { locale, max_decimals: ALL_DECIMALS });
}

/**
 * An upper limit as the page prints it: "252.65/s" for 252.656…, rounded down so that a target typed in from it is
 * never more than the machines make.
 */
export function maxRateText(rate: number, locale?: Intl.LocalesArgument, fluid = false): string {
    return `${maxRateValue(rate, locale)}${fluid ? ' fluid/s' : '/s'}`;
}

/** The most a machine can make: "max 22.96/s", rounded down like every upper limit */
export function maxRateLabel(rate: number, locale?: Intl.LocalesArgument, product_kind?: 'fluid'): string {
    return `max ${maxRateText(rate, locale, product_kind === 'fluid')}`;
}

/** The button that sets a rate, which it names with every digit: "Use 121/s" */
export function offeredRateLabel(rate: number, options: { locale?: Intl.LocalesArgument; product_kind?: 'fluid' } = {}): string {
    return `Use ${formatRateText(rate, { ...options, max_decimals: ALL_DECIMALS })}`;
}

/** Under Items per Second: the target is the total for every copy, and what one copy makes of it */
export function itemsPerSecondHelper(items_per_second: SetpointRate, copies: number, locale?: Intl.LocalesArgument): string {
    if (typeof items_per_second !== 'number') {
        if (copiesProblem(copies)) return '';
        try {
            const per_copy = exactRateUnits(items_per_second, copies).copy_second;
            if (copies === 1) return 'Total for the build';
            const value = rateText({ numerator: per_copy.get_numerator, denominator: per_copy.get_denominator }, { whole: true });
            return `${value} items/s per copy`;
        } catch { return ''; }
    }
    const shared = copies !== 1 && !copiesProblem(copies) && items_per_second > 0 && Number.isFinite(items_per_second);
    if (!shared) {
        return 'Total for the build';
    }
    return `Total for all ${copiesText(copies, locale)} (${formatNumberText(items_per_second / copies, { locale })}/s each)`;
}

export function secondsText(ticks: number, { locale, space = false, fixed_decimals }: {
    locale?: Intl.LocalesArgument;
    space?: boolean;
    fixed_decimals?: boolean;
} = {}): string {
    return `${formatNumberText(ticks / 60, { locale, fixed_decimals })}${space ? '\u00a0' : ''}s`;
}

/** A stretch of time as Results prints every one: "240 ticks (4 s)", "1.5 ticks (0.03 s)" */
export function durationText(ticks: number, locale?: Intl.LocalesArgument): string {
    return `${formatNumberText(ticks, { max_decimals: TICK_DECIMALS, locale })} ticks (${secondsText(ticks, { locale, space: true })})`;
}

/** The diagram machine node's last line: "5.224t craft · insertion limit ×15", the ticks at the precision Machine Facts uses */
export function machineNodeCraftLine(ticks_per_craft: number, overload_multiplier: number, locale?: Intl.LocalesArgument): string {
    const ticks = formatNumberText(ticks_per_craft, { max_decimals: TICK_DECIMALS, locale });
    return `${ticks}t craft · insertion limit ×${formatNumberText(overload_multiplier, { locale })}`;
}
