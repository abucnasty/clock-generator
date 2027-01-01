import { formatNumberText } from '@/utils/numberText';

export const timesText = (value: number) => `${formatNumberText(value, { max_decimals: 3 })}×`;
export const percentText = (value: number) => `${formatNumberText(value)}%`;

/** The words of a value, null while it is not known */
export const textOr = <Value,>(value: Value | undefined, textOf: (value: Value) => string): string | null => value === undefined ? null : textOf(value);
