import { itemLabel } from "../data/item-ref";
import { ItemMap, sameItem } from "../data/item-ref";
import { type ItemRef } from "../data/item-ref";
import assert from "../common/assert";
import { FactorioDataService } from "../data";
import { Chest, type MiningDrill } from "../entities";
import { burnerEnergyPerTick, drillEnergy } from "../entities/traits/energy";
import { weightUnits, weightUnitsOf } from "../common/item-weight";
import { moveBonusBar } from "./drill-bonus-bar";

/** Only the mined item changes while the generator evaluates a proposed drill window. */
interface DrillStock {
    available(): number;
    room(): number;
    put(amount: number): void;
    take(amount: number): void;
}

function finiteStock(capacity: number, amount = 0): DrillStock {
    return {
        available: () => amount,
        room: () => capacity - amount,
        put: added => { amount += added; },
        take: taken => { amount -= taken; },
    };
}

export function stockForDrill(chest: Chest, item: ItemRef): DrillStock {
    if (Chest.isBufferChest(chest)) return finiteStock(chest.getCapacity());
    if (Chest.isInfinityChest(chest)) {
        const filters = new ItemMap<number>(chest.item_filters.map(filter => [filter.item_name, filter.request_count]));
        return { available: () => filters.get(item) ?? 0, room: () => Infinity, put() {}, take() {} };
    }
    if (Chest.isSlotContainer(chest)) {
        const stack = FactorioDataService.findItemOrThrow(item).stack_size;
        let capacity = chest.getCapacity(item);
        let amount = 0;
        for (const content of chest.contents) {
            if (sameItem(content.item, item)) amount += content.count;
            else if (chest.slot_filters[content.slot - 1] === null) capacity -= stack;
        }
        return finiteStock(capacity, amount);
    }
    if (Chest.isRocketSilo(chest)) {
        if (chest.toInput(item)) {
            const stack = FactorioDataService.findItemOrThrow(item).stack_size;
            const limit = chest.input_limits.get(item)!.quantity;
            let input = chest.contents.reduce((n, c) => n + (sameItem(c.item, item) ? c.count : 0), 0);
            return { available: () => 0, room: () => input < limit ? stack - input : 0,
                put: added => { input += added; }, take() {} };
        }
        const used = chest.contents.reduce((n, c) => n + (sameItem(c.item, item) || chest.toInput(c.item) ? 0 : weightUnitsOf(c.item) * c.count), 0);
        const amount = chest.contents.reduce((n, c) => n + (sameItem(c.item, item) ? c.count : 0), 0);
        return finiteStock(Math.floor((weightUnits(chest.prototype.lift_weight) - used) / weightUnitsOf(item)), amount);
    }
    throw new Error(`Unsupported chest type: ${chest.chest_type}`);
}

/** One drill's bars and held items during the bounded window search. */
export class ChestDrillPrediction {
    private held = 0;
    private progress = 0;
    private readonly bonus = { bar: 0 };
    private powered: boolean;
    private readonly mining_time: number;
    private readonly step: number;
    private readonly bonus_step: number;

    constructor(drill: MiningDrill, chest: Chest) {
        if (Chest.isBufferChest(chest)) {
            assert(sameItem(chest.item_filter, drill.item.name),
                `Drill ${drill.entity_id.id} mines ${itemLabel(drill.item.name)} into buffer chest ${chest.entity_id.id}, which holds ${itemLabel(chest.item_filter)}`);
        }
        this.mining_time = drill.resource.minable.mining_time;
        this.step = drill.crafting_rate.amount_per_tick * this.mining_time;
        this.bonus_step = this.step * drill.productivity.normalized;
        this.powered = burnerEnergyPerTick(drillEnergy(FactorioDataService.getMiningDrillSpec(drill.meta.type))) === null;
    }

    key(): string {
        return `${this.held};${this.progress};${this.bonus.bar};${this.powered}`;
    }

    work(chest: DrillStock): void {
        const placed = Math.min(this.held, chest.room());
        chest.put(placed);
        this.held -= placed;
        if (this.held > 0) return;
        // A supplied burner spends its first working tick filling its energy buffer.
        if (!this.powered) {
            this.powered = true;
            return;
        }
        this.progress += this.step;
        while (this.progress >= this.mining_time) {
            this.progress -= this.mining_time;
            this.held++;
        }
        this.held += moveBonusBar(this.bonus, this.bonus_step, this.mining_time);
    }
}
