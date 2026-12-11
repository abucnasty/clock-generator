import { Cancel, CheckCircle, RemoveCircleOutline } from '@mui/icons-material';
import { Alert, AlertTitle, Box, Button, Link, Typography } from '@mui/material';
import { useEffect, useRef, type ReactNode, type RefObject } from 'react';
import type { WhyNotStable } from 'clock-generator/browser';
import type { ClockAlternativeView } from '../worker/types';
import { rateVerbs } from '../utils/targetCounts';
import {
    clockBadges,
    differenceFromRecommended,
    lossLimitText,
    makesText,
    pickNameMeaning,
    rateNotChecked,
    recoversOf,
    showsWakeUps,
    signalsText,
    statusOf,
    SUMMARY_COPY,
    wakeUpsText,
} from '../utils/clockSummary';
import { familyCopyOf, strategyNameOf } from '../utils/strategyNames';
import { BadgeChips, ClockChips } from './StrategyChips';
import { offTargetKey, RECOMMENDED_COPY, recommendationReason } from '../utils/recommendedClock';
import { sentenceFigure } from '../utils/numberText';
import { UNCLOCKED_RECOVERY_UNAVAILABLE } from '../utils/rateWarning';
import { Panel } from './Panel';
import { Disclosure } from './Disclosure';
import { RecommendedChip } from './RecommendedChip';
import { whyNotStableTitleOf } from '../utils/whyNotStable';
import { useGameNames } from '../hooks/useGameNames';
import { useJudgedStart } from '../hooks/useJudgedStart';
import type { JudgedStart } from '../utils/judgedStart';
import { whyNotStableShowsCause } from '../utils/checkedLanes';
import { DIAGNOSTICS_COPY, hasDiagnostics } from '../utils/diagnostics';
import { CauseHeadline } from './CheckedLanesView';

/** Every string of the card that is not the clock's own, in one place */
const CARD_COPY = {
    heading: 'Selected clock',
    makingFirst: 'Making the first clock…',
    wakeUps: 'Wakeups',
    signals: 'Signals',
    recovers: 'Recovery',
    detailsHeading: 'Simulation results',
    staleLine: 'These clocks are for an earlier build. Generate again for a clock for the build you have now.',
    /** The name of a selected clock with no enable windows, and the line under it: the unclocked run's rate against the setpoint */
    noClock: 'No clock',
    noClockHolds: (setpoint: string) => `No clock is necessary. The unclocked run holds the setpoint of ${setpoint}/s.`,
    noClockOver: (rate: string, off: string, setpoint: string) =>
        `The unclocked run makes ${rate}/s. That is ${off}/s more than the setpoint of ${setpoint}/s. A clock is necessary to hold the setpoint.`,
    noClockUnder: (rate: string, off: string, setpoint: string) => `The unclocked run makes ${rate}/s. That is ${off}/s less than the setpoint of ${setpoint}/s.`,
    noClockAtSetpoint: (rate: string) => `The unclocked run makes ${rate}/s, the setpoint, but it does not hold the setpoint.`,
    noClockNotChecked: 'The unclocked run was not checked, so its rate is not known.',
};

/**
 * The line under No clock: the unclocked run's rate against the setpoint, by the clock's ranking. Its rate is the
 * assessment's, which is the unclocked run's where the run was checked as built; where it was not, the line says so.
 */
function noClockLineOf(clock: ClockAlternativeView): string {
    const { ranking } = clock;
    if (rateNotChecked(clock)) return CARD_COPY.noClockNotChecked;
    const rate = clock.assessment.items_per_second;
    const setpoint = sentenceFigure(rate - ranking.rate_off_target);
    if (ranking.meets_target_rate) return CARD_COPY.noClockHolds(setpoint);
    if (offTargetKey(ranking.rate_off_target) === 0) return CARD_COPY.noClockAtSetpoint(sentenceFigure(rate));
    const off = sentenceFigure(Math.abs(ranking.rate_off_target));
    return ranking.rate_off_target > 0 ? CARD_COPY.noClockOver(sentenceFigure(rate), off, setpoint) : CARD_COPY.noClockUnder(sentenceFigure(rate), off, setpoint);
}

interface ResultSummaryCardProps {
    alternatives: ClockAlternativeView[];
    selectedIndex: number;
    /** The clock the selection rule picks; null while there are none */
    recommendedIndex: number | null;
    /** Selects the recommended clock and lets the selection follow it again */
    onSelectRecommended: () => void;
    /** Opens the Diagnostics tab of the selected clock and moves the focus there */
    onShowDiagnostics?: () => void;
    /** More clocks may still arrive, so the recommendation is the best so far */
    isGenerating: boolean;
    /** The player stopped the run, so not every clock was tried and the recommendation is not final */
    stoppedEarly?: boolean;
    /** What to warn of for the selected clock; null when nothing */
    rateWarning: string | null;
    /** Why the recommended clock does not meet goal 1 (the engine's `why_not_stable`); null when it does */
    whyNotStable?: WhyNotStable | null;
    /** The clocks are for an earlier build */
    stale: boolean;
    /** Saved build and inserter assumptions, shown inside the details disclosure; null where there are none to show */
    runAssumptions?: ReactNode;
    /** At the right of the card's title bar: Install guide */
    actions?: ReactNode;
}

/** A small, readable fact; context stays next to its value instead of filling a tile. */
function Fact({ label, value, sub, icon }: { label: string; value: string; sub?: string; icon?: ReactNode }) {
    return (
        <Box sx={{ minWidth: 0 }} data-summary-tile={label}>
            <Typography variant="body2" color="text.secondary">{label}</Typography>
            <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 0.75 }}>
                <Typography component="span" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, fontWeight: 600 }} data-tile-value>
                    {icon}{value}
                </Typography>
                {sub && <Typography component="span" variant="caption" color="text.secondary" data-tile-sub>{sub}</Typography>}
            </Box>
        </Box>
    );
}

const RECOVERS_ICON = {
    'yes': <CheckCircle fontSize="small" aria-hidden sx={{ color: 'secondary.light' }} />,
    'no': <Cancel fontSize="small" aria-hidden sx={{ color: 'warning.main' }} />,
    // not a "?": that is the help control's icon
    'not-tested': <RemoveCircleOutline fontSize="small" aria-hidden sx={{ color: 'text.secondary' }} />,
} as const;

type SelectedProps = ResultSummaryCardProps & { selected: ClockAlternativeView };

/** The link to the Diagnostics tab of the selected clock */
function SeeDiagnostics({ onClick }: { onClick: () => void }) {
    return <Link component="button" variant="body2" onClick={onClick} sx={{ verticalAlign: 'baseline' }} data-see-diagnostics="">{DIAGNOSTICS_COPY.see}</Link>;
}

/** The selected clock's name, why it is the one, and its four facts */
function ClockFacts(props: SelectedProps & { nameRef: RefObject<HTMLHeadingElement | null> }) {
    const { alternatives, selectedIndex, recommendedIndex, isGenerating, selected, nameRef } = props;
    const isRecommended = selectedIndex === recommendedIndex;
    const recommended = recommendedIndex === null ? undefined : alternatives[recommendedIndex];
    const makes = makesText(selected, selected.copies);
    const wakeUps = wakeUpsText(selected, useJudgedStart());
    const showWakeUps = showsWakeUps(selected);
    const signals = signalsText(selected);
    const recovers = recoversOf(selected);
    const { itemLabel } = useGameNames();
    const lossLimit = lossLimitText(selected, itemLabel);
    // a clock with no enable windows switches nothing: it is no clock, and the line says what the unclocked run makes
    const noWindows = selected.ranking.no_enable_windows === true;
    const recoveryDetail = noWindows && recovers.detail === SUMMARY_COPY.recoversNotTestedDetail
        ? UNCLOCKED_RECOVERY_UNAVAILABLE : recovers.detail;
    return (
        <>
            <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1.5, rowGap: 0.5, mt: 0.5, minHeight: 32 }}>
                <Typography
                    ref={nameRef}
                    component="h3"
                    variant="h6"
                    tabIndex={-1}
                    // the theme's focus ring marks it when Back to recommended or a finished run puts the focus here
                    sx={{ fontWeight: 600 }}
                    data-clock-name
                >
                    {noWindows ? CARD_COPY.noClock : strategyNameOf(selected)}
                </Typography>
                {/* how the windows were made is said in the compare table's rows, the clock selector and the install dialog */}
                {!noWindows && <ClockChips clock={selected} settingsOnly />}
                <BadgeChips badges={clockBadges(alternatives, selectedIndex)} meanings={fewestDecidersMeaning(alternatives, selectedIndex)} />
                {isRecommended && (
                    <RecommendedChip isGenerating={isGenerating} data-card-chip="" />
                )}
                {!isRecommended && recommended && (
                    <Button size="small" onClick={() => {
                        props.onSelectRecommended();
                        nameRef.current?.focus({ preventScroll: true });
                    }}>
                        {isGenerating ? RECOMMENDED_COPY.backWhileGenerating : RECOMMENDED_COPY.backToRecommended}
                    </Button>
                )}
                {/* why the clock is not stable stands on the workspace's Diagnostics tab */}
                {props.onShowDiagnostics && hasDiagnostics(selected) && (
                    <SeeDiagnostics onClick={props.onShowDiagnostics} />
                )}
            </Box>
            <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }} data-strategy-line>
                {noWindows ? noClockLineOf(selected) : familyCopyOf(selected)?.line ?? selected.label}
            </Typography>

            <Box
                sx={{
                    display: 'grid',
                    gridTemplateColumns: { xs: 'repeat(2, minmax(0, 1fr))', sm: `repeat(${showWakeUps ? 4 : 3}, minmax(0, 1fr))` },
                    columnGap: 2,
                    rowGap: 1,
                    mt: 1.5,
                }}
            >
                {/* the rate of a clock with no enable windows whose run was not checked is the planning run's: not given */}
                {!rateNotChecked(selected) && <Fact label={rateVerbs(selected.counts).title} value={makes.value} sub={makes.sub} />}
                {showWakeUps && <Fact label={CARD_COPY.wakeUps} value={wakeUps.value.replace(' a minute', '/min')} sub={wakeUps.sub} />}
                <Fact label={CARD_COPY.signals} value={signals.value.replace(' a minute', '/min')} sub={signals.sub} />
                <Fact label={CARD_COPY.recovers} value={recovers.value} icon={RECOVERS_ICON[recovers.kind]} />
            </Box>
            {/* on an Error card the reason beside the chip says it */}
            {recovers.kind !== 'yes' && !props.rateWarning && statusOf(selected).kind !== 'error' && <Typography variant="body2" sx={{ mt: 1 }} data-recovery-detail="">{recoveryDetail}</Typography>}
            {lossLimit && <Typography variant="body2" sx={{ mt: 1 }} data-loss-limit>{lossLimit}</Typography>}
        </>
    );
}

/** What the chip Fewest deciders means, by the chip's text; nothing for any other clock */
function fewestDecidersMeaning(alternatives: ClockAlternativeView[], index: number): Record<string, string> {
    const meaning = pickNameMeaning(alternatives, index);
    return meaning ? { [SUMMARY_COPY.fewestDeciders]: meaning } : {};
}

/** Why this clock is the pick, or how it differs from the pick; empty where there is no pick yet */
function reasonOf(props: SelectedProps, start: JudgedStart): string {
    const { alternatives, selectedIndex, recommendedIndex, isGenerating, selected } = props;
    const recommended = recommendedIndex === null ? undefined : alternatives[recommendedIndex];
    // the pick's reason gives its rate, which is the planning run's for a clock with no enable windows whose run was not checked
    if (selectedIndex === recommendedIndex && rateNotChecked(selected)) return '';
    return selectedIndex === recommendedIndex
        ? recommendationReason(alternatives, recommendedIndex, !isGenerating && !props.stoppedEarly, props.stoppedEarly && !isGenerating, start)
        : recommended ? [pickNameMeaning(alternatives, selectedIndex), differenceFromRecommended(selected, recommended)].filter(Boolean).join(' ') : '';
}

/**
 * The answer at the top of Results: the selected clock, its facts, and expandable context.
 * Copy stays in the sticky toolbar. While a run has no clock yet, the card says so.
 */
export function ResultSummaryCard(props: ResultSummaryCardProps) {
    const { alternatives, selectedIndex, isGenerating } = props;
    const nameRef = useRef<HTMLHeadingElement>(null);
    const judgedStart = useJudgedStart();
    const selected = alternatives[selectedIndex];

    // a generation that ends with the focus on nothing (Generate was off while it ran) leaves it on the answer
    const wasGenerating = useRef(isGenerating);
    useEffect(() => {
        const finished = wasGenerating.current && !isGenerating;
        wasGenerating.current = isGenerating;
        const name = nameRef.current;
        const lost = document.activeElement === null || document.activeElement === document.body;
        if (finished && lost && name && name.offsetParent !== null) {
            name.focus();
        }
    }, [isGenerating]);

    if (!selected && !isGenerating) {
        return null;
    }

    const recommended = props.recommendedIndex === null ? undefined : alternatives[props.recommendedIndex];
    const causeAbove = whyNotStableShowsCause(props.whyNotStable, recommended);
    const reason = selected ? reasonOf({ ...props, selected }, judgedStart) : '';
    const beltLine = selected?.beltLabel === '';
    return (
        <Panel title={CARD_COPY.heading} actions={selected ? props.actions : undefined} sx={{ '& > :last-child': { p: 1.5 } }} data-result-card="" data-build-anchor="selected-clock">
            {props.rateWarning && <Alert severity="warning" sx={{ mb: 1 }}>{props.rateWarning}</Alert>}
            {props.whyNotStable && <Alert severity="warning" sx={{ mb: 1, '& .MuiAlert-message': { minWidth: 0, flex: 1 } }} data-why-not-stable={props.whyNotStable.cause}>
                <AlertTitle>{whyNotStableTitleOf(props.whyNotStable, recommended)}</AlertTitle>
                {/* the recommended clock's loss on a shared lane: its count line in place of the note's sentences on the same loss; the rest is on Diagnostics */}
                {causeAbove && recommended?.checkedLanes?.cause
                    ? <CauseHeadline cause={recommended.checkedLanes.cause} clock={recommended} />
                    : props.whyNotStable.message}
            </Alert>}
            {props.stale && <Typography variant="body2" sx={{ mb: 1 }} data-card-stale>{CARD_COPY.staleLine}</Typography>}
            {selected ? (
                <ClockFacts {...props} selected={selected} nameRef={nameRef} />
            ) : (
                <Typography variant="body2" color="text.secondary">{CARD_COPY.makingFirst}</Typography>
            )}
            {/* which tests ran and what they found is the Diagnostics tab's graphic; a fold with no line left is not drawn */}
            {selected && (reason || props.runAssumptions || beltLine) && <Disclosure summary={CARD_COPY.detailsHeading} sx={{ mt: 1.5 }}>
                <Box sx={{ display: 'grid', gap: 1, mt: 1 }}>
                    {reason && <Typography variant="body2" data-card-reason>{reason}</Typography>}
                    {props.runAssumptions}
                    {/* only where no clocked inserter picks up from a belt: the card's Belt fact says the rest */}
                    {beltLine && <Typography variant="body2" data-belt-line>{SUMMARY_COPY.beltLineNone}</Typography>}
                </Box>
            </Disclosure>}
        </Panel>
    );
}
