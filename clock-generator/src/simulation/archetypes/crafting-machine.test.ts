import { describe, test, expect } from "vitest"
import type { CraftingMachineObserver } from "../observers/observer";
import { CraftingMachineArchetype } from "./crafting-machine";
import { MachineState, MachineStatus } from "../../state";
import { Machine, MachineSpec, RecipeMetadata } from "../../entities";
import { Config, ConfigSchema } from "../../config/schema";
import { AlwaysEnabledControl } from "../../common/clock-position";
import { reasonText } from "../../state/reason-table";
import { SimulationContext } from "../../crafting/sequence/simulation-context";
import { BurnerEnergy } from "../components/burner-energy";
import { CraftingStatus, machineStatusOf } from "../../state/phase-codes";

/** A machine of the recipe; its prototype (none: an assembling machine) gives what it does by its kind, through its traits */
const createMachine = (recipeName: string, metadata: Partial<MachineSpec> = {}): Machine => {
    const id = -1;
    return Machine.createMachine(id, {
        crafting_speed: 1,
        productivity: 0,
        recipe: RecipeMetadata.fromRecipeName(recipeName),
        ...metadata,
    })
}

/** Whole ticks of the machine, every step in the phase table's order, as a context ticked by hand runs it */
const executeForTicks = (machine: CraftingMachineArchetype, ticks: number) => {
    for (let i = 0; i < ticks; i++) {
        machine.executeForTick();
    }
}

describe("Crafting machine", () => {
    test("machine never transitions while no inputs are fed to it", () => {
        const machine_state = MachineState.forMachine(
            createMachine("stone-brick", {
                crafting_speed: 91.899995803833,
                productivity: 50
            })
        )

        const machine = CraftingMachineArchetype.create({ machine_state })
        expect(machine_state.craftingProgress.progress).toBe(0);

        expect(machine_state.status).toBe(MachineStatus.INGREDIENT_SHORTAGE);

        executeForTicks(machine, 100);

        expect(machine_state.status).toBe(MachineStatus.INGREDIENT_SHORTAGE);
    });

    test("machine starts working when all inputs are satisfied", () => {
        const machine_state = MachineState.forMachine(
            createMachine("stone-brick", {
                crafting_speed: 91.899995803833,
                productivity: 50
            })
        )

        const machine = CraftingMachineArchetype.create({ machine_state })
        expect(machine_state.craftingProgress.progress).toBe(0);

        expect(machine_state.status).toBe(MachineStatus.INGREDIENT_SHORTAGE);

        executeForTicks(machine, 100);

        expect(machine_state.status).toBe(MachineStatus.INGREDIENT_SHORTAGE);

        machine_state.inventoryState.addQuantity("stone", 100);
        executeForTicks(machine, 1);
        expect(machine_state.status).toBe(MachineStatus.WORKING);
    });

    test.each([
        { input_amount: 60, expected_output: 45, bonus_progress: 0.0 },
        { input_amount: 50, expected_output: 37, bonus_progress: 0.5 },
        { input_amount: 40, expected_output: 30, bonus_progress: 0.0 },
        { input_amount: 30, expected_output: 22, bonus_progress: 0.5 },
        { input_amount: 15, expected_output: 10, bonus_progress: 0.5 },
    ])("machine $input_amount -> $expected_output with bonus $bonus_progress",
        ({ input_amount, expected_output, bonus_progress }) => {
            const machine_state = MachineState.forMachine(
                createMachine("stone-brick", {
                    crafting_speed: 91.899995803833,
                    productivity: 50,
                    prototype: "electric-furnace"
                })
            )
            const machine = CraftingMachineArchetype.create({ machine_state })

            machine_state.inventoryState.addQuantity("stone", input_amount);
            executeForTicks(machine, 500);

            const produced_stone_bricks = machine_state.inventoryState.getQuantity("stone-brick");
            expect(produced_stone_bricks).toBe(expected_output);
            expect(machine_state.yield.bonusProgress.progress).toBe(bonus_progress);
        }
    )

    test("furnace stops crafting when output reaches max stack size", () => {
        const machine_state = MachineState.forMachine(
            createMachine("stone-brick", {
                crafting_speed: 91.899995803833,
                productivity: 50,
                prototype: "electric-furnace"
            })
        )
        const machine = CraftingMachineArchetype.create({ machine_state })

        machine_state.inventoryState.addQuantity("stone", 1_000_000);

        // Run for enough ticks to craft all possible items
        executeForTicks(machine, 200);

        const produced_stone_bricks = machine_state.inventoryState.getQuantity("stone-brick");
        expect(produced_stone_bricks).toBe(100);

        expect(machine_state.status).toBe(MachineStatus.OUTPUT_FULL);
    });

    test("assembly machine stops crafting when output reaches max stack size", () => {
        const machine_state = MachineState.forMachine(
            createMachine("automation-science-pack", {
                crafting_speed: 60,
                productivity: 100,
            })
        )
        const machine = CraftingMachineArchetype.create({ machine_state })

        machine_state.inventoryState.addQuantity("copper-plate", 1_000_000);
        machine_state.inventoryState.addQuantity("iron-gear-wheel", 1_000_000);

        executeForTicks(machine, 550);

        const produced_automation_science_packs = machine_state.inventoryState.getQuantity("automation-science-pack");
        expect(produced_automation_science_packs).toBe(200);

        expect(machine_state.status).toBe(MachineStatus.OUTPUT_FULL);
    });

    test("machine is output full when the next craft does not fit under max stack size", () => {
        const machine_state = MachineState.forMachine(
            createMachine("plastic-bar", {
                crafting_speed: 99.194,
                productivity: 300,
            })
        )
        const machine = CraftingMachineArchetype.create({ machine_state })
        machine_state.status = MachineStatus.WORKING

        // e.g. a stack size 15 inserter leaves an odd count; 1 free slot cannot fit a 2-item craft
        machine_state.inventoryState.addQuantity("coal", 1_000);
        machine_state.inventoryState.addQuantity("plastic-bar", 99);
        executeForTicks(machine, 10);

        expect(machine_state.inventoryState.getQuantity("plastic-bar")).toBe(99);
        expect(machine_state.status).toBe(MachineStatus.OUTPUT_FULL);
    });
});
describe("Crafting machine holding the products of a finished craft", () => {
    // 2 plastic bars a craft from 1 coal, one craft a tick, under a stack size of 100
    const holdingMachine = () => {
        const machine_state = MachineState.forMachine(createMachine("plastic-bar", { crafting_speed: 60, productivity: 0 }))
        const machine = CraftingMachineArchetype.create({ machine_state })
        machine_state.status = MachineStatus.WORKING
        // the one coal makes a craft whose 2 bars do not fit next to the 99 in the output
        machine_state.inventoryState.addQuantity("coal", 1)
        machine_state.inventoryState.addQuantity("plastic-bar", 99)
        executeForTicks(machine, 5)
        return { machine_state, machine }
    }

    // Inserters update before machines in a tick and the recorder samples after both: an inserter that takes products from
    // a machine in a tick and the machine putting its held products in are in the same sample, as in the game
    test("a machine short of ingredients puts held products in its output in the tick there is room for them", () => {
        const { machine_state, machine } = holdingMachine()
        expect(machine_state.craftCount).toBe(1)
        expect(machine_state.yield.pendingOutput).toBe(2)
        expect(machine_state.inventoryState.getQuantity("plastic-bar")).toBe(99)

        // it waits while there is no room, and has nothing to craft with
        executeForTicks(machine, 3)
        expect(machine_state.yield.pendingOutput).toBe(2)
        expect(machine_state.inventoryState.getQuantity("coal")).toBe(0)

        // an inserter takes 10 bars earlier in a tick: the machine's update in that same tick puts the 2 in, whatever its status
        machine_state.inventoryState.setQuantity("plastic-bar", 89)
        executeForTicks(machine, 1)
        expect(machine_state.yield.pendingOutput).toBe(0)
        expect(machine_state.inventoryState.getQuantity("plastic-bar")).toBe(91)
        expect(machine_state.status).toBe(MachineStatus.INGREDIENT_SHORTAGE)
    })
})

/**
 * The output block as recorded in Factorio 2.1: a machine that cannot start a craft shows full output while its
 * output is at overload multiplier x recipe amount (productivity not counted) and ingredient shortage below it,
 * but a machine with its ingredients keeps crafting past the block, up to the stack size.
 */
describe("Crafting machine at the output block", () => {
    // rocket-fuel-from-jelly in the gleba rocket fuel recordings: 7.09 ticks per craft, 1 rocket fuel per craft and
    // 3 more from 300% productivity, output block 11 (overload multiplier 11 x 1), stack size 20
    const createRocketFuel = (rocket_fuel: number, crafts_of_ingredients: number) => {
        const machine_state = MachineState.forMachine(
            createMachine("rocket-fuel-from-jelly", { prototype: "biochamber", crafting_speed: 84.6655, productivity: 300 })
        )
        machine_state.fuelInventory.addQuantity("nutrients", 10)
        machine_state.inventoryState.addQuantity("rocket-fuel", rocket_fuel)
        machine_state.inventoryState.addQuantity("jelly", 30 * crafts_of_ingredients)
        machine_state.inventoryState.addQuantity("bioflux", 2 * crafts_of_ingredients)
        const machine = CraftingMachineArchetype.create({ machine_state })
        return { machine_state, machine }
    }

    test("the output block is the overload multiplier times the recipe amount, without productivity", () => {
        const { machine_state } = createRocketFuel(0, 0)
        expect(machine_state.machine.output.outputBlock).toEqual({ item_name: "rocket-fuel", held_limit: 11, max_stack_size: 20, ingredients_blocked_at: 11 })
    })

    // The cryogenic plant of the advanced circuit scaffold: 61.5 crafting speed, 2 plastic bars a craft, overload
    // multiplier 73, so an output block of 146 that a stack of 100 never reaches. Recorded in Factorio 2.1.21 on
    // 2026-10-10 with a full stack of 100 plastic bars in it and the status full_output: the coal inserter took a
    // hand at 69 coal (and at 53, 61 and 65) and dropped it, and showed waiting for space in the destination at 73,
    // the insertion limit. The plastic plants of the low density structure and the utility science scaffolds took
    // coal at a full stack as well (188 and 6 hands in their recordings).
    test("a machine whose output block is more than a stack takes ingredients with its stack full", () => {
        const machine_state = MachineState.forMachine(createMachine("plastic-bar", { crafting_speed: 61.5, productivity: 300 }))
        expect(machine_state.machine.output.outputBlock).toEqual({ item_name: "plastic-bar", held_limit: 100, max_stack_size: 100, ingredients_blocked_at: 146 })
        machine_state.inventoryState.setQuantity("plastic-bar", 100)
        machine_state.inventoryState.setQuantity("coal", 69)
        expect(machine_state.ingress.outputBlocked()).toBe(false)
        expect(machine_state.ingress.blocked("coal")).toBe(false)
        expect(machine_state.ingress.takesNothing()).toBe(false)
        machine_state.inventoryState.setQuantity("coal", 73)
        expect(machine_state.ingress.blocked("coal")).toBe(true)
        expect(machine_state.ingress.takesNothing()).toBe(true)
    })

    test("a machine tells the inserters that wait on it whether it finished a craft in its last tick, and whether its output was at the block then", () => {
        const { machine_state, machine } = createRocketFuel(11, 2)
        executeForTicks(machine, 1)
        expect(machine_state.wakes.outputBlockedAfterLastTick).toBe(true)
        expect(machine_state.wakes.finishedCraftInLastTick).toBe(false)
        // 7.09 ticks a craft: only the tick the first craft finishes in says so
        let ticks = 1
        while (machine_state.craftCount === 0 && ticks < 20) {
            expect(machine_state.wakes.finishedCraftInLastTick).toBe(false)
            executeForTicks(machine, 1)
            ticks += 1
        }
        expect(machine_state.craftCount).toBe(1)
        expect(machine_state.wakes.finishedCraftInLastTick).toBe(true)
        executeForTicks(machine, 1)
        expect(machine_state.wakes.finishedCraftInLastTick).toBe(false)
        // an output inserter takes the products: the machine says so once its own tick is done
        machine_state.inventoryState.setQuantity("rocket-fuel", 0)
        expect(machine_state.wakes.outputBlockedAfterLastTick).toBe(true)
        executeForTicks(machine, 1)
        expect(machine_state.wakes.outputBlockedAfterLastTick).toBe(false)
    })

    // the lowest output the game showed full output at and the highest it showed ingredient shortage at, per recording
    test.each([
        { recipe: "advanced-circuit", crafting_speed: 100.0625, productivity: 175, block: 21 },         // full at 21, short at 20
        { recipe: "engine-unit", crafting_speed: 49.0859375, productivity: 100, block: 7 },             // full at 16, short at 0
        { recipe: "chemical-science-pack", crafting_speed: 66.0253125, productivity: 100, block: 10 },  // full at 12, short at 8
        { recipe: "utility-science-pack", crafting_speed: 52.9159375, productivity: 100, block: 12 },   // full at 14, short at 6
        { recipe: "casting-low-density-structure", crafting_speed: 225.331, productivity: 300, block: 19 }, // full at 20, short at 16
        { recipe: "tungsten-plate", crafting_speed: 169.331, productivity: 150, block: 21 },            // full at 28, short at 16
    ])("$recipe blocks at $block like in game", ({ recipe, crafting_speed, productivity, block }) => {
        const machine = createMachine(recipe, { crafting_speed, productivity })
        expect(machine.output.outputBlock.held_limit).toBe(block)
    })

    test("keeps crafting with its ingredients while its output is over the block", () => {
        // in game a craft started with 12 rocket fuel in the output and finished at 14 (gleba recording, tick 65)
        const { machine_state, machine } = createRocketFuel(12, 2)
        executeForTicks(machine, 1)
        expect(machine_state.status).toBe(MachineStatus.WORKING)
        executeForTicks(machine, 20)
        expect(machine_state.craftCount).toBe(2)
        expect(machine_state.inventoryState.getQuantity("rocket-fuel")).toBe(20)
        expect(machine_state.status).toBe(MachineStatus.OUTPUT_FULL)
    })

    test("is output full once out of ingredients with its output at the block, and short of ingredients under it", () => {
        // in game: 16 rocket fuel and too little jelly shows full output, 8 left after a pickup shows ingredient shortage
        const { machine_state, machine } = createRocketFuel(16, 0)
        executeForTicks(machine, 2)
        expect(machine_state.status).toBe(MachineStatus.OUTPUT_FULL)
        machine_state.inventoryState.setQuantity("rocket-fuel", 11)
        executeForTicks(machine, 2)
        expect(machine_state.status).toBe(MachineStatus.OUTPUT_FULL)
        machine_state.inventoryState.setQuantity("rocket-fuel", 8)
        executeForTicks(machine, 1)
        expect(machine_state.status).toBe(MachineStatus.INGREDIENT_SHORTAGE)
    })

    test("a full output machine works again as soon as its ingredients arrive, even at the block", () => {
        // in game an advanced circuit machine at its block of 21 started a craft the tick its copper cable arrived
        const { machine_state, machine } = createRocketFuel(12, 0)
        // a burner that worked before holds the energy that is over a tick of work, enough to start on
        const entity = machine_state.machine
        const energy = machine_state.energy as BurnerEnergy
        energy.energy_buffer_mj = entity.fuel_slot!.energy_per_craft_mj * entity.crafting_rate.crafts_per_tick / 15
        executeForTicks(machine, 2)
        expect(machine_state.status).toBe(MachineStatus.OUTPUT_FULL)
        machine_state.inventoryState.addQuantity("jelly", 30)
        machine_state.inventoryState.addQuantity("bioflux", 2)
        executeForTicks(machine, 1)
        expect(machine_state.status).toBe(MachineStatus.WORKING)
        expect(machine_state.inventoryState.getQuantity("jelly")).toBe(0)
    })

    test("its inserters only fetch ingredients while the output is under the block", () => {
        const { machine_state } = createRocketFuel(11, 0)
        expect(machine_state.ingress.blocked("jelly")).toBe(true)
        machine_state.inventoryState.setQuantity("rocket-fuel", 10)
        expect(machine_state.ingress.blocked("jelly")).toBe(false)
    })

    test("an idle machine started with its output at the block shows full output", () => {
        const { machine_state, machine } = createRocketFuel(11, 0)
        expect(machine_state.status).toBe(MachineStatus.INGREDIENT_SHORTAGE)
        executeForTicks(machine, 1)
        expect(machine_state.status).toBe(MachineStatus.OUTPUT_FULL)
    })
})

describe("Crafting machine with a fuel slot", () => {
    // 4s recipe at crafting speed 2: 120 ticks per craft, 1 MJ per craft, so one 2 MJ nutrient pays for 2 crafts
    const createBiochamberState = (mash: number, nutrients: number) => {
        const machine_state = MachineState.forMachine(
            createMachine("nutrients-from-yumako-mash", { prototype: "biochamber", crafting_speed: 2 })
        )
        machine_state.inventoryState.addQuantity("yumako-mash", mash)
        machine_state.fuelInventory.addQuantity("nutrients", nutrients)
        const machine = CraftingMachineArchetype.create({ machine_state })
        return { machine_state, machine }
    }

    // the nutrients the recipe makes are taken away so a full output never stops the machine
    const run = (machine_state: MachineState, machine: CraftingMachineArchetype, ticks: number) => {
        for (let i = 0; i < ticks; i++) {
            executeForTicks(machine, 1)
            machine_state.inventoryState.setQuantity("nutrients", 0)
        }
    }

    test("does not start a craft, or consume its ingredients, without fuel", () => {
        const { machine_state, machine } = createBiochamberState(8, 0)
        run(machine_state, machine, 300)
        expect(machine_state.status).toBe(MachineStatus.NO_FUEL)
        expect(machine_state.craftCount).toBe(0)
        expect(machine_state.inventoryState.getQuantity("yumako-mash")).toBe(8)
    })

    // a nutrient pays for the 240 ticks of two crafts. 120 steps of 1/30 s fall short of the 4 s by rounding, so the
    // first craft finishes a tick late and the second, started in that tick, is a few 1e-15 of a craft short when the
    // energy runs out: it waits for fuel (how the game's burner spends that last sliver was not recorded)
    test("burns one nutrient for two crafts' ticks of work", () => {
        const { machine_state, machine } = createBiochamberState(12, 1)
        run(machine_state, machine, 600)
        expect([machine_state.craftsStarted, machine_state.craftCount]).toEqual([2, 1])
        expect(machine_state.craftingProgress.progress).toBeGreaterThan(1 - 1e-12)
        expect(machine_state.fuelInventory.getQuantity("nutrients")).toBe(0)
        expect(machine_state.status).toBe(MachineStatus.NO_FUEL)
    })

    test("a machine with ingredients and no fuel is out of fuel, not short of ingredients", () => {
        const { machine_state, machine } = createBiochamberState(8, 0)
        executeForTicks(machine, 1)
        expect(machine_state.status).toBe(MachineStatus.NO_FUEL)
    })

    test("works on the tick after an inserter drops fuel in", () => {
        const { machine_state, machine } = createBiochamberState(8, 0)
        executeForTicks(machine, 1)
        expect(machine_state.status).toBe(MachineStatus.NO_FUEL)
        machine_state.ingress.insert("nutrients", 1)
        executeForTicks(machine, 1)
        expect(machine_state.status).toBe(MachineStatus.WORKING)
        // a craft started once the machine had fuel to burn; it finishes a tick late, as 120 steps of 1/30 s fall short
        // of the 4 s by rounding
        run(machine_state, machine, 120)
        expect([machine_state.craftsStarted, machine_state.craftCount]).toEqual([1, 0])
        run(machine_state, machine, 1)
        expect(machine_state.craftCount).toBe(1)
    })

    test("a machine with fuel and no ingredients is short of ingredients, not out of fuel", () => {
        const { machine_state, machine } = createBiochamberState(0, 1)
        executeForTicks(machine, 1)
        expect(machine_state.status).toBe(MachineStatus.INGREDIENT_SHORTAGE)
    })

    test("is out of fuel before it is output full", () => {
        // an idle machine with its output at the block shows full output, unless it has no fuel
        const { machine_state, machine } = createBiochamberState(0, 0)
        machine_state.inventoryState.setQuantity("nutrients", machine_state.machine.output.outputBlock.held_limit)
        executeForTicks(machine, 1)
        expect(machine_state.status).toBe(MachineStatus.NO_FUEL)
        // with fuel, the full output is what stops it
        machine_state.ingress.insert("nutrients", 1)
        executeForTicks(machine, 1)
        expect(machine_state.status).toBe(MachineStatus.OUTPUT_FULL)
    })

    test("a craft in progress waits for fuel and resumes where it stopped", () => {
        const { machine_state, machine } = createBiochamberState(16, 1)
        run(machine_state, machine, 180)
        // second craft is half done and has used up the nutrient
        expect(machine_state.craftCount).toBe(1)
        // the first craft finished a tick late, so the second is a few 1e-15 of a craft short when the energy runs out
        run(machine_state, machine, 100)
        expect(machine_state.craftCount).toBe(1)
        expect(machine_state.craftingProgress.progress).toBeGreaterThan(1 - 1e-12)
        expect(machine_state.status).toBe(MachineStatus.NO_FUEL)
        machine_state.fuelInventory.addQuantity("nutrients", 1)
        run(machine_state, machine, 400)
        expect(machine_state.craftCount).toBe(4)
        expect(machine_state.inventoryState.getQuantity("yumako-mash")).toBe(0)
    })

    test("machines without a fuel slot are unaffected", () => {
        const machine_state = MachineState.forMachine(createMachine("iron-gear-wheel"))
        machine_state.inventoryState.addQuantity("iron-plate", 2)
        executeForTicks(CraftingMachineArchetype.create({ machine_state }), 60)
        expect(machine_state.craftCount).toBe(1)
    })

    test("accepts fuel up to its insertion limit, even while the output is full", () => {
        const { machine_state } = createBiochamberState(0, 0)
        expect(machine_state.ingress.slotOf("nutrients")).toBeGreaterThanOrEqual(0)
        expect(machine_state.ingress.blocked("nutrients")).toBe(false)
        machine_state.fuelInventory.addQuantity("nutrients", machine_state.machine.fuel_slot!.automated_insertion_limit)
        expect(machine_state.ingress.blocked("nutrients")).toBe(true)
        expect(machine_state.ingress.slotOf("coal")).toBe(-1)
    })

    // a burner tops its buffer up only after a tick it keeps working, so a stopped one keeps the 1/15 of a tick its buffer
    // holds over a tick of work: the tick it starts again makes 1/15 of a tick's progress
    test("starts again on the 1/15 of a tick of energy it kept when it stopped (same-tick rule 15)", () => {
        const { machine_state, machine } = createBiochamberState(4, 1)
        const entity = machine_state.machine
        const per_tick = entity.fuel_slot!.energy_per_craft_mj * entity.crafting_rate.crafts_per_tick
        let ticks = 0
        while (machine_state.craftCount === 0 && ticks < 200) {
            run(machine_state, machine, 1)
            ticks += 1
        }
        expect(machine_state.craftCount).toBe(1)
        // the craft that finished leaves nothing to craft with: the next tick it stops
        run(machine_state, machine, 1)
        expect(machine_state.status).toBe(MachineStatus.INGREDIENT_SHORTAGE)
        const energy = machine_state.energy as BurnerEnergy
        expect(energy.energy_buffer_mj).toBeCloseTo(per_tick / 15, 12)

        machine_state.inventoryState.addQuantity("yumako-mash", 4)
        run(machine_state, machine, 1)
        expect(machine_state.status).toBe(MachineStatus.WORKING)
        expect(machine_state.craftsStarted).toBe(2)
        expect(machine_state.craftingProgress.progress).toBeCloseTo(entity.crafting_rate.crafts_per_tick / 15, 12)
    })
})

// as recorded in Factorio 2.1.21 on a pentapod egg biochamber at crafting speed 64.5 with +150% productivity and
// +1020% energy consumption: fuel slot filled up to 9 nutrients, ingredients up to 210 nutrients and 7 eggs
describe("Crafting machine with a pentapod egg recipe", () => {
    const createEggState = () => MachineState.forMachine(createMachine("pentapod-egg", {
        prototype: "biochamber", crafting_speed: 64.5, productivity: 150, energy_consumption_bonus: 1020,
    }))
    const eggsGiven = (machine_state: MachineState) => machine_state.ingress.ingredientQuantity("pentapod-egg")
    const eggsMade = (machine_state: MachineState) => machine_state.inventoryState.getQuantity("pentapod-egg")
    const nutrientsToCraft = (machine_state: MachineState) => machine_state.ingress.ingredientQuantity("nutrients")
    const nutrientsToBurn = (machine_state: MachineState) => machine_state.fuelInventory.getQuantity("nutrients")

    test("a hand of nutrients goes whole to the fuel slot while that is below its limit, and to the ingredients otherwise", () => {
        const machine_state = createEggState()
        expect(machine_state.machine.fuel_slot!.automated_insertion_limit).toBe(9)
        machine_state.fuelInventory.addQuantity("nutrients", 8)
        machine_state.ingress.insert("nutrients", 16)
        expect([nutrientsToBurn(machine_state), nutrientsToCraft(machine_state)]).toEqual([24, 0])
        machine_state.ingress.insert("nutrients", 16)
        expect([nutrientsToBurn(machine_state), nutrientsToCraft(machine_state)]).toEqual([24, 16])
    })

    test("takes nutrients for a low fuel slot even when the ingredient is at its insertion limit", () => {
        const machine_state = createEggState()
        machine_state.fuelInventory.addQuantity("nutrients", 9)
        machine_state.inventoryState.addQuantity("nutrients", 209)
        expect(machine_state.ingress.blocked("nutrients")).toBe(false)
        machine_state.inventoryState.addQuantity("nutrients", 1)
        expect(machine_state.ingress.blocked("nutrients")).toBe(true)
        machine_state.fuelInventory.removeQuantity("nutrients", 1)
        expect(machine_state.ingress.blocked("nutrients")).toBe(false)
    })

    test("starts with the eggs it is filled up to, since the recipe cannot start without one, and then takes no more", () => {
        const machine_state = createEggState()
        expect(eggsGiven(machine_state)).toBe(7)
        expect(machine_state.ingress.blocked("pentapod-egg")).toBe(true)
        machine_state.selfIngredients.removeQuantity("pentapod-egg", 1)
        expect(machine_state.ingress.blocked("pentapod-egg")).toBe(false)
    })

    test("a craft makes 2 eggs and a full productivity bar 1, and the eggs it makes are not the eggs it crafts from", () => {
        const machine_state = createEggState()
        machine_state.fuelInventory.addQuantity("nutrients", 20)
        machine_state.inventoryState.addQuantity("nutrients", 60)
        machine_state.selfIngredients.setQuantity("pentapod-egg", 2)
        const machine = CraftingMachineArchetype.create({ machine_state })
        // two crafts of 14 ticks each fill the bar 3 times
        executeForTicks(machine, 40)
        expect(machine_state.craftCount).toBe(2)
        expect(eggsMade(machine_state)).toBe(2 * 2 + 3)
        expect(eggsGiven(machine_state)).toBe(0)
        expect(nutrientsToCraft(machine_state)).toBe(0)
        expect(machine_state.status).toBe(MachineStatus.INGREDIENT_SHORTAGE)
    })

    test("makes 3.5 eggs a craft on average", () => {
        expect(createEggState().machine.output.amount_per_craft.toDecimal()).toBe(3.5)
    })
})

describe("Crafting machine with several outputs", () => {
    // jellynut-processing: 1 jellynut -> 4 jelly and 1 jellynut-seed at 2%, in 1s
    const createProcessing = (productivity = 0) => {
        const machine_state = MachineState.forMachine(
            createMachine("jellynut-processing", { prototype: "biochamber", productivity })
        )
        machine_state.fuelInventory.addQuantity("nutrients", 5)
        return { machine_state, machine: CraftingMachineArchetype.create({ machine_state }) }
    }

    test("the main product is the result with the largest expected amount", () => {
        const { machine_state } = createProcessing()
        expect(machine_state.machine.output.item_name).toBe("jelly")
        expect(machine_state.machine.outputs.map(it => it.item_name)).toEqual(["jelly", "jellynut-seed"])
    })

    test("a by-product is made at its expected amount, carrying fractions over", () => {
        const { machine_state, machine } = createProcessing()
        machine_state.inventoryState.addQuantity("jellynut", 50)
        // a tick more than the crafts take: a burner that has not worked yet takes its energy from the fuel first
        for (let i = 0; i < 50 * 60 + 1; i++) {
            executeForTicks(machine, 1)
            machine_state.inventoryState.setQuantity("jelly", 0)
            machine_state.fuelInventory.setQuantity("nutrients", 5)
        }
        expect(machine_state.craftCount).toBe(50)
        expect(machine_state.inventoryState.getQuantity("jellynut-seed")).toBe(1)
    })

    test("productivity multiplies a by-product's rate", () => {
        const { machine_state } = createProcessing(100)
        const seed = machine_state.machine.outputs[1]
        expect(seed.amount_per_craft.toDecimal()).toBeCloseTo(0.04)
        expect(seed.production_rate.amount_per_second.toDecimal()).toBeCloseTo(0.04)
    })

    test("the machine is output full as soon as any output reaches its stack size", () => {
        const { machine_state, machine } = createProcessing()
        const seed_stack_size = machine_state.machine.outputs[1].outputBlock.max_stack_size
        machine_state.inventoryState.addQuantity("jellynut", 10)
        executeForTicks(machine, 5)
        expect(machine_state.status).toBe(MachineStatus.WORKING)
        machine_state.inventoryState.setQuantity("jellynut-seed", seed_stack_size)
        executeForTicks(machine, 120)
        expect(machine_state.status).toBe(MachineStatus.OUTPUT_FULL)
        // the craft that was underway finished and no other started
        expect(machine_state.inventoryState.getQuantity("jellynut")).toBe(9)

        machine_state.inventoryState.setQuantity("jellynut-seed", 0)
        executeForTicks(machine, 10)
        expect(machine_state.status).toBe(MachineStatus.WORKING)
    })
})

describe("Crafting machine: its steps and observers", () => {
    // iron gear wheels, 0.5 s a craft: at crafting speed 15 a craft takes 2 ticks, and +300% fills the bar 3 times a craft
    const gears = (productivity: number) => {
        const machine_state = MachineState.forMachine(createMachine("iron-gear-wheel", { crafting_speed: 15, productivity }))
        machine_state.inventoryState.addQuantity("iron-plate", 2)
        return { machine_state, machine: CraftingMachineArchetype.create({ machine_state }) }
    }

    /** What an observer is told, with the machine as it is at each call */
    const watching = (machine_state: MachineState) => {
        const changes: { from: string; to: string; reason: string; status_then: string; started_then: number }[] = []
        const ticks: { finished: boolean; decider: number | null }[] = []
        const observer: CraftingMachineObserver = {
            onStatusChange(from, to, reason) {
                changes.push({ from: machineStatusOf(from), to: machineStatusOf(to), reason: reasonText(reason.reasonId(from, to)),
                    status_then: machine_state.status, started_then: machine_state.craftsStarted })
            },
            onTick() {
                ticks.push({ finished: machine_state.wakes.finishedCraftInLastTick, decider: machine_state.wakes.windowOpeningTakeDecider })
            },
        }
        return { observer, changes, ticks }
    }

    test("pays a full productivity bar when the machine next puts its held products in the output, not on the tick it fills (same-tick rule 14)", () => {
        const { machine_state, machine } = gears(300)
        executeForTicks(machine, 1)
        // half a craft fills the bar one and a half times: nothing is paid on the tick it fills
        expect(machine_state.yield.bonusProgress.progress).toBeCloseTo(1.5, 12)
        expect(machine_state.productsFinished).toBe(0)

        machine.placeResults()
        // the bar is paid, once, as the held products go in, before the status rule
        machine.putHeldProductsInOutput()
        expect(machine_state.productsFinished).toBe(1)
        expect(machine_state.inventoryState.getQuantity("iron-gear-wheel")).toBe(1)
        expect(machine_state.yield.bonusProgress.progress).toBeCloseTo(0.5, 12)
        machine.statusRule()
        expect(machine_state.productsFinished).toBe(1)
        machine.statusStep()
        // then the craft finishes and pays the bars it filled
        expect(machine_state.productsFinished).toBe(4)
        expect(machine_state.inventoryState.getQuantity("iron-gear-wheel")).toBe(4)
        expect(machine_state.yield.bonusProgress.progress).toBe(0)
    })

    test("tells its observers of a change in the status rule, the status written first, before the machine crafts (same-tick rule 17)", () => {
        const { machine_state, machine } = gears(0)
        const { observer, changes } = watching(machine_state)
        machine.observers.add(observer)
        machine.placeResults()
        machine.putHeldProductsInOutput()
        machine.statusRule()
        expect(changes).toEqual([{ from: "INGREDIENT_SHORTAGE", to: "WORKING", reason: "machine has enough inputs for craft",
            status_then: "WORKING", started_then: 0 }])
        machine.statusStep()
        expect(machine_state.craftsStarted).toBe(1)
        machine.placeResults()
        machine.endOfTick()
        // the craft finishes in the next tick; with no plates left the machine is short of ingredients in the one after
        executeForTicks(machine, 2)
        expect(machine_state.craftCount).toBe(1)
        expect(changes.map(it => [it.from, it.to, it.reason])).toEqual([
            ["INGREDIENT_SHORTAGE", "WORKING", "machine has enough inputs for craft"],
            ["WORKING", "INGREDIENT_SHORTAGE", "not enough inputs for craft"],
        ])
    })

    test("writes its Wakes after its tick and before the observers of the tick, the decider cleared (same-tick rules 1 and 3)", () => {
        const { machine_state, machine } = gears(0)
        const { observer, ticks } = watching(machine_state)
        machine.observers.add(observer)
        executeForTicks(machine, 1)
        machine_state.wakes.windowOpeningTakeDecider = 3
        executeForTicks(machine, 1)
        // the craft finished in the second tick: the observers see the flags of that tick, and the decider gone
        expect(ticks).toEqual([{ finished: false, decider: null }, { finished: true, decider: null }])
        expect(machine_state.wakes.finishedCraftInLastTick).toBe(true)
        expect(machine_state.wakes.windowOpeningTakeDecider).toBe(null)
    })

    test("counts the crafts its Wakes report from its build on", () => {
        const machine_state = MachineState.forMachine(createMachine("iron-gear-wheel", { crafting_speed: 15 }))
        machine_state.craftCount = 5
        machine_state.craftsStarted = 5
        const machine = CraftingMachineArchetype.create({ machine_state })
        executeForTicks(machine, 1)
        expect(machine_state.wakes.finishedCraftInLastTick).toBe(false)
        expect(machine_state.wakes.startedCraftInLastTick).toBe(false)
    })

    test("tells observers taken off nothing more, and keeps the others", () => {
        const { machine_state, machine } = gears(0)
        const kept = watching(machine_state)
        const taken = watching(machine_state)
        machine.observers.add(kept.observer)
        machine.observers.add(taken.observer)
        machine.observers.remove(new Set([taken.observer]))
        expect(machine.observers.list()).toEqual([kept.observer])
        executeForTicks(machine, 1)
        expect(kept.changes).toHaveLength(1)
        expect(kept.ticks).toHaveLength(1)
        expect(taken.changes).toHaveLength(0)
        expect(taken.ticks).toHaveLength(0)
    })

    // one key for the machine, its components' in a fixed order (P4 3.4): Storage, Crafting, Yield, Wakes, Energy
    test("keys what its components keep: its inventories, status and craft, held products and bars, last tick's flags, energy", () => {
        const { machine_state, machine } = gears(0)
        expect(machine.stateKey()).toBe(`[["iron-gear-wheel",0],["iron-plate",2]];{};[]|${CraftingStatus.ITEM_INGREDIENT_SHORTAGE};false;0|0;0;[]|false;false;false|`)
        executeForTicks(machine, 1)
        expect(machine_state.crafting.status).toBe(CraftingStatus.WORKING)
        // the plates taken, the half craft (in billionths of a craft), the started craft its Wakes report; an electric
        // machine's energy keys nothing
        expect(machine.stateKey()).toBe(`[["iron-gear-wheel",0],["iron-plate",0]];{};[]|${CraftingStatus.WORKING};true;500000000|0;0;[]|false;false;true|`)
        expect(machine.stateKey()).toBe([machine_state.storageKey(), machine_state.crafting.key(), machine_state.yield.key(),
            machine_state.wakes.key(), machine_state.energy.key()].join("|"))
    })
})

/**
 * Crafts that end on a whole tick in exact arithmetic, as recorded in Factorio 2.1.24 (nine machines, 3,500 ticks each,
 * ingredients and fuel kept up, products taken every tick). The game keeps a craft's progress in recipe seconds as a
 * double and adds crafting speed / 60 a tick: the craft finishes in the tick that sum reaches the recipe time, with no
 * tolerance, and the rest of the step goes on to the next craft. A rest above 0 takes the next craft's ingredients in the
 * same tick (233/640, 1/60, 1/40, 1/600 of a craft a tick), a rest of exactly 0 in the next tick (1/8), and a sum that
 * falls short by rounding finishes the craft a tick late, the next craft taking its ingredients in that late tick (1/30
 * on 0.5 s, 1/192 on 3.2 s). Ticks count from the tick of the first take (tick 1). The productivity bonus counts payouts
 * (the battery plant pays two in some ticks).
 */
describe("Crafting machine: a craft that ends on a whole tick (Factorio 2.1.24)", () => {
    const TICKS = 3_500
    const CASES = [
        { name: "cryogenic plant, battery, prod 200%", recipe: "battery", prototype: "cryogenic-plant", speed: 87.375, productivity: 200,
            recipe_seconds: 4, takes: [1, 3, 6], finishes: [3, 6, 9], bonus: [3, 3, 6], counts: [1_275, 1_274, 2_548],
            whole_tick: { finish: 640, take: 640 } },
        { name: "assembling machine 3, iron gear wheel, speed 1", recipe: "iron-gear-wheel", prototype: "assembling-machine-3", speed: 1, productivity: 0,
            recipe_seconds: 0.5, takes: [1, 31, 61], finishes: [31, 61, 91], bonus: [], counts: [117, 116, 0],
            whole_tick: { finish: 31, take: 31 } },
        { name: "assembling machine 3, iron gear wheel, speed 3.75", recipe: "iron-gear-wheel", prototype: "assembling-machine-3", speed: 3.75, productivity: 0,
            recipe_seconds: 0.5, takes: [1, 9, 17], finishes: [8, 16, 24], bonus: [], counts: [438, 437, 0],
            whole_tick: { finish: 8, take: 9 } },
        { name: "assembling machine 3, copper cable, prod 50%", recipe: "copper-cable", prototype: "assembling-machine-3", speed: 3.75, productivity: 50,
            recipe_seconds: 0.5, takes: [1, 9, 17], finishes: [8, 16, 24], bonus: [16, 32, 48], counts: [438, 437, 218],
            whole_tick: { finish: 16, take: 17 } },
        { name: "chemical plant, plastic bar, prod 300%", recipe: "plastic-bar", prototype: "chemical-plant", speed: 1, productivity: 300,
            recipe_seconds: 1, takes: [1, 60, 120], finishes: [60, 120, 180], bonus: [21, 41, 60], counts: [59, 58, 174],
            whole_tick: { finish: 60, take: 60 } },
        { name: "assembling machine 1, iron gear wheel, speed 0.5", recipe: "iron-gear-wheel", prototype: "assembling-machine-1", speed: 0.5, productivity: 0,
            recipe_seconds: 0.5, takes: [1, 60, 120], finishes: [60, 120, 180], bonus: [], counts: [59, 58, 0],
            whole_tick: { finish: 60, take: 60 } },
        { name: "assembling machine 2, iron gear wheel, speed 0.75", recipe: "iron-gear-wheel", prototype: "assembling-machine-2", speed: 0.75, productivity: 0,
            recipe_seconds: 0.5, takes: [1, 40, 80], finishes: [40, 80, 120], bonus: [], counts: [88, 87, 0],
            whole_tick: { finish: 40, take: 40 } },
        { name: "stone furnace on coal, iron plate", recipe: "iron-plate", prototype: "stone-furnace", speed: 1, productivity: 0, fuel: "coal",
            recipe_seconds: 3.2, takes: [1, 193, 385], finishes: [193, 385, 577], bonus: [], counts: [19, 18, 0],
            whole_tick: { finish: 193, take: 193 } },
        { name: "captive biter spawner on bioflux, biter egg", recipe: "biter-egg", prototype: "captive-biter-spawner", speed: 1, productivity: 0, fuel: "bioflux",
            recipe_seconds: 10, takes: [1, 600, 1_200], finishes: [600, 1_200, 1_800], bonus: [], counts: [6, 5, 0],
            whole_tick: { finish: 600, take: 600 } },
    ]

    /** The ticks of every take (a craft started), finish and bonus payout over TICKS ticks from the first take */
    const run = ({ recipe, prototype, speed, productivity, fuel }: typeof CASES[number]) => {
        const metadata = RecipeMetadata.fromRecipeName(recipe)
        const machine_state = MachineState.forMachine(createMachine(recipe, { prototype, crafting_speed: speed, productivity, ...(fuel && { fuel }) }))
        const machine = CraftingMachineArchetype.create({ machine_state })
        const ingredients = metadata.raw.ingredients.filter(it => it.type !== "fluid").map(it => it.name)
        const products = metadata.raw.results.filter(it => it.type !== "fluid").map(it => it.name)
        const takes: number[] = [], finishes: number[] = [], bonus: number[] = []
        let first: number | null = null
        for (let tick = 1; tick <= TICKS + 5; tick++) {
            for (const ingredient of ingredients) {
                if (machine_state.inventoryState.getQuantity(ingredient) < 50) machine_state.inventoryState.addQuantity(ingredient, 100)
            }
            if (fuel && machine_state.fuelInventory.getQuantity(fuel) < 5) machine_state.fuelInventory.addQuantity(fuel, 10)
            const started = machine_state.craftsStarted, finished = machine_state.craftCount, made = machine_state.productsFinished
            executeForTicks(machine, 1)
            for (const product of products) machine_state.inventoryState.setQuantity(product, 0)
            if (machine_state.craftsStarted > started && first === null) first = tick
            const at = first === null ? null : tick - first + 1
            if (at === null || at > TICKS) continue
            for (let n = started; n < machine_state.craftsStarted; n++) takes.push(at)
            for (let n = finished; n < machine_state.craftCount; n++) finishes.push(at)
            for (let n = 0; n < (machine_state.productsFinished - made) - (machine_state.craftCount - finished); n++) bonus.push(at)
        }
        return { recipe_seconds: metadata.energy_required, takes, finishes, bonus }
    }

    test.each(CASES)("$name: takes, finishes and bonus payouts in the game's ticks", (game) => {
        const sim = run(game)
        expect(sim.recipe_seconds).toBe(game.recipe_seconds)
        expect({ takes: sim.takes.slice(0, 3), finishes: sim.finishes.slice(0, 3), bonus: sim.bonus.slice(0, 3) })
            .toEqual({ takes: game.takes, finishes: game.finishes, bonus: game.bonus })
        // the first craft that ends on a whole tick in exact arithmetic: the tick it finished, the tick the next took
        const whole = sim.finishes.findIndex(tick => tick >= game.whole_tick.finish)
        expect({ finish: sim.finishes[whole], take: sim.takes[whole + 1] }).toEqual(game.whole_tick)
        expect([sim.takes.length, sim.finishes.length, sim.bonus.length]).toEqual(game.counts)
    })
})

describe("Crafting machine in a control swap", () => {
    // an assembler fed from an infinity chest, its gears taken into a car (the shape of the phase table's trace build)
    const BUILD: Config = ConfigSchema.parse({
        setpoint: { item: "iron-gear-wheel", items_per_second: 1, copies: 1 },
        machines: [{ id: 1, recipe: "iron-gear-wheel", productivity: 0, crafting_speed: 1 }],
        inserters: [
            { id: 1, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 }, filters: ["iron-plate"] },
            { id: 2, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 2 }, filters: ["iron-gear-wheel"] },
        ],
        belts: [],
        chests: [
            { type: "infinity-chest", id: 1, item_filter: [{ item_name: "iron-plate", request_count: 100 }] },
            { type: "car", id: 2 },
        ],
    }) as Config;

    // the inserters and drills are put on their new controls in place (same-tick rule 12); a machine is left as it is
    test("leaves every machine as it is: the same archetype, its status and its observers", () => {
        const context = SimulationContext.fromConfig(BUILD);
        const [machine] = context.machines;
        const observer: CraftingMachineObserver = { onTick() { } };
        machine.observers.add(observer);
        machine.machine_state.status = MachineStatus.WORKING;
        const machines = context.machines;
        context.useControls({ inserter: () => AlwaysEnabledControl });
        expect(context.machines).toBe(machines);
        expect(context.machines).toHaveLength(1);
        expect(context.machines[0]).toBe(machine);
        expect(context.machines[0].observers.list()).toEqual([observer]);
        expect(context.machines[0].machine_state.status).toBe(MachineStatus.WORKING);
    })
})
