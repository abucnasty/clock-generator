import { catalogRowOf, routerRowOf, settingChipsOf, strategyRowOf } from 'clock-generator/light';
import type {
    ClockAssessment, ClockStrategy, Selection, SettingChip, StrategyCatalogRow, StrategyRef, TuningMethod,
} from 'clock-generator/browser';
import type { ClockAlternativeView, ClockModelAssumptions } from '../worker/resultTypes';
import { outputSwingText, swingsInARowText } from './swingCounts';

/**
 * The names of the ways to make a clock (the strategies), as the user reads them: each takes its name from a real
 * practice with a similar timing problem. The engine's strategy catalog holds the words of every strategy and router
 * (name, line, definition, practice) and the chip words of the clock settings (`settingChipsOf`); this file reads them
 * and adds the line each chip has in its hover and its (i).
 */

/** What a clock needs to be named */
export interface NamedClock {
    id?: string;
    label: string;
    strategy?: ClockStrategy;
    assessment?: Pick<ClockAssessment, 'product_kind'>;
    /** The output swings of each output machine in one period: the output count of the name then agrees with the counts beside it */
    outputSwingsByMachine?: ClockAlternativeView['outputSwingsByMachine'];
    terminalSwingCount?: number;
    cycleTicks?: number;
    simulationDurationTicks?: number;
    counts?: ClockAlternativeView['counts'];
    /** The names a sentence gives the build's belts, inserters, chests and drills (the engine's entityNamesInSentence) */
    assumptions?: Pick<ClockModelAssumptions, 'entityNames'>;
}

/** A chip after the name: the tuning method and the selection of the strategy, then the settings of the clock */
interface ClockChip {
    /** 'tuning_method', 'selection', or the setting's field and value ("window_cycle:subtick_clock") */
    id: string;
    /** What the chip says; the name and the chips are joined by " · " */
    label: string;
    /** The line in its hover and its (i) */
    line: string;
}

/** The line of each value of the clock settings, in the hover of its chip and in the (i); the words of the chips are the catalog's */
const SETTING_LINES: Record<string, string> = {
    'output_count:output_swings': 'The clock plans this many output swings one after another for each output machine. The swings can start in separate enable windows.',
    'output_count:hands_brought_in': 'The clock plans this many input swings one after another for each machine that destroys the item. The swings can start in separate enable windows.',
    'shared_windows:shared_enable_windows': 'Inserters that open on the same tick share one enable window, the longest any needs. They share one decider.',
    'shared_windows:window_a_swing': 'The machine has room for more hands than the inserter needs. The inserter is enabled for one tick at each swing.',
    'shared_windows:metered_takers': 'A machine feeds two or more of the machines that make the target. Only the inserters that take from it are clocked, '
        + 'one hand each in turn. Every other inserter is always enabled.',
    'window_cycle:shorter_window_cycle': 'Made from fewer output swings in a row, so the period is shorter.',
    'window_cycle:subtick_clock': 'The clock counts the period in fractions of a tick. The build then runs at exactly your rate. '
        + 'Source: Wikipedia, "Direct digital synthesis" (the phase accumulator).',
    'window_cycle:rounded_clock': 'The same clock on a period of whole ticks. It runs fast by the percent shown.',
    'loops:loop_windows': 'The inserters in a loop of machines get enable windows. So do the inserters that take out of the loop. '
        + 'Kanban is a pull system: a card shows that a container needs more items. Source: Wikipedia, "Kanban". '
        + 'Its latch is hysteresis: the switch-on and switch-off levels differ. Source: P. K. Janert, Feedback Control for Computer Systems, pp. 41-42.',
    'loops:loop_exits_only': 'Only the inserters that take out of the loop get enable windows.',
    'drill_windows:a_tick_longer': 'The mining drills that fill a chest get enable windows a tick longer than planned.',
    'belt_pickups:room_for_a_hand_of_fuel': 'An inserter takes fuel off a belt. It has room in its enable window for one more hand.',
    'belt_pickups:counted_from_entry': 'Belt pickups are counted from the time the inserter reaches the belt.',
    'window_cycle:harmonic_window_cycle': 'An inserter fills a machine. It needs a fraction of a hand in each part of the period, such as 15/8. It plans the next whole number of hands. '
        + 'The period is cut so the output inserters move whole hands. Each swing rate is then a whole multiple of one base rate. '
        + 'A harmonic is a whole multiple of a base frequency. Source: J. O. Smith III, Spectral Audio Signal Processing, "Periodic Signals" (https://ccrma.stanford.edu/~jos/sasp/Periodic_Signals.html).',
};

/** The chip of a setting and its help. Use the label from the catalog. */
function settingChip(chip: SettingChip): ClockChip {
    const id = `${chip.field}:${chip.value}`;
    return { id, label: chip.label, line: SETTING_LINES[id] ?? '' };
}

export function strategyNameOf(clock: NamedClock): string {
    return clock.strategy ? strategyRowOf(clock.strategy).name : clock.label;
}

/** The catalog row of the clock's strategy (name, line, definition, practice); null for a clock kept before the strategy was carried */
export function familyCopyOf(clock: NamedClock): StrategyCatalogRow | null {
    return clock.strategy ? strategyRowOf(clock.strategy) : null;
}

const TUNING_METHOD_COPY: Record<TuningMethod, Omit<ClockChip, 'id'>> = {
    calculated: { label: 'calculated', line: 'Windows calculated from the build\'s numbers.' },
    observed: { label: 'observed', line: 'Windows drawn around what a simulator run of the build moves.' },
};

const SELECTION_COPY: Record<Selection, Omit<ClockChip, 'id'>> = {
    one_version: { label: 'one version', line: 'One clock is made.' },
    // the engine does not carry how many versions were made, so the chip says several
    best_of_versions: {
        label: 'best of several versions',
        line: 'Several clocks are made. The simulation keeps the one with the fewest wakeups that holds.',
    },
    found_by_search: {
        label: 'found by search',
        line: 'Windows are moved through many placements in the simulator; the best that holds is kept.',
    },
};

/** The output count with the range of the machines; null for a clock that does not carry it, whose chip has the planned count */
function outputCountLabelOf({ outputSwingsByMachine, terminalSwingCount, cycleTicks, simulationDurationTicks, assessment, counts }: NamedClock): string | null {
    return outputSwingsByMachine === undefined || terminalSwingCount === undefined ? null
        : outputSwingText({ outputSwingsByMachine, terminalSwingCount, cycleTicks, simulationDurationTicks, assessment: { product_kind: assessment?.product_kind }, counts });
}

/** The chips after the name: the tuning method (none for Coordinated Sources) and the selection, then the settings of the clock in the order of the catalog */
export function clockChipsOf(clock: NamedClock): ClockChip[] {
    const { strategy } = clock;
    if (!strategy) return [];
    const row = strategyRowOf(strategy);
    const settings = settingChipsOf(strategy.settings)
        .filter(chip => clock.assessment?.product_kind !== 'fluid' || chip.field !== 'output_count' || chip.value !== 'output_swings');
    return [
        ...(row.tuning_method === null ? [] : [{ id: 'tuning_method', ...TUNING_METHOD_COPY[row.tuning_method] }]),
        { id: 'selection', ...SELECTION_COPY[row.selection] },
        ...settings.map(settingChip).map(chip => chip.id.startsWith('output_count:') ? { ...chip, label: outputCountLabelOf(clock) ?? chip.label } : chip),
    ];
}

/** The separator between a name and its chips */
export const CHIP_SEPARATOR = ' · ';

/**
 * The whole name in one string, for a radio's label, an announcement, the install dialog, the saved pick:
 * "Takt Batches · calculated · one version · 2 output swings in a row · shared enable windows"
 */
export function fullClockName(clock: NamedClock): string {
    return [strategyNameOf(clock), ...clockChipsOf(clock).map(chip => chip.label)].join(CHIP_SEPARATOR);
}

/**
 * What sets each clock of a list apart from the others of its name, for a line after the name: the chips that not every
 * clock of the name has, without the output count, which is shown beside the name. Clocks that still read the same are
 * numbered in the order given, which is the order of their ranks. Null where the name, or the name and the output count,
 * says it all.
 */
export function distinctionsOf(by_rank: (NamedClock & Parameters<typeof outputSwingText>[0])[]): (string | null)[] {
    const clocks = by_rank.map(clock => ({
        name: strategyNameOf(clock),
        count: outputSwingText(clock),
        chips: clockChipsOf(clock).filter(chip => !chip.id.startsWith('output_count:')).map(chip => chip.label),
    }));
    const lines = clocks.map(({ name, count, chips }) => {
        const named = clocks.filter(other => other.name === name);
        const apart = chips.filter(chip => !named.every(other => other.chips.includes(chip)));
        return { apart, reads: JSON.stringify([name, count, apart]) };
    });
    return lines.map(line => {
        const same = lines.filter(other => other.reads === line.reads);
        const parts = same.length > 1 ? [...line.apart, `version ${same.indexOf(line) + 1}`] : line.apart;
        return parts.length > 0 ? parts.join(CHIP_SEPARATOR) : null;
    });
}

/**
 * The name of a clock still being made, from its task: the strategies are known from the task's id, a count of output
 * swings (`swings-6`) only by its number, as a Takt Batches or a Round-Robin Polling clock is known only after the run.
 */
export function pendingClockName(task: { id: string; label: string }): string {
    const names: Record<string, StrategyRef> = {
        'fractional': { id: 'euclidean_swings', tuning_method: 'observed' },
        'even-hands': { id: 'time_division_windows', tuning_method: 'calculated' },
        'derived': { id: 'time_study_windows', tuning_method: 'observed' },
        'uneven-output': { id: 'moved_output_swing', tuning_method: 'observed' },
        'shifted-swings': { id: 'phase_shifted_batch', tuning_method: 'observed' },
        'full-hand': { id: 'pitch_pickups', tuning_method: 'observed' },
        'primitive-grouped': { id: 'round_robin_polling', tuning_method: 'calculated' },
        'metered-takers': { id: 'round_robin_polling', tuning_method: 'calculated' },
    };
    if (task.id === 'per-branch') return routerRowOf('coordinated_sources').name;
    const known = names[task.id];
    if (known) return catalogRowOf(known).name;
    const swings = /^swings-(\d+)$/.exec(task.id);
    return swings ? swingsInARowText(Number(swings[1])) : task.label;
}
