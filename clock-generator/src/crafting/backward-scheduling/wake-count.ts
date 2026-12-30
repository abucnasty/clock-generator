import type { BuildModel } from "./build-model";
import type { WalkInserter, WalkItem } from "./walk-state";

/** The lists that an inserter sleeps on, as bits: that of what it takes from, that of what it puts into, and that of its belt */
const AT_SOURCE = 1;
const AT_SINK = 2;
const AT_BELT = 4;

/** The parts of a tick in which an inserter can be woken, in their order. The clock switches inserters on at the end of a tick. */
const BY_BELT = 0;
const BY_INSERTER = 1;
const BY_START = 2;
const BY_RESULT = 3;
const BY_CLOCK = 4;
const PARTS_OF_TICK = 5;

/** A stack takes up a quarter of a tile of its lane */
const STACK_TILES = 1 / 4;

/** What the inserters did at a place on a tick, with the turn of the one that acted last */
interface Move {
    at: number;
    turn: number;
}

/** A machine, a container or a belt with the inserters that can sleep on its lists */
interface WakePlace {
    readonly takers: WalkInserter[];
    readonly feeders: WalkInserter[];
    readonly taken: Move;
    readonly filled: Move;
}

/** A belt with its lanes, which moves while one of them does, or without a stop where one of them `flows` */
interface WakeBelt extends WakePlace {
    readonly flows: boolean;
    /** The tick from which on it stands still */
    stands_from: number;
}

/** A lane moves on from the tick after a take until the gap is closed */
interface WakeLane {
    readonly belt: WakeBelt;
    readonly stack: number;
    /** The ticks in which the gap of a stack closes */
    readonly stack_ticks: number;
    stands_from: number;
    /** For each inserter what is left of the stacks that it took a part of */
    readonly rests: Map<number, number[]>;
}

/** What an inserter that looked in vain waits for: that its machine or container takes something, or items */
export type WaitsFor = "room" | "items";

const newPlace = (): WakePlace => ({ takers: [], feeders: [], taken: { at: -1, turn: 0 }, filled: { at: -1, turn: 0 } });

/** Notes a move of the inserter with this turn. Of those on one tick the one that joined first acts last. */
function note(move: Move, now: number, turn: number): void {
    move.turn = move.at === now ? Math.min(move.turn, turn) : turn;
    move.at = now;
}

/**
 * How many stacks a take empties. A part of a stack leaves a rest, which is no gap, and the take of the rest is one. As in the
 * simulator's count, a part is taken from a rest of just that size that the inserter left, else from the last one with more, else
 * from a whole stack. Where the hand has room left after it, the stack was empty.
 */
function emptiedStacks({ stack, rests }: WakeLane, { index, held }: WalkInserter, { hand }: WalkItem, amount: number): number {
    const whole = Math.floor(amount / stack), part = amount % stack;
    if (part === 0) return whole;
    const left = rests.get(index) ?? [];
    rests.set(index, left);
    let at = left.lastIndexOf(part);
    if (at < 0 && held + amount < hand) {
        left.length = 0;
        return whole + 1;
    }
    if (at < 0) {
        at = left.length - 1;
        while (at >= 0 && left[at] < part) at--;
    }
    if (at < 0) left.push(stack - part);
    else if ((left[at] -= part) === 0) {
        left.splice(at, 1);
        return whole + 1;
    }
    return whole;
}

/**
 * Counts the wakeups in a walk by the rule of the simulator (docs/wake-ups.md). An inserter that finds nothing to do sleeps on the
 * lists of what it waits for, also while it is switched off. The first alarm on one of them wakes it, which is one wakeup. It looks
 * again on the next tick, so it wakes at most once in a tick. A belt gives its alarm with its first step, on the tick after the take.
 * It only looks on: no hand moves otherwise because of it, and the state that a walk comes back to is without it.
 */
export class WakeCount {
    /** The wakeups so far */
    total = 0;
    private readonly places = new Map<string, WakePlace>();
    private readonly lanes = new Map<string, WakeLane>();
    /** The belts that take their first step on the next tick */
    private starting: WakeBelt[] = [];
    /** The lists of each inserter by its place in the model, 0 where it is awake */
    private readonly lists: Uint8Array;
    /** The tick on which each inserter was woken last, and that on which it fell asleep last */
    private readonly woken_at: Int32Array;
    private readonly slept_at: Int32Array;
    /** When each inserter was woken last, by parts of a tick. The one woken last acts first in the simulator, so not always as in the walk. */
    private readonly turns: Float64Array;

    constructor(model: BuildModel, inserters: readonly WalkInserter[]) {
        const count = model.inserters.length;
        this.lists = new Uint8Array(count);
        this.woken_at = new Int32Array(count).fill(-1);
        this.slept_at = new Int32Array(count).fill(-1);
        this.turns = new Float64Array(count);
        const lanes = [...model.nodes.values()].flatMap(node => node.kind === "lane" ? [node.lane] : []);
        const belts = new Map<string, WakeBelt>();
        for (const { key, belt: name, stack, tiles_per_tick } of lanes) {
            const belt = belts.get(name) ?? {
                ...newPlace(), stands_from: 0, flows: lanes.some(it => it.belt === name && it.item !== null && it.supply === "moving"),
            };
            belts.set(name, belt);
            this.lanes.set(key, { belt, stack, stack_ticks: STACK_TILES / tiles_per_tick, stands_from: 0, rests: new Map() });
        }
        for (const key of model.nodes.keys()) this.places.set(key, this.lanes.get(key)?.belt ?? newPlace());
        for (const inserter of inserters) {
            this.places.get(inserter.items[0].from)!.takers.push(inserter);
            this.places.get(inserter.items[0].to)!.feeders.push(inserter);
        }
    }

    /** Whether an inserter that finds nothing to do goes to sleep now. One without hands in the plan is left out: the simulator gives it a clock of its own. */
    canSleep({ index, windows, planned }: WalkInserter, now: number): boolean {
        return this.lists[index] === 0 && this.woken_at[index] !== now && (windows !== null || planned > 0);
    }

    /** Puts an inserter to sleep. `sees_sink` where its machine decides too: it has taken a part of its hand, or its machine refused what is there. */
    sleep(inserter: WalkInserter, waits_for: WaitsFor, sees_sink: boolean, now: number): void {
        const { index } = inserter, [{ from, to, sink_machine }] = inserter.items, at_sink = sink_machine ? AT_SINK : 0;
        const source = this.places.get(from)!;
        let lists = AT_SOURCE | (sees_sink ? at_sink : 0);
        if (waits_for === "room") lists = AT_SINK;
        else if (inserter.from_belt) {
            // while the belt moves it stays awake
            if (this.isMoving(this.lanes.get(from)!.belt, index, now)) return;
            lists = AT_BELT | at_sink;
        }
        this.lists[index] = lists;
        this.slept_at[index] = now;
        // the walk had a move first that comes after it in the simulator
        if ((lists & AT_SINK) !== 0 && this.isBefore(this.places.get(to)!.taken, index, now)
            || (lists & AT_SOURCE) !== 0 && this.isBefore(source.filled, index, now)) this.wakeOne(index, now, BY_INSERTER);
    }

    /** The belts that an inserter emptied a stack of on the last tick begin to move */
    onTick(now: number): void {
        if (this.starting.length === 0) return;
        for (const { takers, taken } of this.starting) {
            for (const { index } of takers) {
                if ((this.lists[index] & AT_BELT) === 0) continue;
                // one that looked after the take saw the belt move and stayed awake
                if (this.slept_at[index] === now - 1 && this.turns[index] < taken.turn) this.lists[index] = 0;
                else this.wakeOne(index, now, BY_BELT);
            }
        }
        this.starting = [];
    }

    /** The clock switches an inserter on for this tick. That wakes it too, but it is counted with the signals. */
    onSwitchOn({ index }: WalkInserter, now: number): void {
        this.lists[index] = 0;
        this.turns[index] = (now - 1) * PARTS_OF_TICK + BY_CLOCK;
    }

    /** An inserter takes items, which it does awake. That makes room, or a belt closes the gap from the next tick on. */
    onTake(inserter: WalkInserter, item: WalkItem, amount: number, now: number): void {
        this.lists[inserter.index] = 0;
        const lane = this.lanes.get(item.from), turn = this.turns[inserter.index];
        if (!lane) {
            const { feeders, taken } = this.places.get(item.from)!;
            this.wakeByMove(feeders, AT_SINK, now, turn);
            note(taken, now, turn);
            return;
        }
        const { belt } = lane;
        if (belt.flows) return;
        const stacks = emptiedStacks(lane, inserter, item, amount);
        if (stacks === 0) return;
        if (now >= belt.stands_from) {
            this.starting.push(belt);
            note(belt.taken, now, turn);
        }
        lane.stands_from = Math.max(lane.stands_from, now + 1) + stacks * lane.stack_ticks;
        belt.stands_from = Math.max(belt.stands_from, lane.stands_from);
    }

    /** The items of an inserter arrive. Of those for a machine only fuel wakes the inserters that take from it. */
    onDrop({ index }: WalkInserter, { to, slot }: WalkItem, now: number): void {
        if (slot && !slot.is_fuel) return;
        const { takers, filled } = this.places.get(to)!, turn = this.turns[index];
        this.wakeByMove(takers, AT_SOURCE, now, turn);
        note(filled, now, turn);
    }

    /** A machine begins a craft */
    onStart(machine: string, now: number): void {
        this.wake(this.places.get(machine)!.feeders, AT_SINK, now, BY_START);
    }

    /** A machine or a drill puts a result into `place`, which can be itself */
    onResult(place: string, now: number): void {
        this.wake(this.places.get(place)!.takers, AT_SOURCE, now, BY_RESULT);
    }

    /** Whether an inserter looked on this tick before a move that the walk has made already */
    private isBefore({ at, turn }: Move, index: number, now: number): boolean {
        return at === now && this.turns[index] > turn;
    }

    /** Whether the belt moves when an inserter looks. A take on this tick starts it only for those that look after it. */
    private isMoving(belt: WakeBelt, index: number, now: number): boolean {
        if (belt.flows) return true;
        return now < belt.stands_from && !(this.starting.includes(belt) && this.isBefore(belt.taken, index, now));
    }

    private wakeByMove(sleepers: readonly WalkInserter[], list: number, now: number, turn: number): void {
        for (const { index } of sleepers) {
            // one that fell asleep on this tick has seen the move already where it looks after it in the simulator
            if ((this.lists[index] & list) !== 0 && !(this.slept_at[index] === now && this.turns[index] < turn)) this.wakeOne(index, now, BY_INSERTER);
        }
    }

    private wake(sleepers: readonly WalkInserter[], list: number, now: number, part: number): void {
        for (const { index } of sleepers) if ((this.lists[index] & list) !== 0) this.wakeOne(index, now, part);
    }

    private wakeOne(index: number, now: number, part: number): void {
        this.lists[index] = 0;
        this.woken_at[index] = now;
        this.turns[index] = now * PARTS_OF_TICK + part;
        this.total++;
    }
}
