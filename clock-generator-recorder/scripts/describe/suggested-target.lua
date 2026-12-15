-- Suggested Target for Clock Generator Sidecar
-- The product that leaves a selection and what its machines make of it per second at their maximum.
--
-- This mirrors inferSuggestedTarget in clock-generator/src/config/suggested-target.ts, which is the tested reference;
-- change both together. Only the exported machines are used, so the two agree:
--
-- 1. The machines are grouped by recipe; an unknown recipe, or one without an item product, is skipped.
-- 2. A recipe's product is its main product: the item product with the largest expected amount per craft (amount, or
--    the middle of amount_min and amount_max, times its probability); the first wins a tie.
-- 3. A recipe is intermediate when another recipe of the selection has its product as an ingredient. By-products do
--    not count, nor does a recipe consuming its own product.
-- 4. The others are final; when every recipe is intermediate (a circle) there is no suggestion.
-- 5. Of several final recipes, the one whose machines make the most per second; on an exact tie, the one whose product
--    name sorts first, then the one whose recipe name does.
-- 6. Its rate is the sum over its machines of crafting_speed / energy * ((amount - ignored) * (1 + productivity / 100)
--    + ignored), the main product's amount and the part of it productivity ignores, as the clock generator's machine
--    facts work it out (without the probability); copies is 1.
-- 7. Where the belt the product is put on carries less, the rate is what that belt carries (suggested_target.output_belt
--    and held_to_belt, which export.suggested_target applies, so the window and the export say the same).

require("__clock-generator-recorder__.scripts.describe.types")

local suggested_target = {}

local function quality_order(a, b)
    return prototypes.quality[a].level < prototypes.quality[b].level
end

---The amount of a product per craft, before probability
---@param product table An ItemProduct
---@return number
local function amount_of(product)
    if product.amount then
        return product.amount
    end
    return ((product.amount_min or 0) + (product.amount_max or 0)) / 2
end

---The main product of a recipe: the item product with the largest expected amount per craft, the first on a tie
---@param recipe LuaRecipePrototype
---@return table|nil product The ItemProduct, nil when the recipe has no item product
local function main_product_of(recipe)
    local best = nil
    local best_expected = nil
    for _, product in ipairs(recipe.products or {}) do
        if product.type == "item" then
            local probability = product.independent_probability or product.probability or 1
            local expected = amount_of(product) * probability
            if best == nil or expected > best_expected then
                best = product
                best_expected = expected
            end
        end
    end
    return best
end

---What one machine makes of its recipe's main product per second
---@param machine MachineData
---@param energy number The recipe's crafting time at speed 1
---@param product table The recipe's main product
---@return number
local function output_rate_of(machine, energy, product)
    local amount = amount_of(product)
    local ignored = product.ignored_by_productivity or 0
    local per_craft = (amount - ignored) * (1 + (machine.productivity or 0) / 100) + ignored
    return machine.crafting_speed / energy * per_craft
end

---The suggested target for these machines, nil when there is no final product
---@param machines MachineData[]
---@return SuggestedTarget|nil
function suggested_target.find(machines)
    local by_recipe, recipe_names = {}, {}
    for _, machine in ipairs(machines or {}) do
        if machine.recipe then
            local quality = machine.recipe_quality or "normal"
            if not by_recipe[machine.recipe] then
                by_recipe[machine.recipe] = {}
                table.insert(recipe_names, machine.recipe)
            end
            local qualities = by_recipe[machine.recipe]
            qualities[quality] = qualities[quality] or {}
            table.insert(qualities[quality], machine)
        end
    end
    table.sort(recipe_names)

    local groups = {}
    for _, recipe_name in ipairs(recipe_names) do
        local recipe = prototypes.recipe[recipe_name]
        local product = recipe and main_product_of(recipe)
        local energy = recipe and recipe.energy
        if product and energy and energy > 0 then
            local qualities = {}
            for quality in pairs(by_recipe[recipe_name]) do table.insert(qualities, quality) end
            table.sort(qualities, quality_order)
            for _, quality in ipairs(qualities) do
                local rate = 0
                for _, machine in ipairs(by_recipe[recipe_name][quality]) do
                    local machine_rate = output_rate_of(machine, energy, product)
                    if machine_rate > 0 and machine_rate < math.huge then
                        rate = rate + machine_rate
                    end
                end
                if rate > 0 then
                    local ingredients = {}
                    for _, ingredient in ipairs(recipe.ingredients or {}) do
                        if ingredient.type == "item" then ingredients[ingredient.name] = true end
                    end
                    table.insert(groups, { recipe = recipe_name, quality = quality, product = product.name,
                        ingredients = ingredients, items_per_second = rate })
                end
            end
        end
    end

    local best = nil
    for _, group in ipairs(groups) do
        local intermediate = false
        for _, other in ipairs(groups) do
            if other.recipe ~= group.recipe and other.quality == group.quality and other.ingredients[group.product] then
                intermediate = true
                break
            end
        end
        if not intermediate then
            if best == nil
                or group.items_per_second > best.items_per_second
                or (group.items_per_second == best.items_per_second and group.product < best.product)
                or (group.items_per_second == best.items_per_second and group.product == best.product
                    and (quality_order(group.quality, best.quality)
                        or (group.quality == best.quality and group.recipe < best.recipe))) then
                best = group
            end
        end
    end

    if not best then
        return nil
    end
    ---@type SuggestedTarget
    return {
        item = { name = best.product, quality = best.quality },
        items_per_second = best.items_per_second,
        copies = 1
    }
end

---Items a second one lane of a belt carries at a stack size: half the belt's items a second, from its prototype's
---belt_speed in tiles a tick (60 ticks a second, 8 items a tile), times the stack size; nil for a prototype that is not a belt
---@param belt_type string
---@param stack_size number
---@return number|nil
local function lane_capacity(belt_type, stack_size)
    local prototype = prototypes.entity[belt_type]
    local speed = prototype and prototype.belt_speed
    if not speed or speed <= 0 then
        return nil
    end
    return speed * 60 * 8 / 2 * stack_size
end

---The belt every machine making the product puts it on, and what the lanes the product can land on carry; nil where
---the product does not all go onto one exported belt. This mirrors outputBeltOf in clock-generator/src/config/
---suggested-target.ts; change both together:
---
--- 1. The machines making it are the exported machines whose main product it is. None may place its results itself.
--- 2. Each has an exported output inserter that carries it (no filters, or filters that name it), and all such
---    inserters drop onto the same belt.
--- 3. The lanes are both lanes when the belt lists one, else the lanes that list the product, each at its stack size.
---@param product string The suggested product
---@param quality string The suggested product quality
---@param machines {id: number, recipe: string, recipe_quality: string|nil, places_results: boolean}[] The exported machines
---@param inserters {source: table, sink: table, filters: {name: string, quality: string}[]|nil}[] The exported inserters, with their ends as the export gives them
---@param belts table<number, {belt_type: string, lanes: {ingredient: string|nil, ingredient_quality: string|nil, stack_size: number}[]}> The exported belts by id
---@return {belt_id: number, items_per_second: number}|nil
function suggested_target.output_belt(product, quality, machines, inserters, belts)
    local making = {}
    local count = 0
    for _, machine in ipairs(machines) do
        local recipe = prototypes.recipe[machine.recipe]
        local main = recipe and main_product_of(recipe)
        if main and main.name == product and (machine.recipe_quality or "normal") == quality then
            if machine.places_results then
                return nil
            end
            making[machine.id] = false
            count = count + 1
        end
    end
    if count == 0 then
        return nil
    end
    local belt_id = nil
    local carrying = {}
    for _, inserter in ipairs(inserters) do
        local source = inserter.source
        if source.type == "machine" and making[source.id] ~= nil then
            local carries = true
            if inserter.filters and #inserter.filters > 0 then
                carries = false
                for _, filter in ipairs(inserter.filters) do
                    if filter.name == product and filter.quality == quality then carries = true end
                end
            end
            if carries then
                if inserter.sink.type ~= "belt" or (belt_id and belt_id ~= inserter.sink.id) then
                    return nil
                end
                belt_id = inserter.sink.id
                making[source.id] = true
                table.insert(carrying, inserter)
            end
        end
    end
    for _, fed in pairs(making) do
        if not fed then
            return nil
        end
    end
    local belt = belt_id and belts[belt_id]
    if not belt or #belt.lanes == 0 then
        return nil
    end
    local lanes = {}
    for index, lane in ipairs(belt.lanes) do
        if lane.ingredient == product and lane.ingredient_quality == quality then table.insert(lanes, index) end
    end
    if #lanes == 0 then
        return nil
    end
    local total = 0
    for _, lane in ipairs(lanes) do
        local capacity = lane_capacity(belt.belt_type, belt.lanes[lane].stack_size)
        if not capacity then
            return nil
        end
        total = total + capacity
    end
    return { belt_id = belt_id, items_per_second = total }
end

---A suggestion held to the belt its product is put on: the lower of what the machines make and what that belt carries.
---The rate is the total for all the copies, as the suggestion is for copies 1 with every selected machine in it.
---@param suggestion SuggestedTarget|nil
---@param belt {belt_id: number, items_per_second: number}|nil What suggested_target.output_belt gives
---@return SuggestedTarget|nil suggestion The suggestion, lowered where the belt carries less
---@return {belt_id: number, machines_per_second: number}|nil limit The belt and what the machines make, where it is lowered
function suggested_target.held_to_belt(suggestion, belt)
    if not suggestion or not belt or not (suggestion.items_per_second > belt.items_per_second) then
        return suggestion, nil
    end
    local made = suggestion.items_per_second
    suggestion.items_per_second = belt.items_per_second
    return suggestion, { belt_id = belt.belt_id, machines_per_second = made }
end

return suggested_target
