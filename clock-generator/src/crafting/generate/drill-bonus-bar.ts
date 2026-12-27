/** A bonus bar that makes an item and keeps this or less is emptied (docs/drills.md) */
const BONUS_REMAINDER_DROPPED = 0.001;
/** A bonus bar this close below a whole mining time makes the item (docs/drills.md) */
const BONUS_WRAP_TOLERANCE = 0.0001;

/** A drill's mining bar or bonus bar: a tick moves it, and it keeps its value where the tick leaves it */
export interface ProgressBar {
    bar: number;
}

/** One tick of `mining`, which moves by `step` and has no tolerance; returns the items it made */
export function moveMiningBar(mining: ProgressBar, step: number, mining_time: number): number {
    let items = 0;
    mining.bar += step;
    while (mining.bar >= mining_time) {
        mining.bar -= mining_time;
        items++;
    }
    return items;
}

/** One tick of `bonus`: it moves by `step` and keeps what `bonusBarTick` leaves; returns the items it made */
export function moveBonusBar(bonus: ProgressBar, step: number, mining_time: number): number {
    let next = bonus.bar + step;
    let items = 0;
    if (next >= 2 * mining_time) {
        const units = next / mining_time;
        items = Math.floor(units);
        next = units - items;
    } else if (next >= mining_time) {
        next -= mining_time;
        items = 1;
    }
    while (next >= mining_time - BONUS_WRAP_TOLERANCE) {
        next -= mining_time;
        items += 1;
    }
    if (items > 0 && next <= BONUS_REMAINDER_DROPPED) {
        next = 0;
    }
    bonus.bar = next;
    return items;
}
