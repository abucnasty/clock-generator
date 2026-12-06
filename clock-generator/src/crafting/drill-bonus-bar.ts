/** A bonus bar that makes an item and keeps less than this is emptied (docs/drills.md) */
const BONUS_REMAINDER_DROPPED = 0.001;
/** A bonus bar this close below a whole mining time makes the item (docs/drills.md) */
const BONUS_WRAP_TOLERANCE = 0.0001;

/** A bonus bar a tick moves, which keeps its value where the tick leaves it */
export interface BonusBar {
    bar: number;
}

/** One tick of `bonus`: it moves by `step` and keeps what `bonusBarTick` leaves; returns the items it made */
export function moveBonusBar(bonus: BonusBar, step: number, mining_time: number): number {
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
    if (items > 0 && next < BONUS_REMAINDER_DROPPED) {
        next = 0;
    }
    bonus.bar = next;
    return items;
}
