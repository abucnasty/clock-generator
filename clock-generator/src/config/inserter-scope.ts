import { assertSupportedInserterKind, beltPickupCalibrationOf } from "../entities/inserter/metadata/inserter-spec";
import { DEFAULT_INSERTER_QUALITY, InserterType } from "../entities/inserter/metadata/inserter-type";
import { BeltPickupSinkError, BeltPickupSinkInserter, OUT_OF_SCOPE } from "./errors";
import { FactorioDataService } from "../data/factorio-data-service";
import { chestAcceptsItem, filtersExclude } from "./output-transfer";
import { beltPickupItemsOf, infinityBeltVerdict, isBeltBuffer } from "./belt-buffer";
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

/**
 * The refusal of the inserters that take from a belt and drop where a belt pickup cannot (onto a belt, into an infinity
 * chest that removes unfiltered items or has filters, or into a chest that is no chest of N slots), all of them named by
 * their ids, or null when there are none. The simulator's belt pickup drops into a machine or into a chest of N slots
 * only. An inserter from a belt into a chest that carries nothing is left alone; one from a belt onto a belt is always
 * refused, as the simulator never builds it.
 */
export function beltPickupSinkRefusal(config: BeltPickupSinkConfig): BeltPickupSinkError | null {
    const found: BeltPickupSinkInserter[] = [];
    config.inserters.forEach((inserter, index) => {
        if (inserter.source.type !== "belt" || inserter.sink.type === "machine") return;
        const chest = inserter.sink.type === "chest" ? config.chests?.find(it => it.id === inserter.sink.id) : undefined;
        if (inserter.sink.type === "chest" && beltPickupDropsInto(config, chest)) return;
        let reason: BeltPickupSinkInserter["reason"];
        if (chest?.type === "infinity-chest") {
            // an infinity chest takes what the belt moves past the inserter's filters: an arm that moves nothing is left alone
            if (beltPickupItemsOf(config, inserter).length === 0) return;
            const verdict = infinityBeltVerdict(config, chest);
            if (verdict?.kind === "removes" || verdict?.kind === "filters") reason = verdict.kind;
        } else if (inserter.sink.type !== "belt" && !carriesFromBeltIntoChest(config, inserter)) return;
        found.push({ inserter_id: inserter.id ?? index + 1, belt_id: inserter.source.id,
            sink: { type: inserter.sink.type === "belt" ? "belt" : "chest", id: inserter.sink.id }, ...(reason && { reason }) });
    });
    return found.length === 0 ? null : new BeltPickupSinkError(found, config.chests);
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
