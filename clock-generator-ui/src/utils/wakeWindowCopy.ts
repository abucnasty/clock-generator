import type { AlwaysOnReason } from 'clock-generator/browser';
import { absurd } from 'fp-ts/function';
import { theName } from 'clock-generator/light';
import { formatNumberText } from './numberText';
import type { OwnClock, WakeWindowRow } from './wakeWindows';

/** A row the clock leaves always on, where the engine does not say why */
const ALWAYS_ON_TEXT = 'Always on: not on the clock';
const NEVER_TEXT = 'Never switched on';
const num = (value: number) => formatNumberText(value);
const plural = (count: number, one: string, many: string) => `${num(count)} ${count === 1 ? one : many}`;
const ticksText = (count: number) => plural(count, 'tick', 'ticks');
export function rowRouteText(source: string | null, sink: string | null): string {
    // each end's word and number stay together when the row wraps
    const [from, to] = [source, sink].map(end => end?.replace(' ', '\u00a0') ?? null);
    return from && to ? `${from} to ${to}` : to ? `into ${to}` : from ? `from ${from}` : '';
}

/**
 * What a row moves and between what, in words: "Iron plate: Belt 1 to Machine 2"; a drill's "Iron ore: into Machine 1".
 * `itemLabel` gives an item's game name; the screen shows the items as icons, this is for the spoken name.
 */
function alwaysOnText(reason: AlwaysOnReason | undefined, named?: string): string {
    if (reason === undefined) {
        return ALWAYS_ON_TEXT;
    }
    switch (reason.kind) {
        case 'override':
            return 'Always on: its enable rule is Always on';
        case 'loop':
            return 'Always on: it moves items between machines that feed each other in a loop, which the clock leaves running';
        case 'from-loop':
            return 'Always on: it takes from a machine in a loop, which the clock leaves running';
        case 'full-duty-cycle':
            return `Always on: its swings fill the whole window cycle (${ticksText(reason.window_cycle_ticks)}), so an enable window would never switch it off`;
        case 'no-swing':
            return 'Always on: it made no swing in the run the enable windows are read from, so the clock has no window for it';
        case 'output-witness':
            return 'Always on: this inserter supplies machines whose output inserters are timed';
        case 'chest-drill':
            return `Always on: ${chestDrillWhyText(reason.why, named)}`;
        default:
            return absurd(reason);
    }
}

/** Why nothing can time a drill into a chest */
function chestDrillWhyText(why: Extract<AlwaysOnReason, { kind: 'chest-drill' }>['why'], named?: string): string {
    // the drill or inserter by its items where the engine's names were carried: "the drill that mines iron ore"
    const drill = (number: number) => named === undefined ? `drill ${num(number)}` : theName(named);
    const inserter = (number: number) => named === undefined ? `inserter ${num(number)}` : theName(named);
    switch (why.kind) {
        case 'other-drill':
            return `${drill(why.drill_number)} fills the same chest with the same item, so the clock cannot time this drill on its own`;
        case 'filler':
            return `${inserter(why.inserter_number)} fills the same chest with the same item, so the clock cannot time this drill on its own`;
        case 'no-taker':
            return 'no inserter takes its item out of its chest, so there is nothing to time it by';
        case 'taker-without-window':
            return `${inserter(why.inserter_number)} takes its item out of its chest and has no enable window, so there is nothing to time it by`;
        case 'no-take':
            return 'no enable window takes its item out of its chest, so there is nothing to time it by';
        case 'no-room':
            return 'its chest has no room for its item';
        case 'needs-whole-period':
            return 'no enable windows shorter than the window cycle keep the inserters that take from its chest supplied';
        case 'would-cover-period':
            return 'its enable windows would cover the whole window cycle';
        case 'fallback':
            return 'the clock does not hold its rate with the fewest enable windows for it, nor with them a tick longer';
        case 'windows-did-not-hold':
            return 'its enable windows did not hold the clock';
        case 'no-window':
            return 'its Clocked rule leaves no enable window inside the window cycle';
    }
}

/** "Own clock: on 6 ticks every 400 (fuel)" */
function ownClockText(clock: OwnClock): string {
    return `Own clock: on ${ticksText(clock.window_ticks)} every ${num(clock.every_ticks)} (fuel)`;
}

/** The words that stand in for a row's bars, or null when it has bars */
export function modeText(row: Pick<WakeWindowRow, 'mode' | 'own_clock' | 'always_on_reason' | 'always_on_named'>): string | null {
    switch (row.mode) {
        case 'always-on':
            return alwaysOnText(row.always_on_reason, row.always_on_named);
        case 'never':
            return NEVER_TEXT;
        case 'own-clock':
            return row.own_clock ? ownClockText(row.own_clock) : 'Own clock (fuel)';
        case 'windows':
            return null;
    }
}
