import { type ReactNode, useState } from 'react';
import { Box, Typography } from '@mui/material';
import {
    PRISM_1_0_PRICES,
    RANKING_MODEL,
    type PrismClockEstimate,
    type PrismCountUnit,
    type PrismDisputedPartId,
    type PrismPartId,
    type PrismPickUncertainty,
    type PrismPriceReversal,
    type PrismPriceRule,
    type PrismUnpricedItemId,
} from 'clock-generator/light';
import { Disclosure } from '@/controls/Disclosure';
import { formatNumberText } from '@/utils/numberText';
import { VISUALLY_HIDDEN } from '@/utils/visuallyHidden';
import type { ClockAlternativeView } from '@/worker/resultTypes';
import { rankOrderOf } from '../recommendedClock';
import type { ClockTableRow } from '../table/clockTable';

const MONO = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';

const PRICE_BY_ID = new Map<PrismPartId, PrismPriceRule>(PRISM_1_0_PRICES.map(rule => [rule.id, rule]));

const UNPRICED_NOTES: Partial<Record<PrismUnpricedItemId, string>> = {
    belt_wake_ups: 'Separate from belt waits',
    belt_wait_ticks: 'Separate from belt wakeups',
    part_hand_wait_ticks: 'Separate from belt waits and partial swings',
    clocked_drills: 'Distinct from decider signals',
    drill_openings: 'Distinct from decider signals',
};

const PRISM_LIMITS: readonly string[] = [
    'Prism 1.0 adds up measured costs from one computer and one game version (Factorio 2.1.21). Your computer can differ.',
    'The total compares clocks for one copy of one build. It does not predict your UPS.',
    'Not measured: clocked mining drills and drill openings (distinct from decider signals), inserters waiting with items in hand, wakeups at a container, pickups from a belt, belt wakeups, and belt waits.',
    'Missing counts are never treated as zero. Clocks with a missing estimate stay listed last in their group.',
    'The search still looks for few wakeups first (Axiom 1.0), so it can miss a clock that Prism would prefer.',
    'Axiom 1.0 is not fully benchmarked either. It counts wakeups first and puts no time on them.',
];

const BADGE_BASE = {
    display: 'inline-flex',
    alignItems: 'center',
    px: 0.55,
    py: 0.05,
    borderRadius: '3px',
    fontSize: 10.5,
    fontWeight: 600,
    lineHeight: 1.35,
    whiteSpace: 'nowrap',
} as const;

const BADGE_TONE = {
    borrowed: {
        ...BADGE_BASE,
        color: 'var(--studio-other-text)',
        bgcolor: 'color-mix(in srgb, var(--studio-other) 12%, transparent)',
        border: '1px solid color-mix(in srgb, var(--studio-other) 45%, transparent)',
    },
    unpriced: {
        ...BADGE_BASE,
        color: 'var(--studio-warning)',
        bgcolor: 'color-mix(in srgb, var(--studio-warning) 10%, transparent)',
        border: '1px solid color-mix(in srgb, var(--studio-warning) 42%, transparent)',
    },
    missing: {
        ...BADGE_BASE,
        color: 'var(--studio-danger)',
        bgcolor: 'color-mix(in srgb, var(--studio-miss) 11%, transparent)',
        border: '1px solid color-mix(in srgb, var(--studio-miss) 45%, transparent)',
    },
} as const;

const CELL_BORDER = '1px solid var(--studio-rule)';
const TABLE_SX = {
    width: '100%',
    borderCollapse: 'collapse',
    fontSize: 12.5,
    '& caption': VISUALLY_HIDDEN,
    '& th, & td': {
        py: 0.5,
        px: 0.75,
        borderBottom: CELL_BORDER,
        verticalAlign: 'top',
        textAlign: 'right',
    },
    '& thead th': {
        color: 'var(--studio-secondary)',
        fontWeight: 600,
        fontSize: 11.5,
        whiteSpace: 'nowrap',
    },
    '& thead th:first-of-type, & tbody th, & tfoot th': {
        textAlign: 'left',
        fontWeight: 500,
        color: 'var(--studio-text)',
        minWidth: 165,
    },
    '& tfoot th, & tfoot td': {
        fontWeight: 700,
        color: 'var(--studio-title)',
        borderBottom: 0,
        borderTop: '1px solid var(--studio-edge)',
    },
} as const;

const SCROLL_REGION_FOCUS_SX = {
    '&:focus-visible': { outline: '2px solid var(--studio-accent)', outlineOffset: 2, borderRadius: '4px' },
} as const;

function formatCount(
    count: number,
    id: PrismPartId | PrismUnpricedItemId,
    unit: PrismCountUnit,
    max_decimals = 2,
): string {
    const num = formatNumberText(count, { max_decimals });
    if (unit === 'count') return num;
    if (id === 'belt_wait_ticks' || id === 'part_hand_wait_ticks') return `${num} ticks/min`;
    return `${num}/min`;
}

function unpricedDecimalsFor(a: number, b: number): number {
    if (Math.abs(a - b) <= 1e-6) return 2;
    for (let decimals = 2; decimals <= 7; decimals++) {
        if (formatNumberText(a, { max_decimals: decimals }) !== formatNumberText(b, { max_decimals: decimals })) {
            return decimals;
        }
    }
    return 7;
}

function formatPriceText(price_ns: number, unit: PrismCountUnit): string {
    const num = formatNumberText(price_ns);
    return unit === 'count' ? `${num} ns/tick` : `${num} ns / 3,600`;
}

function formatNsDiff(diff: number): { text: string; color: string } {
    if (Math.abs(diff) < 1e-9) return { text: 'same', color: 'var(--studio-quiet)' };
    const sign = diff > 0 ? '+' : '−';
    return {
        text: `${sign}${formatNumberText(Math.abs(diff))}`,
        color: diff < 0 ? 'var(--studio-holds)' : 'var(--studio-warning)',
    };
}

function formatUnpricedDiff(
    diff: number,
    id: PrismUnpricedItemId,
    unit: PrismCountUnit,
    max_decimals = 2,
): { text: string; color: string } {
    if (Math.abs(diff) <= 1e-9) return { text: 'same', color: 'var(--studio-quiet)' };
    const sign = diff > 0 ? '+' : '−';
    const decimals = Math.abs(diff) < 0.01 ? Math.max(max_decimals, 7) : max_decimals;
    return {
        text: `${sign}${formatCount(Math.abs(diff), id, unit, decimals)}`,
        color: 'var(--studio-detail)',
    };
}

function formatDisputedPart(id: PrismDisputedPartId): string {
    const rule = PRICE_BY_ID.get(id);
    if (!rule || rule.alternative_price_ns === null) return id;
    return `${rule.label} (${formatNumberText(rule.price_ns)} → ${formatNumberText(rule.alternative_price_ns)} ns)`;
}

function clockLabelOf(index: number, table_rows: readonly ClockTableRow[]): { tag: string; full: string } {
    const row = table_rows.find(entry => entry.index === index);
    if (!row) return { tag: `#${index + 1}`, full: `#${index + 1}` };
    return { tag: `#${row.rank}`, full: `#${row.rank} · ${row.listed_name}` };
}

function formatReversalSentence(reversal: PrismPriceReversal, rival_label: string): string {
    const alone = new Set(reversal.alone_enough);
    const combined_only = reversal.parts.filter(part => !alone.has(part));
    const lead = formatNumberText(reversal.lead_ns);
    const worst_sign = reversal.worst_case_lead_ns < 0 ? '−' : '';
    const worst = `${worst_sign}${formatNumberText(Math.abs(reversal.worst_case_lead_ns))}`;
    const margin = `Current lead ${lead} ns/tick, worst case ${worst} ns/tick.`;
    const alone_text = reversal.alone_enough.map(formatDisputedPart).join(', ');
    const combined_text = combined_only.map(formatDisputedPart).join(', ');

    if (combined_only.length === 0) {
        if (reversal.alone_enough.length === 1) {
            return `${rival_label} could win if ${alone_text} changes. ${margin}`;
        }
        return `${rival_label} could win if any of these readings changes alone: ${alone_text}. ${margin}`;
    }
    const combined_phrase = combined_only.length === 2
        ? `these two readings change together: ${combined_text}`
        : combined_only.length >= 3
            ? `some combination of these readings changes: ${combined_text}`
            : `${combined_text} changes with another disputed reading`;
    if (reversal.alone_enough.length === 0) {
        return `${rival_label} could win if ${combined_phrase}. ${margin}`;
    }
    const alone_phrase = reversal.alone_enough.length === 1
        ? `${alone_text} changes alone`
        : `any of these readings changes alone: ${alone_text}`;
    return `${rival_label} could win if ${alone_phrase}, or if ${combined_phrase}. ${margin}`;
}

interface ComparisonTarget {
    clock: ClockAlternativeView;
    index: number;
    role: string;
}

function resolveComparison(
    selected_index: number,
    compared: ClockAlternativeView | undefined,
    compared_index: number | null | undefined,
    alternatives: readonly ClockAlternativeView[],
    table_rows: readonly ClockTableRow[],
    uncertainty: PrismPickUncertainty | null,
): ComparisonTarget | null {
    if (compared !== undefined && compared_index != null && compared_index !== selected_index) {
        return { clock: compared, index: compared_index, role: 'compared clock' };
    }
    const has_wait_pass = alternatives.some(row => row.outputSwingQualified !== undefined);
    const displayed_axiom_first = !has_wait_pass && alternatives.length > 0
        ? rankOrderOf([...alternatives], RANKING_MODEL.short_name)[0] ?? null
        : null;
    const prism_first = table_rows.find(row => row.rank === 1)?.index ?? null;
    const prism_second = table_rows.find(row => row.rank === 2)?.index ?? null;
    if (
        uncertainty?.pick_index === selected_index
        && uncertainty.unpriced_comparison_index !== null
        && uncertainty.unpriced_comparison_index !== selected_index
        && alternatives[uncertainty.unpriced_comparison_index]
    ) {
        const idx = uncertainty.unpriced_comparison_index;
        // Use only already-computed display ranks: when output-wait qualification is active,
        // the plain Axiom rank may differ from the engine's qualifying winner, so keep it neutral.
        const role = idx === displayed_axiom_first
            ? 'Axiom #1'
            : idx === prism_second
                ? 'Prism #2'
                : 'unpriced comparison';
        return {
            clock: alternatives[idx],
            index: idx,
            role,
        };
    }
    if (uncertainty && uncertainty.pick_index !== selected_index && alternatives[uncertainty.pick_index]) {
        return {
            clock: alternatives[uncertainty.pick_index],
            index: uncertainty.pick_index,
            role: uncertainty.pick_index === prism_first ? 'Prism #1' : 'unpriced comparison',
        };
    }
    if (displayed_axiom_first !== null && displayed_axiom_first !== selected_index && alternatives[displayed_axiom_first]) {
        return { clock: alternatives[displayed_axiom_first], index: displayed_axiom_first, role: 'Axiom #1' };
    }
    return null;
}

function borrowedDetailFor(estimate: PrismClockEstimate, part_id: PrismPartId): string[] {
    return estimate.borrowed
        .filter(entry => entry.part === part_id)
        .map(entry => {
            const alt = entry.alternative_price_ns !== null
                ? `, other reading: ${formatNumberText(entry.alternative_price_ns)} ns`
                : '';
            return `Borrowed for ${entry.prototype}: ${formatNumberText(entry.count_per_minute)}/min at ${formatNumberText(entry.price_ns)} ns${alt}`;
        });
}

export interface PrismCostDetailsProps {
    selected: ClockAlternativeView;
    selected_index: number;
    compared?: ClockAlternativeView;
    compared_index?: number | null;
    alternatives: readonly ClockAlternativeView[];
    table_rows: readonly ClockTableRow[];
    uncertainty: PrismPickUncertainty | null;
    /** Everything open at the full width and height, under a heading, for a dialog that scrolls as a whole */
    expanded?: boolean;
}

interface CostSectionProps {
    /** No line to unfold: the children stand there as they are */
    expanded: boolean;
    summary: string;
    open: boolean;
    onToggle(open: boolean): void;
    divided?: boolean;
    children: ReactNode;
    [data_attribute: `data-${string}`]: string | undefined;
}

function CostSection({ expanded, divided = false, children, ...disclosure }: CostSectionProps) {
    const border = divided ? { borderTop: CELL_BORDER } : undefined;
    if (expanded) return <Box sx={border}>{children}</Box>;
    return (
        <Disclosure
            {...disclosure}
            sx={{ ...border, '& summary': { fontWeight: 600, fontSize: 13, color: 'var(--studio-title)', py: 0.45 } }}
        >
            {children}
        </Disclosure>
    );
}

/**
 * Prism 1.0 cost breakdown, side-by-side comparison, uncertainty explanation and approved limits: folded and compact in
 * Results, or `expanded` in Diagnostics.
 * Reads engine estimates and uncertainty directly without starting worker work or inventing missing zeroes.
 */
export function PrismCostDetails({
    selected,
    selected_index,
    compared,
    compared_index,
    alternatives,
    table_rows,
    uncertainty,
    expanded = false,
}: PrismCostDetailsProps) {
    const [cost_open, setCostOpen] = useState(false);
    const [limits_open, setLimitsOpen] = useState(false);
    const a_estimate = selected.prism_estimate ?? null;
    const a_label = clockLabelOf(selected_index, table_rows);
    const ref = resolveComparison(selected_index, compared, compared_index, alternatives, table_rows, uncertainty);
    const ref_label = ref ? clockLabelOf(ref.index, table_rows) : null;
    const ref_estimate = ref?.clock.prism_estimate ?? null;
    const source_estimate = a_estimate ?? ref_estimate;
    const both_estimated = a_estimate !== null && ref_estimate !== null;
    const show_doubt = uncertainty !== null && uncertainty.uncertain && uncertainty.pick_index === selected_index;
    const has_price = show_doubt && uncertainty.price_uncertain;
    const has_unpriced = show_doubt && uncertainty.unpriced_differences.length > 0;
    const doubt_cause = has_price && has_unpriced ? 'both' : has_price ? 'prices' : 'unpriced';
    const max_part_ns = source_estimate ? Math.max(0, ...source_estimate.parts.map(part => part.ns_per_tick)) : 0;

    // only a part with a scroll area of its own needs a stop of the Tab key
    const scroll_tab_stop = expanded ? undefined : 0;

    return (
        <Box data-prism-details={expanded ? 'expanded' : ''} sx={{ display: 'grid', gridTemplateColumns: expanded ? 'minmax(0, 1fr)' : undefined, gap: expanded ? 1 : 0.5, mb: expanded ? 0 : 0.65, flexShrink: 0 }}>
            {expanded && <Typography variant="subtitle1" component="h3" sx={{ fontWeight: 700, color: 'var(--studio-title)' }}>Estimated cost</Typography>}
            {show_doubt && (
                <Box
                    role="note"
                    aria-label="Why Prism marks this pick uncertain"
                    data-prism-uncertainty-reasons={doubt_cause}
                    data-prism-scroll-region=""
                    tabIndex={scroll_tab_stop}
                    sx={theme => ({
                        px: 1.25,
                        py: 0.65,
                        borderRadius: '6px',
                        border: '1px solid color-mix(in srgb, var(--studio-warning) 42%, transparent)',
                        borderLeft: '3px solid var(--studio-warning)',
                        bgcolor: 'color-mix(in srgb, var(--studio-warning) 9%, transparent)',
                        ...(!expanded && { maxHeight: 'min(18vh, 130px)', overflowY: 'auto', overscrollBehavior: 'contain' }),
                        ...SCROLL_REGION_FOCUS_SX,
                        [theme.breakpoints.down('md')]: { maxHeight: 'none', overflowY: 'visible' },
                    })}
                >
                    <Typography variant="body2" sx={{ fontSize: 12.5, color: 'var(--studio-text)' }}>
                        <Box component="strong" sx={{ color: 'var(--studio-warning)' }}>Uncertain pick.</Box>{' '}
                        {has_price && has_unpriced
                            ? 'Both alternative price readings and differing unpriced work could change the order.'
                            : has_price
                                ? 'Alternative price readings could put another clock first.'
                                : 'This pick differs in work that Prism does not price.'}
                    </Typography>
                    <Box component="ul" sx={{ m: 0, mt: 0.45, pl: 2.25, display: 'grid', gap: 0.25, fontSize: 12, color: 'var(--studio-detail)' }}>
                        {has_price && uncertainty.turning_rivals.map(reversal => {
                            const rival = clockLabelOf(reversal.rival_index, table_rows);
                            return (
                                <Box component="li" key={reversal.rival_index} data-uncertainty-reason="price">
                                    {formatReversalSentence(reversal, rival.full)}
                                </Box>
                            );
                        })}
                        {has_unpriced && (
                            <Box component="li" data-uncertainty-reason="unpriced">
                                Unpriced differences against {uncertainty.unpriced_comparison_index !== null ? clockLabelOf(uncertainty.unpriced_comparison_index, table_rows).full : 'the compared clock'}:{' '}
                                {uncertainty.unpriced_differences.map((item, idx) => {
                                    const decimals = unpricedDecimalsFor(item.pick_count, item.compared_count);
                                    const diff = formatUnpricedDiff(item.pick_count - item.compared_count, item.id, item.unit, decimals);
                                    const same_text = formatCount(item.pick_count, item.id, item.unit, decimals) === formatCount(item.compared_count, item.id, item.unit, decimals);
                                    return (
                                        <span key={item.id}>
                                            {idx > 0 ? ', ' : ''}
                                            <strong>{item.label}</strong> ({formatCount(item.pick_count, item.id, item.unit, decimals)} vs {formatCount(item.compared_count, item.id, item.unit, decimals)}
                                            {same_text && diff.text !== 'same' ? `, diff ${diff.text}` : ''})
                                        </span>
                                    );
                                })}
                                .
                            </Box>
                        )}
                    </Box>
                </Box>
            )}

            <Box
                data-prism-disclosures=""
                sx={theme => ({
                    bgcolor: 'var(--studio-panel)',
                    border: '1px solid var(--studio-frame)',
                    borderRadius: '6px',
                    px: 1.25,
                    py: 0.25,
                    display: 'grid',
                    gridTemplateColumns: 'minmax(0, 1fr)',
                    ...(!expanded && { maxHeight: 'clamp(140px, 32vh, 290px)', overflowY: 'auto', overscrollBehavior: 'contain' }),
                    [theme.breakpoints.down('md')]: { maxHeight: 'none', overflowY: 'visible' },
                })}
            >
                <CostSection
                    expanded={expanded}
                    summary="Estimated cost"
                    open={cost_open}
                    onToggle={setCostOpen}
                    data-prism-cost-disclosure=""
                >
                    {(expanded || cost_open) && <Box
                        data-prism-scroll-region=""
                        role="region"
                        aria-label="Estimated cost details"
                        tabIndex={scroll_tab_stop}
                        sx={{
                            pb: 1,
                            pt: 0.35,
                            display: 'grid',
                            gap: 1.25,
                            ...SCROLL_REGION_FOCUS_SX,
                        }}
                    >
                        {source_estimate === null ? (
                            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, flexWrap: 'wrap' }}>
                                <Box component="span" data-cost-badge="missing" sx={BADGE_TONE.missing}>Missing estimate</Box>
                                <Typography variant="body2" sx={{ fontSize: 12.5, color: 'var(--studio-detail)' }}>
                                    {ref && ref_label
                                        ? `A count required by Prism is missing for both ${a_label.full} and ${ref_label.full} (${ref.role}). Missing counts are never treated as zero, so Prism lists them after estimated clocks in their group.`
                                        : `A count required by Prism is missing for ${a_label.full}. Missing counts are never treated as zero, so Prism lists this clock after estimated clocks in its group.`}
                                </Typography>
                            </Box>
                        ) : (
                            <>
                                <Typography variant="caption" sx={{ fontSize: 12, color: 'var(--studio-quiet)' }}>
                                    Estimated cost in ns/tick for one copy with its own exported clock.
                                    {ref && ref_label && ` Comparing ${a_label.full} with ${ref_label.full} (${ref.role}).`}
                                </Typography>

                                {a_estimate === null && (
                                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, flexWrap: 'wrap' }}>
                                        <Box component="span" data-cost-badge="missing" sx={BADGE_TONE.missing}>Missing estimate</Box>
                                        <Typography variant="caption" sx={{ fontSize: 12, color: 'var(--studio-detail)' }}>
                                            {a_label.full} has no estimate because a required count is missing. Missing counts are never treated as zero, so no difference is shown.
                                            {ref && ref_label && ` Available evidence for ${ref_label.full} (${ref.role}) is shown below.`}
                                        </Typography>
                                    </Box>
                                )}

                                {ref && ref_label && ref_estimate === null && (
                                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, flexWrap: 'wrap' }}>
                                        <Box component="span" data-cost-badge="missing" sx={BADGE_TONE.missing}>Missing estimate</Box>
                                        <Typography variant="caption" sx={{ fontSize: 12, color: 'var(--studio-detail)' }}>
                                            {ref_label.full} ({ref.role}) has no estimate because a required count is missing. Missing counts are never treated as zero, so no difference is shown.
                                        </Typography>
                                    </Box>
                                )}

                                <Box
                                    data-prism-table-scroller=""
                                    role="region"
                                    aria-label="Estimated cost comparison table"
                                    tabIndex={0}
                                    sx={{
                                        // holds the hidden caption, which would else stretch the dialog
                                        position: 'relative',
                                        overflowX: 'auto',
                                        ...SCROLL_REGION_FOCUS_SX,
                                    }}
                                >
                                    <Box component="table" sx={TABLE_SX}>
                                        <caption>Prism 1.0 estimated cost breakdown in ns per tick for one copy</caption>
                                        <thead>
                                            <tr>
                                                <th scope="col">Part</th>
                                                <th scope="col">{a_label.tag} ns/tick</th>
                                                {ref && ref_label && <th scope="col">{ref_label.tag} ns/tick</th>}
                                                {both_estimated && <th scope="col">Difference ({a_label.tag} − {ref_label!.tag})</th>}
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {source_estimate.parts.map(template_part => {
                                                const a_part = a_estimate?.parts.find(entry => entry.id === template_part.id);
                                                const ref_part = ref_estimate?.parts.find(entry => entry.id === template_part.id);
                                                const borrowed_here = Boolean(a_part?.borrowed) || Boolean(ref_part?.borrowed) || template_part.borrowed;
                                                const borrowed_lines = [
                                                    ...(a_estimate ? borrowedDetailFor(a_estimate, template_part.id) : []),
                                                    ...(ref_estimate && ref_label
                                                        ? borrowedDetailFor(ref_estimate, template_part.id).map(line => `${ref_label.tag}: ${line}`)
                                                        : []),
                                                ];
                                                const diff = a_part && ref_part ? formatNsDiff(a_part.ns_per_tick - ref_part.ns_per_tick) : null;
                                                const bar_value = a_part?.ns_per_tick ?? ref_part?.ns_per_tick ?? 0;
                                                const bar_width = max_part_ns > 0 ? Math.max(0, Math.min(100, (bar_value / max_part_ns) * 100)) : 0;
                                                return (
                                                    <tr key={template_part.id}>
                                                        <th scope="row">
                                                            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.6, flexWrap: 'wrap' }}>
                                                                <span>{template_part.label}</span>
                                                                {borrowed_here && (
                                                                    <Box component="span" data-cost-badge="borrowed" sx={BADGE_TONE.borrowed}>
                                                                        Borrowed
                                                                    </Box>
                                                                )}
                                                            </Box>
                                                            <Typography component="div" variant="caption" sx={{ fontSize: 11.5, color: 'var(--studio-quiet)', mt: 0.15 }}>
                                                                {a_part
                                                                    ? `${formatCount(a_part.count, a_part.id, a_part.unit)} at ${formatPriceText(a_part.price_ns, a_part.unit)}`
                                                                    : `${ref_label!.tag}: ${formatCount(ref_part!.count, ref_part!.id, ref_part!.unit)} at ${formatPriceText(ref_part!.price_ns, ref_part!.unit)}`}
                                                                {template_part.alternative_price_ns !== null && ` · other reading: ${formatNumberText(template_part.alternative_price_ns)} ns`}
                                                                {a_part && ref_part && Math.abs(ref_part.count - a_part.count) > 1e-9 && ` · ${ref_label!.tag}: ${formatCount(ref_part.count, ref_part.id, ref_part.unit)}`}
                                                            </Typography>
                                                            {borrowed_lines.map(line => (
                                                                <Typography key={line} component="div" variant="caption" sx={{ fontSize: 11, color: 'var(--studio-other-text)' }}>
                                                                    {line}
                                                                </Typography>
                                                            ))}
                                                            {bar_width > 0 && (
                                                                <Box aria-hidden="true" sx={{ height: 4, mt: 0.35, width: `${bar_width}%`, bgcolor: 'var(--studio-other)', borderRadius: '0 2px 2px 0' }} />
                                                            )}
                                                        </th>
                                                        <td style={{ fontFamily: MONO, fontVariantNumeric: 'tabular-nums', color: a_part ? undefined : 'var(--studio-danger)' }}>
                                                            {a_part ? formatNumberText(a_part.ns_per_tick) : 'Missing'}
                                                        </td>
                                                        {ref && (
                                                            <td style={{ fontFamily: MONO, fontVariantNumeric: 'tabular-nums', color: ref_part ? undefined : 'var(--studio-danger)' }}>
                                                                {ref_part ? formatNumberText(ref_part.ns_per_tick) : 'Missing'}
                                                            </td>
                                                        )}
                                                        {both_estimated && (
                                                            <td style={{ fontFamily: MONO, fontVariantNumeric: 'tabular-nums', color: diff?.color }}>
                                                                {diff?.text ?? '—'}
                                                            </td>
                                                        )}
                                                    </tr>
                                                );
                                            })}
                                        </tbody>
                                        <tfoot>
                                            {(() => {
                                                const total_diff = both_estimated ? formatNsDiff(a_estimate.ns_per_tick - ref_estimate.ns_per_tick) : null;
                                                return (
                                                    <tr>
                                                        <th scope="row">Total of priced costs (ns/tick)</th>
                                                        <td style={{ fontFamily: MONO, fontVariantNumeric: 'tabular-nums', color: a_estimate ? undefined : 'var(--studio-danger)' }}>
                                                            {a_estimate ? formatNumberText(a_estimate.ns_per_tick) : 'Missing estimate'}
                                                        </td>
                                                        {ref && (
                                                            <td style={{ fontFamily: MONO, fontVariantNumeric: 'tabular-nums', color: ref_estimate ? undefined : 'var(--studio-danger)' }}>
                                                                {ref_estimate ? formatNumberText(ref_estimate.ns_per_tick) : 'Missing estimate'}
                                                            </td>
                                                        )}
                                                        {both_estimated && (
                                                            <td style={{ fontFamily: MONO, fontVariantNumeric: 'tabular-nums', color: total_diff?.color }}>
                                                                {total_diff?.text}
                                                            </td>
                                                        )}
                                                    </tr>
                                                );
                                            })()}
                                        </tfoot>
                                    </Box>
                                </Box>

                                <Box data-prism-unpriced-section="" sx={{ display: 'grid', gap: 0.4 }}>
                                    <Typography variant="subtitle2" component="h4" sx={{ fontSize: 12.5, fontWeight: 700, color: 'var(--studio-title)' }}>
                                        Unpriced work (not in total)
                                    </Typography>
                                    <Typography variant="caption" sx={{ fontSize: 11.5, color: 'var(--studio-quiet)' }}>
                                        These items have no measured price in Prism 1.0. They are never added to the total or treated as free.
                                    </Typography>
                                    <Box
                                        data-prism-table-scroller=""
                                        role="region"
                                        aria-label="Unpriced work comparison table"
                                        tabIndex={0}
                                        sx={{
                                            // holds the hidden caption, which would else stretch the dialog
                                            position: 'relative',
                                            overflowX: 'auto',
                                            ...SCROLL_REGION_FOCUS_SX,
                                        }}
                                    >
                                        <Box component="table" sx={TABLE_SX}>
                                            <caption>Unpriced items excluded from the Prism 1.0 total</caption>
                                            <thead>
                                                <tr>
                                                    <th scope="col">Unpriced item</th>
                                                    <th scope="col">{a_label.tag}</th>
                                                    {ref && ref_label && <th scope="col">{ref_label.tag}</th>}
                                                    {both_estimated && <th scope="col">Difference</th>}
                                                    <th scope="col">Cost</th>
                                                </tr>
                                            </thead>
                                            <tbody>
                                                {source_estimate.unpriced.map(template_item => {
                                                    const a_item = a_estimate?.unpriced.find(entry => entry.id === template_item.id);
                                                    const ref_item = ref_estimate?.unpriced.find(entry => entry.id === template_item.id);
                                                    const decimals = a_item && ref_item ? unpricedDecimalsFor(a_item.count, ref_item.count) : 2;
                                                    const diff = a_item && ref_item
                                                        ? formatUnpricedDiff(a_item.count - ref_item.count, template_item.id, template_item.unit, decimals)
                                                        : null;
                                                    const note = UNPRICED_NOTES[template_item.id];
                                                    return (
                                                        <tr key={template_item.id}>
                                                            <th scope="row">
                                                                <div>{template_item.label}</div>
                                                                {note && (
                                                                    <Typography component="div" variant="caption" sx={{ fontSize: 11, color: 'var(--studio-quiet)' }}>
                                                                        {note}
                                                                    </Typography>
                                                                )}
                                                            </th>
                                                            <td style={{ fontFamily: MONO, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap', color: a_item ? undefined : 'var(--studio-danger)' }}>
                                                                {a_item ? formatCount(a_item.count, a_item.id, a_item.unit, decimals) : 'Missing'}
                                                            </td>
                                                            {ref && (
                                                                <td style={{ fontFamily: MONO, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap', color: ref_item ? undefined : 'var(--studio-danger)' }}>
                                                                    {ref_item ? formatCount(ref_item.count, ref_item.id, ref_item.unit, decimals) : 'Missing'}
                                                                </td>
                                                            )}
                                                            {both_estimated && (
                                                                <td style={{ fontFamily: MONO, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap', color: diff?.color }}>
                                                                    {diff?.text ?? '—'}
                                                                </td>
                                                            )}
                                                            <td>
                                                                <Box component="span" data-cost-badge="unpriced" sx={BADGE_TONE.unpriced}>
                                                                    Unpriced
                                                                </Box>
                                                            </td>
                                                        </tr>
                                                    );
                                                })}
                                            </tbody>
                                        </Box>
                                    </Box>
                                </Box>
                            </>
                        )}
                    </Box>}
                </CostSection>

                <CostSection
                    expanded={expanded}
                    divided
                    summary="What Prism does not know"
                    open={limits_open}
                    onToggle={setLimitsOpen}
                    data-prism-limits-disclosure=""
                >
                    {(expanded || limits_open) && <Box
                        role="region"
                        aria-label="What Prism does not know"
                        data-prism-scroll-region=""
                        tabIndex={scroll_tab_stop}
                        sx={{ pb: 0.85, pt: expanded ? 0.85 : 0.25, ...SCROLL_REGION_FOCUS_SX }}
                    >
                        {expanded && <Typography variant="subtitle2" component="h4" sx={{ fontSize: 12.5, fontWeight: 700, color: 'var(--studio-title)', mb: 0.4 }}>
                            What Prism does not know
                        </Typography>}
                        <Box
                            component="ul"
                            sx={{
                                m: 0,
                                pl: 2.25,
                                display: 'grid',
                                gap: 0.35,
                                fontSize: 12,
                                color: 'var(--studio-detail)',
                            }}
                        >
                            {PRISM_LIMITS.map(line => (
                                <li key={line}>{line}</li>
                            ))}
                        </Box>
                    </Box>}
                </CostSection>
            </Box>
        </Box>
    );
}
