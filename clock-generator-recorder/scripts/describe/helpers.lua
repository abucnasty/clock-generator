-- Helper Functions for Clock Generator Sidecar
-- Shared utility functions used across extraction and export modules.

local debug = false

local helpers = {}

---Get the default belt stack size for a force (1 + researched bonus)
---@param force LuaForce|nil The force to check
---@return number The default belt stack size
function helpers.get_default_belt_stack_size(force)
    if force then
        return 1 + (force.belt_stack_size_bonus or 0)
    end
    return 1
end

---Determine the target type for an entity
---@param entity LuaEntity
---@return "machine"|"belt"|"chest"|nil
function helpers.get_target_type(entity)
    if not entity or not entity.valid then
        return nil
    end
    
    local entity_type = entity.type

    if debug then
        helpers.print("entity type: " .. entity_type)
    end
    
    -- Machines (entities that can craft)
    if entity_type == "assembling-machine" then
        return "machine"
    end
    if entity_type == "furnace" then
        return "machine"
    end
    if entity_type == "lab" then
        return "machine"
    end
    
    -- Belts
    if entity_type == "transport-belt" or entity_type == "underground-belt" or 
       entity_type == "splitter" or entity_type == "loader" or entity_type == "loader-1x1" then
        return "belt"
    end
    
    -- Containers/Chests; a car, a tank, a cargo wagon and a rocket silo are chests to the Clock Generator
    if entity_type == "container" or entity_type == "logistic-container" or 
       entity_type == "linked-container" or entity_type == "infinity-container" or
       entity_type == "car" or entity_type == "cargo-wagon" or entity_type == "rocket-silo" then
        return "chest"
    end
    
    return nil
end

---The calibrated right-turn approach: pivot one tile upstream of the outgoing belt, not mirrored.
---The two exposed arcs have radii 188/256 and 68/256 and lengths 295/256 and 106/256.
function helpers.get_bend_layout(inserter, belt)
    if not belt or not belt.valid or belt.type ~= "transport-belt" or belt.belt_shape ~= "right"
        or belt.name ~= "turbo-transport-belt" or inserter.mirroring then return nil end
    local run = {
        [defines.direction.north] = { x = 0, y = -1 },
        [defines.direction.east] = { x = 1, y = 0 },
        [defines.direction.south] = { x = 0, y = 1 },
        [defines.direction.west] = { x = -1, y = 0 },
    }
    local direction = run[belt.direction]
    if not direction or inserter.direction ~= belt.direction then return nil end
    local dx, dy = inserter.position.x - belt.position.x, inserter.position.y - belt.position.y
    if math.abs(dx + direction.x) > 0.01 or math.abs(dy + direction.y) > 0.01 then return nil end
    if belt.get_transport_line(1).line_length ~= 295 / 256
        or belt.get_transport_line(2).line_length ~= 106 / 256 then return nil end
    return "bend-right-upstream"
end

---Preferred pickup lane: 1 for the left lane in belt travel direction, 2 for the right one.
---Beside a belt this is the nearest lane; supported inline underground approaches depend on mirroring.
---Other inline pickups and unsupported pieces remain unclassified. Recorded in Factorio 2.1.21.
---@param inserter LuaEntity
---@param belt LuaEntity The belt piece the inserter picks up from
---@return 1|2|nil
function helpers.get_near_lane(inserter, belt)
    if helpers.get_bend_layout(inserter, belt) then return 1 end
    if not belt or not belt.valid or not (belt.type == "underground-belt"
        or (belt.type == "transport-belt" and belt.belt_shape == "straight")) then
        return nil
    end
    -- the direction the belt runs in; y points south
    local run = {
        [defines.direction.north] = { x = 0, y = -1 },
        [defines.direction.east] = { x = 1, y = 0 },
        [defines.direction.south] = { x = 0, y = 1 },
        [defines.direction.west] = { x = -1, y = 0 },
    }
    local direction = run[belt.direction]
    if not direction then
        return nil
    end
    -- how far the inserter is to the left of the belt: left of (x, y) is (y, -x)
    local dx, dy = inserter.position.x - belt.position.x, inserter.position.y - belt.position.y
    local left = dx * direction.y - dy * direction.x
    if left > 0.25 then
        return 1
    end
    if left < -0.25 then
        return 2
    end
    -- Centered downstream and facing back into either underground endpoint, neither lane is nearer.
    -- A mirrored hand reaches the right lane first (measured northbound exit and eastbound entrance).
    local facing = run[inserter.direction]
    if belt.type == "underground-belt"
        and math.abs(left) < 0.01 and dx * direction.x + dy * direction.y > 0.25
        and facing and facing.x == -direction.x and facing.y == -direction.y then
        return inserter.mirroring and 2 or 1
    end
    -- Upstream of an exit, reaching across the hood with the belt's direction. The measured preference is
    -- again lane 1 unmirrored / lane 2 mirrored. An upstream entrance remains unclassified.
    if belt.type == "underground-belt" and belt.belt_to_ground_type == "output"
        and math.abs(left) < 0.01 and dx * direction.x + dy * direction.y < -0.25
        and facing and facing.x == direction.x and facing.y == direction.y then
        return inserter.mirroring and 2 or 1
    end
    return nil
end

---Exposed line length at a supported pickup; internal underground transport lines are not pickup space.
---@param inserter LuaEntity
---@param belt LuaEntity
---@return number|nil
function helpers.get_pickup_length(inserter, belt)
    if helpers.get_bend_layout(inserter, belt) then return 1 end
    if not helpers.get_near_lane(inserter, belt) then return nil end
    local length = belt.get_transport_line(1).line_length
    if length == 0.5 or length == 1 then return length end
    return nil
end

---Physical approach, distinct from exposed length and supply motion.
function helpers.get_pickup_layout(inserter, belt)
    local bend = helpers.get_bend_layout(inserter, belt)
    if bend then return bend end
    if not helpers.get_near_lane(inserter, belt) then return nil end
    if belt.type == "transport-belt" then return "side-straight" end
    local run = {
        [defines.direction.north] = { x = 0, y = -1 },
        [defines.direction.east] = { x = 1, y = 0 },
        [defines.direction.south] = { x = 0, y = 1 },
        [defines.direction.west] = { x = -1, y = 0 },
    }
    local direction = run[belt.direction]
    local dx, dy = inserter.position.x - belt.position.x, inserter.position.y - belt.position.y
    local side = math.abs(dx * direction.y - dy * direction.x) > 0.25
    local endpoint = belt.belt_to_ground_type == "input" and "entrance" or "exit"
    if not side and dx * direction.x + dy * direction.y < -0.25 then return "over-hood-exit" end
    return (side and "side-" or "front-") .. endpoint
end

---Why capture cannot classify a belt pickup. Never infer geometry from an unsupported piece or observed motion.
function helpers.get_pickup_problem(inserter, belt)
    if belt.type == "transport-belt" and belt.belt_shape ~= "straight"
        and not helpers.get_bend_layout(inserter, belt) then return "bend" end
    if belt.type == "splitter" or belt.type == "lane-splitter" then return "splitter" end
    if belt.type ~= "transport-belt" and belt.type ~= "underground-belt" then return "unsupported" end
    if not helpers.get_near_lane(inserter, belt) then return "inline" end
    if not helpers.get_pickup_length(inserter, belt) then return "unsupported" end
    return nil
end

---Add an item and quality to a set.
function helpers.item_set_add(set, name, quality)
    local qualities = set[name] or {}
    qualities[quality] = true
    set[name] = qualities
end

function helpers.item_set_has(set, name, quality)
    return set[name] ~= nil and set[name][quality] == true
end

---The items common to both sets. A missing first set starts with the second.
function helpers.item_set_narrow(candidates, set)
    local common = {}
    for name, qualities in pairs(candidates or set) do
        for quality in pairs(qualities) do
            if helpers.item_set_has(set, name, quality) then
                helpers.item_set_add(common, name, quality)
            end
        end
    end
    return common
end

function helpers.item_set_only(set)
    local only_name, only_quality
    for name, qualities in pairs(set) do
        for quality in pairs(qualities) do
            if only_name then return nil, nil end
            only_name, only_quality = name, quality
        end
    end
    return only_name, only_quality
end

function helpers.item_names_order(a_name, a_quality, b_name, b_quality)
    if a_name ~= b_name then return a_name < b_name end
    return prototypes.quality[a_quality].level < prototypes.quality[b_quality].level
end

---A belt's item set and ordered lanes, used to group identical physical lines in the selection.
function helpers.item_lane_signature(pairs, ingredients, qualities)
    local function field(value)
        return value and (#value .. ":" .. value) or "0:"
    end
    local signature = {}
    for _, item in ipairs(pairs) do
        table.insert(signature, field(item[1]) .. field(item[2]))
    end
    return table.concat(signature) .. "#" .. field(ingredients[1]) .. field(qualities[1]) .. field(ingredients[2]) .. field(qualities[2])
end

---Read the exact item represented by a Factorio ItemFilter or explain why format 2 cannot represent it.
function helpers.exact_item_filter(filter)
    if not filter then return nil, nil end
    if type(filter) == "string" then return { name = filter, quality = "normal" }, nil end
    if not filter.name then return nil, nil end
    local reason
    if not filter.quality or filter.quality == "quality-unknown" then
        reason = "filter-quality"
    elseif filter.comparator and filter.comparator ~= "=" then
        reason = "filter-comparator"
    end
    if reason then
        return nil, { item = filter.name, quality = filter.quality, comparator = filter.comparator, reason = reason }
    end
    return { name = filter.name, quality = filter.quality }, nil
end

---Get the primary ingredient and max stack size from a transport line
---@param transport_line LuaTransportLine
---@param default_stack_size number? The default stack size to use if no items are found (default 1)
---@return string|nil ingredient The primary ingredient name, or nil
---@return number stack_size The maximum stack size found on this lane, or default_stack_size
---@return string|nil quality The primary ingredient quality
function helpers.get_lane_info(transport_line, default_stack_size)
    default_stack_size = default_stack_size or 1
    
    if not transport_line or not transport_line.valid then
        return nil, default_stack_size
    end
    
    local contents = transport_line.get_contents()
    if not contents or #contents == 0 then
        return nil, default_stack_size
    end
    
    -- Get the first item found on this lane
    -- contents is an array of {name, quality, count}
    local first_item = contents[1]
    local ingredient = first_item and first_item.name or nil
    
    -- Get max stack size from detailed contents
    local max_stack = 1
    local detailed = transport_line.get_detailed_contents()
    if detailed then
        for _, item_info in pairs(detailed) do
            if item_info.stack and item_info.stack.valid and item_info.stack.count then
                max_stack = math.max(max_stack, item_info.stack.count)
            end
        end
    end
    
    return ingredient, max_stack, first_item and (first_item.quality or "normal") or nil
end

--- Get the active recipe or previous recipe for an entity
---@return LuaRecipePrototype|nil
function helpers.get_recipe_or_previous(entity)
    -- Get recipe (fallback to previous_recipe for furnaces that may not have an active recipe)
    local recipe = entity.get_recipe()

    -- previous_recipe exists on furnaces only: reading it on any other entity raises an error
    if not recipe and entity.type == "furnace" and entity.previous_recipe then
        -- previous_recipe returns RecipeIDAndQualityIDPair with .name (RecipeID union) and .quality
        recipe = helpers.resolve_recipe_id(entity.previous_recipe.name)
    end

    return recipe
end

---The quality name of the recipe a machine is set to, or of a furnace's previous recipe; nil when it has none
---@param entity LuaEntity
---@return string|nil
function helpers.get_recipe_quality(entity)
    local recipe, quality = entity.get_recipe()
    if recipe and quality then
        return type(quality) == "string" and quality or quality.name
    end
    if not recipe and entity.type == "furnace" and entity.previous_recipe and entity.previous_recipe.quality then
        local previous = entity.previous_recipe.quality
        return type(previous) == "string" and previous or previous.name
    end
    return nil
end

---Resolve a RecipeID union type to a LuaRecipePrototype
---@param recipe_id LuaRecipePrototype|LuaRecipe|string
---@return LuaRecipePrototype|nil
function helpers.resolve_recipe_id(recipe_id)
    if not recipe_id then
        return nil
    end

    -- If it's a string, look up the prototype
    if type(recipe_id) == "string" then
        return prototypes.recipe[recipe_id]
    end

    -- If it's a LuaRecipe or LuaRecipePrototype object, it has a .name property
    -- LuaRecipe has .prototype, LuaRecipePrototype does not
    if type(recipe_id) == "table" or type(recipe_id) == "userdata" then
        if recipe_id.object_name == "LuaRecipe" then
            return recipe_id.prototype
        end
        if recipe_id.object_name == "LuaRecipePrototype" then
            return recipe_id
        end
        if recipe_id.name then
            return prototypes.recipe[recipe_id.name]
        end
    end

    return nil
end

---Normalize belt name to transport belt type (converts underground belts, splitters and loaders)
---@param name string The entity name (e.g., "turbo-underground-belt", "fast-splitter", "turbo-loader")
---@return string The normalized transport belt name (e.g., "turbo-transport-belt", "fast-transport-belt")
function helpers.normalize_belt_type(name)
    -- Map underground belts to transport belts
    local underground_to_belt = {
        ["underground-belt"] = "transport-belt",
        ["fast-underground-belt"] = "fast-transport-belt",
        ["express-underground-belt"] = "express-transport-belt",
        ["turbo-underground-belt"] = "turbo-transport-belt"
    }
    
    -- Map splitters to transport belts
    local splitter_to_belt = {
        ["splitter"] = "transport-belt",
        ["fast-splitter"] = "fast-transport-belt",
        ["express-splitter"] = "express-transport-belt",
        ["turbo-splitter"] = "turbo-transport-belt"
    }
    
    -- Map loaders to transport belts
    local loader_to_belt = {
        ["loader"] = "transport-belt",
        ["loader-1x1"] = "transport-belt",
        ["fast-loader"] = "fast-transport-belt",
        ["express-loader"] = "express-transport-belt",
        ["turbo-loader"] = "turbo-transport-belt"
    }

    return underground_to_belt[name] or splitter_to_belt[name] or loader_to_belt[name] or name
end

---The belt type of a belt line: that of its first transport belt, underground belt or splitter, so a loader or a linked
---belt built before them does not name the line; a line of those pieces only takes its first piece's type
---@param pieces LuaEntity[] The pieces of the line, in unit-number order
---@return string The transport belt name (e.g., "turbo-transport-belt")
function helpers.belt_type_of_pieces(pieces)
    for _, piece in ipairs(pieces) do
        if piece.type == "transport-belt" or piece.type == "underground-belt" or piece.type == "splitter" then
            return helpers.normalize_belt_type(piece.name)
        end
    end
    return helpers.normalize_belt_type(pieces[1].name)
end


function helpers.print(...)
    if debug then
        local args = {...}
        for i, v in ipairs(args) do
            args[i] = tostring(v)
        end
        game.print("[ClockGen] " .. table.concat(args, " "))
    end
end

return helpers
