import { assertSupportedInserterKind, beltPickupCalibrationOf } from "../entities/inserter/metadata/inserter-spec";
import { DEFAULT_INSERTER_QUALITY, InserterType } from "../entities/inserter/metadata/inserter-type";
import { BeltPickupSinkError, BeltPickupSinkInserter, itemsFixKeepsFilters, OUT_OF_SCOPE } from "./errors";
import { FactorioDataService } from "../data/factorio-data-service";
import { chestAcceptsItem, filtersExclude } from "./output-transfer";
import { beltPickupItemsOf, infinityBeltVerdict, isBeltBuffer, isBeltChestOfNoItem } from "./belt-buffer";
import type { BeltConfig, ChestConfig } from "./schema";
import { PickupSource, pickupOutOfScopeProblem } from "./pickup-capture";

/** What the scope checks read of an inserter of a config or a capture */
interface ScopedInserter {
    id?: number;
    source: PickupSource & { id: number };
    sink: { type: string; id: number };
    prototype?: string;
    quality?: string;
    filters?: readonly string[];
    filter_mode?: string;
}

/**
 * The refusal of a belt pickup by an inserter whose kind is not in the calibration row (inserter-spec.ts
 * BELT_PICKUP_CALIBRATED: the legendary stack inserter), null for any other inserter. Belt pickup timing was calibrated
 * on the legendary stack inserter only; other kinds and qualities keep working on chests and machines,
 * where their swing comes from the game data. A prototype or quality the model does not run at all is refused for that
 * instead.
 */
function beltPickupKindProblem(inserter: ScopedInserter): string | null {
    if (inserter.source.type !== "belt" || beltPickupCalibrationOf(inserter) !== null) return null;
    const prototype = inserter.prototype ?? InserterType.STACK_INSERTER;
    const quality = inserter.quality ?? DEFAULT_INSERTER_QUALITY;
    assertSupportedInserterKind(prototype, quality);
    const kind = `${quality} ${prototype}`;
    return `picking up from a belt with ${/^[aeiou]/.test(kind) ? "an" : "a"} ${kind} is not supported yet: belt pickup timing `
        + "is calibrated on the legendary stack inserter only. Other kinds and qualities work on chests and "
        + "machines; take from this belt with a legendary stack inserter";
}

/**
 * The refusal of filters that are a blacklist, null for a whitelist. A blacklist without filters leaves nothing out,
 * so it moves what an inserter without filters moves, and is not refused.
 */
function filterModeProblem(inserter: ScopedInserter): string | null {
    if (inserter.filter_mode !== "blacklist" || (inserter.filters?.length ?? 0) === 0) return null;
    return `\`filter_mode\` "blacklist" is refused: ${OUT_OF_SCOPE.blacklist_filters}. Set its filters to a whitelist of `
        + "the items it moves, in the game and paste the blueprint again, or in the configuration";
}

/**
 * Refuses an inserter for what it is, not for where it takes from: a belt pickup by another kind or quality than the
 * legendary stack inserter, or filters that are a blacklist. Without this the first would run with the legendary stack
 * inserter's belt timing and the second would move the items it should leave.
 */
export function assertInserterInScope(id: number, inserter: ScopedInserter): void {
    const problem = beltPickupKindProblem(inserter) ?? filterModeProblem(inserter);
    if (problem) throw new Error(`Inserter ${id}: ${problem}`);
}

/** The config's belts and chests the belt-to-non-machine check reads; a build half made leaves them out */
interface BeltPickupSinkConfig {
    inserters: readonly ScopedInserter[];
    belts?: readonly Pick<BeltConfig, "id" | "lanes">[];
    chests?: readonly ChestConfig[];
    machines?: readonly { id: number; recipe?: string }[];
}

/**
 * Whether an inserter that takes from a belt and drops into a chest carries anything: an item on the belt that its
 * filters leave in and the chest takes. One that carries nothing never picks up, and has always been planned (as an
 * inserter without an edge of the graph), so it is not refused.
 */
function carriesFromBeltIntoChest(config: BeltPickupSinkConfig, inserter: ScopedInserter): boolean {
    const belt = config.belts?.find(it => it.id === inserter.source.id);
    const chest = config.chests?.find(it => it.id === inserter.sink.id);
    if (belt === undefined || chest === undefined) return false;
    try {
        return belt.lanes.some(lane => !filtersExclude({ filters: inserter.filters ? [...inserter.filters] : undefined, filter_mode: inserter.filter_mode as "whitelist" | "blacklist" | undefined }, lane.ingredient) && chestAcceptsItem(chest, lane.ingredient));
    } catch {
        return false;
    }
}

/**
 * Whether a belt pickup may drop into the chest: a chest of N slots, judged by its slots alone. A chest of one item that
 * names no prototype, or a plain, logistic or infinity chest of the game data whose slots hold whole stacks; or an
 * infinity chest that keeps the one item the belt pickups give it, read as a chest of that item (belt-buffer.ts). The
 * prototype sets no upper bound on the slots: a chest of better quality has more (a legendary steel chest has 120), and
 * the quality is not known here. Its belt pickup and its drop were compared with the game on a steel chest of 48 slots.
 */
function beltPickupDropsInto(config: BeltPickupSinkConfig, chest: ChestConfig | undefined): boolean {
    if (chest === undefined) return false;
    if (chest.type === "infinity-chest") return isBeltBuffer(config, chest);
    if (chest.type !== "buffer-chest" || chest.storage_size < 1) return false;
    if (chest.prototype === undefined) return true;
    const prototype = FactorioDataService.findChest(chest.prototype);
    return prototype !== null && (prototype.type === "container" || prototype.type === "logistic-container" || prototype.type === "infinity-container")
        && prototype.inventory_type !== "with_custom_stack_size";
}

/** What a chest that a belt pickup may drop into holds, for the rule that a belt pickup into a chest moves one item */
type OneItemChest = Pick<BeltPickupSinkInserter, "chest_kind" | "chest_item" | "chest_items">;

/**
 * What a chest that a belt pickup may drop into holds: the item of a chest of one item, or of an infinity chest that a belt
 * pickup gives one item; the items of an infinity chest that two or more items reach; no item for a chest of one item with
 * none set, or for an empty infinity chest whose belt pickups' whitelists name only items their belts do not carry. Null
 * for a chest the rule does not judge.
 */
function oneItemChestOf(config: BeltPickupSinkConfig, chest: ChestConfig): OneItemChest | null {
    if (chest.type === "infinity-chest") {
        const verdict = infinityBeltVerdict(config, chest);
        if (verdict?.kind === "buffer") return { chest_kind: "holds", chest_item: verdict.item, chest_items: [verdict.item] };
        if (verdict?.kind === "several") return { chest_kind: "several", chest_item: null, chest_items: verdict.items };
        if (verdict === null && isBeltChestOfNoItem(config, chest)) return { chest_kind: "no-item", chest_item: null, chest_items: [] };
        return null;
    }
    if (chest.type === "buffer-chest" && beltPickupDropsInto(config, chest)) {
        // the editor's new chest has an empty item; rows as written may leave it out
        return typeof chest.item_filter !== "string" || chest.item_filter === "" ? { chest_kind: "unset", chest_item: null, chest_items: [] }
            : { chest_kind: "holds", chest_item: chest.item_filter, chest_items: [chest.item_filter] };
    }
    return null;
}

/** What the refusal of an inserter for the items it would move into a chest says of it */
type OneItemProblem = Omit<BeltPickupSinkInserter, "inserter_id" | "belt_id" | "sink" | "reason" | "then" | "also_filters"> & { reason: "items" };

/**
 * The refusal of an inserter that takes from a belt into a chest a belt pickup may drop into, when it would move an item
 * other than the chest's one item, or any item into a chest with none: null for an inserter that moves only the chest's
 * item, and for an idle one. What it moves is its whitelist where it has one, else the items of its belt that its filters
 * leave in. Filters that are a blacklist are refused into a chest of an item even when they leave only that item in, with
 * a whitelist of the item as the fix. A blacklist without filters is not refused for that, but its fix still says
 * whitelist: filters set with the mode kept would be a blacklist.
 */
function oneItemProblem(config: BeltPickupSinkConfig, inserter: ScopedInserter, chest: OneItemChest): OneItemProblem | null {
    const blacklisting = inserter.filter_mode === "blacklist";
    const leavesOut = blacklisting && (inserter.filters?.length ?? 0) > 0;
    const whitelist = !blacklisting && (inserter.filters?.length ?? 0) > 0 ? [...inserter.filters!] : null;
    const moves = whitelist ?? beltPickupItemsOf(config, inserter);
    const belt = config.belts?.find(it => it.id === inserter.source.id);
    const belt_items = [...new Set((belt?.lanes ?? []).map(lane => lane.ingredient).filter(item => item !== ""))];
    const refused = chest.chest_kind === "holds"
        ? moves.some(item => item !== chest.chest_item) || leavesOut
        : moves.length > 0;
    if (!refused) return null;
    // a chest of no item that other inserters drop into keeps nothing once this one is removed: the core takes no belt pickup
    // into it, and the parse asks removal on for what else drops into it
    const others = chest.chest_kind !== "no-item" ? [] : [...config.inserters.entries()]
        .filter(([, other]) => other !== inserter && other.sink.type === "chest" && other.sink.id === inserter.sink.id);
    const idle_arms = others.filter(([, other]) => other.source.type === "belt").map(([index, other]) => other.id ?? index + 1);
    const fed = others.some(([, other]) => other.source.type !== "belt");
    return { reason: "items", ...chest, belt_items, whitelist, ...(blacklisting && { blacklist: true }),
        ...(idle_arms.length > 0 && { idle_arms }), ...(fed && { chest_fed: true }) };
}

/**
 * The one item of `items` that the inserters taking from the chest need, or null where they need none of them or more
 * than one: the whitelist of each such inserter, or else the ingredients of the machine it feeds. An inserter into
 * anything else, or into a machine whose recipe is not known, names no item.
 */
function consumerItemOf(config: BeltPickupSinkConfig, chest: ChestConfig, items: readonly string[]): string | null {
    const needs = new Set<string>();
    for (const taker of config.inserters) {
        if (taker.source.type !== "chest" || taker.source.id !== chest.id) continue;
        if (taker.filter_mode !== "blacklist" && (taker.filters?.length ?? 0) > 0) {
            taker.filters!.forEach(item => needs.add(item));
            continue;
        }
        if (taker.sink.type !== "machine") continue;
        const recipe = config.machines?.find(machine => machine.id === taker.sink.id)?.recipe;
        try {
            FactorioDataService.findRecipe(recipe ?? "")?.ingredients.forEach(ingredient => needs.add(ingredient.name));
        } catch {
            // no game data: no item is known
        }
    }
    const needed = items.filter(item => needs.has(item));
    return needed.length === 1 ? needed[0] : null;
}

/**
 * The fix of an infinity chest that a belt pickup cannot drop into, as its refusal asks: removal off and no filter rows.
 * The chest is then judged as a chest of what the belt pickups give it, so the refusal of the inserter that would remain
 * is said with the chest's fix (null where none would). Where two or more items would reach the chest and its consumers
 * need one of them, the refusal names that item.
 */
function afterInfinityFix(config: BeltPickupSinkConfig, inserter: ScopedInserter, chest: ChestConfig): OneItemProblem | null {
    const kept = { ...chest, remove_unfiltered_items: false, item_filter: [] } as ChestConfig;
    const fixed = { ...config, chests: config.chests?.map(it => it.id === chest.id ? kept : it) };
    const oneItem = oneItemChestOf(fixed, kept);
    const problem = oneItem === null ? null : oneItemProblem(fixed, inserter, oneItem);
    if (problem?.chest_kind !== "several") return problem;
    const consumer_item = consumerItemOf(config, chest, problem.chest_items ?? []);
    return consumer_item === null ? problem : { ...problem, consumer_item };
}

/**
 * Whether the fix of a named inserter leaves it moving `item` once the item is put on its belt: its fix keeps its filters
 * (a chest's fix alone, or the item of a chest with no item set alone), and its filters do not leave the item out
 */
function movesPutItem(config: BeltPickupSinkConfig, named: BeltPickupSinkInserter, inserter: ScopedInserter, item: string): boolean {
    const keepsFilters = named.reason === "removes" || named.reason === "filters" ? named.then === undefined
        : named.reason === "items" && itemsFixKeepsFilters(named);
    return keepsFilters && !filtersExclude({ filters: inserter.filters ? [...inserter.filters] : undefined,
        filter_mode: inserter.filter_mode as "whitelist" | "blacklist" | undefined }, item);
}

/**
 * The supply fixes of the named inserters, judged as every fix of the text leaves the build: an inserter whose belt lacks
 * its chest's item is told to put the item on the belt only where no other named inserter on that belt would then move it
 * too. Otherwise it is told to move or be removed.
 */
function withoutBreakingPuts(config: BeltPickupSinkConfig, found: { named: BeltPickupSinkInserter; inserter: ScopedInserter }[]): BeltPickupSinkInserter[] {
    return found.map(({ named }) => {
        if (named.reason !== "items" || named.chest_kind !== "holds" || named.belt_items!.includes(named.chest_item!)) return named;
        const breaks = found.some(other => other.named !== named && other.named.belt_id === named.belt_id
            && movesPutItem(config, other.named, other.inserter, named.chest_item!));
        return breaks ? { ...named, no_put: true } : named;
    });
}

/**
 * The refusal of the inserters that take from a belt and drop where a belt pickup cannot (onto a belt, into an infinity
 * chest that removes unfiltered items or has filters, or into a chest that is no chest of N slots), and of those that
 * would move more than one item into a chest, or an item other than the chest's: all of them named by their ids, or null
 * when there are none. The simulator's belt pickup drops into a machine or into a chest of N slots only, and a belt
 * pickup into a chest moves the chest's one item. An inserter from a belt into a chest it cannot drop into that carries
 * nothing is left alone; one from a belt onto a belt is always refused, as the simulator never builds it.
 */
export function beltPickupSinkRefusal(config: BeltPickupSinkConfig): BeltPickupSinkError | null {
    const found: { named: BeltPickupSinkInserter; inserter: ScopedInserter }[] = [];
    config.inserters.forEach((inserter, index) => {
        if (inserter.source.type !== "belt" || inserter.sink.type === "machine") return;
        const chest = inserter.sink.type === "chest" ? config.chests?.find(it => it.id === inserter.sink.id) : undefined;
        const named = { inserter_id: inserter.id ?? index + 1, belt_id: inserter.source.id,
            sink: { type: inserter.sink.type === "belt" ? "belt" as const : "chest" as const, id: inserter.sink.id } };
        const oneItem = chest === undefined ? null : oneItemChestOf(config, chest);
        if (oneItem !== null) {
            const problem = oneItemProblem(config, inserter, oneItem);
            if (problem !== null) found.push({ named: { ...named, ...problem }, inserter });
            return;
        }
        if (inserter.sink.type === "chest" && beltPickupDropsInto(config, chest)) return;
        let reason: BeltPickupSinkInserter["reason"];
        let more: Pick<BeltPickupSinkInserter, "then" | "also_filters"> = {};
        if (chest?.type === "infinity-chest") {
            // an infinity chest takes what the belt moves past the inserter's filters: an arm that moves nothing is left alone
            if (beltPickupItemsOf(config, inserter).length === 0) return;
            const verdict = infinityBeltVerdict(config, chest);
            if (verdict?.kind === "removes" || verdict?.kind === "filters") {
                reason = verdict.kind;
                // one that removes and has filter rows is told to clear them too; the chest so fixed may still refuse the inserter
                const also_filters = verdict.kind === "removes" && infinityBeltVerdict(config, { ...chest, remove_unfiltered_items: false })?.kind === "filters";
                const then = afterInfinityFix(config, inserter, chest);
                more = { ...(also_filters && { also_filters }), ...(then !== null && { then }) };
            }
        } else if (inserter.sink.type !== "belt" && !carriesFromBeltIntoChest(config, inserter)) return;
        found.push({ named: { ...named, ...(reason && { reason }), ...more }, inserter });
    });
    return found.length === 0 ? null : new BeltPickupSinkError(withoutBreakingPuts(config, found), config.chests);
}

/**
 * The refusal of the first inserter that is out of scope, named by its id, or null when none is. A belt pickup by a
 * prototype or quality the model does not run at all is refused for that. The live editor shows it in place of the
 * coverage check, as Check does.
 */
export function insertersScopeProblem(config: BeltPickupSinkConfig): string | null {
    // the whole build's refusal first: a pickup kind's advice (take from this belt with a legendary stack inserter) does not fit an inserter that drops where a belt pickup cannot
    const beltToNonMachine = beltPickupSinkRefusal(config);
    if (beltToNonMachine) return beltToNonMachine.message;
    for (const [index, inserter] of config.inserters.entries()) {
        const id = inserter.id ?? index + 1;
        try {
            const problem = pickupOutOfScopeProblem(inserter.source) ?? beltPickupKindProblem(inserter) ?? filterModeProblem(inserter);
            if (problem) return `Inserter ${id}: ${problem}`;
        } catch (error) {
            return `Inserter ${id}: ${error instanceof Error ? error.message : String(error)}`;
        }
    }
    return null;
}

/**
 * Refuses what is out of scope before a check that would explain the build in other terms: without the side stream
 * a side-loaded pickup lacks an ingredient, and the coverage check would ask for an inserter to bring it; a blacklist
 * read as the items to move leaves the rest without an inserter.
 */
export function assertInsertersInScope(config: BeltPickupSinkConfig): void {
    const beltToNonMachine = beltPickupSinkRefusal(config);
    if (beltToNonMachine) throw beltToNonMachine;
    const problem = insertersScopeProblem(config);
    if (problem) throw new Error(problem);
}
