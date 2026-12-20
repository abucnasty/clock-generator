import type { Config } from "../../src/config";
import { configForSimulator } from "../../src/crafting/plan/core-config";
import type { ItemQuantity } from "../../src/crafting/plan/unclocked-run-types";
import { ItemMap, type ItemRef } from "../../src/data/item-ref";
import { askPartsOfConfig, type PartHand, type PartMachine, type PartStep } from "./core-part";

interface MachineStock extends PartMachine {
    blocked: boolean; crafts: number; started: number; total_crafted: number; inventory: ItemQuantity[]; self_ingredients: ItemQuantity[];
}

/** Schedule writes, ticks and reads in the original fixture order. Each result reads the corresponding answer after run(). */
export class PartScenario {
    private readonly steps: PartStep[] = [];
    private answers?: unknown[];
    private tick = 0;
    constructor(private readonly config: Config, private readonly phases: {machines?: boolean; drills?: boolean} = {}) {}

    advance(count: number) {
        for (let i = 0; i < count; i++) this.steps.push({probe_tick: {tick: ++this.tick, ...this.phases}});
    }
    write(step: PartStep) { this.steps.push(step); }
    read<T>(step: PartStep): () => T {
        const i = this.steps.push(step) - 1;
        return () => {
            if (!this.answers) throw new Error("Read the part scenario after run()");
            return this.answers[i] as T;
        };
    }
    machine(machine: string, stock: ItemRef[] = []) {
        const read = this.read<MachineStock>({ machine: { machine, stock } });
        return () => {
            const { inventory, self_ingredients, ...data } = read();
            return { ...data, inventory: new ItemMap(inventory.map(({ item, quantity }) => [item, quantity])),
                self_ingredients: new ItemMap(self_ingredients.map(({ item, quantity }) => [item, quantity])) };
        };
    }
    hand(inserter: string) { return this.read<Required<PartHand>>({hand: {inserter, phase: true}}); }
    quantity(container: string, item: ItemRef) { return this.read<number>({container: {container, item}}); }
    slots(container: string) { return this.read<[ItemRef | null, number][]>({slots: {container}}); }
    room(container: string, item: ItemRef) { return this.read<{room: number | "unbounded"; full: boolean}>({container_room: {container, item}}); }
    run() { this.answers = askPartsOfConfig(configForSimulator(this.config), this.steps).answers; }
}
