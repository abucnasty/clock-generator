/**
 * Stated inserter controls, front-end supply, vehicle/silo contents, and rocket silo speed, productivity and
 * cargo-removal overrides. Kept separate from `assemble-build.ts` (at its line limit) and from `speeds.ts` so
 * `research.base.silos` and `build.speeds` stay calculated for Reset and Effects.
 */
import type { ChestConfig, InserterConfig } from "../config";
import type { FactorioData } from "../data/factorio-data-types";
import type { FlowsData } from "./flows-helpers";
import type { ImportInputs } from "./outcome";
import { withEndSiloCargoRemoved } from "./silo-blockers";
import type { SpeedRow } from "./speeds";

type InserterOverride = NonNullable<ImportInputs["inserter_overrides"]>[number];
type ChestOverride = NonNullable<ImportInputs["chest_overrides"]>[number];
type ChestId = { id: number; entity_number: number; name: string };
type ListedRows = {
    machines: Parameters<typeof withEndSiloCargoRemoved>[0]["machines"];
    drills: Parameters<typeof withEndSiloCargoRemoved>[0]["drills"];
    inserters: InserterConfig[];
    belts: Parameters<typeof withEndSiloCargoRemoved>[0]["belts"];
    chests: ChestConfig[];
};

const isSlotContainer = (chest_type: string): boolean =>
    chest_type === "car" || chest_type === "tank" || chest_type === "cargo-wagon";

/**
 * The effective `front_end_supply` for a belt pickup source and whether it came from the import's default assumption.
 * A stated value on a `front-straight-end` pickup replaces the assumption and suppresses `default:front-end-supply`.
 */
export function frontEndSupplyOf(
    layout: string | null,
    assumed_kept_fed: boolean,
    stated: InserterOverride | undefined,
): { value?: NonNullable<InserterOverride["front_end_supply"]>; defaulted: boolean } {
    if (layout !== "front-straight-end") return { defaulted: false };
    if (stated?.front_end_supply !== undefined) return { value: stated.front_end_supply, defaulted: false };
    return assumed_kept_fed ? { value: "kept_fed", defaulted: true } : { defaulted: false };
}

/** Adds a stated `enable_control` override onto an inserter row. */
export function withInserterEnableControl(
    row: InserterConfig,
    stated: InserterOverride | undefined,
): InserterConfig {
    if (stated?.enable_control === undefined) return row;
    return { ...row, overrides: { ...row.overrides, enable_control: stated.enable_control } };
}

/**
 * Stated initial contents matching the chest kind (by slot for car/tank/cargo-wagon, without slots for rocket-silo).
 * An empty array `[]` is a statement and is preserved when the kind matches.
 */
export function chestContentsField(
    chest_type: string,
    stated: ChestOverride | undefined,
    unused_unknown_feed = false,
): { contents?: ChestOverride["contents"] } {
    const contents = stated?.contents;
    if (unused_unknown_feed || contents === undefined) return {};
    const by_slot = isSlotContainer(chest_type);
    if (!by_slot && chest_type !== "rocket-silo") return {};
    return contents.every(entry => ("slot" in entry) === by_slot) ? { contents } : {};
}

/**
 * The effective `crafting_speed` field for a rocket silo row.
 * Keeps the typed number; rounding to a game speed happens once in `game-speeds.ts`.
 */
export function siloCraftingSpeedField(
    row: Pick<SpeedRow, "crafting_speed"> | undefined,
    stated: ChestOverride | undefined,
): { crafting_speed?: number } {
    const crafting_speed = stated?.crafting_speed ?? row?.crafting_speed?.toDecimal();
    return crafting_speed === undefined ? {} : { crafting_speed };
}

/** Replaces researched rocket-silo productivities with stated total productivities, keeping `research.base.silos` calculated. */
function withStatedSiloProductivity(
    chests: ChestConfig[],
    kept_chests: readonly ChestId[],
    chest_overrides: ImportInputs["chest_overrides"],
): ChestConfig[] {
    if (chest_overrides === undefined) return chests;
    const entity_of = new Map(kept_chests.map(entry => [entry.id, entry.entity_number]));
    let changed = false;
    const next = chests.map(chest => {
        if (chest.type !== "rocket-silo") return chest;
        const entity_number = entity_of.get(chest.id);
        const productivity = entity_number === undefined ? undefined : chest_overrides[entity_number]?.productivity;
        if (productivity === undefined || chest.productivity === productivity) return chest;
        changed = true;
        return { ...chest, productivity };
    });
    return changed ? next : chests;
}

/** Applies stated `remove_cargo` over what `withEndSiloCargoRemoved` decided: `false` deletes `remove_cargo` (wins over automatic `true`). */
function withStatedRemoveCargo(
    chests: ChestConfig[],
    kept_chests: readonly ChestId[],
    chest_overrides: ImportInputs["chest_overrides"],
): ChestConfig[] {
    if (chest_overrides === undefined) return chests;
    const entity_of = new Map(kept_chests.map(entry => [entry.id, entry.entity_number]));
    let changed = false;
    const next = chests.map(chest => {
        if (chest.type !== "rocket-silo") return chest;
        const entity_number = entity_of.get(chest.id);
        const remove_cargo = entity_number === undefined ? undefined : chest_overrides[entity_number]?.remove_cargo;
        if (remove_cargo === undefined) return chest;
        if (remove_cargo === true) {
            if (chest.remove_cargo === true) return chest;
            changed = true;
            return { ...chest, remove_cargo: true };
        }
        if (!("remove_cargo" in chest)) return chest;
        changed = true;
        const { remove_cargo: _removed, ...stores } = chest;
        return stores;
    });
    return changed ? next : chests;
}

/**
 * Chests as `suggestedTargetOf` and its build limits see them: stated silo productivity and stated `remove_cargo` apply,
 * while stated `contents` and automatic end-silo `remove_cargo` stay out so starting stock cannot raise limits and
 * unstated builds keep the same suggestion as before.
 */
export function chestsForSuggestion(
    chests: readonly ChestConfig[],
    kept_chests: readonly ChestId[],
    chest_overrides: ImportInputs["chest_overrides"],
): ChestConfig[] {
    if (chest_overrides === undefined) return [...chests];
    const entity_of = new Map(kept_chests.map(entry => [entry.id, entry.entity_number]));
    const without_contents = chests.map(chest => {
        const entity_number = entity_of.get(chest.id);
        if (entity_number === undefined || chest_overrides[entity_number]?.contents === undefined || !("contents" in chest)) return chest;
        const { contents: _contents, ...rest } = chest;
        return rest;
    });
    return withStatedRemoveCargo(withStatedSiloProductivity(without_contents, kept_chests, chest_overrides), kept_chests, chest_overrides);
}

/**
 * Applies stated rocket-silo total productivity, decides automatic `remove_cargo` for end silos, and then lets stated
 * `remove_cargo` win over the automatic decision. Runs before `withSharedLaneTiles`, `suggestedTargetOf` and `siloBlockersOf`.
 * Also returns each rocket silo's automatic `remove_cargo` decision by blueprint entity number for calculated values.
 */
export function withSiloOverrides(
    listed: { inserters: InserterConfig[]; belts: ListedRows["belts"]; machines: ListedRows["machines"]; drills?: { configs: ListedRows["drills"] }; chests?: ChestConfig[] },
    kept_chests: readonly ChestId[],
    chest_overrides: ImportInputs["chest_overrides"],
    data: FactorioData,
    flows_data: FlowsData,
): { chests: ChestConfig[]; auto_remove_cargo: ReadonlyMap<number, boolean> } {
    const base_chests = withStatedSiloProductivity(listed.chests ?? [], kept_chests, chest_overrides);
    const rows: ListedRows = {
        machines: listed.machines,
        drills: listed.drills?.configs ?? [],
        inserters: listed.inserters,
        belts: listed.belts,
        chests: base_chests,
    };
    const auto_chests = withEndSiloCargoRemoved(rows, kept_chests, data, flows_data);
    const auto_remove_cargo = new Map<number, boolean>();
    const entity_of = new Map(kept_chests.map(entry => [entry.id, entry.entity_number]));
    for (const chest of auto_chests) {
        if (chest.type !== "rocket-silo") continue;
        const entity_number = entity_of.get(chest.id);
        if (entity_number !== undefined) auto_remove_cargo.set(entity_number, chest.remove_cargo === true);
    }
    return { chests: withStatedRemoveCargo(auto_chests, kept_chests, chest_overrides), auto_remove_cargo };
}
