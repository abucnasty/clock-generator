import type { ChestConfig } from '../config';
import type { FactorioData } from '../data/factorio-data-types';
import { own } from './assemble-data';
import { ofKind, type BuildEntity } from './build-entity';

type SlotFilters = NonNullable<Extract<ChestConfig, { type: "cargo-wagon" }>["slot_filters"]>;

/**
 * The slot filters of a pasted cargo wagon, with every slot behind its red bar blocked: in the game such a slot takes
 * nothing, also when its filter fits. The blueprint's `bar` is the number of slots before the red bar.
 */
export function withSlotsBehindRedBarBlocked(
    slot_filters: SlotFilters,
    wagon: BuildEntity,
    data: Pick<FactorioData, "container" | "quality_inventory">,
): SlotFilters {
    const open = ofKind(wagon, "vehicle")?.inventory?.bar;
    if (open === undefined) return slot_filters;
    const multiplier = own(data.quality_inventory, wagon.quality)?.cargo_wagon_inventory_size_multiplier ?? 1;
    const slots = Math.floor(own(data.container, "cargo-wagon")!.inventory_size * multiplier);
    const behind = Array.from({ length: Math.max(0, slots - open) }, (_, index) => ({ slot: open + 1 + index, blocked: true as const }));
    return [...slot_filters.filter(filter => filter.slot <= open), ...behind];
}
