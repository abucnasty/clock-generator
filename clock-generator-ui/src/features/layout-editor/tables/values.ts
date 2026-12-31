import type { InserterFormData } from '@/utils/configForm/formData';
import { describeEnableRule } from '@/utils/enableRuleLabel';
import { formatNumberText } from '@/utils/numberText';

export const timesText = (value: number) => `${formatNumberText(value, { max_decimals: 3 })}×`;
export const percentText = (value: number) => `${formatNumberText(value)}%`;
/** When an inserter or a drill may work */
export const enabledText = (row: { overrides?: Pick<NonNullable<InserterFormData['overrides']>, 'enable_control'> }) => describeEnableRule(row.overrides?.enable_control).summary;

/** The words of a value, null while it is not known */
export const textOr = <Value,>(value: Value | undefined, textOf: (value: Value) => string): string | null => value === undefined ? null : textOf(value);
