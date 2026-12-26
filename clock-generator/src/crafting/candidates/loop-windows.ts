import { sameItem } from "../../data/item-ref";
import { stockSeriesOf } from "../wake-ups/machine-stock";
import { compareItems } from "../../data/item-ref";
import { type ItemRef } from "../../data/item-ref";
import { Config } from "../../config";
import { LOOP_WINDOW_MIN_SWINGS, underBlockMap, underBlockStretches, underBlockWindows } from "../sequence/under-block-windows";
import { alwaysEnabledInserters } from "../sequence/unplanned-inserter-clock";
import { createEntityRegistryFromConfig } from "../sequence/config-registry";
import { OpenRange } from "../../data-types";
import { Entity, handSizeFor, Inserter, ReadableEntityRegistry } from "../../entities";
import { graphOf } from "../plan";
import { Logger } from "../../common/logger";
import { StockRecording } from "../wake-ups/machine-stock";
import { alwaysEnabledByConfig, clockedByConfig } from "../plan/unclocked-run-helpers";

/**
 * Whether any of a sink's feeders can carry the sink's fuel. Every inserter has filtered items, derived from its
 * source and sink when the config sets no filters, so there is no "no filter" case to read as carrying anything.
 */
export function anyFeederCarriesFuel(sink_feeders: readonly Inserter[], fuel_item: ItemRef | undefined): boolean {
    return fuel_item !== undefined && sink_feeders.some(it => it.filtered_items.has(fuel_item));
}

/** An inserter edge of a loop's composite node: the inserter, the item, the vertex it takes from and the one it drops into */
export interface LoopEdge {
    readonly inserter: string;
    readonly item: ItemRef;
    readonly from: string;
    readonly to: string;
}

/**
 * A loop of machines of a build: a composite node of its planner graph (`graph.components`) with an inside edge between two
 * of its machines. `own`: those inside edges, the loop's own inserters; `out`: its out edges, which take from one of its
 * machines and drop outside it (into a machine, a container, a lane or the target). In the graph's edge order.
 */
export interface MachineLoop {
    readonly own: readonly LoopEdge[];
    readonly out: readonly LoopEdge[];
}

const loops_of = new WeakMap<Config, readonly MachineLoop[]>();

/**
 * The loops of machines of a config (`MachineLoop`), read from its planner graph once per config object; none where the
 * graph cannot be built (the config is refused elsewhere). A loop through a container port alone (the ore voiders' machine
 * and chest) has no inside edge between two machines and is none: its inserters keep the windows of the plan.
 */
export function machineLoopsOf(config: Config): readonly MachineLoop[] {
    let loops = loops_of.get(config);
    if (loops === undefined) {
        const graph = graphOf(config)?.graph;
        const machines = new Set(graph?.nodes.filter(node => node.kind === "machine").map(node => node.key) ?? []);
        const edge = new Map(graph?.edges.map(it => [it.key, it]) ?? []);
        const edgesOf = (keys: readonly string[]): LoopEdge[] => keys.map(key => edge.get(key)!).filter(it => it.via === "inserter")
            .map(it => ({ inserter: it.entity, item: it.item, from: it.from, to: it.to }));
        loops = (graph?.components ?? [])
            .map(component => ({
                own: edgesOf(component.inside).filter(it => machines.has(it.from) && machines.has(it.to)),
                out: edgesOf(component.out).filter(it => machines.has(it.from)),
            }))
            .filter(loop => loop.own.length > 0);
        loops_of.set(config, loops);
    }
    return loops;
}

/**
 * The loops of machines of a config with their inserters as the registry has them (see `machineLoopsOf`), each list in the
 * registry's order: its own, and those of its out edges into a machine; only those the plan leaves always enabled
 * (`alwaysEnabledInserters`), the inserters these windows are for
 */
function loopsWithInserters(config: Config, registry: ReadableEntityRegistry): { own: Inserter[]; out: Inserter[] }[] {
    const always_enabled = alwaysEnabledInserters(registry);
    const machine_ids = new Set(registry.getAll().filter(Entity.isMachine).map(it => it.entity_id.id));
    return machineLoopsOf(config).map(loop => {
        const own = new Set(loop.own.map(it => it.inserter));
        const out = new Set(loop.out.filter(it => machine_ids.has(it.to)).map(it => it.inserter));
        return {
            own: always_enabled.filter(it => own.has(it.entity_id.id)),
            out: always_enabled.filter(it => out.has(it.entity_id.id) && !own.has(it.entity_id.id)),
        };
    });
}

/**
 * The ticks of each stretch under its output block that an inserter taking from a loop into a machine outside it is
 * enabled for: the machine draws an item as fast as it is brought (`drawn_per_tick`, over the run), and a hand of it
 * fits only under its insertion limit, so what is brought in a stretch (`brought_per_stretch`) is all in once the
 * machine has drawn what is over the limit, (brought - (limit - 1)) / drawn ticks; then the hand's pickup, swing and
 * drop. On agricultural science: 9 and 10 bring 32 eggs a stretch, the science biochamber draws a third of an egg a
 * tick and takes eggs under 28, so 15 ticks, and 5 for the hand: 20.
 */
export function drawWindowTicks(inserter: Inserter, limit: number, brought_per_stretch: number, drawn_per_tick: number): number {
    const drawing = Math.max(0, Math.ceil((brought_per_stretch - (limit - 1)) / drawn_per_tick));
    return drawing + inserter.animation.pickup.ticks + inserter.animation.rotation.ticks + inserter.animation.drop.ticks;
}

/** Items of an item the inserters named dropped a tick over the judged part of the run (after its first third) */
function droppedPerTick(stock: StockRecording, inserter_ids: ReadonlySet<string>, item_name: ItemRef, window_cycle_ticks: number): number {
    const window_cycles = Math.floor(stock.ticks / window_cycle_ticks);
    const from = Math.max(1, Math.floor(window_cycles / 3) * window_cycle_ticks), to = window_cycles * window_cycle_ticks;
    let dropped = 0;
    for (const series of stock.inserters.filter(it => inserter_ids.has(it.inserter_id))) {
        for (let tick = from; tick < to; tick++) {
            if (series.held[tick] < series.held[tick - 1] && sameItem(series.held_item[tick - 1], item_name)) {
                dropped += series.held[tick - 1] - series.held[tick];
            }
        }
    }
    return to > from ? dropped / (to - from) : 0;
}

/** The windows `loopInserterWindows` proposes for an inserter that takes out of a loop */
export interface OutOfLoopWindows {
    windows: OpenRange[];
    items: ItemRef[];
    /** For windows placed one a hand: the ticks of a slot, over which they may be moved together; they open at its start */
    phase_slot?: number;
}

/**
 * Windows for the inserters that take from a loop of machines into a machine outside it (the eggs for the science
 * biochamber; the out edges of its composite node into a machine, `machineLoopsOf`), which the loop leaves always enabled
 * (`alwaysEnabledInserters`), from a long run of the clock (`stock`):
 * each is enabled in every stretch in which the machine it puts into was under its output block, for as many ticks as
 * the machine needs to draw the hands of the stretch under its insertion limit (`drawWindowTicks`), and disabled in the
 * rest, where the machine could take nothing from it or has what it needs (see `underBlockWindows`). Where the
 * machine's output is taken in windows, the stretches follow them and are the same every window cycle.
 *
 * The inserters of the loop itself are not given windows here: the machines they put into are under their block
 * wherever the loop's own inserters take from them, which does not repeat with the clock, so windows read from a run
 * do not fit another, and a loop that runs dry does not start again. Their windows are placed by arithmetic from these
 * (`inLoopInserterWindows`). Left always enabled: an inserter the build sets to Always on; every inserter into a machine that one of
 * them can fuel (the simulator lets fuel into a machine whose output is blocked, so the premise does not hold for
 * it); one into a machine that is under its block all the time or nearly; and every one of them on a window cycle that is
 * not a whole number of ticks.
 *
 * Where the machine is under its block in fewer stretches than the inserter moved hands a window cycle in the run (its
 * output is taken in many short windows, and the block parts nothing), and its insertion limit holds a hand, the
 * inserter gets one window for each of its hands, spread evenly, each as long as the machine takes to draw the hands of
 * its inserters under its insertion limit (`drawWindowTicks` of a slot's hands). Where they open in the slot is not read
 * from the run: `phase_slot` is the slot, over which the caller places them (see `trialWithLoopWindows`). On
 * agricultural science's clocks of one output swing (an output window every 19.2 ticks): 9 and 10 bring 32 eggs every 96
 * ticks, 20 ticks of every 96.
 *
 * Only a proposal: the caller keeps the windows if the as-built check of the build with them passes, over a longer run
 * than the check of the clock without them (see `trialWithLoopWindows`), and the clock is made again without them
 * where it does not get back from a loss with them.
 */
export function loopInserterWindows(
    config: Config,
    window_cycle_ticks: number,
    stock: StockRecording,
    logger: Logger,
): Map<string, OutOfLoopWindows> {
    const result = new Map<string, OutOfLoopWindows>();
    if (!Number.isInteger(window_cycle_ticks)) {
        return result;
    }
    const registry = createEntityRegistryFromConfig(config);
    const set_by_config = new Set([...alwaysEnabledByConfig(config), ...clockedByConfig(config)]);
    // the out edges of the loops' composite nodes into a machine, in the registry's order
    const takers_out = new Set(loopsWithInserters(config, registry).flatMap(loop => loop.out.map(it => it.entity_id.id)));
    const inserters = registry.getAll().filter(Entity.isInserter)
        .filter(it => takers_out.has(it.entity_id.id) && !set_by_config.has(it.entity_id.id));
    const all_inserters = registry.getAll().filter(Entity.isInserter);
    for (const sink_id of new Set(inserters.map(it => it.sink.entity_id.id))) {
        const sink = registry.getEntityByIdOrThrow(inserters.find(it => it.sink.entity_id.id === sink_id)!.sink.entity_id);
        if (!Entity.isMachine(sink)) {
            continue;
        }
        const into_sink = inserters.filter(it => it.sink.entity_id.id === sink_id);
        if (anyFeederCarriesFuel(into_sink, sink.fuel_slot?.fuel.item_name)) {
            logger.log(`Loop enable windows into ${sink_id}: kept always enabled, one of its inserters carries its fuel`);
            continue;
        }
        const output = stockSeriesOf(stock.machines.find(it => it.machine_id === sink_id)?.outputs, sink.output.item_name);
        const map = output === undefined || sink.output.output_block === null ? null
            : underBlockMap(output, sink.output.output_block.ingredients_blocked_at, window_cycle_ticks);
        if (map === null) {
            continue;
        }
        const feeding_sink = new Set(all_inserters.filter(it => it.sink.entity_id.id === sink_id).map(it => it.entity_id.id));
        for (const inserter of into_sink) {
            const min_disabled_ticks = LOOP_WINDOW_MIN_SWINGS * inserter.animation.total.ticks;
            const stretches = underBlockStretches(map, min_disabled_ticks).length;
            const hands = handsPerWindowCycle(stock, inserter.entity_id.id, window_cycle_ticks);
            const items = Array.from(inserter.filtered_items).filter(item_name => sink.inputs.has(item_name));
            // fewer stretches under the block than hands: the block does not part the hands, so one window a hand
            const by_hands = stretches < hands && items.length > 0
                && items.every(item_name => sink.inputs.get(item_name)!.automated_insertion_limit.quantity >= handSizeFor(inserter, item_name));
            const per_window = by_hands ? hands : stretches;
            const lengths = items.flatMap(item_name => {
                const drawn = droppedPerTick(stock, feeding_sink, item_name, window_cycle_ticks);
                return drawn <= 0 ? []
                    : [drawWindowTicks(inserter, sink.inputs.get(item_name)!.automated_insertion_limit.quantity, drawn * window_cycle_ticks / per_window, drawn)];
            });
            if (by_hands && lengths.length > 0) {
                const slot = window_cycle_ticks / hands;
                const length = Math.max(...lengths);
                if (slot - length < min_disabled_ticks) {
                    logger.log(`Loop enable windows of ${inserter.entity_id.id}: kept always enabled, a window for each of its ${hands} hands would leave it off under ${min_disabled_ticks} ticks at a time`);
                    continue;
                }
                const windows = OpenRange.reduceRanges(Array.from({ length: hands }, (_, k) => OpenRange.wrappedFromStartAndDuration(Math.round(k * slot), length, window_cycle_ticks)).flat());
                logger.log(`Loop enable windows of ${inserter.entity_id.id}: ${sink_id} is under its output block in ${stretches} stretch${stretches === 1 ? "" : "es"} for its ${hands} hands, `
                    + `so ${length} ticks of every ${slot}, as long as ${sink_id} takes to draw a hand of each of its inserters under its insertion limit`);
                result.set(inserter.entity_id.id, { windows, items: Array.from(inserter.filtered_items).sort(compareItems), phase_slot: slot });
                continue;
            }
            const windows = lengths.length === 0 ? null : underBlockWindows(map, min_disabled_ticks, Math.max(...lengths));
            if (windows === null) {
                logger.log(`Loop enable windows of ${inserter.entity_id.id}: kept always enabled, ${sink_id} is under its output block nearly all the time`);
                continue;
            }
            logger.log(`Loop enable windows of ${inserter.entity_id.id}: ${Math.max(...lengths)} ticks of each stretch ${sink_id} was under its output block, `
                + `off for ${windows.shortest_off_ticks} to ${windows.longest_off_ticks} ticks at a time`);
            result.set(inserter.entity_id.id, { windows: windows.windows, items: Array.from(inserter.filtered_items).sort(compareItems) });
        }
    }
    return result;
}

/**
 * How the windows of an inserter of a loop itself are placed (see `inLoopInserterWindows`):
 * - "turns": its sink takes nothing while its output is at its output block, which is under a stack of its product,
 *   and takes the loop's item only under an insertion limit that is under a hand, so it takes a hand just after its
 *   output has been taken under the block: the loop's inserters take turns after each window that takes it;
 * - "hands": its sink's insertion limit holds a hand, so a hand it refuses is taken at the next window before it runs
 *   dry: one short window for each hand of the window cycle.
 */
export type InLoopRule = "turns" | "hands";

/** The positions of a window cycle windows can name: a whole window cycle's ticks, or every whole tick a fractional one reaches */
function positionsOf(window_cycle_ticks: number): number {
    return Number.isInteger(window_cycle_ticks) ? window_cycle_ticks : Math.ceil(window_cycle_ticks);
}

/** The windows of the inserters named, as one sorted list with the ones that touch made one */
function windowsOf(windows: ReadonlyMap<string, OpenRange[]>, inserter_ids: readonly string[]): OpenRange[] {
    return OpenRange.reduceRanges(inserter_ids.flatMap(id => windows.get(id) ?? []));
}

/** Hands an inserter dropped a window cycle over the judged part of the run (after its first third), rounded */
function handsPerWindowCycle(stock: StockRecording, inserter_id: string, window_cycle_ticks: number): number {
    const series = stock.inserters.find(it => it.inserter_id === inserter_id);
    const window_cycles = Math.floor(stock.ticks / window_cycle_ticks);
    const from = Math.max(1, Math.floor(Math.floor(window_cycles / 3) * window_cycle_ticks)), to = Math.floor(window_cycles * window_cycle_ticks);
    if (series === undefined || to <= from) {
        return 0;
    }
    let hands = 0;
    for (let tick = from; tick < to; tick++) {
        if (series.held[tick - 1] > 0 && series.held[tick] === 0) {
            hands++;
        }
    }
    return Math.round(hands * window_cycle_ticks / (to - from));
}

/**
 * Windows for the inserters of a loop of machines itself (the inside edges of its composite node between two machines,
 * `machineLoopsOf`), which `loopInserterWindows` leaves always enabled, placed by
 * arithmetic from the clock's own windows (`windows`, with the windows out of the loop that were kept) and, for
 * "hands", the hands a window cycle each moved in the run of the clock with the loop always enabled (`stock`); no window is
 * read from a run. By the kind of the machine it puts into (see `InLoopRule`):
 *
 * - "turns": the loop's n inserters take turns in each slot of P / A ticks, where A are the anchors: the windows out of
 *   the loop of the machine's takers (`from_loop`, those `loopInserterWindows` gave), or the output windows of the
 *   machine those takers put into where these outnumber them. Inserter j of the loop, in the order of the build, is on
 *   from a swing after each anchor opens, plus j slots / n, for floor(slot / n) + 2 ticks. Where the machine's takers
 *   have no windows out of the loop (none held, or the window cycle is not a whole number of ticks) it stays always enabled.
 *   On agricultural science: the science biochamber's output and the eggs into it are taken 5 times a window cycle of 480,
 *   so slots of 96, and the two egg inserters are on 50 ticks of each, 48 apart, from a swing after the eggs' windows open.
 * - "hands": one window for each hand of the window cycle, a swing and a tick long, spaced evenly from midway between the
 *   openings of the first two output windows of the machine it takes from. On iron bacteria: 2 hands a window cycle of
 *   90.95 ticks, windows of 9 ticks from 15 and 60.
 *
 * Left always enabled: an inserter the build sets to Always on, one that can carry the fuel of the machine it puts into
 * (the simulator lets fuel into a machine whose output is blocked), one whose sink is of neither kind (an insertion
 * limit under a hand without the output block under a stack, or both the other way), one that moved no hand.
 *
 * Only a proposal: the caller keeps the windows where the as-built check passes with them as it did without and with
 * them moved a tick either way (see `trialWithLoopWindows`), and the clock is made again without them where it does
 * not get back from a loss with them.
 */
export function inLoopInserterWindows(
    config: Config,
    window_cycle_ticks: number,
    windows: ReadonlyMap<string, OpenRange[]>,
    from_loop: ReadonlySet<string>,
    stock: StockRecording,
    logger: Logger,
): Map<string, { windows: OpenRange[]; items: ItemRef[]; rule: InLoopRule }> {
    const result = new Map<string, { windows: OpenRange[]; items: ItemRef[]; rule: InLoopRule }>();
    const registry = createEntityRegistryFromConfig(config);
    const set_by_config = new Set([...alwaysEnabledByConfig(config), ...clockedByConfig(config)]);
    // the loops: the composite nodes of the planner graph, each with its own inserters in the order of the build
    const loops = loopsWithInserters(config, registry).map(loop => loop.own);
    const loop_ids = new Set(loops.flat().map(it => it.entity_id.id));
    const all_inserters = registry.getAll().filter(Entity.isInserter);
    const in_a_loop = all_inserters.filter(it => loop_ids.has(it.entity_id.id));
    const machine_ids = new Set(registry.getAll().filter(Entity.isMachine).map(it => it.entity_id.id));
    const outputWindowsOf = (machine_id: string) => windowsOf(windows, all_inserters
        .filter(it => it.source.entity_id.id === machine_id && !machine_ids.has(it.sink.entity_id.id)).map(it => it.entity_id.id));
    const span = positionsOf(window_cycle_ticks);
    for (const inserter of in_a_loop) {
        const id = inserter.entity_id.id;
        if (set_by_config.has(id)) {
            continue;
        }
        const sink = registry.getEntityByIdOrThrow(inserter.sink.entity_id);
        if (!Entity.isMachine(sink)) {
            continue;
        }
        const items = Array.from(inserter.filtered_items).filter(item_name => sink.inputs.has(item_name));
        if (items.length !== 1 || anyFeederCarriesFuel([inserter], sink.fuel_slot?.fuel.item_name)) {
            continue;
        }
        const limit = sink.inputs.get(items[0])!.automated_insertion_limit.quantity;
        const hand = handSizeFor(inserter, items[0]);
        const block = sink.output.output_block;
        if (block === null) continue;
        const blocks = block.ingredients_blocked_at < block.max_stack_size;
        const rule: InLoopRule | null = blocks && limit < hand ? "turns" : !blocks && limit >= hand ? "hands" : null;
        if (rule === null) {
            continue;
        }
        const loop = loops.find(it => it.some(own => own.entity_id.id === id))!;
        const n = loop.length, j = loop.indexOf(inserter);
        const swing = inserter.animation.total.ticks;
        let placed: OpenRange[];
        if (rule === "turns") {
            const takers = all_inserters.filter(it => it.source.entity_id.id === sink.entity_id.id && !loop_ids.has(it.entity_id.id)
                && from_loop.has(it.entity_id.id));
            const taken = windowsOf(windows, takers.map(it => it.entity_id.id));
            if (taken.length === 0) {
                logger.log(`Loop enable windows of ${id}: kept always enabled, the takers of ${sink.entity_id.id} out of the loop have no enable windows`);
                continue;
            }
            const output = outputWindowsOf(takers[0].sink.entity_id.id);
            const anchors = output.length > taken.length ? output : taken;
            const slot = window_cycle_ticks / anchors.length;
            placed = OpenRange.reduceRanges(anchors.flatMap(anchor =>
                OpenRange.wrappedFromStartAndDuration(anchor.start_inclusive + swing + Math.round(j * slot / n), Math.floor(slot / n) + 2, span)));
        } else {
            const hands = handsPerWindowCycle(stock, id, window_cycle_ticks);
            if (hands < 1) {
                continue;
            }
            const slot = window_cycle_ticks / hands;
            const output = outputWindowsOf(inserter.source.entity_id.id);
            const phase = output.length === 0 ? 0
                : Math.round((output[0].start_inclusive + (output[1]?.start_inclusive ?? output[0].start_inclusive + window_cycle_ticks)) / 2) % Math.round(slot);
            const length = Math.min(Math.floor(slot) - 1, swing + 1);
            placed = length >= span ? [OpenRange.from(0, span - 1)] : OpenRange.reduceRanges(Array.from({ length: hands }, (_, k) =>
                OpenRange.wrappedFromStartAndDuration(phase + Math.round(k * window_cycle_ticks / hands), length, span)).flat());
        }
        logger.log(`Loop enable windows of ${id} (${rule}): ${placed.map(range => `${range.start_inclusive}-${range.end_inclusive}`).join(", ")}`);
        result.set(id, { windows: placed, items: Array.from(inserter.filtered_items).sort(compareItems), rule });
    }
    return result;
}
