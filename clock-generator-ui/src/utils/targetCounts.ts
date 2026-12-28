import type { Config } from 'clock-generator/browser';

/** What a target's rate counts: the item made and taken out of the build, or the item brought in and destroyed */
export type TargetCounts = NonNullable<Config['setpoint']['counts']>;

/** The Counts field of Target Output, its choices and its help: every text of it, in one place */
export const COUNTS_TEXT = {
    label: 'Counts',
    made: 'Items made',
    destroyed: 'Items destroyed',
    helpLabel: 'About made and destroyed',
    helpMade: 'Items made: the build makes the item and its inserters take it out.',
    helpDestroyed: 'Items destroyed: inserters bring the item into the build and a recycler destroys it, as in an ore voider. '
        + 'The rate is what they bring in. What the recycler gives back and the build puts back into it is not counted.',
} as const;

/** What a target counts; a target without `counts` counts the item made */
export function countsOf(target: Pick<Config['setpoint'], 'counts'>): TargetCounts {
    return target.counts ?? 'made';
}

/** The choices of the Counts field, the default first */
export const COUNTS_CHOICES: readonly { value: TargetCounts; label: string }[] = [
    { value: 'made', label: COUNTS_TEXT.made },
    { value: 'destroyed', label: COUNTS_TEXT.destroyed },
];

/** "Items destroyed" */
export function countsLabel(counts: TargetCounts): string {
    return COUNTS_TEXT[counts];
}

/**
 * The verb the results use for the target's rate: a target that counts the item made says what the clock makes, one that
 * counts the item destroyed says what it destroys (the build brings the item in and a recycler destroys it)
 */
export function rateVerbs(counts: TargetCounts | undefined): { title: string; third: string; base: string; ing: string } {
    return counts === 'destroyed'
        ? { title: 'Destroys', third: 'destroys', base: 'destroy', ing: 'destroying' }
        : { title: 'Makes', third: 'makes', base: 'make', ing: 'making' };
}

/**
 * How a target that counts the item destroyed says its count of swings in a row: the inserters bring the item in
 * (they are not output inserters), so what a machine is given is a number of input swings, as the clocks are named
 */
export const HANDS_TEXT = {
    /** The tile's label */
    column: 'Input swings',
} as const;

/** Advanced's forced count of swings in a row: the output swings of an output machine, or the input swings of a machine that destroys the item */
export const FORCE_TEXT = {
    made: {
        label: 'Force Output Swings',
        helpLabel: 'About Force Output Swings',
        help: ['Every clock plans exactly this swing count, the output swings in a row of each output machine, even if the clock does not hold the rate. '
                + 'Output machines of unequal speed can get unequal shares, and this count is then their average. '
                + 'If a container stands between the machines and their output inserters, the machines can make another number of swings.',
            'The output swings of a machine are divided equally among its output inserters. Each inserter\'s count may be fractional and may span several enable windows.',
            'Leave empty to let the generator pick the count, lower it until the output holds the rate, and offer other counts as clocks.'],
        field: 'Output swings in a row',
        /** What the counts of the backoff report mean */
        swing_count: 'The swing count is a number of the plan. It can differ from the output swings in a row of an output machine: if the machines have unequal speeds, '
            + 'if a container stands at the output, or if the plan has a fraction of a swing.',
        note: 'Note: Each output machine’s total output swings are divided equally among its output inserters; per-inserter counts may be fractional.',
    },
    destroyed: {
        label: 'Force Input Swings',
        helpLabel: 'About Force Input Swings',
        help: ['Every clock plans exactly this many input swings in a row for each machine that destroys the item, even if the clock does not hold the rate.',
            'The total is divided equally among the inserters that bring it in; each inserter\'s count may be fractional.',
            'Leave empty to let the generator pick the count and lower it until the clock holds the rate.'],
        field: 'Input swings in a row for each machine that destroys the item',
        swing_count: 'The swing count is a number of the plan. It can differ from the input swings in a row of a machine that destroys the item: if the machines have unequal speeds, '
            + 'or if the plan has a fraction of a swing.',
        note: 'Note: Each machine’s input swings are divided equally among the inserters that bring the item in; per-inserter counts may be fractional.',
    },
} as const;
