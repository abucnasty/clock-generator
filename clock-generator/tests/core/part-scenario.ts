import type { Config } from "../../src/config";
import { configForSimulator } from "../../src/crafting/plan/core-config";
import { askPartsOfConfig, type PartHand, type PartMachine, type PartStep } from "./core-part";

interface MachineStock extends PartMachine {
    blocked: boolean; crafts: number; started: number; total_crafted: number; inventory: Record<string, number>; self_ingredients: Record<string, number>;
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
    machine(machine: string, stock: string[] = []) { return this.read<MachineStock>({machine: {machine, stock}}); }
    hand(inserter: string) { return this.read<Required<PartHand>>({hand: {inserter, phase: true}}); }
    quantity(container: string, item: string) { return this.read<number>({container: {container, item}}); }
    slots(container: string) { return this.read<[string | null, number][]>({slots: {container}}); }
    room(container: string, item: string) { return this.read<{room: number | "unbounded"; full: boolean}>({container_room: {container, item}}); }
    run() { this.answers = askPartsOfConfig(configForSimulator(this.config), this.steps).answers; }
}
