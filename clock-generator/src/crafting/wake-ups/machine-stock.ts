import { sameItem, type ItemRef } from "../../data/item-ref";

export interface ItemStockSeries {
    item: ItemRef;
    series: number[];
}

export function stockSeriesOf(stock: readonly ItemStockSeries[] | undefined, item: ItemRef): number[] | undefined {
    return stock?.find(entry => sameItem(entry.item, item))?.series;
}

/** What one machine held after each tick of a run */
export interface MachineStockSeries {
    machine_id: string;
    recipe: string;
    /** Ingredients inside, by item, per tick */
    inputs: ItemStockSeries[];
    /** Products in the output, by item, per tick */
    outputs: ItemStockSeries[];
    /** Items in the fuel slot per tick; absent for a machine that burns no fuel */
    fuel?: number[];
    status: string[];
    /** Crafts finished and productivity bars paid out so far, per tick, as the game counts `products_finished` */
    products_finished: number[];
    /** Crafts started so far, per tick: the times the machine took the ingredients of a craft (the simulator's true starts) */
    crafts_started: number[];
    /** Cumulative fluid production after each tick, for a fluid producer. */
    fluid_produced?: number[];
    /**
     * Results placed so far where inserters take them, per tick, for a machine that places its results itself (its
     * result target, else its own output); absent for any other machine
     */
    results_placed?: number[];
    /**
     * For a machine that burns fuel: fuel items its burner took so far, and drops of fuel
     * hands put in so far, per tick (what alarms its input and its output list, crafting/wake-ups/wake-ups.ts); absent otherwise
     */
    fuel_taken?: number[];
    fuel_put_in?: number[];
    /** The crafting bar and the bonus (productivity) bar of the machine per tick, in 0 to 1 and to four decimals as the recorder writes them */
    crafting_progress: number[];
    bonus_progress: number[];
}

/** What one inserter held in its hand after each tick of a run */
export interface InserterHandSeries {
    inserter_id: string;
    held: number[];
    /** The item in the hand per tick, null while it is empty */
    held_item: (ItemRef | null)[];
    status: string[];
    /** The state the game would show for it, per tick, as the recorder writes it */
    factorio_state: string[];
    /**
     * Per tick, whether its phase after the tick is the pickup (status PICKUP): it has taken what it found at its source
     * and has not begun the swing. What the crafts that join a grab are read from (inserter-counters.ts). Not recorded
     * in "hands"; empty there, and absent from a stock made by hand.
     */
    at_pickup?: boolean[];
    /**
     * For an inserter that drops on a belt, read by the wake-up rule "kept-lists" (wake-ups.ts): in each tick its
     * hand rose, whether the lane had room for a stack at its drop spot then (`HandDropPort.roomForStack`), which decides
     * whether a part hand goes to sleep; true in every other tick. Absent where not recorded.
     */
    drop_room?: boolean[];
    /**
     * For an inserter that takes from a container drills drop into: the items they put in so far, per tick, whose rises wake
     * it (wake-ups.ts). Absent for any other inserter, and where not recorded.
     */
    drill_drops?: number[];
    /** The same for an inserter that puts into such a container */
    sink_drill_drops?: number[];
    /**
     * For an inserter that takes from a container and puts into a car, a tank, a wagon or a rocket silo: per tick, whether its
     * hand is empty and that one has no room for anything it carries, so that it waits there for room (wake-ups.ts). Absent
     * for any other inserter, and where not recorded.
     */
    waits_for_room?: boolean[];
    /**
     * The place of its decider in the order the deciders were built, 0 the first, as the run had it (`decider_build_order` of its
     * enable control): of two inserters switched on in one tick the simulator updates the one whose decider was built last
     * first. The game goes by the wires, the one wired last to its decider first, and the recorder wires decider by decider. Absent for
     * one without a decider, or where its place is not known, and where not recorded.
     */
    decider_build_order?: number;
    /**
     * Its place among the members of the simulator's update list, for one that a clock switches on: where the simulator does not sort the
     * switch-ons of a tick by their deciders, it updates the one with the later place first. Absent where not recorded.
     */
    scheduler_place?: number;
}

/**
 * How much of the stock a run records, by what is going to read it:
 * - "full": every series of every machine and inserter;
 * - "loop-windows": what the windows of a loop's inserters are read from (`loopInserterWindows`) and the levels below
 *   read: the item in every inserter's hand, and what every machine's output held;
 * - "wake-ups": what the wake-ups of a run (`wakeUpsOfStock`), the counters beside them (`countersOfStock`) and the verdict
 *   of a long run read: the hands of every inserter, the state the game shows for it and whether it is at its pickup,
 *   the crafts and payouts of every machine, and for the wake-up rule "kept-lists" (wake-ups.ts) also the item in
 *   every inserter's hand and what every machine's output held;
 *   These three details also record belt drop room, fuel transfers, what drills drop into a container and the waits for room
 *   there that no state shows.
 * - "hands": what the verdict of a long run reads alone: the hands of every inserter, and the items in those that carry
 *   several, of the output inserters and of the inserters onto a belt;
 * - "hand-items": inserter hand counts and items, and no machines. Reading another series of an inserter is an error
 *   (`verifiedStockOf`); in the other details a series that is not recorded reads as empty;
 * - "hand-inputs": inserter hand counts and items, plus machine inputs.
 * "wake-ups" and "hands" also record, for a machine that places its results where inserters take them, what its output
 * held, which the verdict of a target that counts an item destroyed reads (`resultsTakenOf`); the other machines are
 * left out of "hands". The narrow hand/input recording omits the machine craft counters.
 */
export type StockDetail = "full" | "loop-windows" | "wake-ups" | "hands" | "hand-items" | "hand-inputs";

/** The stock of every machine and the hand of every inserter over a run, tick by tick, to lay against a recording */
export interface StockRecording {
    ticks: number;
    /** How much was recorded; "full" where it is left out */
    detail?: StockDetail;
    machines: MachineStockSeries[];
    inserters: InserterHandSeries[];
}
