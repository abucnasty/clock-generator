import {
    PRISM_RANKING_MODEL,
    RANKING_MODEL,
    RANKING_MODELS,
    type PrismPickUncertainty,
    type RankingModelId,
} from 'clock-generator/light';
import type { ClockAlternativeView } from '@/worker/resultTypes';
import { formatNumberText } from '@/utils/numberText';

/** Ordered list of published ranking model identifiers offered by the selector (Axiom first). */
export const RANKING_MODEL_OPTIONS: readonly RankingModelId[] = RANKING_MODELS.map(model => model.short_name);

export function rankingModelLabel(model: RankingModelId): string {
    return model === PRISM_RANKING_MODEL.short_name
        ? `${PRISM_RANKING_MODEL.name} (experimental)`
        : RANKING_MODEL.name;
}

/** One-line model rule and UPS limitation shown directly under the ranking model selector. */
export function rankingModelNote(model: RankingModelId): string {
    return model === PRISM_RANKING_MODEL.short_name
        ? 'Lowest estimated game time first. The estimate compares clocks and does not predict your UPS.'
        : 'Fewest wakeups first.';
}

export function prismEstimateText(clock: Pick<ClockAlternativeView, 'prism_estimate'>): string {
    return clock.prism_estimate == null
        ? 'No estimate'
        : `${formatNumberText(clock.prism_estimate.ns_per_tick)} ns/tick`;
}

export function prismEstimateAriaText(clock: Pick<ClockAlternativeView, 'prism_estimate'>): string {
    return clock.prism_estimate == null
        ? 'no estimate'
        : `estimated ${formatNumberText(clock.prism_estimate.ns_per_tick)} nanoseconds per tick`;
}

export type UncertaintyCause = 'prices' | 'unpriced' | 'both';

export interface PrismUncertaintyDisplay {
    cause: UncertaintyCause;
    rail_label: string;
    header_text: string;
    aria_text: string;
}

/** Distinguish price-reading uncertainty, unpriced-work differences, or both for Prism's first clock. */
export function prismUncertaintyDisplayOf(
    uncertainty: PrismPickUncertainty | null | undefined,
    index: number,
): PrismUncertaintyDisplay | null {
    if (!uncertainty || !uncertainty.uncertain || uncertainty.pick_index !== index) return null;
    const has_price = uncertainty.price_uncertain;
    const has_unpriced = uncertainty.unpriced_differences.length > 0;
    if (!has_price && !has_unpriced) return null;
    if (has_price && has_unpriced) {
        return {
            cause: 'both',
            rail_label: 'Uncertain · price readings and unpriced work',
            header_text: 'Uncertain: other price readings could put another clock first, and it differs in unpriced work.',
            aria_text: 'uncertain because other price readings could put another clock first and it differs in unpriced work',
        };
    }
    if (has_price) {
        return {
            cause: 'prices',
            rail_label: 'Uncertain · price readings',
            header_text: 'Uncertain: other price readings could put another clock first.',
            aria_text: 'uncertain because other price readings could put another clock first',
        };
    }
    return {
        cause: 'unpriced',
        rail_label: 'Uncertain · unpriced work',
        header_text: 'Uncertain: differs in unpriced work.',
        aria_text: 'uncertain because it differs in unpriced work',
    };
}

export type LongerCheckStatusKind = 'unchecked' | 'passed' | 'unstable' | 'no-answer';

export const LONGER_CHECK_TONE: Record<LongerCheckStatusKind, { color: string; bg: string; border: string }> = {
    passed: { color: 'var(--studio-holds)', bg: 'color-mix(in srgb, var(--studio-success) 12%, transparent)', border: 'color-mix(in srgb, var(--studio-success) 45%, transparent)' },
    unstable: { color: 'var(--studio-danger)', bg: 'color-mix(in srgb, var(--studio-miss) 12%, transparent)', border: 'color-mix(in srgb, var(--studio-miss) 48%, transparent)' },
    'no-answer': { color: 'var(--studio-warning)', bg: 'color-mix(in srgb, var(--studio-warning) 12%, transparent)', border: 'color-mix(in srgb, var(--studio-warning) 50%, transparent)' },
    unchecked: { color: 'var(--studio-secondary)', bg: 'color-mix(in srgb, var(--studio-quiet) 10%, transparent)', border: 'color-mix(in srgb, var(--studio-quiet) 38%, transparent)' },
};

export interface LongerCheckDisplay {
    kind: LongerCheckStatusKind;
    rail_label: string;
    header_label: string;
    detail: string;
    aria_text: string;
}

/** Explicit longer stability check status for the list and selected clock header. */
export function longerCheckDisplayOf(
    clock: Pick<ClockAlternativeView, 'longer_check' | 'assessment'>,
): LongerCheckDisplay | null {
    const outcome = clock.longer_check ?? clock.assessment?.longer_run;
    if (outcome === undefined) return null;
    switch (outcome.answer) {
        case 'holds':
            return {
                kind: 'passed',
                rail_label: 'Longer check: passed',
                header_label: 'Longer check: passed',
                detail: 'Passed the longer stability check.',
                aria_text: 'passed longer stability check',
            };
        case 'falls_short':
            return {
                kind: 'unstable',
                rail_label: 'Longer check: unstable',
                header_label: 'Longer check: unstable',
                detail: 'Fell short in the longer stability check.',
                aria_text: 'unstable in longer stability check',
            };
        case 'none':
            return {
                kind: 'no-answer',
                rail_label: 'Longer check: no answer',
                header_label: 'Longer check: no answer',
                detail: 'The longer stability check gave no answer.',
                aria_text: 'longer stability check gave no answer',
            };
        case 'unchecked':
            return {
                kind: 'unchecked',
                rail_label: 'Not checked',
                header_label: 'Longer check: not checked',
                detail: 'Longer stability check not run.',
                aria_text: 'longer stability check not run',
            };
    }
}
