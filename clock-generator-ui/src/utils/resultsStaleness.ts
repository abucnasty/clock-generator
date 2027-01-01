import { formatRateText } from './numberText';
import { productKindOf } from './fluids';
import { buildKeyOf, itemLabel, type ItemRef, type SetpointRate } from 'clock-generator/light';
import type { Config } from 'clock-generator/browser';
import type { TargetCounts } from './targetCounts';
import { nameInSentence } from './entityLabel';
import type { KeptBuildPicture } from './layoutBuildPicture';

/** Label of every button that copies the blueprint of clocks made for an earlier build */
export const STALE_COPY_LABEL = 'Copy old clock…';

/** Tooltip of the workflow bar's copy button while the clocks are for an earlier build */
export const STALE_COPY_TOOLTIP = 'Your build has changed since this clock was made. Generate again for a new one.';

/** Said in the Blueprint tab in place of the blueprint string while the clocks are for an earlier build */
export const STALE_BLUEPRINT_NOTE = 'The blueprint is hidden because your build has changed since it was made. Generate again for a new one.';

/** The button of the stale banner, which generates for the build as it is now */
export const STALE_GENERATE_AGAIN = 'Generate again';

/**
 * What a generation was for: the key of its config, the target recipe and rate the clocks were made for, and when the
 * generation started (ms since the epoch)
 */
export interface GeneratedFor {
    key: string;
    config?: Config;
    item: ItemRef;
    itemsPerSecond: SetpointRate;
    /** What the rate counts, when it is the item destroyed; none, the item made */
    counts?: TargetCounts;
    generatedAt: number;
    /** The picture of a build that is edited on its layout, as it was then; none for a build of the form. Kept with the clocks, it may be damaged: read it with `buildPictureOf` */
    picture?: KeptBuildPicture;
}

/**
 * The one definition of a config's key, for generations and validations: two configs with the same key are the
 * same build, whatever pasted blueprint they keep. Every edit to the form, putting a value back included, gives the key of the form as it now is.
 */
export function configKeyOf(config: Config): string {
    return buildKeyOf(config);
}

export function generatedForOf(config: Config, at: number = Date.now()): GeneratedFor {
    return {
        key: configKeyOf(config),
        config: structuredClone(config),
        item: config.setpoint.item,
        itemsPerSecond: config.setpoint.items_per_second,
        ...(config.setpoint.counts === 'destroyed' && { counts: 'destroyed' as const }),
        generatedAt: at,
    };
}

/** Whether the clocks on screen are for a build other than the one with `currentKey`. False when nothing is generated */
export function isStale(generated_for: GeneratedFor | null, current_key: string): boolean {
    return generated_for !== null && generated_for.key !== current_key;
}

/**
 * "{recipe} at {rate}/s", for the sentences that say what the clocks were made for ("iron ore at 400/s destroyed" for a
 * target that counts the item destroyed); `recipeLabel` gives the recipe's game name, which a sentence writes with its first
 * letter lower case
 */
export function generatedForText({ item, itemsPerSecond, counts }: GeneratedFor, label: (item: ItemRef) => string = itemLabel, locale?: Intl.LocalesArgument): string {
    return `${nameInSentence(label(item))} at ${formatRateText(itemsPerSecond, { product_kind: productKindOf(item), locale })}${counts === 'destroyed' ? ' destroyed' : ''}`;
}

/** "made at 14:02" for clocks made today, "made on 12 Oct" for clocks made before, in the player's own format */
export function madeAtText(at: number, now: number = Date.now(), locale?: string): string {
    const made = new Date(at);
    if (made.toDateString() === new Date(now).toDateString()) {
        return `made at ${made.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' })}`;
    }
    return `made on ${made.toLocaleDateString(locale, { day: 'numeric', month: 'short' })}`;
}

/**
 * "Items per second (240 → 200), Copies (1 → 2) and Inserter 3" as one list; a list that ends in "and 2 more changes"
 * (`buildChangesText`) is joined by commas only
 */
function changesList(changes: string[]): string {
    const last = changes[changes.length - 1] ?? '';
    if (changes.length <= 1 || / and \d+ more changes?$/.test(last)) {
        return changes.join(', ');
    }
    return `${changes.slice(0, -1).join(', ')} and ${last}`;
}

interface StaleTextOptions {
    /** Now, for whether the clocks were made today */
    now?: number;
    /** The recipe's game name */
    itemLabel?: (item: ItemRef) => string;
    locale?: string;
}

/** "{recipe} at {rate}/s, made at 14:02" */
function madeForText(generated_for: GeneratedFor, { now = Date.now(), itemLabel: label = itemLabel, locale }: StaleTextOptions): string {
    return `${generatedForText(generated_for, label, locale)}, ${madeAtText(generated_for.generatedAt, now, locale)}`;
}

/**
 * The banner over Results while the clocks are for an earlier build: what they are for, when they were made, and up to
 * three of the changes since (`buildChangesText`). The banner's own button says to generate again.
 */
export function staleResultsMessage(generated_for: GeneratedFor, changes: string[], options: StaleTextOptions = {}): string {
    const since = changes.length > 0 ? `Since then you changed ${changesList(changes)}.` : 'Your build has changed since.';
    return `These clocks are for ${madeForText(generated_for, options)}. ${since}`;
}

/** The question before the clock of an earlier build is copied, with the same changes as the banner */
export function staleCopyMessage(generated_for: GeneratedFor, changes: string[], options: StaleTextOptions = {}): string {
    const since = changes.length > 0 ? `Since then you changed ${changesList(changes)}, so` : 'Your build has changed since, so';
    return `This blueprint is for ${madeForText(generated_for, options)}. ${since} this clock may not work in your build. `
        + 'Generate again to get a clock for the build you have now.';
}
