import type {OrderArm, OrderCell} from "./order-cases";

/**
 * The order in which the inserters at one container act, as a rule that is written down here and not in the simulator. It
 * gives the rows of a cell without a drill: the container's items and each hand, before the update of each tick.
 * The game keeps the inserters that are awake in one order. One that waits at the container leaves it. A take tells those
 * that wait for space and a drop those that wait for items, and they act from the next tick on.
 */
export interface Rule {
    /** Of those a take or drop wakes, who acts first */
    first: "longest asleep" | "last asleep" | "longest asleep, a tie to the last built" | "longest asleep, a tie to the first built";
    /** Who wakes: all, the first of them alone, or as many as find room or items */
    wakes: "all" | "one" | "served";
    /** Where they, and an inserter that a circuit switches on, stand beside those that are awake: before them, after them, or where they were built */
    joins: "front" | "back" | "as built";
    /** Whether an inserter that a script sets free joins at the front too, or stays where it is */
    set_free: "front" | "stays";
}

/** The rule that gives every recorded row */
export const GAME: Rule = {first: "longest asleep", wakes: "all", joins: "front", set_free: "front"};

/** Updates from one side to the other, with a hand that does not wait in between */
const SWING = {legendary: 4, rare: 7, normal: 12}, PLAIN_SWING = 35;

interface Hand {id: string; arm: OrderArm; built: number; swing: number; items: number; loaded: boolean; next: number; asleep?: [tick: number, turn: number]}

function woken(waiting: Hand[], rule: Rule, amount: number): Hand[] {
    const tie = {"longest asleep, a tie to the last built": -1, "longest asleep, a tie to the first built": 1}[rule.first as string];
    const order = waiting.sort((a, b) => a.asleep![0] - b.asleep![0] || (tie ? tie * (a.built - b.built) : a.asleep![1] - b.asleep![1]));
    if (rule.first === "last asleep") order.reverse();
    if (rule.wakes === "one") return order.slice(0, 1);
    if (rule.wakes === "all") return order;
    let left = amount;
    return order.filter(({arm, items}) => {
        const served = left > 0;
        if (served) left -= arm.role === "load" ? items : arm.stack - items;
        return served;
    });
}

export function rowsByRule(cell: OrderCell, rule: Rule, to: number): number[][] {
    const hands = cell.built.map((id, built): Hand => {
        const arm = cell.arms[id], swing = arm.prototype === "inserter" ? PLAIN_SWING : SWING[arm.quality ?? "legendary"], items = arm.hand ?? 0;
        // a hand that is given items sets out in the first tick with power, or when it is set free
        return {id, arm, built, swing, items, loaded: items > 0, next: items > 0 ? (arm.held ?? 1) + swing - 1 : arm.held ?? 1};
    });
    const size = cell.contents, room = () => (size > 0 ? size : Infinity) - contents;
    const join = (order: Hand[], some: Hand[], where: Rule["joins"]) => some.length === 0 ? order
        : where === "front" ? [...some, ...order] : where === "back" ? [...order, ...some] : [...order, ...some].sort((a, b) => b.built - a.built);
    let contents = cell.contents, awake = [...hands].reverse(), told: Hand[] = [];
    const rows: number[][] = [];
    for (let t = 0; t <= to; t++) {
        rows.push([contents, ...hands.map(({items}) => items)]);
        for (const hand of hands) {
            const {switched} = hand.arm, others = awake.filter(other => other !== hand);
            if (switched?.off === t) {awake = others; hand.asleep = undefined;}
            if (switched?.on === t) awake = join(others, [hand], rule.joins);
        }
        awake = join(awake, told, rule.joins);
        told = [];
        if (rule.set_free === "front") for (const hand of hands) if (hand.arm.held === t) awake = [hand, ...awake.filter(other => other !== hand)];
        for (const [turn, hand] of [...awake].entries()) {
            if (t < hand.next) continue;
            const before = contents, loads = hand.arm.role === "load";
            if (hand.loaded) {
                const put = loads ? Math.min(hand.items, room()) : hand.items;
                if (loads) contents += put;
                hand.items -= put;
            } else if (!loads || room() > 0) {
                const taken = Math.min(hand.arm.stack - hand.items, loads ? Infinity : contents);
                if (!loads) contents -= taken;
                hand.items += taken;
            }
            if (hand.items === (hand.loaded ? 0 : hand.arm.stack)) {
                hand.loaded = !hand.loaded;
                hand.next = t + hand.swing;
            } else {
                hand.asleep = [t, turn];
                awake = awake.filter(other => other !== hand);
            }
            if (contents === before) continue;
            const waiting = hands.filter(other => other !== hand && other.asleep && other.arm.role === (contents < before ? "load" : "take"));
            for (const other of woken(waiting, rule, contents < before ? room() : contents)) {
                other.asleep = undefined;
                told.push(other);
            }
        }
    }
    return rows;
}
