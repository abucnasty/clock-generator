import { describe, test, expect } from "vitest"
import { Belt } from "./belt";
import { BeltSpeed } from "./belt-speed";
import { BeltConfig } from "../../config"
import { fraction } from "../../data-types/fraction"
import { BeltStackSize } from "./belt-stack-size"

describe("Belt", () => {

    describe("Belt::tileSpeedDuration", () => {

        test.each([
            {name: "transport-belt", belt_speed: BeltSpeed.TRANSPORT_BELT, expected: fraction(32, 1), decimal: 32},
            {name: "fast-transport-belt", belt_speed: BeltSpeed.FAST_TRANSPORT_BELT, expected: fraction(32, 2), decimal: 16},
            {name: "express-transport-belt", belt_speed: BeltSpeed.EXPRESS_TRANSPORT_BELT, expected: fraction(32, 3), decimal: 10.666666666666666},
            {name: "turbo-transport-belt", belt_speed: BeltSpeed.TURBO_TRANSPORT_BELT, expected: fraction(32, 4), decimal: 8},
        ])("$name", ({belt_speed, expected, decimal}) => {
            const duration = Belt.ticksPerTile(belt_speed)
            expect(duration).toStrictEqual(expected)
            expect(duration.toDecimal()).toBe(decimal)
        })
    })

    describe("Belt::amountToDropAtTick", () => {
        // Native two-hand calibration: tests/game/mechanics/belt-drop/fixtures/turbo-stacks/README.md.
        // Offsets include every empty tick between the first and last deposit.
        test.each([
            {stackSize: BeltStackSize.TWO, amounts: [2, 2, 2, 0, 2, 0, 2, 0, 2, 0, 2, 0, 2]},
            {stackSize: BeltStackSize.THREE, amounts: [3, 3, 3, 0, 3, 0, 3]},
        ])("turbo native drop trace with stack size $stackSize", ({stackSize, amounts}) => {
            expect(amounts.map((_, tick) => Belt.amountToDropAtTick(BeltSpeed.TURBO_TRANSPORT_BELT, stackSize, tick)))
                .toEqual(amounts);
        });
    })

    describe("Belt::dropDuration", () => {
        test.each([
            {inserter_stack_size: 16, ticks: 5},
            {inserter_stack_size: 12, ticks: 3},
            {inserter_stack_size: 8, ticks: 2},
            {inserter_stack_size: 4, ticks: 1},
        ])("turbo-transport-belt dropping $inserter_stack_size items", ({inserter_stack_size, ticks}) => {
            const duration = Belt.dropDuration(BeltSpeed.TURBO_TRANSPORT_BELT, BeltStackSize.FOUR, inserter_stack_size)
            expect(duration.ticks).toBe(ticks)
        })
    })


    describe("every belt speed, belt stack 1 to 4, tick 0 to 499 and amount 0 to 249", () => {
        // One stack on each marked tick. After the first 16 ticks each speed repeats every 8 ticks.
        const first_ticks: [BeltSpeed, string][] = [
            [BeltSpeed.TRANSPORT_BELT, "1100000010000000"],
            [BeltSpeed.FAST_TRANSPORT_BELT, "1100100010001000"],
            [BeltSpeed.EXPRESS_TRANSPORT_BELT, "1110010010100100"],
            [BeltSpeed.TURBO_TRANSPORT_BELT, "1110101010101010"],
        ]
        test.each(first_ticks)("speed %i", (belt_speed, first) => {
            const drops = (tick: number) => first[tick < 16 ? tick : 8 + tick % 8] === "1"
            for (const stack of [1, 2, 3, 4] as BeltStackSize[]) {
                for (let tick = 0; tick < 500; tick++) {
                    expect(Belt.amountToDropAtTick(belt_speed, stack, tick), `stack ${stack} tick ${tick}`).toBe(drops(tick) ? stack : 0)
                }
                let [ticks, dropped] = [0, 0]
                for (let amount = 0; amount < 250; amount++) {
                    for (; dropped < amount; ticks++) dropped += drops(ticks) ? stack : 0
                    expect(Belt.dropDuration(belt_speed, stack, amount).ticks, `stack ${stack} amount ${amount}`).toBe(ticks)
                }
            }
        })
    })
})

describe("Belt.fromConfig", () => {
    // a name outside the schema's list is only possible for a config the schema did not read
    const beltOf = (type: string) => Belt.fromConfig({ id: 1, type, lanes: [{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 4 }, { ingredient: null, stack_size: 4 }] } as BeltConfig)

    // the prototype's speed (belt-speed.ts, which belt-speed.test.ts ties to the game data), in tiles a tick, times 480
    test.each([
        ["transport-belt", BeltSpeed.TRANSPORT_BELT],
        ["fast-transport-belt", BeltSpeed.FAST_TRANSPORT_BELT],
        ["express-transport-belt", BeltSpeed.EXPRESS_TRANSPORT_BELT],
        ["turbo-transport-belt", BeltSpeed.TURBO_TRANSPORT_BELT],
    ])("gives a %s the speed of its prototype: %i", (type, speed) => {
        expect(beltOf(type).belt_speed).toBe(speed)
    })

    test("refuses a prototype that is not a belt of the game, as one without a speed", () => {
        expect(() => beltOf("stone-belt")).toThrow("Belt speed must be set before building a Belt")
    })
})
