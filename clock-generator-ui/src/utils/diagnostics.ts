import type { CheckedLanes, ClockInsight, SharedLaneCause } from 'clock-generator/browser';
import type { ClockAlternativeView } from '../worker/resultTypes';
import { insightsShown } from './checkedLanes';

/**
 * What the selected clock's workspace shows on its Diagnostics tab, and the card's way to it: every string of it and every
 * rule of what stands where, in one place
 */
export const DIAGNOSTICS_COPY = {
    tab: 'Diagnostics',
    /** The card's link, and the link of the note on why no clock is stable, to the tab */
    see: 'See diagnostics',
    /** The tab of a clock whose copies share no lane: the engine checks no lane of a build of one copy */
    oneCopy: 'A build of one copy shares no lane.',
    /** The tab of a clock of a build of less than one copy */
    noSecondCopy: 'The build has no second copy.',
    /** The tab of a clock of a result kept from before the engine checked the shared lanes */
    keptBefore: 'This clock was made before the lanes its copies share were checked. Generate again to check them.',
    /** Overview's notes of a clock whose only note is on Diagnostics: not "Nothing stands out", which says the clock holds */
    overviewNothing: 'Nothing else stands out. Diagnostics says why this clock is not stable.',
};

/** The note that says why a clock is not stable (the engine's insight `unstable`): on Diagnostics, not in Overview's notes */
const UNSTABLE_NOTE = 'unstable';

const SWINGS_OFF_THE_PLAN = 'plan-versus-clock';

/** Diagnostics gives instability and the swing comparison their own cards, outside the list of notes. */
export function notesOf(clock: Pick<ClockAlternativeView, 'insights' | 'checkedLanes'> & Partial<Pick<ClockAlternativeView, 'copies'>>) {
    const shown = insightsShown(clock);
    return {
        unstable: shown.find(insight => insight.id === UNSTABLE_NOTE),
        swings: shown.find(insight => insight.id === SWINGS_OFF_THE_PLAN),
        overview: shown.filter(insight => insight.id !== UNSTABLE_NOTE && insight.id !== SWINGS_OFF_THE_PLAN),
    };
}

/**
 * The note on why a clock is not stable as Diagnostics shows it. Of a clock whose status is Oscillates (the engine's
 * reason `oscillation`), its What goes without its first sentence, the items the long run moved a window cycle on average:
 * that is the expected output, so it reads as if the clock held it, and the chart above it shows each window cycle. What
 * follows that sentence stays, and so does Why.
 */
export function diagnosticsNoteOf(note: ClockInsight, oscillates: boolean): ClockInsight {
    // The engine and older saved clocks describe a switch between runs that the timeline no longer offers.
    if (note.id === SWINGS_OFF_THE_PLAN) return {
        ...note,
        explanation: 'The plan is the schedule used to generate the clock. The timeline shows how the exported blueprint runs.',
    };
    if (note.id !== UNSTABLE_NOTE || !oscillates) return note;
    const rest = note.what.split(/(?<=\.)\s+(?=[A-Z])/).slice(1).join(' ');
    return { ...note, what: rest };
}

/** What Diagnostics shows of a clock's shared lanes */
type LanesShown =
    | { kind: 'cause'; checked: CheckedLanes & { cause: SharedLaneCause } }
    | { kind: 'line'; checked: CheckedLanes }
    | { kind: 'sentence'; text: string };

export function lanesShownOf(clock: Pick<ClockAlternativeView, 'checkedLanes' | 'copies'>): LanesShown {
    const checked = clock.checkedLanes;
    if (checked?.cause) return { kind: 'cause', checked: { ...checked, cause: checked.cause } };
    if (checked) return { kind: 'line', checked };
    // the engine gives no checked lanes for a build of one copy; for more copies, the clock is of an engine before the check
    return { kind: 'sentence', text: clock.copies === 1 ? DIAGNOSTICS_COPY.oneCopy
        : clock.copies < 1 ? DIAGNOSTICS_COPY.noSecondCopy : DIAGNOSTICS_COPY.keptBefore };
}
