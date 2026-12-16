import path from "node:path";
import {expect, test} from "vitest";
import {LuaFactory} from "wasmoon";
import {composeProbeSource} from "../helpers/probe-source";

test("the composed short-period probe samples each entity through its own API", async () => {
    const factory = new LuaFactory();
    await factory.mountFile("short-period.lua", composeProbeSource(path.join(__dirname, "lpd-short-period-probe.lua")));
    const lua = await factory.createEngine();
    try {
        const result = lua.doStringSync(`
            local handler, report, finished
            game = {tick = 0}
            script = {on_nth_tick = function(_, callback) handler = callback end}
            helpers = {
                json_to_table = function()
                    return {
                        inputs = {
                            {id = 1, machine = 1, item = "iron-plate", product = "electronic-circuit"},
                            {id = 4, machine = 2, item = "plastic-bar", product = "advanced-circuit"},
                            {id = 7, machine = 2, item = "electronic-circuit", product = "advanced-circuit"},
                        },
                        minute = 4, expected = 4, period = 4, record_ticks = 8, steady_bound = 16, cap = 32,
                    }
                end,
                table_to_json = function(value) report = value; return "" end,
                write_file = function() end,
            }
            defines = {inventory = {chest = 1, crafter_input = 2}, wire_connector_id = {combinator_output_green = 1}}
            prototypes = {recipe = {["advanced-circuit"] = {products = {{name = "advanced-circuit", amount = 1}}}}}
            local entities = {}
            local function entity(name, kind, api)
                api.name, api.type, api.valid, api.unit_number = name, kind, true, #entities + 1
                entities[#entities + 1] = setmetatable(api, {
                    __index = function(_, key) error(kind .. " has no " .. key) end,
                    __newindex = function(_, key) error(kind .. " has no writable " .. key) end,
                })
                return api
            end
            local function inventory(stock)
                return {get_item_count = function() return stock end}
            end
            local function plant(recipe, speed)
                return entity("electromagnetic-plant", "assembling-machine", {
                    crafting_speed = speed, productivity_bonus = 1.75, products_finished = 0,
                    get_recipe = function() return {name = recipe} end,
                    get_output_inventory = function() return inventory(5) end,
                    get_inventory = function(slot) assert(slot == defines.inventory.crafter_input); return inventory(10) end,
                })
            end
            local function chest(name, kind, stock)
                return entity(name, kind, {
                    get_inventory = function(slot) assert(slot == defines.inventory.chest); return stock end,
                })
            end
            local position = {x = 0.5, y = 0.5}
            local function arm(item, source, sink)
                entity("stack-inserter", "inserter", {
                    pickup_target = source, drop_target = sink, pickup_position = position,
                    held_stack_position = position, held_stack = {valid_for_read = false},
                    inserter_target_pickup_count = 16,
                    get_filter = function() return {name = item} end,
                    get_control_behavior = function() return {disabled = false} end,
                })
            end
            local circuits, advanced = plant("electronic-circuit", 30), plant("advanced-circuit", 60)
            local iron = chest("infinity-chest", "infinity-container", inventory(200))
            local cable = chest("infinity-chest", "infinity-container", inventory(200))
            local plastic = chest("infinity-chest", "infinity-container", inventory(200))
            local bar = 10
            local bridge = chest("buffer-chest", "logistic-container", {
                supports_bar = function() return true end,
                get_bar = function() return bar end,
                set_bar = function(value) bar = value end,
                get_item_count = function() return 16 end,
            })
            local sink = entity("infinity-chest", "infinity-container", {remove_unfiltered_items = true})
            arm("iron-plate", iron, circuits)
            arm("copper-cable", cable, circuits)
            arm("copper-cable", cable, advanced)
            arm("plastic-bar", plastic, advanced)
            arm("copper-cable", cable, circuits)
            arm("electronic-circuit", circuits, bridge)
            arm("electronic-circuit", bridge, advanced)
            arm("advanced-circuit", advanced, sink)
            entity("beacon", "beacon", {})
            entity("substation", "electric-pole", {})
            entity("electric-energy-interface", "electric-energy-interface", {electric_buffer_size = 0, power_production = 0, energy = 0})
            entity("constant-combinator", "constant-combinator", {})
            entity("decider-combinator", "decider-combinator", {combinator_description = "Enable inputs"})
            entity("decider-combinator", "decider-combinator", {
                combinator_description = "Clock for advanced circuits",
                get_circuit_network = function() return {get_signal = function() return game.tick % 4 + 1 end} end,
            })

            assert(loadfile("short-period.lua"))(entities, nil, nil, {finish = function() finished = true end})
            for tick = 1, 32 do
                if not handler then break end
                game.tick, advanced.products_finished = tick, tick
                handler()
            end
            assert(finished, "the probe did not finish")
            return report
        `);
        expect(result).toMatchObject({
            plants: [
                {recipe: "electronic-circuit", speed: 30, productivity: 1.75},
                {recipe: "advanced-circuit", speed: 60, productivity: 1.75},
            ],
            bufferSlots: 2,
            firstTick: 12,
            protocol: {result: "holds"},
        });
        expect(result.arms).toHaveLength(8);
        expect(result.samples).toHaveLength(9);
        expect(result.samples[0].inputs["7"]).toMatchObject({source: 16, output: 5, ingredient: 10});
    } finally {
        lua.global.close();
    }
});
