import type { BuildModel } from "./build-model";
import type { WalkInserter, WalkItem } from "./walk-state";

/** The lists that an inserter sleeps on, as bits: that of what it takes from, that of what it puts into, and that of its belt */
const AT_SOURCE = 1;
const AT_SINK = 2;
const AT_BELT = 4;

/** A stack takes up a quarter of a tile of its lane */
const STACK_TILES = 1 / 4;

/** A machine, a container or a belt with the inserters that can sleep on its lists */
interface WakePlace {
    readonly takers: WalkInserter[];
    readonly feeders: WalkInserter[];
}

/** A belt moves on after a take until the gap is closed, or without a stop where a lane of it `flows` */
interface WakeBelt extends WakePlace {
    readonly flows: boolean;
    readonly stack: number;
    /** The ticks in which the gap of a stack closes */
    readonly stack_ticks: number;
    /** The tick from which on it stands still */
    stands_from: number;
}

/** What an inserter that looked in vain waits for: that its machine or container takes something, or items */
export type WaitsFor = "room" | "items";

/**
 * Counts the wakeups in a walk by the rule of the simulator (docs/wake-ups.md). An inserter that finds nothing to do sleeps on the
 * lists of what it waits for, also while it is switched off. The first alarm on one of them wakes it, which is one wakeup.
 * It only looks on: no hand moves otherwise because of it, and the state that a walk comes back to is without it.
 */
export class WakeCount {
    /** The wakeups so far */
    total = 0;
    private readonly places = new Map<string, WakePlace>();
    /** Each belt by its lanes, which it has in common */
    private readonly belts = new Map<string, WakeBelt>();
    /** The lists of each inserter by its place in the model, 0 where it is awake */
    private readonly lists: Uint8Array;

    constructor(model: BuildModel, inserters: readonly WalkInserter[]) {
        this.lists = new Uint8Array(model.inserters.length);
        const lanes = [...model.nodes.values()].flatMap(node => node.kind === "lane" ? [node.lane] : []);
        const by_name = new Map<string, WakeBelt>();
        for (const { key, belt, stack, tiles_per_tick } of lanes) {
            const same = by_name.get(belt) ?? {
                takers: [], feeders: [], stack, stack_ticks: STACK_TILES / tiles_per_tick, stands_from: 0,
                flows: lanes.some(it => it.belt === belt && it.item !== null && it.supply === "moving"),
            };
            by_name.set(belt, same);
            this.belts.set(key, same);
        }
        for (const key of model.nodes.keys()) this.places.set(key, this.belts.get(key) ?? { takers: [], feeders: [] });
        for (const inserter of inserters) {
            this.places.get(inserter.items[0].from)!.takers.push(inserter);
            this.places.get(inserter.items[0].to)!.feeders.push(inserter);
        }
    }

    /** Whether an inserter that finds nothing to do goes to sleep now. One without hands in the plan is left out: the simulator gives it a clock of its own. */
    canSleep(inserter: WalkInserter): boolean {
        return this.lists[inserter.index] === 0 && (inserter.windows !== null || inserter.planned > 0);
    }

    /** Puts an inserter to sleep. `sees_sink` where its machine decides too: it has taken a part of its hand, or its machine refused what is there. */
    sleep(inserter: WalkInserter, waits_for: WaitsFor, sees_sink: boolean, now: number): void {
        const [{ from, sink_machine }] = inserter.items, at_sink = sink_machine ? AT_SINK : 0;
        if (waits_for === "room") {
            this.lists[inserter.index] = AT_SINK;
        } else if (inserter.from_belt) {
            // while the belt moves it stays awake
            const { flows, stands_from } = this.belts.get(from)!;
            if (!flows && now >= stands_from) this.lists[inserter.index] = AT_BELT | at_sink;
        } else {
            this.lists[inserter.index] = AT_SOURCE | (sees_sink ? at_sink : 0);
        }
    }

    /** An inserter takes items, which it does awake. That makes room, or it sets the belt moving. */
    onTake(inserter: WalkInserter, item: WalkItem, amount: number, now: number): void {
        this.lists[inserter.index] = 0;
        const belt = this.belts.get(item.from);
        if (!belt) return this.wake(this.places.get(item.from)!.feeders, AT_SINK);
        const stacks = Math.floor(amount / belt.stack);
        if (belt.flows || stacks === 0) return;
        if (now >= belt.stands_from) this.wake(belt.takers, AT_BELT);
        belt.stands_from = Math.max(belt.stands_from, now) + stacks * belt.stack_ticks;
    }

    /** The items of an inserter arrive. Of those for a machine only fuel wakes the inserters that take from it. */
    onDrop({ to, slot }: WalkItem): void {
        if (!slot || slot.is_fuel) this.wake(this.places.get(to)!.takers, AT_SOURCE);
    }

    /** A machine begins a craft */
    onStart(machine: string): void {
        this.wake(this.places.get(machine)!.feeders, AT_SINK);
    }

    /** A machine or a drill puts a result into `place`, which can be itself */
    onResult(place: string): void {
        this.wake(this.places.get(place)!.takers, AT_SOURCE);
    }

    private wake(sleepers: readonly WalkInserter[], list: number): void {
        for (const { index } of sleepers) {
            if ((this.lists[index] & list) === 0) continue;
            this.lists[index] = 0;
            this.total++;
        }
    }
}
