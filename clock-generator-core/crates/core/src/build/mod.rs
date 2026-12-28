//! Resolve the decoded config into the machines, belts, inserters, drills and storage used to build a world.
#![forbid(unsafe_code)]

pub(crate) mod copies;
mod belt_pickup_keys;
mod controls;
pub(crate) mod output_belt;
mod world;

pub use world::{seed_moving_phases, world_of, world_of_in, Labels, Single, TakerOrder};
pub(crate) use world::world_on_period;

use crate::contracts::config::{BeltConfig, ChestConfig, Config, DrillConfig, DropSpot, EnableControl, End, InserterConfig, LaneConfig, MachineConfig, SplitterFeed};
use crate::fraction::Fraction;
use crate::game_data::{mined_item, recipe_items, recipe_of, FactorioGameData, Recipe};
use crate::contracts::config::ChestFilters;
use crate::export::item_label_in_error;
use crate::{ItemRef, RecipeRef};
use crate::serialization::OrderedJsonValue;
use crate::world::SlotCell;
use serde_json::Value;
use std::collections::BTreeSet;

type Res<T> = Result<T, String>;

struct Machine {
    id: String,
    recipe_ref: RecipeRef,
    crafting_speed: f64,
    productivity: f64,
    recipe: Recipe,
    blocked_at: f64,
    /// Each by-product's output block
    by_products_blocked_at: Vec<f64>,
    limits: Vec<f64>,
    /// The prototype has `vector_to_place_result` (placesResultsItself)
    places_results: bool,
    /// The machine it places its results into (a `result_target` of type machine)
    target: Option<u64>,
    /// The chest it places its results into (a `result_target` of type chest: a slot chest or matching single-item buffer)
    chest_target: Option<u64>,
    /// What a craft and a full productivity bar give of each by-product
    by_product_amounts: Vec<(f64, f64)>,
    /// The fuel a burner machine burns (machineEnergy); None on any other energy source
    burner: Option<BurnerOf>,
    /// recipeLoopOf: the ingredients the recipe also makes, and those it makes at least a craft's worth of
    self_ingredients: Vec<ItemRef>,
    looping: Vec<ItemRef>,
}

/// What a burner machine burns (traits/energy.ts burnerFuelOf, fuel-consumption.ts, fuel-slot.ts)
struct BurnerOf {
    item: ItemRef,
    supplied: bool,
    fuel_value_j: f64,
    /// Fuel items a craft burns (FuelConsumption.amount_per_craft)
    per_craft: f64,
    /// Fuel items a tick burns while crafting (FuelConsumption.rate_per_tick)
    per_tick: f64,
    /// The energy a tick of work draws, in joules: what the machine burns when it is run, in the game's order of
    /// calculation. The planner's figures above are another road to it, and may differ in the last bit
    energy_per_tick_j: f64,
    slot_limit: f64,
}

/// energyValue: the game data's energy text ("500kW", "2MJ") in watts or joules
fn energy_value(text: &str, unit: char) -> Res<f64> {
    let refused = || format!("{text} is no energy in {unit} of the game data");
    let body = text.strip_suffix(unit).ok_or_else(refused)?;
    let (number, prefix) = match body.chars().last() {
        Some('k') => (&body[..body.len() - 1], 1e3),
        Some('M') => (&body[..body.len() - 1], 1e6),
        Some('G') => (&body[..body.len() - 1], 1e9),
        Some('T') => (&body[..body.len() - 1], 1e12),
        _ => (body, 1.0),
    };
    // /^(\d+(?:\.\d+)?)/: digits, then at most one point with digits after it
    let mut parts = number.splitn(2, '.');
    let whole = parts.next().unwrap_or("");
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    if !digits(whole) || parts.next().is_some_and(|f| !digits(f)) {
        return Err(refused());
    }
    Ok(number.parse::<f64>().map_err(|_| refused())? * prefix)
}

/// machineEnergy for a burner prototype: the fuel it burns (`machineFuelOf` of supplied-fuel.ts: the one the config names,
/// else the burner's first that the build supplies, `supplied`, a higher quality only where it supplies no lower one,
/// else the burner's first), its burn a craft and the fuel slot's limit, in the TypeScript's double arithmetic
fn burner_of(data: &FactorioGameData, id: &str, prototype: &Value, m: &MachineConfig, supplied: impl Fn(&ItemRef) -> bool, energy_required: f64) -> Res<BurnerOf> {
    let source = &prototype["energy_source"];
    let categories: Vec<&str> = match source.get("fuel_categories").and_then(Value::as_array) {
        Some(list) => list.iter().filter_map(Value::as_str).collect(),
        None => vec!["chemical"],
    };
    let effectivity = source.get("effectivity").and_then(Value::as_f64).unwrap_or(1.0);
    let mut fuels = Vec::new();
    for item in data.ordered_fuels()? {
        let fields = &data["item_prototype"][item];
        let burns = fields.get("fuel_categories").and_then(Value::as_array).is_some_and(|l| l.iter().any(|c| c.as_str().is_some_and(|c| categories.contains(&c))));
        if let (Some(value), true) = (fields.get("fuel_value").and_then(Value::as_str), burns) {
            fuels.push((ItemRef::normal(item.clone()), energy_value(value, 'J')?));
        }
    }
    let usage_w = energy_value(prototype["energy_usage"].as_str().ok_or(format!("{id}: no energy_usage"))?, 'W')?;
    let usage_kw = usage_w / 1000.0;
    // machineFuelOf, BurnerEnergySource.selectFuel: with no fuel named, the first of the data's order the build supplies in
    // the lowest quality it supplies, else the first. Every quality of a fuel gives the same energy (docs/burner-fuel.md)
    let (item, fuel_value_j) = match &m.fuel {
        None => crate::Quality::ALL.iter()
            .flat_map(|&quality| fuels.iter().map(move |(fuel, value)| (ItemRef { name: fuel.name.clone(), quality }, *value)))
            .find(|(fuel, _)| supplied(fuel)).or_else(|| fuels.first().cloned()).ok_or(format!("{id}: a burner with no fuel in the game data"))?,
        Some(item) => {
            let fuel = fuels.iter().find(|(candidate, _)| candidate.name == item.name).ok_or_else(|| {
                format!("Unsupported fuel {}; accepted fuels: {}", item_label_in_error(data, item),
                    fuels.iter().map(|(fuel, _)| item_label_in_error(data, fuel)).collect::<Vec<_>>().join(", "))
            })?;
            (item.clone(), fuel.1)
        }
    };
    let fuel_value_mj = fuel_value_j / 1e6;
    // FuelConsumption.fromCraftingSpeed
    let bonus = libm::fmaximum(m.energy_consumption_bonus.unwrap_or(0.0), -80.0);
    let kw = usage_kw * (100.0 + bonus) / 100.0 / effectivity;
    let items_per_second = kw / (fuel_value_mj * 1000.0);
    let seconds_per_craft = energy_required / m.crafting_speed;
    let per_craft = items_per_second * seconds_per_craft;
    let per_tick = items_per_second / 60.0;
    // the game holds the bonus as a whole number of hundredths of a percent
    let energy_per_tick_j = usage_w / 60.0 * (1.0 + (bonus * 100.0).round() / 10_000.0) / effectivity;
    // FuelSlot.create
    let slot_limit = libm::fmaximum(5.0, (per_tick * (16.0 / 15.0) * 180.0 - 1e-9).ceil());
    Ok(BurnerOf { supplied: supplied(&item), item, fuel_value_j, per_craft, per_tick, energy_per_tick_j, slot_limit })
}

/// OverloadMultiplier.fromCraftingSpeed.
pub(crate) fn overload_multiplier(crafting_speed: f64, recipe_energy: f64) -> f64 {
    ((1.166 / (recipe_energy / crafting_speed)).ceil() + 1.0).clamp(2.0, 100.0)
}

/// A machine of the config, with its burner reading the fuels its input hands can supply.
fn machine_of(data: &FactorioGameData, m: &MachineConfig, supplied: impl Fn(&ItemRef) -> bool) -> Res<Machine> {
    let id = format!("machine:{}", m.id);
    let prototype = m.prototype.as_deref().and_then(|p| data.entry("crafting_machine", p));
    let is_burner = prototype.is_some_and(|p| p["energy_source"]["type"] == "burner");
    if m.fuel.is_some() && !is_burner {
        return Err(format!("{id}: a fuel on a machine that burns none"));
    }
    let places_results = prototype.is_some_and(|p| p.get("vector_to_place_result").is_some());
    let furnace = prototype.is_some_and(|p| p["type"] == "furnace");
    let (mut target, mut chest_target) = (None, None);
    match &m.result_target {
        None => {}
        Some(t) if !places_results => return Err(format!("{id}: a result target {t} on a machine that does not place its results")),
        Some(t) if t.object().map_or(0, |o| o.0.len()) != 2 => return Err(format!("{id}: a result target {t}")),
        Some(t) if t.member("type") == "machine" => target = Some(t.member("id").as_u64().ok_or(format!("{id}: a result target {t}"))?),
        Some(t) if t.member("type") == "chest" => chest_target = Some(t.member("id").as_u64().ok_or(format!("{id}: a result target {t}"))?),
        Some(t) => return Err(format!("{id}: a result target {t}")),
    }
    let recipe = recipe_of(data, &m.recipe)?;
    if !(m.crafting_speed > 0.0) {
        return Err(format!("{id}: crafting speed {}", m.crafting_speed));
    }
    // AutomatedInsertionLimit.fromIngredient
    let overload = overload_multiplier(m.crafting_speed, recipe.energy_required);
    let limits = recipe.ingredients.iter().map(|(_, a)| (a * overload).ceil()).collect();
    // machineOutputBlock: a furnace-class machine and a recipe of no item ingredient block at the stack, any other at the
    // overload times the product's amount, each product for itself (tests/game/mechanics/output-block/)
    let main = recipe.main();
    let block_of = |o: &crate::game_data::Output| o.stack.map_or(0.0, |stack| if furnace || recipe.ingredients.is_empty() { stack } else { overload * o.amount });
    let blocked_at = block_of(main);
    let by_products_blocked_at = recipe.outputs[1..].iter().map(block_of).collect();
    // A craft gives a by-product's fixed amount, and a full bar gives it once more but for the ignored part
    // (tests/game/mechanics/output-block/). A by-product by chance has its bonus spread over the crafts instead, since no
    // recording shows a bar that pays one, and so has a machine that places its results: amountPerCraftOf, the expected
    // amount, which productivity multiplies but for the ignored part (Fraction arithmetic)
    let by_product_amounts = recipe.outputs[1..]
        .iter()
        .map(|o| {
            let p = Fraction::parse;
            if o.expected == o.amount && !places_results {
                return Ok((o.amount, p(o.expected - o.ignored)?.to_decimal()));
            }
            let spread = p(o.expected - o.ignored)?.mul(&p(1.0)?.add(&p(m.productivity)?.div(&p(100.0)?)?)?)?.add(&p(o.ignored)?)?.to_decimal();
            Ok((spread, 0.0))
        })
        .collect::<Res<Vec<_>>>()?;
    // recipeLoopOf over the outputs, the main product first, with amountPerCraftOf's Fraction arithmetic
    let ingredient_amount = |name: &ItemRef| recipe.ingredients.iter().find(|(n, _)| n == name).map(|(_, a)| *a);
    let mut self_ingredients: Vec<ItemRef> = Vec::new();
    let mut looping: Vec<ItemRef> = Vec::new();
    for o in &recipe.outputs {
        let Some(amount) = ingredient_amount(&o.name) else { continue };
        if !self_ingredients.contains(&o.name) {
            self_ingredients.push(o.name.clone());
        }
        let p = Fraction::parse;
        let per_craft = p(o.expected - o.ignored)?.mul(&p(1.0)?.add(&p(m.productivity)?.div(&p(100.0)?)?)?)?.add(&p(o.ignored)?)?.to_decimal();
        if per_craft >= amount && !looping.contains(&o.name) {
            looping.push(o.name.clone());
        }
    }
    // last, as in createMachine: an unsupported fuel is refused after every other check
    let burner = match prototype {
        Some(p) if is_burner => Some(burner_of(data, &id, p, m, supplied, recipe.energy_required)?),
        _ => None,
    };
    Ok(Machine {
        id,
        recipe_ref: m.recipe.clone(),
        crafting_speed: m.crafting_speed,
        productivity: m.productivity,
        recipe,
        blocked_at,
        by_products_blocked_at,
        limits,
        places_results,
        target,
        chest_target,
        by_product_amounts,
        burner,
        self_ingredients,
        looping,
    })
}

struct Chest {
    id: String,
    /// (item, request count) in the config's order; a buffer chest's one item with its capacity
    filters: Vec<(ItemRef, f64)>,
    remove_unfiltered: bool,
    /// A buffer chest (SingleItemStorage): its item and capacity
    buffer: Option<(ItemRef, f64)>,
    /// A car, tank or cargo wagon (SlotContainer)
    slots: Option<SlotChest>,
    /// A car or a tank: each take and each drop wakes every inserter that waits there, for items or for room
    /// (clock-generator/tests/game/mechanics/waiting-inserters/README.md)
    one_wake_list: bool,
}

impl Chest {
    /// The channel of the inserters that wait for items here
    fn items_channel(&self) -> String {
        format!("{}:output", self.id)
    }

    /// The channel of the inserters that wait for room here
    fn room_channel(&self) -> String {
        if self.one_wake_list { self.items_channel() } else { format!("{}:input", self.id) }
    }
}

/// A slot's filter by item name, as the config gives it (SlotFilter of common/slot-filter.ts)
#[derive(Clone, PartialEq)]
enum NamedFilter {
    Free,
    Only(ItemRef),
    Blocked,
}

/// A slot chest: one filter a slot, what it holds at the start and the items the build puts into it (`itemsPutInto`)
struct SlotChest {
    filters: Vec<NamedFilter>,
    /// The config's contents in its order: (slot from 1, item, count)
    contents: Vec<(usize, ItemRef, u32)>,
    put_in: Vec<ItemRef>,
    /// A car's or tank's fuel slots, then its ammunition slots: the brought items that each takes. Empty where none takes one
    own: Vec<Vec<ItemRef>>,
    /// Whether a drill fills the own slots too: recorded at a car
    drills_fill_own: bool,
    /// A rocket silo taken as a chest: a slot chest of no fixed slots for every reader of `slots` (world/silo.rs)
    silo: Option<SiloParts>,
}

/// A rocket silo's (RocketSiloChest.fromConfig): its rocket's lift weight and the items its input slots take (its fixed
/// recipe's ingredients at its recipe quality)
struct SiloParts {
    lift_weight: f64,
    input_items: Vec<ItemRef>,
}

/// RocketSiloChest.fromConfig; `contents` refused by name (placeAtStart not ported)
fn silo_chest_of(data: &FactorioGameData, id: &str, c: &ChestConfig) -> Res<SlotChest> {
    for (name, present) in [
        ("contents", c.contents.is_some()),
        ("item_filter", c.item_filter.is_some()),
        ("slot_filters", c.slot_filters.is_some()),
        ("quality", c.quality.is_some()),
        ("storage_size", c.storage_size.is_some()),
        ("remove_unfiltered_items", c.remove_unfiltered_items.is_some()),
    ] {
        if present {
            return Err(format!("{id}: a rocket silo's {name} (not ported)"));
        }
    }
    let prototype = data.entry("rocket_silo", &c.kind).ok_or(format!("{} is not a rocket silo of the game data", c.kind))?;
    let lift_weight = prototype["lift_weight"].as_f64().ok_or(format!("{id}: no lift_weight"))?;
    let recipe = prototype["fixed_recipe"].as_str().ok_or(format!("{id}: no fixed_recipe"))?;
    let quality = c.recipe_quality.unwrap_or_default();
    data.entry("quality", quality.as_str()).ok_or(format!("{} is not a quality of the game data", quality.as_str()))?;
    let input_items = recipe_of(data, &RecipeRef { name: recipe.to_owned(), quality })?.ingredients.into_iter().map(|(item, _)| item).collect();
    Ok(SlotChest { filters: vec![], contents: vec![], put_in: vec![], own: vec![], drills_fill_own: false, silo: Some(SiloParts { lift_weight, input_items }) })
}

impl SlotChest {
    /// SlotContainer.getItemFilters: the contents' items, the slots' items, then the items put in, each once
    fn item_filters(&self) -> Vec<&ItemRef> {
        let mut items: Vec<&ItemRef> = Vec::new();
        let slot_items = self.filters.iter().filter_map(|f| match f {
            NamedFilter::Only(item) => Some(item),
            _ => None,
        });
        let content_items = self.contents.iter().map(|(_, item, _)| item);
        for item in content_items.chain(slot_items).chain(&self.put_in) {
            if !items.contains(&item) {
                items.push(item);
            }
        }
        items
    }
}

impl Chest {
    /// What it gives (`getItemFilters`)
    fn gives(&self) -> Vec<&ItemRef> {
        match (&self.buffer, &self.slots) {
            (Some((item, _)), _) => vec![item],
            (_, Some(s)) => s.item_filters(),
            _ => self.filters.iter().filter(|(_, n)| *n > 0.0).map(|(i, _)| i).collect(),
        }
    }
    fn accepts(&self, item: &ItemRef) -> bool {
        match (&self.buffer, &self.slots) {
            (Some((own, _)), _) => own == item,
            // RocketSiloChest.acceptsItem: any item of the game (`item` is one of the build's)
            (_, Some(s)) if s.silo.is_some() => true,
            // acceptsItem: any item of the game with a slot it may go into (free or filtered to it); `item` is one of
            // the build's, so of the game data (the reader looked its stack up)
            (_, Some(s)) => s.filters.iter().any(|f| *f == NamedFilter::Free || matches!(f, NamedFilter::Only(own) if own == item)),
            _ => self.remove_unfiltered || self.filters.iter().any(|(i, _)| i == item),
        }
    }
}

fn positive_whole(value: f64) -> Option<f64> {
    (value.fract() == 0.0 && value >= 1.0).then_some(value)
}

/// SlotContainer.fromConfig with `containerSlots(type, quality)`: free slots, then the config's slot filters (an item or
/// blocked), then what its slots hold at the start (`contents`)
fn slot_chest_of(data: &FactorioGameData, id: &str, c: &ChestConfig) -> Res<SlotChest> {
    if c.item_filter.is_some() {
        return Err(format!("{id}: a slot chest's item_filter (not ported)"));
    }
    if c.remove_unfiltered_items.is_some() || c.storage_size.is_some() {
        return Err(format!("{id}: a slot chest with remove_unfiltered_items or storage_size"));
    }
    // `("quality" in config ? config.quality : undefined) ?? "normal"`; findQualityOrThrow
    let quality = match &c.quality {
        None | Some(OrderedJsonValue::Scalar(Value::Null)) => "normal",
        Some(OrderedJsonValue::Scalar(Value::String(q))) => q.as_str(),
        Some(other) => return Err(format!("{id}: a quality {other} that is no name")),
    };
    if data.entry("quality", quality).is_none() {
        return Err(format!("{quality} is not a quality of the game data"));
    }
    let container = data.entry("container", &c.kind).ok_or(format!("{} is not a container of the game data", c.kind))?;
    let size = container["inventory_size"].as_f64().ok_or(format!("{id}: no inventory_size"))?;
    let count = if container["quality_affects_inventory_size"] == true {
        let multiplier = data["quality_inventory"][quality]["cargo_wagon_inventory_size_multiplier"].as_f64().unwrap_or(1.0);
        (size * multiplier).floor()
    } else {
        size
    };
    let slots = count as usize;
    let mut filters = vec![NamedFilter::Free; slots];
    let where_ = format!("{} {}", c.kind, c.id);
    for f in c.slot_filters.iter().flatten() {
        let slot = positive_whole(f.slot).ok_or(format!("{id}: a slot filter with no valid slot"))? as usize;
        if slot > slots {
            return Err(format!("{where_}: slot filter {slot} is past its {slots} slots"));
        }
        if filters[slot - 1] != NamedFilter::Free {
            return Err(format!("{where_}: slot {slot} is filtered twice"));
        }
        if f.blocked == Some(true) && f.item.is_none() {
            filters[slot - 1] = NamedFilter::Blocked;
            continue;
        }
        let item = f.item.as_ref().filter(|_| f.blocked.is_none()).ok_or(format!("{id}: a slot filter must name an item or block a slot"))?;
        data.stack_size(item)?;
        filters[slot - 1] = NamedFilter::Only(item.clone());
    }
    // the contents, each checked in the TypeScript's order: its slot, given once, its item, a stack at most, a slot
    // that may hold it
    let mut contents = Vec::new();
    for content in c.contents.iter().flatten() {
        let slot = content.slot.and_then(positive_whole).ok_or(format!("{id}: contents without a valid slot"))? as usize;
        let item = &content.item;
        let count = positive_whole(content.count).ok_or(format!("{id}: contents without a valid count"))?;
        if slot > slots {
            return Err(format!("{where_}: contents in slot {slot}, past its {slots} slots"));
        }
        if contents.iter().any(|&(s, _, _)| s == slot) {
            return Err(format!("{where_}: slot {slot} is given contents twice"));
        }
        let stack = data.stack_size(item)?;
        if count > stack {
            return Err(format!("{where_}: {count} of {} in slot {slot}, more than a stack of {stack}", item_label_in_error(data, item)));
        }
        match &filters[slot - 1] {
            NamedFilter::Blocked => return Err(format!("{where_}: slot {slot} is blocked and cannot hold {}", item_label_in_error(data, item))),
            NamedFilter::Only(filter) if filter != item => {
                return Err(format!("{where_}: slot {slot} is filtered to {} and cannot hold {}", item_label_in_error(data, filter), item_label_in_error(data, item)));
            }
            _ => {}
        }
        let count = SlotCell::count_of(count).ok_or_else(|| format!("{where_}: {count} of {} in slot {slot} exceeds u32", item_label_in_error(data, item)))?;
        contents.push((slot, item.clone(), count));
    }
    Ok(SlotChest { filters, contents, put_in: vec![], own: vec![], drills_fill_own: c.kind == "car", silo: None })
}

fn chest_of(data: &FactorioGameData, c: &ChestConfig) -> Res<Chest> {
    let id = format!("chest:{}", c.id);
    if ["car", "tank", "cargo-wagon"].contains(&c.kind.as_str()) {
        let slots = slot_chest_of(data, &id, c)?;
        return Ok(Chest { id, filters: vec![], remove_unfiltered: false, buffer: None, slots: Some(slots), one_wake_list: c.kind != "cargo-wagon" });
    }
    if c.kind == "rocket-silo" {
        let slots = silo_chest_of(data, &id, c)?;
        return Ok(Chest { id, filters: vec![], remove_unfiltered: false, buffer: None, slots: Some(slots), one_wake_list: false });
    }
    if c.recipe_quality.is_some() || c.crafting_speed.is_some() || c.productivity.is_some() {
        return Err(format!("{id}: rocket silo members on a {}", c.kind));
    }
    let item_filter = c.item_filter.as_ref().ok_or(format!("{id}: a {} without item_filter", c.kind))?;
    if c.quality.is_some() || c.slot_filters.is_some() || c.contents.is_some() {
        return Err(format!("{id}: slot chest members on a {}", c.kind));
    }
    if c.kind == "buffer-chest" {
        // BufferChest.fromConfig: storage_size slots of its one item's stack
        let ChestFilters::Buffer(item) = item_filter else {
            return Err(format!("{id}: a buffer chest's item_filter that is no item"));
        };
        let slots = c.storage_size.ok_or(format!("{id}: a buffer chest without storage_size"))?;
        if c.remove_unfiltered_items.is_some() {
            return Err(format!("{id}: remove_unfiltered_items on a buffer chest"));
        }
        let capacity = slots * data.stack_size(item)?;
        return Ok(Chest { id, filters: vec![], remove_unfiltered: false, buffer: Some((item.clone(), capacity)), slots: None, one_wake_list: false });
    }
    if c.kind != "infinity-chest" {
        return Err(format!("{id}: a chest of type {}", c.kind));
    }
    let mut filters: Vec<(ItemRef, f64)> = Vec::new();
    let ChestFilters::Infinity(rows) = item_filter else {
        return Err(format!("{id}: an item_filter that is no list"));
    };
    for row in rows {
        if row.request_count < 0.0 {
            return Err(format!("{id}: the count of {} in the infinity chest's filters is below 0", item_label_in_error(data, &row.item_name)));
        }
        if filters.iter().any(|(item, _)| item == &row.item_name) {
            return Err(format!("{id}: {} is listed twice in the infinity chest's filters", item_label_in_error(data, &row.item_name)));
        }
        filters.push((row.item_name.clone(), row.request_count));
    }
    Ok(Chest { id, filters, remove_unfiltered: c.remove_unfiltered_items.unwrap_or(false), buffer: None, slots: None, one_wake_list: false })
}

/// A lane of a belt: its item, belt stack and whether a pickup on it meets a dead end (None: the config does not state
/// its end, which `ends_of_roles` sets)
struct BeltLaneOf {
    item: Option<ItemRef>,
    stack: f64,
    dead_end: Option<bool>,
    /// The end a pickup is judged by (`judged_lane_ends`), which no rebuild with other lane ends changes
    judged_end: Option<bool>,
    /// Whether the config states the lane's end as unknown (built as an infinite end)
    stated_unknown: bool,
    /// `consumption_per_second` of an export lane (items a second taken off it outside the build)
    consumption: Option<f64>,
}

/// The end of each lane of a belt as a pickup is judged (true a dead end, None an unknown end; `pickupLaneEnds` of
/// pickup-capture.ts): the stated one; without one an infinite end for a lane with a consumption, the end of the other
/// lane for an empty lane beside a lane with an item, else a dead end
pub(crate) fn judged_lane_ends(lanes: &[LaneConfig]) -> Vec<Option<bool>> {
    let own = |l: &LaneConfig| match &l.lane_end {
        Some(end) if end.kind == "unknown" => None,
        Some(end) => Some(end.kind == "dead_end"),
        None => Some(l.consumption_per_second.is_none()),
    };
    lanes.iter().enumerate().map(|(k, l)| {
        let inherits = l.ingredient.is_none() && l.lane_end.is_none() && l.consumption_per_second.is_none();
        own(lanes.get(k ^ 1).filter(|other| inherits && other.ingredient.is_some()).unwrap_or(l))
    }).collect()
}

struct Belt {
    id: String,
    /// The engine's belt speed (belt-speed.ts): 15, 30, 45 or 60
    speed: f64,
    lanes: Vec<BeltLaneOf>,
}

fn belt_of(b: &BeltConfig, switch_stated: bool) -> Res<Belt> {
    let id = format!("belt:{}", b.id);
    let speed = match b.kind.as_str() {
        "transport-belt" => 15.0,
        "fast-transport-belt" => 30.0,
        "express-transport-belt" => 45.0,
        "turbo-transport-belt" => 60.0,
        other => return Err(format!("{id}: {other} is not a belt of the game")),
    };
    // BeltStrategy: "normal" or "export"; nothing on a run's path reads it (an export lane is read by its consumption)
    if b.strategy.as_ref().is_some_and(|s| s != "normal" && s != "export") {
        return Err(format!("{id}: a belt strategy"));
    }
    if b.lanes.len() != 2 {
        return Err(format!("{id}: {} lanes", b.lanes.len()));
    }
    for l in &b.lanes {
        if ![1.0, 2.0, 3.0, 4.0].contains(&l.stack_size) {
            return Err(format!("Invalid stack size: {}", l.stack_size));
        }
        // Shared-lane runs apply the stated entry rate in copies::lane_args.
        if l.supply_rate.as_ref().is_some_and(|rate| !rate.as_f64().is_some_and(|n| n.is_finite() && n > 0.0)) {
            return Err(format!("{id}: a lane's supply_rate must be a positive number"));
        }
        // LaneSharing (schema.ts 603): read only above the run (which lanes the check lays out as a copies run's rows,
        // shared-lane-lanes.ts 79); a copies run's rows come in its request. Nothing on the run's path reads it.
        if l.sharing.as_ref().is_some_and(|s| s.scalar() != "shared" && s.scalar() != "per_copy") {
            return Err(format!("{id}: a lane's sharing {}", l.sharing.as_ref().map_or(String::new(), OrderedJsonValue::to_string)));
        }
        if l.consumption_per_second.as_ref().is_some_and(|c| c.as_f64().is_none()) {
            return Err(format!("{id}: a lane's consumption_per_second that is no number"));
        }
        if l.supply_tiles.is_some_and(|t| !(t.is_finite() && t > 0.0)) {
            return Err(format!("{id}: a lane's supply_tiles that is no positive number"));
        }
    }
    // consumes (lane-facts.ts): an export lane that states no end has an infinite end, whatever its role or the switch
    let consumes = |l: &LaneConfig| l.consumption_per_second.is_some();
    // laneFactsOf: a stated end as it is; a lane with no item and no end has the other lane's end where the config does
    // not state the switch; any other lane without an end has the end its role gives (None until `ends_of_roles`)
    let stated: Vec<Option<bool>> = b.lanes.iter().map(|l| l.lane_end.as_ref().map(|e| e.kind == "dead_end").or(consumes(l).then_some(false))).collect();
    for l in b.lanes.iter().filter_map(|l| l.lane_end.as_ref()) {
        if !["dead_end", "infinite", "unknown"].contains(&l.kind.as_str()) {
            return Err(format!("{id}: a lane end {}", l.kind));
        }
    }
    let judged = judged_lane_ends(&b.lanes);
    let lanes = b
        .lanes
        .iter()
        .enumerate()
        .map(|(k, l)| {
            let other = b.lanes.get(1 - k);
            let dead_end = if l.ingredient.is_none() && l.lane_end.is_none() && !consumes(l) && !switch_stated && other.is_some_and(|o| o.ingredient.is_some()) {
                stated[1 - k]
            } else {
                stated[k]
            };
            BeltLaneOf { item: l.ingredient.clone(), stack: l.stack_size, dead_end, judged_end: judged[k], stated_unknown: l.lane_end.as_ref().is_some_and(|e| e.kind == "unknown"), consumption: l.consumption_per_second.as_ref().and_then(Value::as_f64) }
        })
        .collect();
    Ok(Belt { id, speed, lanes })
}

/// A turning arm's measures: turns and tiles an update, and its pickup, drop and rest distances in tiles
#[derive(Debug, Clone, Copy)]
struct Turning {
    turn: f64,
    extension: f64,
    reach: f64,
    drop: f64,
    rest: f64,
}

/// A belt source as the hand reaches it: its layout, the lane nearest the inserter, the exposed length in tiles
struct BeltSource {
    layout: String,
    near_lane: Option<u8>,
    length: f64,
    physical_lines: Option<Vec<u8>>,
    /// For each lane of the belt, whether it ends before this pickup: the source has a path position on the other lane alone
    lane_ended: Vec<bool>,
}

const LAYOUTS: [&str; 13] = ["side-straight", "side-entrance", "side-exit", "front-entrance", "front-exit", "over-hood-exit",
    "bend-right-upstream", "front-straight-end", "bend-right-open-side", "bend-right-terminal",
    "bend-left-upstream", "bend-left-open-side", "bend-left-terminal"];

/// pickupLengthForLayout
fn length_for_layout(layout: &str) -> f64 {
    if is_bend(layout) || matches!(layout, "side-straight" | "front-straight-end") { 1.0 } else { 0.5 }
}

/// Whether a pickup layout is at a bend, where every lane names its physical line
fn is_bend(layout: &str) -> bool {
    layout.starts_with("bend-")
}

impl BeltSource {
    /// Whether the legendary stack inserter keeps its calibrated arm here. Beside an underground exit, in front of an
    /// entrance, at the end of a straight belt and at a bend, it has the arm of every other inserter: only with that one
    /// all its recordings there match the game.
    fn keeps_calibrated_arm(&self) -> bool {
        !is_bend(&self.layout) && !matches!(self.layout.as_str(), "side-exit" | "front-entrance" | "front-straight-end")
    }

    /// Whether a lane runs on the outer line of the bend; None at a place that is no bend
    fn on_outer_line(&self, lane: usize) -> Option<bool> {
        self.physical_lines.as_ref().map(|lines| self.layout.starts_with("bend-right-") == (lines[lane] == 1))
    }

    fn lane_length(&self, lane: usize) -> f64 {
        self.on_outer_line(lane).map_or(self.length, |outer| (if outer { 295.0 } else { 106.0 }) / 256.0)
    }

    /// Where a stack of a moving lane stands at tick 0: its distance to the downstream end of the pickup's belt piece, in
    /// 1/256 tile. In the recordings of a left or right turbo bend after a straight belt it is 7 on the outer line and 10 on
    /// the inner line, modulo the 32 that the belt moves in a tick: the remainders of 295 and 106. On straight belts and
    /// underground belts the recordings are at whole steps of 8. After a side load, another bend or a queue the stacks can
    /// stand elsewhere (22 and 25 in one recorded build), which is not modelled. No bend of a slower belt was recorded, and
    /// a run refuses a pickup there; a part request that admits it gets the same 7 and 10, from the lengths of the lines.
    fn moving_start(&self, lane: usize) -> f64 {
        self.on_outer_line(lane).map_or(0.0, |outer| if outer { 7.0 } else { 10.0 })
    }
}

fn physical_pickup_lines(source: &End, layout: &str, lane_count: usize) -> Res<Option<Vec<u8>>> {
    let at_bend = is_bend(layout);
    if let Some(capture) = &source.pickup_capture {
        if capture["status"] == "supported" {
            let version = capture["model_version"].as_u64();
            if (version == Some(4)) != at_bend || (at_bend && (capture["model"] != "belt" || capture["entity_type"] != "transport-belt")) {
                return Err("Bend pickup capture needs matching physical lines and a bend layout.".into());
            }
        } else if at_bend || capture["reason"] == "bend" {
            let reason = capture["reason"].as_str().unwrap_or("bend");
            return Err(format!("Pickup captured as unsupported (transport-belt: {reason})."));
        }
    }
    if !at_bend {
        if source.pickup_lane_lines.is_some() {
            return Err("Physical lines can only be set for a bend pickup.".into());
        }
        return Ok(None);
    }
    let lines = source.pickup_lane_lines.as_ref().filter(|lines| {
        matches!(lines.as_slice(), [1] | [2] | [1, 2] | [2, 1]) && lines.len() == lane_count
    }).ok_or("Choose a distinct physical line for each configured bend lane.")?;
    let first = if lines.as_slice() == [2, 1] { 2 } else { 1 };
    if source.near_lane != Some(first) {
        return Err("The bend pickup's preferred lane must match its physical line.".into());
    }
    Ok(Some(lines.clone()))
}

/// Whether the import recorded the inserter of this pickup as mirrored
fn is_mirrored(source: &End) -> bool {
    source.pickup_capture.as_ref().is_some_and(|capture| capture["mirrored"] == true)
}

struct Inserter {
    id: String,
    number: u64,
    /// Its prototype and quality
    kind: (String, String),
    /// Its place in the config's list (the order of the planner graph's edges)
    listed: usize,
    source: (String, u64),
    sink: (String, u64),
    splitter_feeds: Vec<SplitterFeed>,
    /// The items it carries, in order (`filtered_items`)
    items: Vec<ItemRef>,
    /// Its hand by item (`hand_sizes`); the configured hand for any other
    hands: Vec<f64>,
    stack_size: f64,
    /// The most it puts down in one drop onto a belt (the prototype's `max_belt_stack_size`: 4 for a stack inserter, 1
    /// for every other inserter); a drop is the smaller of this and the lane's stack
    max_belt_stack: f64,
    swing_ticks: f64,
    waits_for_full_hand: bool,
    /// The arm's reach a tick in 1/256 tile, for the legendary stack inserter where it keeps its calibrated arm
    arm_extension: Option<f64>,
    /// The arm at every other belt pickup: it turns and extends
    turning: Option<Turning>,
    belt_source: Option<BeltSource>,
    /// The drop spot on a belt sink, if the config gives one
    drop_spot: Option<DropSpot>,
    control: Option<EnableControl>,
}

/// The lane an inserter's drop onto a belt is timed on: the lane of the drop spot, where the config gives one (lane 1 if it
/// names none, as `world_of` drops). Without one, selectLaneForDrop: the first lane of an item it carries, else the first of
/// the largest stack
fn drop_lane_of<'a>(lanes: &'a [BeltLaneOf], spot: Option<DropSpot>, items: &[ItemRef]) -> &'a BeltLaneOf {
    if let Some(spot) = spot {
        return &lanes[spot.lane.map_or(0, |lane| lane as usize - 1)];
    }
    lanes.iter().find(|l| l.item.as_ref().is_some_and(|item| items.contains(item))).unwrap_or_else(|| {
        let mut max = &lanes[0];
        for l in &lanes[1..] {
            if l.stack > max.stack {
                max = l;
            }
        }
        max
    })
}

fn inserter_of(data: &FactorioGameData, index: usize, c: &InserterConfig, machines: &[(u64, Machine)], chests: &[(u64, Chest)], belts: &[(u64, Belt)], admit_belt_pickups: bool) -> Res<Inserter> {
    let number = c.id.unwrap_or(index as u64 + 1);
    let id = format!("inserter:{number}");
    match c.filter_mode.as_deref() {
        None | Some("whitelist") => {}
        Some("blacklist") if c.source.kind == "belt" || c.filters.as_ref().is_none_or(Vec::is_empty) => {}
        Some(mode) => return Err(format!("Inserter {number}: `filter_mode` \"{mode}\" is refused")),
    }
    if c.source.kind == "belt" && c.sink.kind == "belt" {
        return Err(format!("{id}: Source and sink cannot both be a belt"));
    }
    let belt_members = |e: &End| e.near_lane.is_some() || e.pickup_layout.is_some() || e.pickup_length.is_some()
        || e.pickup_capture.is_some() || e.front_end_supply.is_some() || e.pickup_lane_lines.is_some()
        || e.path_position.is_some() || !e.splitter_feeds.is_empty();
    if c.source.kind != "belt" && belt_members(&c.source) || c.sink.kind != "belt" && (belt_members(&c.sink) || c.sink.drop.is_some()) {
        return Err(format!("{id}: belt members on an end that is no belt"));
    }
    if c.source.drop.is_some() || belt_members(&c.sink) {
        return Err(format!("{id}: a drop spot on its source or pickup members on its sink"));
    }
    // the schema has a drop's side-load mark on a belt sink only
    if c.source.drop_capture.is_some() || c.sink.kind != "belt" && c.sink.drop_capture.is_some() {
        return Err(format!("{id}: a drop_capture on its source or on a sink that is no belt"));
    }
    let overrides = c.overrides.as_ref();
    if overrides.is_some_and(|o| o.animation.is_some()) {
        return Err(format!("{id}: an animation override"));
    }
    let prototype = c.prototype.as_deref().unwrap_or("stack-inserter");
    let quality = c.quality.as_deref().unwrap_or("legendary");
    let proto = data.entry("inserter", prototype).ok_or(format!("{id}: inserter {prototype} not in the game data"))?;
    if proto["energy_source"]["type"] == "burner" {
        return Err(format!("{id}: the burner inserter is not supported"));
    }
    let level = data.entry("quality", quality).and_then(|q| q["level"].as_f64()).ok_or(format!("{id}: quality {quality}"))?;
    // rotationTicks (inserter-spec.ts)
    let speed = proto["rotation_speed"].as_f64().ok_or("no rotation speed")? * (1.0 + 0.3 * level);
    let swing_ticks = (0.5 / speed - 1e-9).ceil() - 2.0;
    // configuredHandSize, fullResearchHandSize
    let stack_size = match c.stack_size {
        Some(s) => s,
        None => {
            let research = &data["inserter_research"];
            let bonus = if proto["bulk"] == true { &research["bulk_inserter_capacity_bonus"] } else { &research["inserter_stack_size_bonus"] };
            1.0 + proto["stack_size_bonus"].as_f64().unwrap_or(0.0) + bonus.as_f64().ok_or("no research bonus")?
        }
    };
    let machine = |n: u64| machines.iter().find(|(k, _)| *k == n).map(|(_, m)| m).ok_or(format!("{id}: no machine {n}"));
    let chest = |n: u64| chests.iter().find(|(k, _)| *k == n).map(|(_, m)| m).ok_or(format!("{id}: no chest {n}"));
    let belt = |n: u64| belts.iter().find(|(k, _)| *k == n).map(|(_, m)| m).ok_or(format!("{id}: no belt {n}"));
    // inserterEndItems: Sets, first place kept
    let mut source_items: Vec<ItemRef> = Vec::new();
    let add = |list: &mut Vec<ItemRef>, item: &ItemRef| {
        if !list.iter().any(|i| i == item) {
            list.push(item.clone());
        }
    };
    match c.source.kind.as_str() {
        "machine" => machine(c.source.id)?.recipe.item_outputs().for_each(|o| add(&mut source_items, &o.name)),
        "chest" => chest(c.source.id)?.gives().into_iter().for_each(|i| add(&mut source_items, i)),
        // an empty lane gives no item
        "belt" => belt(c.source.id)?.lanes.iter().filter_map(|l| l.item.as_ref()).for_each(|item| add(&mut source_items, item)),
        other => return Err(format!("{id}: a source of type {other}")),
    }
    if let Some(path) = &c.source.path_position {
        let positions = [path.lane_1, path.lane_2];
        if positions.iter().all(Option::is_none) || positions.into_iter().flatten().any(|position| !position.is_finite() || position < 0.0) {
            return Err(format!("{id}: invalid pickup path position"));
        }
        let count = belt(c.source.id)?.lanes.len();
        if positions.iter().enumerate().any(|(index, position)| position.is_some() && index >= count) {
            return Err(format!("{id}: pickup path position names a lane the belt does not have"));
        }
    }
    let mut sink_items: Vec<ItemRef> = Vec::new();
    match c.sink.kind.as_str() {
        // machineInputs: the ingredients, then the fuel a burner burns
        "machine" => {
            let m = machine(c.sink.id)?;
            m.recipe.ingredients.iter().for_each(|(n, _)| add(&mut sink_items, n));
            if let Some(b) = &m.burner {
                add(&mut sink_items, &b.item);
            }
        }
        "chest" => {
            let ch = chest(c.sink.id)?;
            if ch.buffer.is_none() && ch.slots.is_none() && ch.filters.is_empty() && !ch.remove_unfiltered {
                if c.source.kind == "belt" && has_blacklist(c) && filtered_belt_items(source_items.iter(), c).next().is_none() {
                    return Err(format!("{id}: no item reaches the infinity chest buffer {}", ch.id));
                }
                return Err(format!("{id}: an empty infinity chest as an output without remove unfiltered items"));
            }
            if let Some((held, _)) = ch.buffer.as_ref().filter(|_| c.source.kind == "belt" && has_blacklist(c)) {
                if let Some(item) = filtered_belt_items(source_items.iter(), c).find(|item| *item != held) {
                    return Err(format!("{id}: {} reaches {}, which holds {}", item_label_in_error(data, item), ch.id, item_label_in_error(data, held)));
                }
            }
            source_items.iter().filter(|i| ch.accepts(i)).for_each(|i| add(&mut sink_items, i));
        }
        "belt" => source_items.iter().for_each(|i| add(&mut sink_items, i)),
        other => return Err(format!("{id}: a sink of type {other}")),
    }
    let filters = if c.filter_mode.as_deref() == Some("blacklist") { Vec::new() } else { c.filters.clone().unwrap_or_default() };
    for f in &filters {
        let ok = match c.sink.kind.as_str() {
            "machine" => sink_items.contains(f),
            "chest" => data.item(f).is_some() && chest(c.sink.id)?.accepts(f),
            _ => data.item(f).is_some(),
        };
        if !ok {
            return Err(format!("{id}: filter {} is not taken by its sink", item_label_in_error(data, f)));
        }
    }
    // carriedItems: a Set, first place kept; the near lane's item first where the config names the near lane
    let mut items: Vec<ItemRef> = Vec::new();
    let silo_belt_pickup = c.source.kind == "belt" && c.sink.kind == "chest"
        && chest(c.sink.id)?.slots.as_ref().is_some_and(|s| s.silo.is_some());
    let chosen: Vec<ItemRef> = if silo_belt_pickup {
        filtered_belt_items(source_items.iter(), c).cloned().collect()
    } else if c.source.kind == "belt" && c.filter_mode.as_deref() == Some("blacklist") {
        filtered_belt_items(sink_items.iter().filter(|i| source_items.contains(i)), c)
            .cloned().collect()
    } else if filters.is_empty() {
        sink_items.iter().filter(|i| source_items.contains(i)).cloned().collect()
    } else if c.source.kind == "belt" {
        filters.into_iter().filter(|item| source_items.contains(item)).collect()
    } else {
        filters
    };
    chosen.iter().for_each(|i| add(&mut items, i));
    let mut belt_source = None;
    if c.source.kind == "belt" {
        let b = belt(c.source.id)?;
        if let Some(near) = c.source.near_lane {
            if near != 1 && near != 2 {
                return Err(format!("{id}: near lane {near}"));
            }
            // nearestLaneFirst
            if let Some(near_item) = b.lanes.get(near as usize - 1).and_then(|l| l.item.as_ref()) {
                if items.contains(near_item) {
                    let rest: Vec<ItemRef> = items.iter().filter(|i| *i != near_item).cloned().collect();
                    items = std::iter::once(near_item.clone()).chain(rest).collect();
                }
            }
        }
        // pickupLayoutProblem
        let layout = c.source.pickup_layout.clone();
        if let Some(l) = &layout {
            if !LAYOUTS.contains(&l.as_str()) {
                return Err(format!("{id}: Unknown pickup layout."));
            }
        }
        let layout = layout.unwrap_or_else(|| "side-straight".into());
        let length = c.source.pickup_length.unwrap_or(length_for_layout(&layout));
        if length != length_for_layout(&layout) {
            return Err(format!("{id}: pickup layout and exposed length disagree (or an underground pickup without its layout)"));
        }
        let physical_lines = physical_pickup_lines(&c.source, &layout, b.lanes.len()).map_err(|problem| format!("{id}: {problem}"))?;
        if admit_belt_pickups && (physical_lines.is_some() || layout == "front-straight-end") {
            // the hand for each item that the belt carries, cut to what the item stacks to
            let hands: Vec<f64> = b.lanes.iter().filter_map(|lane| lane.item.as_ref()).filter(|item| items.contains(item))
                .map(|item| libm::fminimum(stack_size, data.stack_size(item).unwrap_or(f64::INFINITY))).collect();
            if physical_lines.is_some() {
                belt_pickup_keys::bend_refusal(prototype, quality, stack_size, &hands, b, &items, &layout, is_mirrored(&c.source))
                    .map_err(|problem| format!("{id}: {problem}"))?;
            } else if let Some(problem) = belt_pickup_keys::front_end_hand_refusal(prototype, quality, stack_size, &hands) {
                return Err(format!("Inserter {number}, Belt {}. {problem}", c.source.id));
            }
        }
        let lane_ended = (0..b.lanes.len())
            .map(|lane| c.source.path_position.as_ref().is_some_and(|path| [path.lane_1, path.lane_2].get(lane).is_some_and(Option::is_none)))
            .collect();
        belt_source = Some(BeltSource { layout, near_lane: c.source.near_lane, length, physical_lines, lane_ended });
    }
    // inserterHands, effectiveHandSize: onto a belt, a hand of at least what the inserter puts down a drop is floored to
    // whole drops: the lane's stack for a stack inserter, one item (so the whole capacity) for every other inserter
    let max_belt_stack = proto["max_belt_stack_size"].as_f64().unwrap_or(1.0);
    let sink_belt = if c.sink.kind == "belt" { Some(belt(c.sink.id)?) } else { None };
    if let (Some(belt), Some(spot)) = (sink_belt, c.sink.drop) {
        let lanes = &belt.lanes;
        if let Some(lane) = spot.lane {
            if lane as usize > lanes.len() || lane == 0 {
                return Err(format!("{id}: drops on lane {lane} of belt {}, which has {}", c.sink.id, lanes.len()));
            }
        }
        if let Some(end) = spot.front_end_position {
            if !(end - 1.0 <= spot.position && spot.position < end) {
                return Err(format!("{id}: the front drop position must be on the last tile of the belt"));
            }
            if belt.speed != 60.0 {
                return Err(format!("{id}: sink.drop.front_end_position is supported only on turbo belts"));
            }
            let end_units = (end * 256.0).round();
            let position_units = (spot.position * 256.0).round();
            if !end_units.is_finite() || !position_units.is_finite() || end_units - position_units != 179.0 {
                return Err(format!("{id}: sink.drop.front_end_position: position {} must be 179/256 tile before the end after rounding", spot.position));
            }
        }
    }
    let sink_lanes = sink_belt.map(|belt| belt.lanes.as_slice());
    let mut hands = Vec::new();
    for item in &items {
        let capacity = libm::fminimum(stack_size, data.stack_size(item).unwrap_or(f64::INFINITY));
        let hand = match sink_lanes {
            None => capacity,
            Some(lanes) => {
                // without a drop spot the lane that carries the item comes first
                let own = lanes.iter().find(|l| c.sink.drop.is_none() && l.item.as_ref() == Some(item));
                let lane = own.unwrap_or_else(|| drop_lane_of(lanes, c.sink.drop, &items));
                let put = libm::fminimum(lane.stack, max_belt_stack);
                if capacity < put {
                    capacity
                } else {
                    (capacity / put).floor() * put
                }
            }
        };
        hands.push(hand);
    }
    // the calibrated arm: only the legendary stack inserter's, at the places that keep it
    let calibrated = prototype == "stack-inserter" && quality == "legendary" && belt_source.as_ref().is_some_and(BeltSource::keeps_calibrated_arm);
    let arm_extension = if calibrated {
        Some(proto["extension_speed"].as_f64().ok_or("no extension speed")? * (1.0 + 0.3 * level) * 256.0)
    } else {
        None
    };
    // at every other belt pickup: an arm that turns and extends at its prototype's speeds, from its rest place (0.3 tile
    // short of the pickup position, 0.15 for a bulk kind) to its pickup and drop positions
    let turning = if belt_source.is_some() && arm_extension.is_none() {
        let factor = 1.0 + 0.3 * level;
        let length = |name: &str| -> Result<f64, String> {
            let at = proto[name].as_array().ok_or(format!("{id}: no {name}"))?;
            Ok(libm::hypot(at[0].as_f64().unwrap_or(0.0), at[1].as_f64().unwrap_or(0.0)))
        };
        let reach = length("pickup_position")?;
        Some(Turning {
            turn: speed + crate::world::belts::ADDED_TURN,
            extension: proto["extension_speed"].as_f64().ok_or("no extension speed")? * factor,
            reach,
            drop: length("insert_position")?,
            rest: reach - if proto["bulk"] == true { 0.15 } else { 0.3 },
        })
    } else {
        None
    };
    Ok(Inserter {
        id,
        number,
        kind: (prototype.to_string(), quality.to_string()),
        listed: index,
        source: (c.source.kind.clone(), c.source.id),
        sink: (c.sink.kind.clone(), c.sink.id),
        splitter_feeds: c.source.splitter_feeds.clone(),
        items,
        hands,
        stack_size,
        max_belt_stack,
        swing_ticks,
        waits_for_full_hand: proto["wait_for_full_hand"] == true,
        arm_extension,
        turning,
        belt_source,
        drop_spot: c.sink.drop,
        control: overrides.and_then(|o| o.enable_control.clone()),
    })
}

/// A mining drill (MiningDrill.fromConfig, components/mining.ts): what its bars move a tick, in the TypeScript's doubles
struct Drill {
    id: String,
    /// The item it mines (the resource's `minable.result`)
    item: ItemRef,
    mining_time: f64,
    step: f64,
    bonus_step: f64,
    /// Target kind and its number in the configuration.
    target: (String, u64),
    belt_drop: Option<(usize, f64, f64)>,
    drops_full_belt_stacks: bool,
    stop_margin: f64,
    control: Option<EnableControl>,
    /// `production_rate.amount_per_tick.toDecimal()` (`ProductionRate.fromCraftingRate`)
    out_per_tick: f64,
    /// A burner drill's energy a tick of work, in MJ (`burnerEnergyPerTick(drillEnergy(spec))`); none for an electric drill
    burner_per_tick: Option<f64>,
    reports_chest_refusal: bool,
}

/// `burnerEnergyPerTick(drillEnergy(spec))` (entities/traits/energy.ts 161-176) of a burner drill: the usage with no
/// energy consumption bonus (0, clamped at -80%) over the effectivity, a tick's share, in the TypeScript's order
fn drill_burner_per_tick(id: &str, spec: &Value) -> Res<f64> {
    let usage_kw = energy_value(spec["energy_usage"].as_str().ok_or(format!("{id}: no energy_usage"))?, 'W')? / 1000.0;
    let effectivity = spec["energy_source"].get("effectivity").and_then(Value::as_f64).unwrap_or(1.0);
    let bonus = libm::fmaximum(0.0, -80.0);
    Ok(usage_kw * (100.0 + bonus) / 100.0 / effectivity / 1000.0 / 60.0)
}

/// The game multiplies a drill's speed by this double; it does not divide by 60, which can give another last bit
const SECONDS_A_TICK: f64 = 0.016666666666666666;

/// MiningDrill.fromConfig and Mining's steps; an electric drill, or a burner drill whose fuel is supplied
/// (`Energy.ofDrill`: SuppliedBurnerEnergy)
fn drill_of(data: &FactorioGameData, d: &DrillConfig) -> Res<Drill> {
    let id = format!("drill:{}", d.id);
    let resource = data.entry("resource", &d.mined_item_name.name).ok_or(format!("Resource {} was not found", d.mined_item_name.name))?;
    let minable = &resource["minable"];
    let mining_time = minable["mining_time"].as_f64().ok_or(format!("{id}: a resource without a mining time"))?;
    let item = mined_item(data, &d.mined_item_name).ok_or(format!("{id}: a resource without one result (minable.results)"))?;
    data.stack_size(&item)?;
    let spec = data.entry("mining-drill", &d.kind).ok_or(format!("Mining drill spec for type {} was not found", d.kind))?;
    let burner_per_tick = match spec["energy_source"]["type"].as_str() {
        Some("electric") => None,
        Some("burner") => Some(drill_burner_per_tick(&id, spec)?),
        _ => return Err(format!("{id}: a {} drill of an energy source that is neither electric nor burner (not ported)", d.kind)),
    };
    let mining_speed = spec["mining_speed"].as_f64().ok_or(format!("{id}: a drill without a mining speed"))?;
    // drillCraftingRate: CraftingRate.fromCraftingSpeed(fraction(1), speed + speed x bonus, mining time)
    let speed = mining_speed + mining_speed * d.speed_bonus;
    let p = Fraction::parse;
    let ticks_per_craft = p(mining_time)?.div(&p(speed)?)?.mul(&p(60.0)?)?;
    let amount_per_tick_exact = p(1.0)?.mul(&p(1.0)?.div(&ticks_per_craft)?)?;
    // ProductionRate.fromCraftingRate: fraction(the crafting rate's amount a second, a double) x (1 + productivity / 100),
    // a second to a tick (what the planner's `forDrill` reads)
    let amount_per_second = amount_per_tick_exact.mul(&p(60.0)?)?.to_decimal();
    let bonus = p(1.0)?.add(&p(d.productivity)?.div(&p(100.0)?)?)?;
    let out_per_tick = p(amount_per_second)?.mul(&bonus)?.div(&p(60.0)?)?.to_decimal();
    // Mining: the bars move by the mining speed a tick, in doubles in the game's order of calculation (mining-drill.ts
    // miningStep has the same bits); the bonus bar by that times the productivity (normalized)
    let step = (d.speed_bonus + 1.0) * mining_speed * SECONDS_A_TICK;
    let bonus_step = step * (d.productivity / 100.0);
    if !["machine", "chest", "belt"].contains(&d.target.kind.as_str()) {
        return Err(format!("{id}: a target of type {}", d.target.kind));
    }
    Ok(Drill {
        id,
        item,
        mining_time,
        step,
        bonus_step,
        target: (d.target.kind.clone(), d.target.id),
        belt_drop: d.target.drop.map(|drop| (
            usize::from(drop.lane.unwrap()) - 1,
            drop.tile.unwrap() as f64 - 0.5,
            drop.front_end_position.unwrap(),
        )),
        drops_full_belt_stacks: spec["drops_full_belt_stacks"].as_bool().unwrap_or(false),
        stop_margin: d.target.stop_margin.unwrap_or(64.0),
        control: d.overrides.as_ref().and_then(|o| o.enable_control.clone()),
        out_per_tick,
        burner_per_tick,
        reports_chest_refusal: matches!(d.kind.as_str(), "burner-mining-drill" | "electric-mining-drill"),
    })
}

/// itemsPutInto a slot chest (items-put-into.ts), each item once in this order: per inserter whose sink it is, its
/// filters, else what its source gives (a machine's outputs, `outputs_of`, a belt's lanes' items, a buffer chest's item,
/// an infinity chest's stocked items, a slot chest's contents' items and then what is put into it), without an item that an
/// infinity chest removes; then each machine whose result target it is, its outputs; then each drill into it, what it
/// mines (`mined_of`)
fn items_put_into(config: &Config, data: &FactorioGameData, chest: u64, outputs_of: &dyn Fn(u64) -> Vec<ItemRef>, mined_of: &dyn Fn(&DrillConfig) -> Option<ItemRef>) -> Vec<ItemRef> {
    let mut put_into: Vec<(u64, Vec<ItemRef>)> = Vec::new();
    slot_chests_before(config, chest, &mut BTreeSet::new(), &mut put_into);
    // slot chests in a ring give each other items until no list grows
    loop {
        let mut grows = false;
        for k in 0..put_into.len() {
            let mut items = std::mem::take(&mut put_into[k].1);
            let before = items.len();
            add_items_put_into(config, data, put_into[k].0, &put_into, &mut items, outputs_of, mined_of);
            grows |= items.len() > before;
            put_into[k].1 = items;
        }
        if put_into.len() == 1 || !grows {
            return put_into.pop().expect("the chest itself comes last").1;
        }
    }
}

/// The chest, after each slot chest that an inserter without filters takes from on the way to it, those first that fill
/// others; each with an empty list (`containersBefore`)
fn slot_chests_before(config: &Config, chest: u64, visited: &mut BTreeSet<u64>, found: &mut Vec<(u64, Vec<ItemRef>)>) {
    if !visited.insert(chest) {
        return;
    }
    let into = config.inserters.iter().filter(|a| a.sink.kind == "chest" && a.sink.id == chest && a.source.kind == "chest");
    for a in into.filter(|a| a.filters.as_ref().is_none_or(|f| f.is_empty())) {
        if config.chests.iter().flatten().find(|c| c.id == a.source.id).is_some_and(|c| c.kind != "buffer-chest" && c.kind != "infinity-chest") {
            slot_chests_before(config, a.source.id, visited, found);
        }
    }
    found.push((chest, vec![]));
}

/// The items put into a slot chest that come out again: a rocket silo keeps the ingredients of its recipe (`passedOn`).
/// The build's chest reader refuses a chest that it cannot read.
fn passed_on(data: &FactorioGameData, source: &ChestConfig, put_in: &[ItemRef]) -> Vec<ItemRef> {
    if put_in.is_empty() {
        return vec![];
    }
    let Ok(chest) = chest_of(data, source) else { return vec![] };
    let silo = chest.slots.as_ref().and_then(|s| s.silo.as_ref());
    put_in.iter().filter(|item| chest.accepts(item) && !silo.is_some_and(|s| s.input_items.contains(item))).cloned().collect()
}

/// The own slots of a car or a tank, its fuel slots and then its ammunition slots: which of the items that hands (and at a
/// car drills) bring each takes. Empty where no slot takes any
fn own_slots_of(config: &Config, data: &FactorioGameData, vehicle: u64, drills_fill: bool, put_into: &[(u64, Vec<ItemRef>)],
    outputs_of: &dyn Fn(u64) -> Vec<ItemRef>, mined_of: &dyn Fn(&DrillConfig) -> Option<ItemRef>) -> Vec<Vec<ItemRef>> {
    let Some(entry) = config.chests.iter().flatten().find(|c| c.id == vehicle).and_then(|c| data.entry("container", &c.kind)) else { return vec![] };
    let mut brought = Vec::new();
    add_items_of_hands(config, data, vehicle, put_into, &mut brought, outputs_of);
    if drills_fill {
        add_items_of_drills(config, vehicle, &mut brought, mined_of);
    }
    let holds = |categories: &Value, category: &Value| categories.as_array().is_some_and(|all| all.contains(category));
    let takes = |fits: &dyn Fn(&Value) -> bool| brought.iter().filter(|item| data.entry("item_prototype", &item.name).is_some_and(fits)).cloned().collect::<Vec<_>>();
    let fuel = takes(&|item| item["fuel_categories"].as_array().is_some_and(|own| own.iter().any(|c| holds(&entry["burner_fuel_categories"], c))));
    let mut own = vec![fuel; entry["fuel_slots"].as_u64().unwrap_or(0) as usize];
    own.extend(entry["ammo_slots"].as_array().into_iter().flatten().map(|gun| takes(&|item| holds(gun, &item["ammo_category"]))));
    if own.iter().all(Vec::is_empty) { vec![] } else { own }
}

/// Adds the items put into one chest to its list; `put_into` says what the slot chests before it get
fn add_items_put_into(config: &Config, data: &FactorioGameData, chest: u64, put_into: &[(u64, Vec<ItemRef>)], items: &mut Vec<ItemRef>,
    outputs_of: &dyn Fn(u64) -> Vec<ItemRef>, mined_of: &dyn Fn(&DrillConfig) -> Option<ItemRef>) {
    add_items_of_hands(config, data, chest, put_into, items, outputs_of);
    let target = |m: &&MachineConfig| m.result_target.as_ref().is_some_and(|t| t.member("type") == "chest" && t.member("id").as_u64() == Some(chest));
    for m in config.machines.iter().filter(target) {
        outputs_of(m.id).iter().for_each(|i| add_once(items, i));
    }
    add_items_of_drills(config, chest, items, mined_of);
}

fn add_once(items: &mut Vec<ItemRef>, item: &ItemRef) {
    if !items.contains(item) {
        items.push(item.clone());
    }
}

/// A drill that drops into the chest puts in what it mines
fn add_items_of_drills(config: &Config, chest: u64, items: &mut Vec<ItemRef>, mined_of: &dyn Fn(&DrillConfig) -> Option<ItemRef>) {
    for d in config.drills.iter().flat_map(|d| &d.configs).filter(|d| d.target.kind == "chest" && d.target.id == chest) {
        if let Some(item) = mined_of(d) {
            add_once(items, &item);
        }
    }
}

/// What the inserters put into the chest
fn add_items_of_hands(config: &Config, data: &FactorioGameData, chest: u64, put_into: &[(u64, Vec<ItemRef>)], items: &mut Vec<ItemRef>,
    outputs_of: &dyn Fn(u64) -> Vec<ItemRef>) {
    let silo = config.chests.iter().flatten().any(|c| c.id == chest && c.kind == "rocket-silo");
    let mut add = |item: &ItemRef| add_once(items, item);
    for a in config.inserters.iter().filter(|a| a.sink.kind == "chest" && a.sink.id == chest) {
        if (silo || a.filter_mode.as_deref() == Some("blacklist")) && a.source.kind == "belt" {
            let lanes = config.belts.iter().filter(|b| b.id == a.source.id).flat_map(|b| &b.lanes).filter_map(|l| l.ingredient.as_ref());
            filtered_belt_items(lanes, a).for_each(&mut add);
            continue;
        }
        let source = config.chests.iter().flatten().find(|s| a.source.kind == "chest" && s.id == a.source.id);
        // the rows of an infinity chest; a row of count 0 removes its item
        let rows = match source.map(|s| &s.item_filter) { Some(Some(ChestFilters::Infinity(rows))) => rows.as_slice(), _ => &[] };
        if let Some(filters) = a.filters.as_ref().filter(|f| !f.is_empty()) {
            filters.iter().filter(|i| !rows.iter().any(|row| row.item_name == **i && row.request_count <= 0.0)).for_each(&mut add);
            continue;
        }
        match a.source.kind.as_str() {
            "machine" => outputs_of(a.source.id).iter().for_each(|i| add(i)),
            // an empty lane puts in no item
            "belt" => config.belts.iter().filter(|b| b.id == a.source.id).flat_map(|b| &b.lanes)
                .filter_map(|l| l.ingredient.as_ref()).for_each(&mut add),
            "chest" => {
                let Some(source) = source else { continue };
                match source.kind.as_str() {
                    "buffer-chest" => {
                        if let Some(ChestFilters::Buffer(item)) = &source.item_filter {
                            add(item);
                        }
                    }
                    "infinity-chest" => rows.iter().filter(|row| row.request_count > 0.0).for_each(|row| add(&row.item_name)),
                    // a slot chest's contents (a rocket silo's are refused by name: `silo_chest_of`)
                    _ => {
                        source.contents.iter().flatten().for_each(|content| add(&content.item));
                        // a chest that fills itself gets nothing new from itself
                        if let Some((_, put_in)) = put_into.iter().find(|(id, _)| *id == source.id) {
                            passed_on(data, source, put_in).iter().for_each(&mut add);
                        }
                    }
                }
            }
            _ => {}
        }
    }
}

fn has_blacklist(arm: &InserterConfig) -> bool {
    arm.filter_mode.as_deref() == Some("blacklist") && arm.filters.as_ref().is_some_and(|filters| !filters.is_empty())
}

fn filters_exclude(arm: &InserterConfig, item: &ItemRef) -> bool {
    arm.filters.as_ref().filter(|filters| !filters.is_empty()).is_some_and(|filters| {
        let listed = filters.iter().any(|filter| filter == item);
        if has_blacklist(arm) { listed } else { !listed }
    })
}

fn filtered_belt_items<'a>(items: impl Iterator<Item = &'a ItemRef> + 'a, arm: &'a InserterConfig) -> impl Iterator<Item = &'a ItemRef> {
    items.filter(|item| !filters_exclude(arm, item))
}

/// A filter can constrain a transfer, but only the source gives the item. Trace any feeder through finite storage.
fn chest_has_feed(chest: u64, item: &ItemRef, inserters: &[Inserter], chests: &[(u64, Chest)], machines: &[(u64, Machine)],
    drills: &[Drill], visited: &mut BTreeSet<u64>) -> bool {
    if !visited.insert(chest) {
        return false;
    }
    let fed = drills.iter().any(|d| d.target.0 == "chest" && d.target.1 == chest && &d.item == item)
        || machines.iter().any(|(_, m)| m.chest_target == Some(chest) && m.recipe.item_outputs().any(|o| &o.name == item))
        || inserters.iter().any(|arm| {
            if arm.sink.0 != "chest" || arm.sink.1 != chest || !arm.items.iter().any(|i| i == item) {
                return false;
            }
            let id = arm.source.1;
            match arm.source.0.as_str() {
                "belt" => true, // a belt inserter's carried items always come from its lanes
                "machine" => machines.iter().any(|(n, m)| *n == id && m.recipe.item_outputs().any(|o| &o.name == item)),
                "chest" => chests.iter().find(|(n, _)| *n == id).is_some_and(|(_, source)| {
                    if source.buffer.is_none() && source.slots.is_none() {
                        return source.gives().contains(&item);
                    }
                    source.accepts(item) && (source.slots.as_ref().is_some_and(|s|
                        s.contents.iter().any(|(_, name, count)| name == item && *count > 0))
                        || chest_has_feed(id, item, inserters, chests, machines, drills, visited))
                }),
                _ => false,
            }
        });
    visited.remove(&chest);
    fed
}

/// Compare the belt's lane items before and after filtering, independent of what the chest accepts.
fn assert_steel_chest_blacklists(config: &Config, inserters: &[Inserter], belts: &[(u64, Belt)], chests: &[(u64, Chest)],
    machines: &[(u64, Machine)], drills: &[Drill]) -> Res<()> {
    for (a, arm) in config.inserters.iter().zip(inserters) {
        if a.source.kind != "belt" || a.sink.kind != "chest" || !has_blacklist(a) {
            continue;
        }
        let n = a.sink.id;
        let steel = config.chests.iter().flatten().any(|c| c.id == n && c.kind == "buffer-chest"
            && c.prototype.as_deref().is_none_or(|p| p == "steel-chest") && c.storage_size.is_some_and(|slots| slots >= 1.0));
        let Some((held, _)) = chests.iter().find(|(id, _)| *id == n && steel).and_then(|(_, c)| c.buffer.as_ref()) else { continue };
        let Some((_, belt)) = belts.iter().find(|(id, _)| *id == a.source.id) else { continue };
        if !belt.lanes.iter().any(|lane| lane.item.as_ref() == Some(held))
            || filtered_belt_items(belt.lanes.iter().filter_map(|lane| lane.item.as_ref()), a).next().is_some() {
            continue;
        }
        let feeds_machine = inserters.iter().any(|taker| taker.source.0 == "chest" && taker.source.1 == n
            && taker.sink.0 == "machine" && taker.items.contains(held));
        if feeds_machine && !chest_has_feed(n, held, inserters, chests, machines, drills, &mut BTreeSet::new()) {
            return Err(format!("Inserter {}'s blacklist excludes every item on Belt {}. No item reaches Chest {n}.",
                arm.number, a.source.id));
        }
    }
    Ok(())
}

/// Trace a machine's fuel back from the hands into it. Finite chests need stock or an incoming transfer; the items a slot
/// or hand allows only constrain that transfer.
fn fuel_reaches_machine(config: &Config, data: &FactorioGameData, machine: u64, item: &ItemRef) -> bool {
    fn carries(config: &Config, data: &FactorioGameData, arm: &InserterConfig, item: &ItemRef, visited: &mut BTreeSet<u64>) -> bool {
        if filters_exclude(arm, item) {
            return false;
        }
        let source = arm.source.id;
        let outputs = |id| config.machines.iter().find(|m| m.id == id)
            .map(|m| recipe_items(data, &m.recipe)).unwrap_or_default();
        let mined = |d: &DrillConfig| mined_item(data, &d.mined_item_name);
        match arm.source.kind.as_str() {
            "belt" => return config.belts.iter().any(|b| b.id == source && b.lanes.iter().any(|lane| lane.ingredient.as_ref() == Some(item))),
            "machine" => return outputs(source).iter().any(|result| result == item),
            "chest" => {}
            _ => return false,
        }
        let Some(c) = config.chests.iter().flatten().find(|c| c.id == source) else { return false };
        if visited.contains(&source) {
            return false;
        }
        if c.kind == "infinity-chest" {
            return matches!(&c.item_filter, Some(ChestFilters::Infinity(filters))
                if filters.iter().any(|filter| &filter.item_name == item && filter.request_count > 0.0));
        }
        // Invalid or unsupported chest configurations are refused by the build's chest reader.
        let Ok(chest) = chest_of(data, c) else { return false };
        if !chest.accepts(item) {
            return false;
        }
        if let Some(slots) = &chest.slots {
            if slots.silo.as_ref().is_some_and(|s| s.input_items.iter().any(|input| input == item)) {
                return false;
            }
            if slots.contents.iter().any(|(_, name, count)| name == item && *count > 0) {
                return true;
            }
        }
        visited.insert(source);
        config.drills.iter().flat_map(|d| &d.configs).any(|d| d.target.kind == "chest" && d.target.id == source && mined(d).as_ref() == Some(item))
            || config.machines.iter().any(|m| m.result_target.as_ref().is_some_and(|t| t.member("type") == "chest" && t.member("id").as_u64() == Some(source))
                && outputs(m.id).iter().any(|result| result == item))
            || config.inserters.iter().any(|a| a.sink.kind == "chest" && a.sink.id == source && carries(config, data, a, item, visited))
    }
    let mut visited = BTreeSet::new();
    config.inserters.iter().any(|a| a.sink.kind == "machine" && a.sink.id == machine && carries(config, data, a, item, &mut visited))
}

/// The entities of a config and the game data, built as fromConfig builds them
pub struct Build {
    belts: Vec<(u64, Belt)>,
    machines: Vec<(u64, Machine)>,
    chests: Vec<(u64, Chest)>,
    /// In the context's order: downstream first (orderByMachineDependencies), stable
    inserters: Vec<Inserter>,
    /// In the config's order (the registry's, the World's)
    drills: Vec<Drill>,
    made_target: Option<ItemRef>,
    pub(crate) fluid_layout: Option<std::sync::Arc<crate::fluid::pacing::Layout>>,
}

pub fn build_of(config: &Config, data: &FactorioGameData) -> Res<Build> {
    build_with_lane_ends(config, data, false, None, true)
}

/// The build with no belt pickup refused for its inserter (belt_pickup_keys.rs): for a replay of a game recording of a
/// pickup that the core does not run yet. No run builds this way.
pub fn build_of_any_belt_pickup(config: &Config, data: &FactorioGameData) -> Res<Build> {
    build_with_lane_ends(config, data, false, None, false)
}

/// A generator run requires a fuel route. A component replay can supply its own stock.
pub fn build_for_run(config: &Config, data: &FactorioGameData) -> Res<Build> {
    let build = build_of(config, data)?;
    for (id, machine) in &build.machines {
        if let Some(burner) = machine.burner.as_ref().filter(|b| !b.supplied) {
            return Err(format!("Machine {id} ({}): missing input inserter for {}", machine.recipe_ref.name, item_label_in_error(data, &burner.item)));
        }
    }
    Ok(build)
}

/// Fuel belongs to the original machine even when a partial copy omits its fuel inserter.
pub fn build_of_copies(expanded: &Config, original: &Config, data: &FactorioGameData) -> Res<Build> {
    build_with_lane_ends(expanded, data, false, Some(original), true)
}

/// The build of the config with every lane's end a dead end (`withEveryLaneEnd(config, "dead_end")`; a lane with a
/// consumption it leaves as it is, and so the other lane of its belt where an inserter other than the legendary stack
/// inserter takes from the belt)
pub fn build_of_with_every_lane_dead_end(config: &Config, data: &FactorioGameData) -> Res<Build> {
    build_with_lane_ends(config, data, true, None, true)
}

/// Check the front pickup against the stated belt configuration, before building its pickup stock. The inserter's hand is
/// checked with its items (`front_end_hand_refusal`). Without
/// `admit_belt_pickups` (`build_of_any_belt_pickup`) every inserter, hand, belt and belt stack passes.
fn assert_front_end_pickups(config: &Config, admit_belt_pickups: bool) -> Res<()> {
    for (index, inserter) in config.inserters.iter().enumerate() {
        let source = &inserter.source;
        if source.kind != "belt" {
            continue;
        }
        let refusal = |message| format!("Inserter {}, Belt {}. {message}", inserter.id.unwrap_or(index as u64 + 1), source.id);
        if source.pickup_layout.as_deref() != Some("front-straight-end") {
            if source.front_end_supply.is_some() {
                return Err(refusal("Front-end supply requires a front pickup at a straight belt end."));
            }
            continue;
        }
        match source.front_end_supply.as_deref() {
            Some("kept_fed") => {}
            Some("moving") => return Err(refusal("A front pickup from an under-fed belt lane is unsupported.")),
            Some("drained") => return Err(refusal("A front pickup from a drained belt lane is unsupported.")),
            _ => return Err(refusal("Choose kept-fed supply for this front pickup.")),
        }
        if !matches!(source.near_lane, Some(1 | 2)) {
            return Err(refusal("Choose lane 1 or 2 for a front pickup at a straight belt end."));
        }
        if source.pickup_length.is_some_and(|length| length != 1.0) {
            return Err(refusal("Pickup layout and exposed length disagree."));
        }
        let belt = config.belts.iter().find(|belt| belt.id == source.id && (!admit_belt_pickups || belt.kind == "turbo-transport-belt"))
            .ok_or_else(|| refusal("This front pickup requires a turbo belt."))?;
        if belt.lanes.len() != 2 || judged_lane_ends(&belt.lanes).iter().any(|end| *end != Some(true)) {
            return Err(refusal("Both lanes must have a dead end."));
        }
        if !admit_belt_pickups {
            continue;
        }
        if belt.lanes.iter().any(|lane| lane.stack_size != 4.0) {
            return Err(refusal("This front pickup requires stacks of four on both belt lanes."));
        }
    }
    Ok(())
}

/// The either-lane belt (schema.ts, as `ConfigSchema` refuses it): the drops onto one belt all name a lane or none does,
/// and a belt whose drops name no lane lists their item on lane 1 and leaves lane 2 empty. Held here too, for a config
/// that reaches the core without the TS schema.
fn either_lane_rules(config: &Config) -> Res<()> {
    for belt in &config.belts {
        let spots: Vec<_> = config.inserters.iter().filter(|c| c.sink.kind == "belt" && c.sink.id == belt.id).filter_map(|c| c.sink.drop).collect();
        let unnamed = spots.iter().filter(|spot| spot.lane.is_none()).count();
        if unnamed == 0 {
            continue;
        }
        if unnamed < spots.len() {
            return Err(format!("Give every drop onto belt {} a lane, or none.", belt.id));
        }
        if belt.lanes.len() != 2 || belt.lanes[0].ingredient.is_none() || belt.lanes[1].ingredient.is_some() {
            return Err("A belt whose drops name no lane lists its item on lane 1 and leaves lane 2 empty.".into());
        }
    }
    Ok(())
}

/// The end that its role gives a lane whose end is still open (defaultEndOf, lane-facts.ts): a dead end where an inserter
/// takes its item, an empty lane by the other lane's item, and on a belt with a front pickup; else an infinite end
fn ends_of_roles(config: &Config, inserters: &[Inserter], belts: &mut [(u64, Belt)]) {
    for (id, belt) in belts {
        let at_front = config.inserters.iter().any(|a| a.source.kind == "belt" && a.source.id == *id && a.source.pickup_layout.as_deref() == Some("front-straight-end"));
        let taken: Vec<bool> = belt.lanes.iter().map(|l| l.item.as_ref().is_some_and(|item|
            inserters.iter().any(|a| a.source.0 == "belt" && a.source.1 == *id && a.items.contains(item)))).collect();
        for (k, lane) in belt.lanes.iter_mut().enumerate().filter(|(_, lane)| lane.dead_end.is_none()) {
            lane.dead_end = Some(at_front || taken[if lane.item.is_none() { 1 - k } else { k }]);
        }
    }
}

fn build_with_lane_ends(config: &Config, data: &FactorioGameData, every_dead_end: bool, original: Option<&Config>, admit_belt_pickups: bool) -> Res<Build> {
    crate::contracts::drill_belt::check(config)?;
    assert_front_end_pickups(config, admit_belt_pickups)?;
    if config.setpoint.copies.is_some_and(|copies| copies > 1.0)
        && config.inserters.iter().any(|inserter| inserter.source.path_position.is_some())
    {
        return Err("Pickup path positions require one copy or less.".into());
    }
    let drills = config.drills.iter().flat_map(|d| &d.configs).map(|d| drill_of(&data, d)).collect::<Res<Vec<_>>>()?;
    let switch_stated = config.overrides.as_ref().is_some_and(|o| o.get("backed_up_belts").is_some());
    let mut belts = config.belts.iter().map(|b| Ok((b.id, belt_of(b, switch_stated)?))).collect::<Res<Vec<_>>>()?;
    either_lane_rules(config)?;
    if every_dead_end {
        // a belt with an export lane that an inserter other than the legendary stack inserter takes from stays as it is:
        // its export lane keeps its infinite end, and one lane backed up beside one that moves was not recorded
        let kept: Vec<u64> = config.inserters.iter()
            .filter(|c| c.source.kind == "belt" && !(c.prototype.as_deref().unwrap_or("stack-inserter") == "stack-inserter" && c.quality.as_deref().unwrap_or("legendary") == "legendary"))
            .map(|c| c.source.id)
            .collect();
        belts.iter_mut()
            .filter(|(id, b)| !(kept.contains(id) && b.lanes.iter().any(|l| l.consumption.is_some())))
            .flat_map(|(_, b)| b.lanes.iter_mut())
            .filter(|l| l.consumption.is_none())
            .for_each(|l| l.dead_end = Some(true));
    }
    let made_target = (config.setpoint.counts.as_deref() != Some("destroyed")).then_some(&config.setpoint.item);
    let fluid_layout = crate::fluid::pacing::Layout::resolve(original.unwrap_or(config), data)
        .map_err(crate::fluid::pacing::issue)?.map(std::sync::Arc::new);
    let machines = config.machines.iter().map(|m| {
        let (supply, id) = match original {
            Some(source) => (source, m.id % crate::copies::COPY_NUMBER_STRIDE),
            None => (config, m.id),
        };
        let machine = machine_of(data, m, |item| fuel_reaches_machine(supply, data, id, item))?;
        let main = machine.recipe.main();
        let fluid = if main.stack.is_none() { Some(main) } else {
            machine.recipe.fluid_byproduct.as_ref().filter(|o| config.setpoint.item == o.name)
        };
        if fluid.is_some_and(|fluid| made_target != Some(&fluid.name) || m.result_target.is_some()
            || (fluid_layout.is_none() && config.machines.iter().any(|other| data.entry("recipe", &other.recipe.name)
                .and_then(|r| r["ingredients"].as_array()).is_some_and(|ingredients|
                    ingredients.iter().any(|i| i["type"] == "fluid" && i["name"] == fluid.name.name)))))
        {
            return Err(format!("recipe {}: no item product", m.recipe.name));
        }
        Ok((m.id, machine))
    }).collect::<Res<Vec<_>>>()?;
    let mut chests = config.chests.iter().flatten().map(|c| Ok((c.id, chest_of(&data, c)?))).collect::<Res<Vec<_>>>()?;
    let outputs_of = |id: u64| -> Vec<ItemRef> {
        machines.iter().find(|(k, _)| *k == id).map(|(_, m)| m.recipe.item_outputs().map(|o| o.name.clone()).collect()).unwrap_or_default()
    };
    // a drill of the build mines its resource's `minable.result` (`drill_of`)
    let mined_of = |d: &DrillConfig| mined_item(&data, &d.mined_item_name);
    let mut put_into: Vec<(u64, Vec<ItemRef>)> = Vec::new();
    for (n, c) in &chests {
        if c.slots.is_none() {
            continue;
        }
        put_into.push((*n, items_put_into(config, &data, *n, &outputs_of, &mined_of)));
    }
    for (n, items) in &put_into {
        let slots = chests.iter_mut().find(|(k, _)| k == n).and_then(|(_, c)| c.slots.as_mut()).expect("a slot chest");
        slots.own = own_slots_of(config, &data, *n, slots.drills_fill_own, &put_into, &outputs_of, &mined_of);
        slots.put_in = items.clone();
    }
    // placeDrillInto: a chest by its own rules (a buffer chest of its item), a machine through its placement port
    for d in &drills {
        let (kind, n) = (&d.target.0, d.target.1);
        if kind == "chest" {
            let c = &chests.iter().find(|(k, _)| *k == n).ok_or(format!("{}: a target chest:{n} not in the build", d.id))?.1;
            if let Some((item, _)) = c.buffer.as_ref().filter(|(item, _)| *item != d.item) {
                return Err(format!("Drill {} mines {} into buffer chest {}, which holds {}", d.id, item_label_in_error(data, &d.item), c.id, item_label_in_error(data, item)));
            }
        } else if kind == "machine" {
            let m = &machines.iter().find(|(k, _)| *k == n).ok_or(format!("{}: a target machine:{n} not in the build", d.id))?.1;
            if !m.self_ingredients.is_empty() || m.burner.is_some() {
                return Err(format!("{}: a drill into a machine with a self ingredient or a fuel slot (its placement port is not ported for them)", d.id));
            }
        }
    }
    for (number, m) in &machines {
        if let Some(t) = m.chest_target {
            let Some((_, chest)) = chests.iter().find(|(n, _)| *n == t) else {
                return Err(format!("{}: a result target chest:{t} that is no slot chest of the build", m.id));
            };
            let accepts_results = chest.slots.is_some() || (m.places_results && chest.buffer.as_ref().is_some_and(|(item, _)|
                matches!(m.recipe.outputs.as_slice(), [result] if &result.name == item)));
            if !accepts_results {
                // Check recognizes a refusal in words for the user by its last sentence (`saysCannotClockYet`, core-check.ts)
                let kind = if chest.buffer.is_some() { "buffer" } else { "infinity" };
                return Err(format!("Machine {number} places its results into {kind} chest {t}. The clock generator cannot clock that yet."));
            }
        }
    }
    // a rocket silo: what is not ported is refused by name before the run (world/silo.rs)
    for (n, c) in &chests {
        let Some(silo) = c.slots.as_ref().and_then(|s| s.silo.as_ref()) else { continue };
        let put_in = &c.slots.as_ref().expect("a slot chest").put_in;
        if machines.iter().any(|(_, m)| m.chest_target == Some(*n)) {
            return Err(format!("{}: a machine placing into a rocket silo (not ported)", c.id));
        }
        let drills_in = drills.iter().filter(|d| d.target.0 == "chest" && d.target.1 == *n).count();
        let arms_in = config.inserters.iter().filter(|a| a.sink.kind == "chest" && a.sink.id == *n).count();
        // recorded: a drill alone, two drills, or a drill and an inserter (tests/game/mechanics/rocket-silo-fillers)
        if drills_in > 0 && drills_in + arms_in > 2 {
            return Err(format!("{}: a drill placing into a rocket silo with other fillers than one drill or one inserter (not ported)", c.id));
        }
        if let Some(item) = put_in.iter().find(|i| silo.input_items.contains(i)) {
            return Err(format!("{}: {} into a rocket silo's input slots (not ported)", c.id, item_label_in_error(data, item)));
        }
        if let Some(item) = put_in.iter().find(|i| data.weight(i).is_none()) {
            return Err(format!("{}: {} into a rocket silo, an item without a weight in the game data", c.id, item_label_in_error(data, item)));
        }
    }
    let listed = config.inserters.iter().enumerate().map(|(k, c)| inserter_of(&data, k, c, &machines, &chests, &belts, admit_belt_pickups)).collect::<Res<Vec<_>>>()?;
    if admit_belt_pickups {
        assert_steel_chest_blacklists(config, &listed, &belts, &chests, &machines, &drills)?;
    }
    if !switch_stated {
        ends_of_roles(config, &listed, &mut belts);
    }
    // the belt pickup lookup (belt_pickup_keys.rs), on the lane ends a pickup is judged by
    for a in listed.iter().filter(|a| admit_belt_pickups && a.belt_source.is_some()) {
        let (src, b) = (a.belt_source.as_ref().expect("a belt pickup"), &belts.iter().find(|(k, _)| *k == a.source.1).ok_or(format!("{}: no belt {}", a.id, a.source.1))?.1);
        let pickup = belt_pickup_keys::BeltPickup {
            kind: &a.kind.0,
            quality: &a.kind.1,
            belt_speed: b.speed,
            layout: &src.layout,
            near_lane: src.near_lane,
            lanes: b.lanes.iter().zip(&src.lane_ended).map(|(l, ended)| (l.item.as_ref().filter(|_| !ended), l.stack, l.judged_end)).collect(),
            unknown: b.lanes.iter().map(|l| l.stated_unknown).collect(),
            physical_lines: src.physical_lines.as_deref(),
            items: a.items.iter().zip(a.hands.iter().copied()).collect(),
        };
        if let Some(why) = belt_pickup_keys::refusal(&pickup) {
            return Err(format!("Inserter {}: {why}", a.number));
        }
    }
    // orderByMachineDependencies: depth = 0 without takers of its sink machine, else 1 + the deepest of them
    let takers_of = |sink: &(String, u64)| -> Vec<usize> {
        (0..listed.len()).filter(|&k| sink.0 == "machine" && listed[k].source == *sink).collect()
    };
    // in a loop of machines an inserter met again while its depth is worked out counts 0, and the depths kept follow
    // the order the sort asks them in: V8's TimSort on fewer than 64 elements is one run (CountAndMakeRun, then binary
    // insertion), whose first comparison is compare(a[1], a[0]) and which then takes each element in turn
    fn depth(k: usize, takers: &dyn Fn(usize) -> Vec<usize>, memo: &mut Vec<Option<usize>>, visiting: &mut BTreeSet<usize>) -> usize {
        if let Some(d) = memo[k] {
            return d;
        }
        if !visiting.insert(k) {
            return 0;
        }
        let mut d = 0;
        for t in takers(k) {
            d = d.max(1 + depth(t, takers, memo, visiting));
        }
        visiting.remove(&k);
        memo[k] = Some(d);
        d
    }
    let takers = |k: usize| takers_of(&listed[k].sink);
    let mut memo = vec![None; listed.len()];
    let asked: Vec<usize> = if listed.len() < 2 { (0..listed.len()).collect() } else { [1, 0].into_iter().chain(2..listed.len()).collect() };
    let mut visiting = BTreeSet::new();
    for &k in &asked {
        depth(k, &takers, &mut memo, &mut visiting);
    }
    let looped = (0..listed.len()).any(|k| takers(k).iter().any(|&t| reaches(t, k, &takers, &mut BTreeSet::new())));
    if looped && listed.len() >= 64 {
        return Err("a loop of machines among 64 inserters or more (V8's sort merges runs there)".into());
    }
    fn reaches(from: usize, to: usize, takers: &dyn Fn(usize) -> Vec<usize>, seen: &mut BTreeSet<usize>) -> bool {
        from == to || (seen.insert(from) && takers(from).into_iter().any(|t| reaches(t, to, takers, seen)))
    }
    let depths: Vec<usize> = memo.iter().map(|d| d.expect("every depth asked")).collect();
    let mut order: Vec<usize> = (0..listed.len()).collect();
    order.sort_by_key(|&k| depths[k]);
    let mut slots: Vec<Option<Inserter>> = listed.into_iter().map(Some).collect();
    let inserters = order.iter().map(|&k| slots[k].take().expect("each inserter once")).collect();
    Ok(Build { belts, machines, chests, inserters, drills, made_target: made_target.cloned(), fluid_layout })
}

impl Build {
    /// Each inserter's id in the World's order (the context's, as `world_of_in` labels them)
    pub(crate) fn inserter_ids(&self) -> Vec<String> {
        self.inserters.iter().map(|a| a.id.clone()).collect()
    }

    /// The World's inserters (this build's order) in the config's order, the entity registry's
    pub fn inserters_listed(&self) -> Vec<usize> {
        let mut order: Vec<usize> = (0..self.inserters.len()).collect();
        order.sort_by_key(|&k| self.inserters[k].listed);
        order
    }

    /// The drop of an inserter's animation: 1 tick into a machine or a chest; onto a belt `Belt.dropDuration` of the lane
    /// it drops on (`drop_lane_of`) and the hand of that lane's item, or the smallest hand (inserterHands' belt_drop)
    fn drop_ticks_of(&self, a: &Inserter) -> Res<f64> {
        if a.sink.0 != "belt" {
            return Ok(1.0);
        }
        let belt = &self.belts.iter().find(|(k, _)| *k == a.sink.1).ok_or("the sink belt")?.1;
        let lane = drop_lane_of(&belt.lanes, a.drop_spot, &a.items);
        let hand = match a.items.iter().position(|item| lane.item.as_ref() == Some(item)) {
            Some(k) => a.hands[k],
            None => a.hands.iter().fold(a.stack_size, |m, &h| libm::fminimum(m, h)),
        };
        crate::plan::belt_drop_ticks(belt.speed, libm::fminimum(lane.stack, a.max_belt_stack), hand)
    }

    /// The facts the plan reads (planning/plan.rs), in the config's orders: the entity registry's and the planner graph's
    pub fn plan_build(&self) -> crate::plan::PlanBuild {
        use crate::plan::{PlanBuild, PlanInserter, PlanMachine, PlanOutput};
        let key = |end: &(String, u64)| format!("{}:{}", end.0, end.1);
        let mut inserters: Vec<&Inserter> = self.inserters.iter().collect();
        inserters.sort_by_key(|a| a.listed);
        PlanBuild {
            fluid_layout: self.fluid_layout.clone(),
            machines: self
                .machines
                .iter()
                .map(|(_, m)| PlanMachine {
                    key: m.id.clone(),
                    recipe: m.recipe_ref.clone(),
                    productivity: m.productivity,
                    crafting_speed: m.crafting_speed,
                    energy_required: m.recipe.energy_required,
                    ingredients: m.recipe.ingredients.clone(),
                    limits: m.limits.clone(),
                    outputs: m
                        .recipe
                        .fluid_byproduct
                        .iter()
                        .filter(|o| self.made_target.as_ref() == Some(&o.name))
                        .map(|o| (o, 0.0))
                        .chain(m.recipe.outputs.iter().zip(std::iter::once(m.blocked_at).chain(m.by_products_blocked_at.iter().copied())))
                        .map(|(o, blocked_at)| PlanOutput { item: o.name.clone(), amount: o.amount, chance: o.chance, extra: o.extra, expected: o.expected, ignored: o.ignored, stack: o.stack, blocked_at })
                        .collect(),
                    places_results: m.places_results,
                    target: m.target.map(|t| format!("machine:{t}")).or(m.chest_target.map(|t| format!("chest:{t}"))),
                    fuel: m.burner.as_ref().map(|b| crate::plan::PlanFuel { item: b.item.clone(), per_craft: b.per_craft, per_tick: b.per_tick, slot_limit: b.slot_limit }),
                })
                .collect(),
            inserters: inserters
                .iter()
                .map(|a| PlanInserter {
                    key: a.id.clone(),
                    source: key(&a.source),
                    sink: key(&a.sink),
                    splitter_feeds: a.splitter_feeds.iter().filter_map(|feed| {
                        let (_, belt) = self.belts.iter().find(|(id, _)| *id == a.source.1)?;
                        let lane = belt.lanes.get(feed.lane.checked_sub(1)?)?;
                        if lane.item.as_ref() != Some(&feed.item) || feed.belt == a.source.1 { return None; }
                        let feeder = self.inserters.iter().find(|arm| arm.number == feed.inserter
                            && arm.sink.0 == "belt" && arm.sink.1 == feed.belt)?;
                        Some((feeder.id.clone(), feed.item.clone()))
                    }).collect(),
                    items: a.items.clone(),
                    hands: a.hands.clone(),
                    stack_size: a.stack_size,
                    swing_ticks: a.swing_ticks,
                    // InserterSpec: 4 ticks at a belt, 1 at a machine or a chest; onto a belt Belt.dropDuration
                    pickup_ticks: if a.source.0 == "belt" { 4.0 } else { 1.0 },
                    drop_ticks: self.drop_ticks_of(a),
                    always_by_config: a.control.as_ref().is_some_and(|c| c.mode == "ALWAYS"),
                    set_by_config: a.control.as_ref().is_some_and(|c| c.mode != "AUTO"),
                    clocked_by_config: a.control.as_ref().is_some_and(|c| c.mode == "CLOCKED"),
                    waits_for_full_hand: a.waits_for_full_hand,
                })
                .collect(),
            // Chest.isFinite: every chest but the infinity chest
            finite_chests: self.chests.iter().filter(|(_, c)| c.buffer.is_some() || c.slots.is_some()).map(|(_, c)| c.id.clone()).collect(),
            infinity_gives: self.chests.iter().filter(|(_, c)| c.buffer.is_none() && c.slots.is_none())
                .map(|(_, c)| (c.id.clone(), c.filters.iter().filter(|(_, count)| *count > 0.0).map(|(item, _)| item.clone()).collect())).collect(),
            // containerMeasureOf: the free slots (filter null; a blocked slot is neither free nor an item's own) and each
            // filtered item's own slots
            slot_chests: self
                .chests
                .iter()
                .filter_map(|(_, c)| {
                    c.slots.as_ref().map(|s| {
                        let free = s.filters.iter().filter(|f| **f == NamedFilter::Free).count() as f64;
                        let mut own: Vec<(ItemRef, f64)> = Vec::new();
                        for f in &s.filters {
                            if let NamedFilter::Only(item) = f {
                                match own.iter_mut().find(|(i, _)| i == item) {
                                    Some(entry) => entry.1 += 1.0,
                                    None => own.push((item.clone(), 1.0)),
                                }
                            }
                        }
                        crate::plan::SlotMeasure { key: c.id.clone(), free, own }
                    })
                })
                .collect(),
            belt_lanes: self.belts.iter().map(|(_, b)| (b.id.clone(), b.lanes.iter().map(|l| (l.item.clone(), l.dead_end)).collect())).collect(),
            belt_lane_stacks: self.belts.iter().map(|(_, b)| (b.id.clone(), b.lanes.iter().map(|l| (l.item.clone(), l.stack)).collect())).collect(),
            belt_lane_exports: self.belts.iter().map(|(_, b)| (b.id.clone(), b.lanes.iter().map(|l| (l.item.clone(), l.consumption)).collect())).collect(),
            drills: self
                .drills
                .iter()
                .map(|d| crate::plan::PlanDrill { key: d.id.clone(), item: d.item.clone(), target: key(&d.target), out_per_tick: d.out_per_tick })
                .collect(),
        }
    }
}

#[cfg(test)]
mod moving_start_tests;
#[cfg(test)]
mod tests {
    use crate::Quality;
    use serde_json::json;
    use super::*;
    use crate::config::{config_of_input, config_of_value, RadiusTable};
    use crate::world::World;

    const DATA: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../clock-generator/resources/data-filtered.json");

    fn uncommon(name: &str) -> ItemRef {
        ItemRef { name: name.into(), quality: Quality::Uncommon }
    }

    fn quality_pickup_config(items: &[ItemRef], filters: &[ItemRef], sink: Value, arm: (&str, &str, u32), layout: &str, end: &str) -> Config {
        config_of_value(json!({
            "setpoint": {"item": {"name": "iron-gear-wheel", "quality": "normal"}, "items_per_second": 1, "copies": 1},
            "machines": [],
            "belts": [{"id": 1, "type": "turbo-transport-belt", "lanes": items.iter().map(|item|
                json!({"ingredient": item, "stack_size": 4, "lane_end": {"kind": end}}))
                .chain((items.len() < 2).then(|| json!({"ingredient": null, "stack_size": 4}))).collect::<Vec<_>>()}],
            "chests": [sink],
            "inserters": [{"id": 7, "source": {"type": "belt", "id": 1, "near_lane": 1, "pickup_length": 1, "pickup_layout": layout},
                "sink": {"type": "chest", "id": 3}, "prototype": arm.0, "quality": arm.1, "stack_size": arm.2, "filters": filters}],
        })).expect("belt pickup config parses")
    }

    #[test]
    fn belt_pickup_carries_only_whitelisted_items_on_its_belt() {
        let data = game_data();
        for (item, filters, carried) in [
            ("copper-plate", &["iron-plate"][..], &[][..]),
            ("copper-cable", &["iron-plate", "copper-cable"][..], &["copper-cable"][..]),
        ] {
            let config = quality_pickup_config(&[ItemRef::normal(item)], &filters.iter().map(|name| ItemRef::normal(*name)).collect::<Vec<_>>(),
                json!({"id": 3, "type": "infinity-chest", "item_filter": [], "remove_unfiltered_items": true}),
                ("stack-inserter", "legendary", 16), "side-straight", "dead_end");
            let build = build_of(&config, &data).expect("belt pickup build");
            assert_eq!(build.inserters[0].items, carried.iter().map(|name| ItemRef::normal(*name)).collect::<Vec<_>>());
        }
    }

    /// The ordinary build runs a bend for every inserter with the hand of all the research, on a turbo belt with stacks of 4
    #[test]
    fn a_bend_runs_with_every_inserter_within_its_limits() {
        let data = game_data();
        let built = |(kind, quality, hand): (&str, &str, u32), layout: &str, lines: Option<Vec<u8>>, item: &str, end: &str, change: &dyn Fn(&mut Config)| {
            let item = ItemRef::normal(item);
            let mut config = quality_pickup_config(&[item.clone(), item.clone()], std::slice::from_ref(&item),
                json!({"id": 3, "type": "buffer-chest", "prototype": "steel-chest", "storage_size": 48, "item_filter": item}), (kind, quality, hand), layout, end);
            config.inserters[0].source.pickup_lane_lines = lines;
            change(&mut config);
            build_of(&config, &data).err()
        };
        let as_is = |_: &mut Config| {};
        let bends = ["bend-right-upstream", "bend-right-open-side", "bend-right-terminal", "bend-left-upstream", "bend-left-open-side", "bend-left-terminal"];
        for layout in bends {
            for (kind, hand) in [("inserter", 4), ("long-handed-inserter", 4), ("fast-inserter", 4), ("bulk-inserter", 12), ("stack-inserter", 16)] {
                let at = |arm, item, change: &dyn Fn(&mut Config)| built(arm, layout, Some(vec![1, 2]), item, "dead_end", change);
                assert_eq!(at((kind, "epic", hand), "iron-plate", &as_is), None, "{kind} {layout}");
                for (why, refused) in [
                    (at((kind, "epic", hand - 1), "iron-plate", &as_is), format!("inserter:7: This bend pickup requires a hand of {hand}.")),
                    // an item that stacks to less than the hand cuts it
                    (at((kind, "epic", hand), "nuclear-fuel", &as_is), format!("inserter:7: This bend pickup requires a hand of {hand}.")),
                    (at((kind, "epic", hand), "iron-plate", &|config| config.belts[0].lanes[1].stack_size = 3.0), "inserter:7: This bend pickup requires belt stacks of four.".into()),
                ] {
                    assert_eq!(why.as_deref(), Some(refused.as_str()), "{kind} {layout}");
                }
                assert!(at((kind, "epic", hand), "iron-plate", &|config| config.belts[0].kind = "express-transport-belt".into()).is_some(), "{kind} {layout} on an express belt");
            }
            assert_eq!(built(("stack-inserter", "legendary", 16), layout, Some(vec![1, 2]), "nuclear-fuel", "dead_end", &as_is), None, "the legendary stack inserter takes it as before, {layout}");
        }
        let normal = ("inserter", "normal", 4);
        for end in ["infinite", "dead_end"] {
            assert_eq!(built(normal, "bend-left-open-side", Some(vec![1, 2]), "iron-plate", end, &as_is), None, "{end}");
        }
        for kind in [("fast-inserter", "legendary", 4), ("stack-inserter", "legendary", 16)] {
            assert_eq!(built(kind, "bend-right-upstream", None, "iron-plate", "dead_end", &as_is).as_deref(),
                Some("inserter:7: Choose a distinct physical line for each configured bend lane."));
        }
    }

    /// The unmirrored legendary stack inserter opposite the way out of a right bend runs with any hand, belt stacks, items
    /// and lane ends on a turbo belt. Mirrored, at another bend, or of another quality it keeps the limits of a bend.
    #[test]
    fn one_bend_pickup_runs_without_the_limits_of_a_bend() {
        let data = game_data();
        let (iron, cable) = (ItemRef::normal("iron-plate"), ItemRef::normal("copper-cable"));
        let steel = json!({"id": 3, "type": "buffer-chest", "prototype": "steel-chest", "storage_size": 48, "item_filter": iron});
        let circuit_maker = config_of_value(json!({
            "setpoint": {"item": {"name": "electronic-circuit", "quality": "normal"}, "items_per_second": 1, "copies": 1},
            "machines": [{"id": 1, "recipe": {"name": "electronic-circuit", "quality": "normal"}, "crafting_speed": 10, "productivity": 0}],
            "belts": [], "inserters": [],
        })).expect("the machine parses").machines;
        type Case<'a> = (&'a str, bool, u32, &'a dyn Fn(&mut Config));
        let cases: [Case; 8] = [
            ("two items", true, 16, &|_| {}),
            ("a hand of 12", false, 12, &|_| {}),
            ("a hand of 1", false, 1, &|_| {}),
            ("belt stacks of 1", false, 16, &|config| config.belts[0].lanes.iter_mut().for_each(|lane| lane.stack_size = 1.0)),
            ("belt stacks of 2 and 3", false, 16, &|config| (config.belts[0].lanes[0].stack_size, config.belts[0].lanes[1].stack_size) = (2.0, 3.0)),
            ("one item with different lane ends", false, 16, &|config| config.belts[0].lanes[1].lane_end.as_mut().expect("an end").kind = "infinite".into()),
            ("an item on line 2 only", false, 16, &|config| config.belts[0].lanes[0].ingredient = None),
            ("two items with different lane ends", true, 16, &|config| config.belts[0].lanes[0].lane_end.as_mut().expect("an end").kind = "infinite".into()),
        ];
        for (name, two_items, hand, change) in cases {
            let built = |layout: &str, quality: &str, mirrored: bool, belt: &str| {
                let second = if two_items { &cable } else { &iron };
                let mut config = quality_pickup_config(&[iron.clone(), second.clone()], &[], steel.clone(), ("stack-inserter", quality, hand), layout, "dead_end");
                if two_items {
                    config.machines = circuit_maker.clone();
                    (config.inserters[0].sink.kind, config.inserters[0].sink.id) = ("machine".into(), 1);
                }
                let source = &mut config.inserters[0].source;
                source.pickup_lane_lines = Some(vec![1, 2]);
                let mut capture = json!({"status": "supported", "model": "belt", "model_version": 4, "entity_type": "transport-belt"});
                if mirrored { capture["mirrored"] = json!(true) }
                source.pickup_capture = Some(capture);
                config.belts[0].kind = belt.into();
                change(&mut config);
                build_of(&config, &data).and_then(|build| world_of(&build, &data, &RadiusTable::builtin(), false).map(|_| ())).err()
            };
            let turbo = "turbo-transport-belt";
            assert_eq!(built("bend-right-upstream", "legendary", false, turbo), None, "{name}");
            assert_eq!(built("bend-right-upstream", "legendary", false, "express-transport-belt").as_deref(), Some("inserter:7: This bend pickup requires a turbo belt."), "{name}");
            // a bend takes one item off line 2 from every inserter that was recorded there
            if name == "an item on line 2 only" { continue }
            for (layout, quality, mirrored) in [("bend-right-upstream", "legendary", true), ("bend-right-upstream", "epic", false), ("bend-left-upstream", "legendary", false), ("bend-right-open-side", "legendary", false)] {
                assert!(built(layout, quality, mirrored, turbo).is_some(), "{name} {layout} {quality} {mirrored}");
            }
        }
    }

    /// The build for the replay of a recording runs a bend and the end of a straight belt with every inserter, belt and stack
    #[test]
    fn the_replays_build_refuses_no_bend_and_no_straight_belt_end() {
        let data = game_data();
        for (layout, near, refused) in [("bend-left-open-side", 1, "This bend pickup requires"), ("bend-right-open-side", 1, "This bend pickup requires"), ("front-straight-end", 2, "This front pickup requires")] {
            for (kind, quality, hand, belt, stack) in [
                ("long-handed-inserter", "normal", 1, "turbo-transport-belt", 4.0), ("stack-inserter", "legendary", 15, "turbo-transport-belt", 4.0),
                ("stack-inserter", "legendary", 16, "fast-transport-belt", 4.0), ("stack-inserter", "legendary", 16, "turbo-transport-belt", 2.0),
            ] {
                let iron = ItemRef::normal("iron-plate");
                let mut config = quality_pickup_config(&[iron.clone(), iron.clone()], &[iron],
                    json!({"id": 3, "type": "buffer-chest", "prototype": "steel-chest", "storage_size": 48, "item_filter": {"name": "iron-plate", "quality": "normal"}}),
                    (kind, quality, hand), layout, "dead_end");
                config.belts[0].kind = belt.into();
                config.belts[0].lanes.iter_mut().for_each(|lane| lane.stack_size = stack);
                let source = &mut config.inserters[0].source;
                source.near_lane = Some(near);
                if layout == "front-straight-end" { source.front_end_supply = Some("kept_fed".into()) } else { source.pickup_lane_lines = Some(vec![1, 2]) }
                let ordinary = build_of(&config, &data).err().expect("the ordinary build refuses it");
                assert!(ordinary.contains(refused), "{layout} {kind} {hand} {belt} {stack}: {ordinary}");
                let build = build_of_any_belt_pickup(&config, &data).unwrap_or_else(|why| panic!("{layout} {kind} {hand} {belt} {stack}: {why}"));
                world_of(&build, &data, &RadiusTable::builtin(), false).unwrap_or_else(|why| panic!("{layout} {kind}: {why}"));
            }
        }
    }

    /// At the end of a straight belt every inserter takes with the hand of all the research, off a turbo belt with stacks
    /// of 4 whose two lanes have a dead end and are kept fed. An item that stacks to less cuts the hand
    #[test]
    fn the_end_of_a_straight_belt_takes_every_inserter_within_its_limits() {
        let data = game_data();
        let refused = |kind: &str, quality: &str, hand: u32, item: &str, change: &dyn Fn(&mut Config)| {
            let item = ItemRef::normal(item);
            let mut config = quality_pickup_config(&[item.clone(), item.clone()], &[item.clone()],
                json!({"id": 3, "type": "buffer-chest", "prototype": "steel-chest", "storage_size": 48, "item_filter": item}),
                (kind, quality, hand), "front-straight-end", "dead_end");
            let source = &mut config.inserters[0].source;
            (source.near_lane, source.front_end_supply) = (Some(2), Some("kept_fed".into()));
            change(&mut config);
            build_of(&config, &data).and_then(|build| world_of(&build, &data, &RadiusTable::builtin(), false).map(|_| ())).err()
        };
        let at = |message: &str| Some(format!("Inserter 7, Belt 1. {message}"));
        for (kind, hand) in [("inserter", 4), ("long-handed-inserter", 4), ("fast-inserter", 4), ("bulk-inserter", 12), ("stack-inserter", 16)] {
            for quality in ["normal", "uncommon", "rare", "epic", "legendary"] {
                assert_eq!(refused(kind, quality, hand, "iron-plate", &|_| {}), None, "{quality} {kind}");
                assert_eq!(refused(kind, quality, hand - 1, "iron-plate", &|_| {}), at(&format!("This front pickup requires a hand of {hand}.")), "{quality} {kind}");
            }
        }
        let bulk = |change: &dyn Fn(&mut Config)| refused("bulk-inserter", "legendary", 12, "iron-plate", change);
        assert_eq!(bulk(&|config| config.belts[0].kind = "express-transport-belt".into()), at("This front pickup requires a turbo belt."));
        assert_eq!(bulk(&|config| config.belts[0].lanes[1].stack_size = 3.0), at("This front pickup requires stacks of four on both belt lanes."));
        assert_eq!(bulk(&|config| config.belts[0].lanes[1].lane_end.as_mut().expect("an end").kind = "infinite".into()), at("Both lanes must have a dead end."));
        assert_eq!(bulk(&|config| config.inserters[0].source.front_end_supply = Some("moving".into())), at("A front pickup from an under-fed belt lane is unsupported."));
        assert_eq!(refused("bulk-inserter", "legendary", 12, "water-barrel", &|_| {}), at("This front pickup requires a hand of 12."));
        assert_eq!(refused("stack-inserter", "legendary", 16, "water-barrel", &|_| {}), None, "judged by its own hand");
        assert!(refused("burner-inserter", "normal", 4, "iron-plate", &|_| {}).is_some());
    }

    /// Every inserter in front of a belt and at a bend brings its hands to a machine that nothing empties. Once the machine
    /// takes no more, its updates change neither the hand nor the machine, however long it waits.
    #[test]
    fn an_inserter_in_front_of_a_belt_or_at_a_bend_waits_for_its_sink_without_a_change() {
        let data = game_data();
        let iron = ItemRef::normal("iron-plate");
        for layout in LAYOUTS.iter().filter(|layout| !layout.starts_with("side-")) {
            for (kind, hand) in [("inserter", 4), ("long-handed-inserter", 4), ("bulk-inserter", 12), ("stack-inserter", 16)] {
                let mut source = json!({"type": "belt", "id": 1, "near_lane": 1, "pickup_layout": layout});
                if layout.starts_with("bend-") { source["pickup_lane_lines"] = json!([1, 2]) }
                if *layout == "front-straight-end" { source["front_end_supply"] = json!("kept_fed") }
                let lane = json!({"ingredient": iron, "stack_size": 4, "lane_end": {"kind": "dead_end"}});
                let config = config_of_value(json!({
                    "setpoint": {"item": {"name": "iron-gear-wheel", "quality": "normal"}, "items_per_second": 1, "copies": 1},
                    "machines": [{"id": 1, "recipe": {"name": "iron-gear-wheel", "quality": "normal"}, "crafting_speed": 100, "productivity": 0}],
                    "belts": [{"id": 1, "type": "turbo-transport-belt", "lanes": [lane.clone(), lane]}],
                    "inserters": [{"id": 1, "source": source, "sink": {"type": "machine", "id": 1}, "prototype": kind, "quality": "normal", "stack_size": hand, "filters": [iron]}],
                })).expect("the config parses");
                let build = build_of_any_belt_pickup(&config, &data).unwrap_or_else(|why| panic!("{layout} {kind}: {why}"));
                let mut world = world_of(&build, &data, &RadiusTable::builtin(), false).unwrap_or_else(|why| panic!("{layout} {kind}: {why}")).0;
                assert!(world.inserters[0].turning.is_some(), "{layout} {kind}: an arm that turns and extends");
                let run = |world: &mut World, ticks| (0..ticks).for_each(|_| world.run_tick().unwrap());
                run(&mut world, 20_000);
                assert!(world.inserters[0].items_dropped > 0.0, "{layout} {kind}");
                let state = |world: &World| format!("{:?} {:?}", world.inserters[0], world.machines[0].inventory);
                let waiting = state(&world);
                for ticks in [1, 1, 5, 500] {
                    run(&mut world, ticks);
                    assert_eq!(state(&world), waiting, "{layout} {kind}");
                }
            }
        }
    }

    /// The legendary stack inserter takes iron plates off lane 1 and copper cable off lane 2, for electronic circuits
    fn circuit_pickup_world(layout: &str, near_lane: Option<u8>) -> World {
        let data = game_data();
        let lane = |item: &str| json!({"ingredient": {"name": item, "quality": "normal"}, "stack_size": 4, "lane_end": {"kind": "dead_end"}});
        let filters = ["copper-cable", "iron-plate"].map(ItemRef::normal);
        let mut source = json!({"type": "belt", "id": 1, "pickup_layout": layout});
        if let Some(near) = near_lane { source["near_lane"] = json!(near) }
        if layout == "front-straight-end" { source["front_end_supply"] = json!("kept_fed") }
        let config = config_of_value(json!({
            "setpoint": {"item": {"name": "electronic-circuit", "quality": "normal"}, "items_per_second": 1, "copies": 1},
            "machines": [{"id": 1, "recipe": {"name": "electronic-circuit", "quality": "normal"}, "crafting_speed": 1, "productivity": 0}],
            "belts": [{"id": 1, "type": "turbo-transport-belt", "lanes": [lane("iron-plate"), lane("copper-cable")]}],
            "inserters": [{"id": 1, "source": source, "sink": {"type": "machine", "id": 1}, "prototype": "stack-inserter", "quality": "legendary",
                "stack_size": 16, "filters": filters}],
        })).expect("the config parses");
        let build = build_of(&config, &data).unwrap_or_else(|why| panic!("{layout}: {why}"));
        world_of(&build, &data, &RadiusTable::builtin(), false).unwrap_or_else(|why| panic!("{layout}: {why}")).0
    }

    #[test]
    fn the_legendary_stack_inserter_has_the_arm_of_every_other_inserter_where_its_recordings_need_it() {
        for (layout, turns) in [("side-straight", false), ("side-entrance", false), ("side-exit", true), ("front-entrance", true),
            ("front-exit", false), ("front-straight-end", true), ("over-hood-exit", false)] {
            let world = circuit_pickup_world(layout, Some(1));
            let inserter = &world.inserters[0];
            assert_eq!((inserter.turning.is_some(), inserter.arm.is_some()), (turns, !turns), "{layout}");
        }
    }

    /// Without a near lane the legendary stack inserter takes the first of its items first, on whichever lane it is
    #[test]
    fn a_pickup_without_a_near_lane_goes_for_its_items_in_their_own_order() {
        for layout in ["side-straight", "side-exit", "front-entrance"] {
            for (near, first) in [(None, "copper-cable"), (Some(1), "iron-plate"), (Some(2), "copper-cable")] {
                let mut world = circuit_pickup_world(layout, near);
                while world.inserters[0].held.is_none() {
                    assert!(world.tick < 100, "{layout} {near:?}: nothing taken");
                    world.run_tick().unwrap();
                }
                assert_eq!(world.items[world.inserters[0].held.unwrap().0], ItemRef::normal(first), "{layout} {near:?}");
            }
        }
    }

    #[test]
    fn recorded_pickup_keeps_distinct_quality_keys() {
        let data = game_data();
        let config = |filters: &[ItemRef], arm| quality_pickup_config(&[ItemRef::normal("iron-plate"), uncommon("iron-plate")], filters,
            json!({"id": 3, "type": "infinity-chest", "item_filter": [], "remove_unfiltered_items": true}),
            arm, "side-straight", "infinite");
        let prepared_items = |config: &Config| -> Res<Vec<ItemRef>> {
            let belt = belt_of(&config.belts[0], false)?;
            let chest = chest_of(&data, &config.chests.as_ref().unwrap()[0])?;
            Ok(inserter_of(&data, 0, &config.inserters[0], &[], &[(3, chest)], &[(1, belt)], true)?.items)
        };
        let recorded = ("long-handed-inserter", "normal", 4);
        let mixed = config(&[], recorded);
        assert_eq!(prepared_items(&mixed), Ok(vec![ItemRef::normal("iron-plate"), uncommon("iron-plate")]));
        assert_eq!(build_of(&mixed, &data).err(), None);
        let refused = build_of(&config(&[], ("long-handed-inserter", "normal", 3)), &data).err().expect("no recording has a hand of 3");
        assert!(refused.contains("not in the game recordings"), "{refused}");

        let exact = config(&[uncommon("iron-plate")], recorded);
        assert_eq!(prepared_items(&exact), Ok(vec![uncommon("iron-plate")]));
        assert_eq!(build_of(&exact, &data).err(), None);

        let legacy = config(&[uncommon("iron-plate")], ("stack-inserter", "legendary", 16));
        assert_eq!(build_of(&legacy, &data).err(), None);
    }

    fn quality_cargo_config(item: ItemRef, filters: &[ItemRef], layout: &str) -> Config {
        quality_pickup_config(&[item], filters, json!({"id": 3, "type": "rocket-silo", "recipe_quality": "normal"}),
            ("stack-inserter", "legendary", 16), layout, "dead_end")
    }

    fn cargo_world(config: &Config) -> Res<World> {
        let data = game_data();
        let build = build_of(config, &data)?;
        Ok(world_of(&build, &data, &RadiusTable::builtin(), false)?.0)
    }

    #[test]
    fn admits_uncommon_rocket_cargo_with_recorded_pickup_geometry() {
        let config = quality_cargo_config(uncommon("iron-plate"), &[uncommon("iron-plate")], "side-straight");
        let build = build_of(&config, &game_data()).expect("the qualified cargo key reaches world construction");
        assert_eq!(build.inserters[0].items, [uncommon("iron-plate")]);
        let mut world = cargo_world(&config).expect("recorded uncommon cargo prepares");
        for _ in 0..100 {
            crate::world::update::step(&mut world).unwrap();
        }
        let item = world.items.iter().position(|name| name == &uncommon("iron-plate")).unwrap();
        assert!(world.containers[0].inventory.get(item) > 0.0);
    }

    #[test]
    fn rocket_cargo_routes_by_exact_key_and_keeps_existing_refusals() {
        let data = game_data();
        let normal = quality_cargo_config(ItemRef::normal("iron-plate"), &[ItemRef::normal("iron-plate")], "side-straight");
        assert_eq!(build_of(&normal, &data).expect("recorded cargo prepares").inserters[0].items, [ItemRef::normal("iron-plate")]);
        assert_eq!(cargo_world(&normal).err(), None);

        let idle = quality_cargo_config(uncommon("iron-plate"), &[ItemRef::normal("iron-plate")], "side-straight");
        assert!(build_of(&idle, &data).expect("exact normal filter prepares").inserters[0].items.is_empty());
        assert_eq!(cargo_world(&idle).err(), None);

        let recipe = quality_cargo_config(ItemRef::normal("rocket-fuel"), &[], "side-straight");
        assert_eq!(cargo_world(&recipe).err().as_deref(), Some(r#"chest:3: Item "Rocket fuel" (normal quality) into a rocket silo's input slots (not ported)"#));

        let unrecorded = quality_pickup_config(&[ItemRef::normal("iron-plate")], &[], json!({"id": 3, "type": "rocket-silo"}),
            ("stack-inserter", "legendary", 16), "side-straight", "infinite");
        assert_eq!(cargo_world(&unrecorded).err().as_deref(), Some("inserter:7: This belt pickup into rocket cargo is not supported."));
    }

    fn gear_config(plate: &ItemRef, gear: &ItemRef, mixed: bool) -> Value {
        let mut stock = vec![json!({"item_name": plate, "request_count": 50})];
        if mixed {
            stock.insert(0, json!({"item_name": {"name": "iron-plate", "quality": "normal"}, "request_count": 50}));
        }
        json!({
            "setpoint": {"item": gear, "items_per_second": 1, "copies": 1},
            "machines": [{
                "id": 1, "recipe": {"name": "iron-gear-wheel", "quality": gear.quality}, "prototype": "assembling-machine-3",
                "crafting_speed": 1, "productivity": 0
            }],
            "belts": [],
            "chests": [
                {"type": "infinity-chest", "id": 1, "item_filter": stock},
                {"type": "buffer-chest", "id": 2, "storage_size": 10, "item_filter": gear}
            ],
            "inserters": [
                {"id": 1, "source": {"type": "chest", "id": 1}, "sink": {"type": "machine", "id": 1},
                 "prototype": "fast-inserter", "stack_size": 2, "filters": [plate],
                 "overrides": {"enable_control": {"mode": "CLOCKED", "window_cycle_ticks": 120, "ranges": [{"start": 0, "end": 8}]}}},
                {"id": 2, "source": {"type": "machine", "id": 1}, "sink": {"type": "chest", "id": 2},
                 "prototype": "fast-inserter", "stack_size": 1, "overrides": {"enable_control": {"mode": "ALWAYS"}}}
            ]
        })
    }

    #[test]
    fn machine_and_chest_load_uncommon_gear_as_cargo_at_normal_weight() {
        let run = |plate: &ItemRef, gear: &ItemRef, from_chest: bool| {
            let mut fixture = gear_config(plate, gear, false);
            fixture["chests"][1] = json!({"id": 2, "type": "rocket-silo"});
            if from_chest {
                fixture["machines"] = json!([]);
                fixture["chests"][0]["item_filter"] = json!([{"item_name": gear, "request_count": 50}]);
                fixture["inserters"].as_array_mut().unwrap().remove(0);
                fixture["inserters"][0]["source"] = json!({"type": "chest", "id": 1});
            }
            let (mut world, _, _, _) = gear_trial(fixture).expect("gear cargo prepares");
            let item = world.items.iter().position(|name| name == gear).unwrap();
            for _ in 0..100 {
                crate::world::update::step(&mut world).unwrap();
            }
            let silo = &world.containers[1];
            let crate::world::ContainerKind::Weight(storage) = &silo.kind else { panic!("expected a rocket inventory") };
            let count = silo.inventory.get(item);
            assert!(count > 0.0);
            (count, storage.used)
        };
        for from_chest in [false, true] {
            assert_eq!(
                run(&uncommon("iron-plate"), &uncommon("iron-gear-wheel"), from_chest),
                run(&ItemRef::normal("iron-plate"), &ItemRef::normal("iron-gear-wheel"), from_chest),
            );
        }
    }

    #[test]
    fn a_drill_fills_a_silo_alone_or_beside_one_drill_or_one_cargo_inserter() {
        // chest 2 gives the item an inserter brings; with `through`, by the cars 3 and 4
        let refusal = |drills: u64, loaders: u64, item: &str, through: bool| {
            let arm = |id: u64, from: u64, to: u64| json!({"id": id, "source": {"type": "chest", "id": from}, "sink": {"type": "chest", "id": to},
                "prototype": "fast-inserter", "stack_size": 1, "overrides": {"enable_control": {"mode": "ALWAYS"}}});
            let mut inserters: Vec<Value> = (0..loaders).map(|k| arm(k + 1, if through { 4 } else { 2 }, 1)).collect();
            if through {
                inserters.extend([arm(8, 2, 3), arm(9, 3, 4)]);
            }
            let iron = ItemRef::normal("iron-gear-wheel");
            cargo_world(&config_of_value(json!({
                "setpoint": {"item": iron, "items_per_second": 1, "copies": 1}, "belts": [],
                "machines": [{"id": 1, "recipe": iron, "crafting_speed": 1, "productivity": 0}],
                "drills": {"configs": (0..drills).map(|k| json!({"id": k + 1, "type": "big-mining-drill", "mined_item_name": ItemRef::normal("iron-ore"),
                    "speed_bonus": 0, "productivity": 0, "target": {"type": "chest", "id": 1}, "overrides": {"enable_control": {"mode": "ALWAYS"}}})).collect::<Vec<_>>()},
                "chests": [{"type": "rocket-silo", "id": 1}, {"type": "infinity-chest", "id": 2, "item_filter": [{"item_name": ItemRef::normal(item), "request_count": 50}]},
                    {"type": "car", "id": 3}, {"type": "car", "id": 4}],
                "inserters": inserters
            })).unwrap()).err()
        };
        let too_many = Some("chest:1: a drill placing into a rocket silo with other fillers than one drill or one inserter (not ported)".to_owned());
        let ingredient = Some(r#"chest:1: Item "Rocket fuel" (normal quality) into a rocket silo's input slots (not ported)"#.to_owned());
        for (drills, loaders) in [(1, 0), (2, 0), (1, 1), (0, 3)] {
            assert_eq!(refusal(drills, loaders, "iron-plate", false), None, "{drills} drills, {loaders} inserters");
        }
        for (drills, loaders) in [(3, 0), (2, 1), (1, 2)] {
            assert_eq!(refusal(drills, loaders, "iron-plate", false), too_many, "{drills} drills, {loaders} inserters");
        }
        assert_eq!(refusal(1, 1, "rocket-fuel", false), ingredient);
        assert_eq!(refusal(1, 1, "rocket-fuel", true), ingredient, "through two cars");
        assert_eq!(refusal(1, 1, "iron-plate", true), None, "cargo through two cars");
    }

    #[test]
    fn refuses_machine_output_that_matches_the_silo_recipe_item_and_quality() {
        for quality in ["normal", "uncommon"] {
            let quality = serde_json::from_value::<Quality>(json!(quality)).unwrap();
            let make_item = |name: &str| ItemRef { name: name.into(), quality };
            let item = make_item("low-density-structure");
            let ingredients = ["copper-plate", "steel-plate", "plastic-bar"];
            let fixture = json!({
                "setpoint": {"item": item, "items_per_second": 0.05, "copies": 1},
                "belts": [],
                "machines": [{"id": 1, "recipe": {"name": "low-density-structure", "quality": quality}, "crafting_speed": 1, "productivity": 0}],
                "chests": [
                    {"id": 1, "type": "infinity-chest", "item_filter": ingredients.iter().map(|name|
                        json!({"item_name": make_item(name), "request_count": 100})).collect::<Vec<_>>()},
                    {"id": 2, "type": "rocket-silo", "recipe_quality": quality}
                ],
                "inserters": ingredients.iter().enumerate().map(|(index, name)| json!({
                    "id": index + 1, "source": {"type": "chest", "id": 1}, "sink": {"type": "machine", "id": 1},
                    "prototype": "fast-inserter", "stack_size": 1, "filters": [make_item(name)]
                })).chain([json!({"id": 4, "source": {"type": "machine", "id": 1}, "sink": {"type": "chest", "id": 2},
                    "prototype": "fast-inserter", "stack_size": 1})]).collect::<Vec<_>>()
            });
            let expected = format!("chest:2: {} into a rocket silo's input slots (not ported)", item_label_in_error(&game_data(), &item));
            assert_eq!(cargo_world(&config_of_value(fixture).unwrap()).err(), Some(expected));
        }
    }

    fn gear_trial(value: Value) -> Res<(World, Labels, crate::plan::PlanBuild, crate::plan::Setpoint)> {
        let config = config_of_value(value)?;
        let data = game_data();
        let build = build_for_run(&config, &data)?;
        let (world, labels) = world_of(&build, &data, &RadiusTable::builtin(), true)?;
        let (target, _) = crate::plan::targets_of(&config.setpoint, None)?;
        Ok((world, labels, build.plan_build(), target))
    }

    fn check_gear_trial(value: Value, plate: &ItemRef, gear: &ItemRef, absent_gear: &ItemRef) {
        let prepared = gear_trial(value);
        assert!(prepared.is_ok(), "direct gear trial preparation: {:?}", prepared.err());
        let (mut world, labels, plan, mut target) = prepared.unwrap();
        let mut transfers = crate::world::Transfers::of(&world);
        transfers.recording = true;
        transfers.log = Some(vec![vec![]; transfers.entities()]);
        world.transfers = Some(transfers);

        // The short input window admits one hand of two plates. At speed 1, the recipe takes 30 steps and makes one gear.
        // 100 steps lets both arms finish before the input window opens again.
        for _ in 0..100 {
            crate::world::update::step(&mut world).unwrap();
        }
        let history = world.transfers.as_ref().unwrap().log.as_ref().unwrap();
        let moved = |arm: &str| {
            let index = labels.inserters.iter().position(|(id, _)| id == arm).unwrap();
            history[index].iter().map(|record| (&world.items[record.item], record.amount)).collect::<Vec<_>>()
        };
        assert_eq!(moved("inserter:1"), vec![(plate, 2.0)]);
        assert_eq!(moved("inserter:2"), vec![(gear, 1.0)]);
        let count = |target: &crate::plan::Setpoint| {
            let (item, arms) = crate::plan::output_ends(&plan, target).unwrap();
            arms.iter().flat_map(|arm| moved(&format!("inserter:{arm}")))
                .filter(|(name, _)| *name == &item).map(|(_, count)| count).sum::<f64>()
        };
        assert_eq!(count(&target), 1.0);
        target.item = absent_gear.to_owned();
        assert_eq!(count(&target), 0.0);
    }

    #[test]
    fn direct_gear_trial_keeps_item_quality() {
        let fixture = gear_config(&uncommon("iron-plate"), &uncommon("iron-gear-wheel"), true);
        check_gear_trial(fixture, &uncommon("iron-plate"), &uncommon("iron-gear-wheel"), &ItemRef::normal("iron-gear-wheel"));
    }

    #[test]
    fn direct_gear_trial_keeps_legacy_recipe_labels() {
        let fixture = gear_config(&ItemRef::normal("iron-plate"), &ItemRef::normal("iron-gear-wheel"), false);
        check_gear_trial(fixture, &ItemRef::normal("iron-plate"), &ItemRef::normal("iron-gear-wheel"), &uncommon("iron-gear-wheel"));
    }

    #[test]
    fn mixed_gear_config_keeps_item_quality_per_machine() {
        let mut fixture = gear_config(&uncommon("iron-plate"), &uncommon("iron-gear-wheel"), true);
        let mut legacy = gear_config(&ItemRef::normal("iron-plate"), &ItemRef::normal("iron-gear-wheel"), false);
        legacy["machines"][0]["id"] = json!(2);
        legacy["chests"][1]["id"] = json!(3);
        legacy["inserters"][0]["id"] = json!(3);
        legacy["inserters"][0]["sink"]["id"] = json!(2);
        legacy["inserters"][1]["id"] = json!(4);
        legacy["inserters"][1]["source"]["id"] = json!(2);
        legacy["inserters"][1]["sink"]["id"] = json!(3);
        fixture["machines"].as_array_mut().unwrap().push(legacy["machines"][0].take());
        fixture["chests"].as_array_mut().unwrap().push(legacy["chests"][1].take());
        fixture["inserters"].as_array_mut().unwrap().append(legacy["inserters"].as_array_mut().unwrap());

        let (world, labels, _, _) = gear_trial(fixture).expect("mixed config prepares");
        assert_eq!(labels.machines, ["machine:1", "machine:2"]);
        let recipes: Vec<_> = world.machines.iter().map(|machine| {
            let inputs: Vec<_> = machine.inputs.iter().map(|input| world.items[input.item].clone()).collect();
            (inputs, world.items[machine.output_item.unwrap()].clone())
        }).collect();
        assert_eq!(recipes, [
            (vec![uncommon("iron-plate")], uncommon("iron-gear-wheel")),
            (vec![ItemRef::normal("iron-plate")], ItemRef::normal("iron-gear-wheel")),
        ]);
    }

    fn mock_gear_data() -> Value {
        json!({
            "item": {
                "iron-plate": {"stack_size": 100},
                "iron-gear-wheel": {"stack_size": 100}
            },
            "recipe": {"iron-gear-wheel": {
                "ingredients": [{"type": "item", "name": "iron-plate", "amount": 2}],
                "results": [{"type": "item", "name": "iron-gear-wheel", "amount": 1}]
            }}
        })
    }

    fn assert_gear_recipe_refusal(data: Value, quality: &str, expected: &str) {
        let data = serde_json::from_value(data).expect("mock game data");
        assert_eq!(recipe_of(&data, &RecipeRef { name: "iron-gear-wheel".to_owned(), quality: serde_json::from_value(json!(quality)).unwrap() }).err().as_deref(), Some(expected));
    }

    #[test]
    fn refuses_an_invalid_item_reference() {
        let config = json!({
            "setpoint": {"item": "/uncommon", "items_per_second": 1, "copies": 1},
            "machines": [], "inserters": [], "belts": []
        });
        assert!(config_of_value(config).is_err());
    }

    #[test]
    fn refuses_an_invalid_item_prototype_name() {
        let mut data = mock_gear_data();
        data["recipe"]["iron-gear-wheel"]["ingredients"][0]["name"] = json!("iron/plate");
        assert_gear_recipe_refusal(data, "uncommon", "invalid item prototype name: iron/plate");
    }

    #[test]
    fn refuses_an_unknown_recipe_quality() {
        let mut fixture = gear_config(&ItemRef::normal("iron-plate"), &ItemRef::normal("iron-gear-wheel"), false);
        fixture["machines"][0]["recipe"]["quality"] = json!("unknown");
        assert!(config_of_value(fixture).err().unwrap().contains("unknown variant `unknown`"));
    }

    #[test]
    fn refuses_non_normal_quality_when_the_recipe_disallows_quality() {
        let mut data = mock_gear_data();
        data["recipe"]["iron-gear-wheel"]["allow_quality"] = json!(false);
        assert_gear_recipe_refusal(data, "uncommon", "recipe iron-gear-wheel: quality is disabled");
    }

    #[test]
    fn refuses_an_unsupported_recipe_part_quality_override() {
        let mut data = mock_gear_data();
        data["recipe"]["iron-gear-wheel"]["ingredients"][0]["quality_min"] = json!("uncommon");
        assert_gear_recipe_refusal(data, "uncommon", "recipe iron-gear-wheel: unsupported quality override on iron-plate");
    }

    const REFUSED: &str = r#"Machine 1 (iron-plate): missing input inserter for Item "Wood" (normal quality)"#;

    /// A stone furnace making iron plates from an infinity chest of `stock`, through an inserter of `filters`, its plates
    /// taken to a second infinity chest; `fuel` the machine's fuel member
    fn furnace_config(fuel: Option<&str>, stock: &[&str], filters: Option<&[&str]>) -> Config {
        let mut machine = json!({ "id": 1, "recipe": {"name": "iron-plate", "quality": "normal"}, "crafting_speed": 1, "productivity": 0, "prototype": "stone-furnace" });
        if let Some(fuel) = fuel {
            machine["fuel"] = json!(ItemRef::normal(fuel));
        }
        let mut feed = json!({ "id": 1, "source": { "type": "chest", "id": 1 }, "sink": { "type": "machine", "id": 1 }, "prototype": "fast-inserter" });
        if let Some(filters) = filters {
            feed["filters"] = json!(filters.iter().map(|name| ItemRef::normal(*name)).collect::<Vec<_>>());
        }
        let item_filter: Vec<Value> = stock.iter().map(|item| json!({ "item_name": ItemRef::normal(*item), "request_count": 50 })).collect();
        config_of_value(json!({
            "setpoint": { "item": {"name": "iron-plate", "quality": "normal"}, "items_per_second": 0.1, "copies": 1 },
            "machines": [machine],
            "belts": [],
            "chests": [
                { "type": "infinity-chest", "id": 1, "item_filter": item_filter },
                { "type": "infinity-chest", "id": 2, "item_filter": [], "remove_unfiltered_items": true },
            ],
            "inserters": [feed, { "id": 2, "source": { "type": "machine", "id": 1 }, "sink": { "type": "chest", "id": 2 }, "prototype": "fast-inserter" }],
        }))
        .expect("the config")
    }

    /// Build the original isolated machine as a seeded component, using its real recipe and game data.
    fn machine_for_acceptance(recipe: &str, fields: Value) -> World {
        let mut machine = fields;
        machine["id"] = json!(1);
        machine["recipe"] = json!({"name": recipe, "quality": "normal"});
        let config = config_of_value(json!({
            "setpoint": { "item": ItemRef::normal(recipe), "items_per_second": 1, "copies": 1 },
            "machines": [machine], "inserters": [], "belts": []
        })).unwrap();
        let data = game_data();
        let radius = RadiusTable::builtin();
        let build = build_of(&config, &data).unwrap();
        world_of(&build, &data, &radius, false).unwrap().0
    }

    #[test]
    fn a_full_stack_of_plastic_still_allows_the_coal_hand_at_69_but_blocks_at_73() {
        let mut world = machine_for_acceptance("plastic-bar", json!({"crafting_speed": 61.5, "productivity": 300}));
        let machine = &mut world.machines[0];
        assert_eq!(world.items[machine.output_item.unwrap()].name, "plastic-bar");
        assert_eq!((machine.output_stack_size, machine.ingredients_blocked_at), (100.0, 146.0));
        let coal = world.items.iter().position(|item| item.name == "coal").unwrap();
        let slot = machine.slot_of(coal);
        machine.inventory.set(machine.output_item.unwrap(), 100.0);
        machine.inventory.set(coal, 69.0);
        assert!(!machine.output_blocked());
        assert!(!machine.blocked_at(slot));
        assert!(!machine.takes_nothing());
        machine.inventory.set(coal, 73.0);
        assert!(machine.blocked_at(slot));
        assert!(machine.takes_nothing());
    }

    #[test]
    fn fourteen_eggs_stop_a_nutrient_hand_unless_the_fuel_slot_has_room() {
        let mut world = machine_for_acceptance("pentapod-egg", json!({
            "prototype": "biochamber", "crafting_speed": 64.5, "productivity": 150, "energy_consumption_bonus": 1020
        }));
        let machine = &mut world.machines[0];
        let burner = machine.burner.as_ref().unwrap();
        let (nutrients, limit) = (burner.fuel_item, burner.fuel_limit);
        assert_eq!(world.items[nutrients].name, "nutrients");
        assert_eq!(machine.ingredients_blocked_at, 14.0);
        let slot = machine.slot_of(nutrients);
        machine.fuel_inventory.set(nutrients, limit);
        machine.inventory.set(machine.output_item.unwrap(), 13.0);
        assert!(!machine.blocked_at(slot));
        machine.inventory.set(machine.output_item.unwrap(), 14.0);
        assert!(machine.blocked_at(slot));
        machine.fuel_inventory.set(nutrients, limit - 1.0);
        assert!(!machine.blocked_at(slot));
    }

    /// A burner that works all the time, in the game's order: the ticks in which it takes a fuel item, and those of them in
    /// which the item before ran out as the buffer got full
    fn fuel_ticks<T>(tick: T, buffer: T, item: T, ticks: usize) -> (Vec<usize>, Vec<usize>)
    where
        T: Copy + Default + PartialOrd + std::ops::Add<Output = T> + std::ops::Sub<Output = T>,
    {
        let (mut held, mut left, mut taken, mut ties) = (T::default(), T::default(), vec![], vec![]);
        for t in 0..ticks {
            if t > 0 {
                held = held - tick;
            }
            while left <= buffer - held {
                if left == buffer - held {
                    ties.push(t);
                }
                held = held + left;
                left = item;
                taken.push(t);
            }
            left = left - (buffer - held);
            held = buffer;
        }
        (taken, ties)
    }

    /// Biochamber ticks with its ingredients kept up and its product taken away, `fuel(t)` nutrients put in before tick t:
    /// the ticks in which it took one, and the machine. Each tick goes the short way where it may, as in the world, and
    /// must leave what the whole visit leaves.
    fn burn_nutrients(bonus: f64, ticks: usize, fuel: impl Fn(usize) -> f64) -> (Vec<usize>, crate::world::Machine) {
        let mut world = machine_for_acceptance("nutrients-from-yumako-mash", json!({
            "prototype": "biochamber", "crafting_speed": 2, "productivity": 0, "energy_consumption_bonus": bonus
        }));
        let nutrients = world.machines[0].burner.as_ref().unwrap().fuel_item;
        let (mut taken, mut lean_ticks) = (vec![], 0);
        for t in 0..ticks {
            let World { machines, sched, .. } = &mut world;
            let machine = &mut machines[0];
            for k in 0..machine.inputs.len() {
                machine.inventory.set(machine.inputs[k].item, 100.0);
            }
            machine.inventory.set(machine.output_item.unwrap(), 0.0);
            machine.fuel_inventory.add(nutrients, fuel(t));
            let before = machine.burner.as_ref().unwrap().fuel_taken;
            let mut whole = machine.clone();
            whole.run_tick(sched);
            if machine.status == crate::world::MachineStatus::Working && machine.lean_step() {
                lean_ticks += 1;
            } else {
                machine.run_tick(sched);
            }
            assert_eq!(format!("{machine:?}"), format!("{whole:?}"), "tick {t}");
            let items = machine.burner.as_ref().unwrap().fuel_taken - before;
            taken.extend(std::iter::repeat_n(t, items as usize));
        }
        assert!(lean_ticks > ticks / 2, "{lean_ticks} of {ticks} ticks went the short way");
        (taken, world.machines.remove(0))
    }

    /// Factorio 2.1.24 lights the next item in the update in which the last one runs out, also when the buffer gets full in it
    #[test]
    fn a_biochamber_takes_its_nutrients_in_the_ticks_of_the_game() {
        let ticks = 1100;
        for (hundredths, tied) in [(130_624_i64, vec![]), (130_625, vec![16, 272, 528, 784, 1040]), (130_626, vec![])] {
            // in joules times 60 x 10,000 x 15, all whole numbers
            let usage = 500_000 * (10_000 + hundredths);
            let exact = fuel_ticks(usage * 15, usage * 16, 2_000_000 * 60 * 10_000 * 15, ticks);
            let tick = 500_000.0 / 60.0 * (1.0 + hundredths as f64 / 10_000.0);
            let doubles = fuel_ticks(tick, 16.0 / 15.0 * tick, 2_000_000.0, ticks);
            assert_eq!(exact.1, tied, "+{hundredths}");
            // in doubles the energy of the tie's tick is one rounding above 117,187.5 J: the item is spent just before
            assert_eq!(doubles.0, exact.0, "+{hundredths}");
            let (taken, _) = burn_nutrients(hundredths as f64 / 100.0, ticks, |t| if t == 0 { 100.0 } else { 0.0 });
            assert_eq!(taken, exact.0, "+{hundredths}");
        }
    }

    #[test]
    fn a_tie_with_an_empty_fuel_slot_takes_the_item_that_arrives_after_it() {
        let one_and = |second: usize| move |t: usize| if t == 0 || t == second { 1.0 } else { 0.0 };
        let (taken, machine) = burn_nutrients(1306.25, 17, one_and(17));
        assert_eq!((taken, machine.status), (vec![0], crate::world::MachineStatus::Working));
        assert_eq!(burn_nutrients(1306.25, 30, one_and(17)).0, [0, 17]);
        // the full buffer of the tie pays for tick 17 and a fifteenth of tick 18; the machine then waits
        assert_eq!(burn_nutrients(1306.25, 30, one_and(22)).0, [0, 22]);
    }

    /// 2 MJ pay for 240 ticks. The second craft is a rounding short after them, and the few 1e-9 J that rounding leaves
    /// finish it in the next tick, as recorded in the game. They also start a third craft, which waits for fuel
    #[test]
    fn a_biochamber_on_one_nutrient_finishes_its_second_craft_on_what_rounding_leaves() {
        let (taken, machine) = burn_nutrients(0.0, 300, |t| if t == 0 { 1.0 } else { 0.0 });
        assert_eq!((taken, machine.craft_count, machine.status), (vec![0], 2, crate::world::MachineStatus::NoFuel));
        assert!(machine.seconds > 0.0 && machine.seconds < 1e-12, "{} s into the third craft", machine.seconds);
    }

    /// The stock and counters before a real recorder samples a tick. Electric science uses the same
    /// electromagnetic-330 entities as the generator's independent timeline test.
    #[test]
    fn electromagnetic_timeline_preserves_partial_hands_payouts_and_clip_boundaries() {
        use crate::timeline::{Options, Timeline};
        let sample_path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../clock-generator/resources/config-samples/science/electromagnetic/electromagnetic-330.json");
        let mut sample: Value = serde_json::from_str(&std::fs::read_to_string(sample_path).unwrap()).unwrap();
        sample.as_object_mut().unwrap().remove("format");
        let config = config_of_value(sample).unwrap();
        let data = game_data();
        let radius = RadiusTable::builtin();
        let (mut world, labels) = world_of(&build_of(&config, &data).unwrap(), &data, &radius, false).unwrap();
        let arm = labels.inserters.iter().position(|(_, n)| *n == 1).unwrap();
        let pack = world.items.iter().position(|i| i.name == "electromagnetic-science-pack").unwrap();
        let accumulator = world.items.iter().position(|i| i.name == "accumulator").unwrap();
        let options = Options { window_cycle_ticks: 20.0, ..Default::default() };
        world.inserters[arm].items_picked_up = 200.0;
        world.inserters[arm].items_dropped = 190.0;
        world.inserters[arm].held = Some((pack, 10.0));
        let mut timeline = Timeline::of(&world, &labels, &[arm], &options);
        let value = timeline.value(&world, 20.0, 100.0);
        assert_eq!(value["events"], json!([]));
        let row = value["entities"].as_array().unwrap().iter().find(|e| e[0] == "inserter:1").unwrap();
        let hand = row[1].as_array().unwrap().iter().find(|s| s[0] == "hand").unwrap();
        assert_eq!(hand, &json!(["hand", [0.0], [10.0]]));
        world.inserters[arm].items_dropped += 3.0;
        world.inserters[arm].held = Some((pack, 7.0));
        timeline.record(&world);
        world.inserters[arm].items_dropped += 7.0;
        world.inserters[arm].held = None;
        timeline.record(&world);
        world.inserters[arm].items_picked_up += 4.0;
        world.inserters[arm].held = Some((accumulator, 4.0));
        timeline.record(&world);
        let value = timeline.value(&world, 20.0, 100.0);
        assert_eq!(value["items"][pack], json!(ItemRef::normal("electromagnetic-science-pack")));
        assert_eq!(value["items"][accumulator], json!(ItemRef::normal("accumulator")));
        assert_eq!(value["events"], json!([
            ["inserter:1", "drop", 1.0, 3.0, pack],
            ["inserter:1", "drop", 2.0, 7.0, pack],
            ["inserter:1", "pickup", 3.0, 4.0, accumulator]
        ]));
        assert_eq!(value["end_tick"], 3.0);
        assert_eq!(value["ticks_before_recording"], 100.0);
        assert_eq!(value["truncated"], false);

        world.machines[0].craft_count = 10;
        world.machines[0].products_finished = 12;
        world.machines[0].total_crafted = 300.0;
        let mut timeline = Timeline::of(&world, &labels, &[arm], &options);
        world.machines[0].crafts_started += 1;
        world.machines[0].craft_count += 1;
        world.machines[0].products_finished += 3;
        world.machines[0].total_crafted += 9.0;
        timeline.record(&world);
        assert_eq!(timeline.value(&world, 20.0, 0.0)["events"], json!([
            ["machine:1", "craft-start", 1.0, 1.0, null],
            ["machine:1", "craft-complete", 1.0, 1.0, null],
            ["machine:1", "productivity-payout", 1.0, 2.0, null],
            ["machine:1", "produce", 1.0, 9.0, pack]
        ]));
        // Timeline only borrows the world immutably, including when the tick or point cap cuts a sample.
        for (ticks, points, expected) in [(Some(2.0), None, 2.0), (None, Some(1.0), 0.0)] {
            let mut bounded = Timeline::of(&world, &labels, &[arm], &Options { max_ticks: ticks, max_points: points, ..options.clone() });
            for _ in 0..5 {
                bounded.record(&world);
            }
            let value = bounded.value(&world, 20.0, 0.0);
            assert_eq!(value["end_tick"], expected);
            assert_eq!(value["truncated"], true);
        }
    }

    #[test]
    fn fuel_recorder_counts_partial_fuel_empty_ticks_and_extrema_in_a_long_sample() {
        use crate::fuel::FuelLevels;
        let electric = machine_for_acceptance("iron-gear-wheel", json!({"crafting_speed": 1, "productivity": 0}));
        assert!(FuelLevels::of(&electric).series(&["machine:2".into()]).is_empty());
        let mut world = machine_for_acceptance("nutrients-from-yumako-mash", json!({"crafting_speed": 2, "productivity": 0, "prototype": "biochamber"}));
        let nutrients = world.machines[0].burner.as_ref().unwrap().fuel_item;
        assert_eq!(world.items[nutrients].name, "nutrients");
        let ids = ["machine:1".to_owned()];
        let put = |world: &mut World, items, energy| {
            world.machines[0].fuel_inventory.set(nutrients, items);
            world.machines[0].burner.as_mut().unwrap().energy_remaining_j = energy * 1e6;
        };
        put(&mut world, 2.0, 0.5);
        assert_eq!(FuelLevels::of(&world).series(&ids)[0].start_level, 2.25);
        put(&mut world, 1.0, 0.0);
        let mut fuel = FuelLevels::of(&world);
        for (items, mj) in [(0.0, 1.5), (0.0, 1.0), (0.0, 0.5), (0.0, 0.0), (0.0, 0.0), (0.0, 0.0), (3.0, 1.5)] {
            put(&mut world, items, mj);
            fuel.record(&world);
        }
        let levels = &fuel.series(&ids)[0];
        assert_eq!(levels.ticks_per_sample, 1.0);
        assert_eq!(levels.min, [0.75, 0.5, 0.25, 0.0, 0.0, 0.0, 0.0]);
        assert_eq!(levels.max, [1.0, 0.75, 0.5, 0.25, 0.0, 0.0, 3.75]);
        assert_eq!((levels.empty_ticks, levels.first_empty_tick), (3.0, Some(3.0)));
        assert_eq!((levels.inserted, levels.burned, levels.min_level, levels.max_level), (4.0, 1.25, 0.0, 3.75));
        put(&mut world, 20.0, 0.0);
        let mut fuel = FuelLevels::of(&world);
        for tick in 0..1000 {
            put(&mut world, if tick == 500 { 0.0 } else { 20.0 }, 0.0);
            fuel.record(&world);
        }
        let levels = &fuel.series(&ids)[0];
        assert_eq!((levels.ticks_per_sample, levels.min.len()), (3.0, 334));
        assert_eq!((levels.min[166], levels.max[166]), (0.0, 20.0));
        assert_eq!((levels.empty_ticks, levels.first_empty_tick), (1.0, Some(500.0)));
    }

    fn game_data() -> FactorioGameData {
        serde_json::from_str(&std::fs::read_to_string(DATA).expect("the game data")).expect("the game data's JSON")
    }

    /// The world of the furnace build: the fuel its furnace burns, or the refusal
    fn furnace_fuel(fuel: Option<&str>, stock: &[&str], filters: Option<&[&str]>) -> Res<String> {
        let data = game_data();
        let radius = RadiusTable::builtin();
        let build = build_of(&furnace_config(fuel, stock, filters), &data)?;
        let burned = build.machines[0].1.burner.as_ref().expect("a burner").item.name.clone();
        world_of(&build, &data, &radius, false)?;
        Ok(burned)
    }

    /// A furnace that names no fuel burns the first of its burner's fuels, in the game data's order (wood, coal, ...,
    /// carbon, ...), that the build supplies to it: the coal of its ore chest. With no fuel supplied it takes the first of
    /// all, wood, which no inserter brings: TypeScript's run throws its coverage error for it and the core refuses the
    /// build with that issue's line
    #[test]
    fn a_burner_that_names_no_fuel_burns_the_first_fuel_the_build_supplies() {
        let fuel = |stock: &[&str]| furnace_fuel(None, stock, None);
        assert_eq!(fuel(&["iron-ore", "coal"]), Ok("coal".to_string()));
        assert_eq!(fuel(&["iron-ore"]), Err(REFUSED.to_string()));
        // two supplied fuels: the data's order, not the chest's (coal listed first) and not the alphabet (carbon first)
        assert_eq!(fuel(&["iron-ore", "coal", "wood"]), Ok("wood".to_string()));
        assert_eq!(fuel(&["iron-ore", "carbon", "coal"]), Ok("coal".to_string()));
        // the inserter's filters: what they leave out is not supplied
        assert_eq!(furnace_fuel(None, &["iron-ore", "wood", "coal"], Some(&["iron-ore", "coal"])), Ok("coal".to_string()));
    }

    /// The run with backpressure at the pickups (every lane a dead end) leaves a lane beside an export lane as it is where
    /// an inserter other than the legendary stack inserter takes from the belt: the export lane keeps its infinite end,
    /// and one lane backed up beside one that moves was not recorded. The legendary stack inserter's belt is rebuilt as before.
    #[test]
    fn a_lane_beside_an_export_lane_keeps_its_end_in_the_run_with_every_lane_a_dead_end() {
        let data = game_data();
        let (infinite, export) = (json!({"ingredient": {"name": "iron-plate", "quality": "normal"}, "stack_size": 4, "lane_end": {"kind": "infinite"}}), json!({"ingredient": {"name": "iron-plate", "quality": "normal"}, "stack_size": 4, "consumption_per_second": 2}));
        let ends = |lanes: [&Value; 2], inserter: Value| -> Res<Vec<Option<bool>>> {
            let mut taker = json!({"id": 1, "source": {"type": "belt", "id": 1, "near_lane": 1}, "sink": {"type": "machine", "id": 1}});
            taker.as_object_mut().unwrap().extend(inserter.as_object().unwrap().clone());
            let config = config_of_value(json!({
                "setpoint": {"item": {"name": "iron-gear-wheel", "quality": "normal"}, "items_per_second": 1, "copies": 1},
                "machines": [{"id": 1, "recipe": {"name": "iron-gear-wheel", "quality": "normal"}, "crafting_speed": 1, "productivity": 0}],
                "belts": [{"id": 1, "type": "turbo-transport-belt", "strategy": "export", "lanes": lanes}],
                "inserters": [taker],
            }))?;
            Ok(build_of_with_every_lane_dead_end(&config, &data)?.belts[0].1.lanes.iter().map(|l| l.dead_end).collect())
        };
        let bulk = || json!({"prototype": "bulk-inserter", "quality": "legendary", "stack_size": 12});
        assert_eq!(ends([&infinite, &export], bulk()), Ok(vec![Some(false), Some(false)]));
        assert_eq!(ends([&export, &infinite], bulk()), Ok(vec![Some(false), Some(false)]));
        assert_eq!(ends([&infinite, &infinite], bulk()), Ok(vec![Some(true), Some(true)]));
        assert_eq!(ends([&export, &export], bulk()), Ok(vec![Some(false), Some(false)]));
        assert_eq!(ends([&infinite, &export], json!({})), Ok(vec![Some(true), Some(false)]));
    }

    #[test]
    fn a_blacklisted_belt_that_starves_a_steel_chest_names_the_feeder() {
        let data = game_data();
        let expected = "Inserter 1's blacklist excludes every item on Belt 1. No item reaches Chest 1.";
        let steel = blacklisted_steel_chest(&["iron-plate", "iron-plate"], &["iron-plate"]);
        assert_eq!(build_of(&config_of_value(steel).unwrap(), &data).err().as_deref(), Some(expected));
    }

    #[test]
    fn a_blacklisted_belt_that_starves_a_steel_chest_names_the_feeder_without_a_prototype() {
        let data = game_data();
        let expected = "Inserter 1's blacklist excludes every item on Belt 1. No item reaches Chest 1.";
        let mut legacy = blacklisted_steel_chest(&["iron-plate", "iron-plate"], &["iron-plate"]);
        legacy["chests"][0].as_object_mut().unwrap().remove("prototype");
        assert_eq!(build_of(&config_of_value(legacy).unwrap(), &data).err().as_deref(), Some(expected));
    }

    fn blacklisted_steel_chest(lanes: &[&str; 2], filters: &[&str]) -> Value {
        let mut sample: Value = serde_json::from_str(include_str!(concat!(env!("CARGO_MANIFEST_DIR"),
            "/../../../clock-generator/resources/config-samples/intermediates/electronic-circuit/electronic-circuit-2-belt-chest.json"))).unwrap();
        sample.as_object_mut().unwrap().remove("format");
        for (lane, item) in sample["belts"][0]["lanes"].as_array_mut().unwrap().iter_mut().zip(lanes) {
            lane["ingredient"] = json!((!item.is_empty()).then(|| ItemRef::normal(*item)));
        }
        sample["inserters"][0]["filter_mode"] = json!("blacklist");
        sample["inserters"][0]["filters"] = json!(filters.iter().map(|item| ItemRef::normal(*item)).collect::<Vec<_>>());
        sample
    }

    #[test]
    fn belt_path_positions_are_validated_on_pickups() {
        let data = game_data();
        let mut base = blacklisted_steel_chest(&["iron-plate", "iron-plate"], &[]);
        base["setpoint"]["copies"] = json!(1);
        let build = |value| config_of_value(value).and_then(|config| build_of(&config, &data).map(|_| ()));
        let mut valid = base.clone();
        valid["inserters"][0]["source"]["path_position"] = json!({ "1": 0, "2": 4.5 });
        assert_eq!(build(valid.clone()), Ok(()));
        for position in [json!({}), json!({ "3": 0 }), json!({ "1": -1 }), json!({ "1": null })] {
            let mut invalid = base.clone();
            invalid["inserters"][0]["source"]["path_position"] = position;
            assert!(build(invalid).is_err());
        }
        let mut copies = valid.clone();
        copies["setpoint"]["copies"] = json!(2);
        assert!(build(copies).is_err());
        let mut missing_lane = valid.clone();
        missing_lane["belts"][0]["lanes"].as_array_mut().unwrap().pop();
        assert!(build(missing_lane).is_err());
        let mut sink = base.clone();
        sink["inserters"][0]["sink"]["path_position"] = json!({ "1": 0 });
        assert!(build(sink).is_err());
        let mut chest_source = base.clone();
        chest_source["inserters"][0]["source"]["type"] = json!("chest");
        chest_source["inserters"][0]["source"]["path_position"] = json!({ "1": 0 });
        assert!(build(chest_source).is_err());
    }

    #[test]
    fn a_blacklisted_steel_chest_pickup_keeps_its_existing_lane_admissions() {
        let data = game_data();
        for (lanes, filters) in [
            (["iron-plate", "iron-plate"], &["copper-plate"][..]),
            (["iron-plate", "copper-plate"], &["copper-plate"][..]),
            (["iron-plate", "iron-plate"], &[][..]),
            (["", ""], &["iron-plate"][..]),
        ] {
            let config = config_of_value(blacklisted_steel_chest(&lanes, filters)).unwrap();
            assert_eq!(build_of(&config, &data).err(), None, "lanes {lanes:?}, filters {filters:?}");
        }
        let wrong = config_of_value(blacklisted_steel_chest(&["iron-plate", "copper-plate"], &["iron-plate"])).unwrap();
        assert_eq!(build_of(&wrong, &data).err().as_deref(), Some("inserter:1: Item \"Copper plate\" (normal quality) reaches chest:1, which holds Item \"Iron plate\" (normal quality)"));
    }

    #[test]
    fn a_blacklisted_steel_chest_pickup_is_idle_without_a_consumer() {
        let mut sample = blacklisted_steel_chest(&["iron-plate", "iron-plate"], &["iron-plate"]);
        sample["inserters"].as_array_mut().unwrap().remove(1);
        assert_eq!(build_of(&config_of_value(sample).unwrap(), &game_data()).err(), None);
    }

    #[test]
    fn a_blacklisted_steel_chest_pickup_is_idle_beside_a_supplying_inserter() {
        let mut sample = blacklisted_steel_chest(&["iron-plate", "iron-plate"], &["iron-plate"]);
        let mut feeder = sample["inserters"][0].clone();
        feeder["id"] = json!(5);
        feeder["filters"] = json!([]);
        sample["inserters"].as_array_mut().unwrap().push(feeder);
        assert_eq!(build_of(&config_of_value(sample).unwrap(), &game_data()).err(), None);
    }

    #[test]
    fn a_blacklisted_steel_chest_pickup_is_idle_beside_a_supplying_drill() {
        let mut sample = blacklisted_steel_chest(&["iron-ore", "iron-ore"], &["iron-ore"]);
        sample["setpoint"]["item"] = json!(ItemRef::normal("iron-plate"));
        sample["machines"][0] = json!({"id": 1, "recipe": {"name": "iron-plate", "quality": "normal"}, "prototype": "electric-furnace", "crafting_speed": 2, "productivity": 0});
        sample["chests"][0]["item_filter"] = json!(ItemRef::normal("iron-ore"));
        sample["inserters"][3]["filters"] = json!([ItemRef::normal("iron-plate")]);
        sample["inserters"].as_array_mut().unwrap().remove(2);
        sample["drills"] = json!({"configs": [{"id": 1, "type": "electric-mining-drill", "mined_item_name": {"name": "iron-ore", "quality": "normal"},
            "speed_bonus": 0, "productivity": 0, "target": {"type": "chest", "id": 1}}]});
        assert_eq!(build_of(&config_of_value(sample).unwrap(), &game_data()).err(), None);
    }

    #[test]
    fn a_chest_filter_of_zero_passes_nothing_on_and_a_double_or_negative_one_is_refused() {
        let gear = || ItemRef::normal("iron-gear-wheel");
        let config = |rows: &[(ItemRef, i64)], filters: &[ItemRef]| config_of_value(json!({
            "setpoint": {"item": gear(), "items_per_second": 1, "copies": 1}, "machines": [], "belts": [],
            "chests": [{"id": 2, "type": "infinity-chest", "item_filter": rows.iter().map(|(item, count)| json!({"item_name": item, "request_count": count})).collect::<Vec<_>>()},
                {"id": 3, "type": "car"}],
            "inserters": [{"id": 1, "source": {"type": "chest", "id": 2}, "sink": {"type": "chest", "id": 3}, "filters": filters}],
        })).expect("the config parses");
        let plate = ItemRef::normal("iron-plate");
        for filters in [vec![], vec![gear(), plate.clone()]] {
            let made = config(&[(gear(), 0), (plate.clone(), 100)], &filters);
            assert_eq!(items_put_into(&made, &game_data(), 3, &|_| vec![], &|_| None), [plate.clone()]);
            assert_eq!(build_of(&made, &game_data()).err(), None);
        }
        let refusal = |rows: &[(ItemRef, i64)]| build_of(&config(rows, &[]), &game_data()).err().expect("a refusal");
        assert_eq!(refusal(&[(gear(), 0), (gear(), 5)]), "chest:2: Item \"Iron gear wheel\" (normal quality) is listed twice in the infinity chest's filters");
        assert_eq!(refusal(&[(gear(), -1)]), "chest:2: the count of Item \"Iron gear wheel\" (normal quality) in the infinity chest's filters is below 0");
    }

    /// Chests by id; `arms`: source chest, sink chest and the item its filter names
    fn chest_chain(chests: serde_json::Value, arms: &[(u64, u64, Option<&str>)]) -> Config {
        config_of_value(json!({
            "setpoint": {"item": ItemRef::normal("iron-gear-wheel"), "items_per_second": 1, "copies": 1}, "machines": [], "belts": [], "chests": chests,
            "inserters": arms.iter().enumerate().map(|(k, (from, to, item))| json!({"id": k + 1, "source": {"type": "chest", "id": from}, "sink": {"type": "chest", "id": to},
                "filters": item.iter().map(|item| ItemRef::normal(*item)).collect::<Vec<_>>()})).collect::<Vec<_>>(),
        })).expect("the config parses")
    }

    fn gives(id: u64, items: &[&str]) -> serde_json::Value {
        json!({"id": id, "type": "infinity-chest", "item_filter": items.iter().map(|item| json!({"item_name": ItemRef::normal(*item), "request_count": 100})).collect::<Vec<_>>()})
    }

    fn put_into(config: &Config, chest: u64) -> Vec<String> {
        items_put_into(config, &game_data(), chest, &|_| vec![], &|_| None).into_iter().map(|item| item.name).collect()
    }

    #[test]
    fn a_slot_chest_gets_what_goes_through_another_one_without_a_filter() {
        let plates = || gives(1, &["iron-plate", "copper-plate"]);
        let car = |id: u64| json!({"id": id, "type": "car"});
        let through = |second: serde_json::Value| put_into(&chest_chain(json!([plates(), second, car(3), gives(4, &["stone"])]), &[(2, 3, None), (4, 3, None), (1, 2, None)]), 3);
        assert_eq!(through(car(2)), ["iron-plate", "copper-plate", "stone"]);
        // what it holds at the start comes first
        assert_eq!(through(json!({"id": 2, "type": "car", "contents": [{"slot": 1, "item": ItemRef::normal("coal"), "count": 1}]})), ["coal", "iron-plate", "copper-plate", "stone"]);
        // an item without a slot there does not get through, and each of two ways lets another one through
        let only = |id: u64, item: &str| json!({"id": id, "type": "car", "slot_filters": (1..=80)
            .map(|slot| if slot == 1 { json!({"slot": slot, "item": ItemRef::normal(item)}) } else { json!({"slot": slot, "blocked": true}) }).collect::<Vec<_>>()});
        assert_eq!(through(only(2, "copper-plate")), ["copper-plate", "stone"]);
        let two_ways = chest_chain(json!([plates(), only(2, "copper-plate"), car(3), only(4, "iron-plate"), car(5)]), &[(1, 5, None), (5, 2, None), (5, 4, None), (2, 3, None), (4, 3, None)]);
        assert_eq!(put_into(&two_ways, 3), ["copper-plate", "iron-plate"]);
        // a rocket silo keeps the ingredients of its recipe
        for (quality, passed_on) in [("normal", vec!["iron-plate"]), ("rare", vec!["rocket-fuel", "iron-plate"])] {
            let silo = json!({"id": 2, "type": "rocket-silo", "recipe_quality": quality});
            assert_eq!(put_into(&chest_chain(json!([gives(1, &["rocket-fuel", "iron-plate"]), silo, car(3)]), &[(1, 2, None), (2, 3, None)]), 3), passed_on);
        }
    }

    #[test]
    fn the_items_of_a_ring_of_slot_chests_end() {
        let chests = || json!([gives(1, &["iron-plate"]), {"id": 2, "type": "car"}, {"id": 3, "type": "car"}, {"id": 4, "type": "car"}, gives(5, &["copper-plate"])]);
        let two = chest_chain(chests(), &[(1, 2, None), (2, 3, None), (3, 2, None)]);
        assert_eq!([2, 3].map(|id| put_into(&two, id)), [["iron-plate"], ["iron-plate"]]);
        let three = chest_chain(chests(), &[(1, 2, None), (2, 3, None), (3, 4, None), (4, 2, None), (5, 4, None)]);
        for id in [2, 3, 4] {
            let mut items = put_into(&three, id);
            items.sort();
            assert_eq!(items, ["copper-plate", "iron-plate"]);
        }
        assert!(put_into(&chest_chain(chests(), &[(2, 2, None)]), 2).is_empty());
        assert!(put_into(&chest_chain(chests(), &[(2, 3, None), (3, 2, None)]), 3).is_empty());
    }

    #[test]
    fn an_ingredient_that_reaches_a_rocket_silo_through_a_car_is_refused_as_with_a_filter() {
        for filter in [Some("rocket-fuel"), None] {
            let config = chest_chain(json!([gives(1, &["rocket-fuel"]), {"id": 2, "type": "car"}, {"id": 3, "type": "rocket-silo"}]), &[(1, 2, None), (2, 3, filter)]);
            assert_eq!(build_of(&config, &game_data()).err().as_deref(), Some("chest:3: Item \"Rocket fuel\" (normal quality) into a rocket silo's input slots (not ported)"));
        }
    }

    #[test]
    fn a_blacklisted_steel_chest_pickup_is_idle_beside_a_supplying_recycler() {
        let mut sample = blacklisted_steel_chest(&["iron-plate", "iron-plate"], &["iron-plate"]);
        sample["machines"].as_array_mut().unwrap().push(json!({"id": 2, "recipe": {"name": "iron-gear-wheel-recycling", "quality": "normal"},
            "prototype": "recycler", "crafting_speed": 1, "productivity": 0, "result_target": {"type": "chest", "id": 1}}));
        assert_eq!(build_of(&config_of_value(sample).unwrap(), &game_data()).err(), None);
    }

    #[test]
    fn a_belt_blacklist_leaves_only_the_allowed_stock_for_a_buffer_and_its_consumer() {
        let config = |exclusion: &str| config_of_value(json!({
            "setpoint": {"item": {"name": "jelly", "quality": "normal"}, "items_per_second": 1, "copies": 1},
            "machines": [{"id": 1, "recipe": {"name": "jellynut-processing", "quality": "normal"}, "prototype": "biochamber", "crafting_speed": 2, "productivity": 0}],
            "belts": [{"id": 1, "type": "turbo-transport-belt", "lanes": [
                {"ingredient": {"name": "nutrients", "quality": "normal"}, "stack_size": 4, "lane_end": {"kind": "infinite"}},
                {"ingredient": null, "stack_size": 4}
            ]}],
            "chests": [{"id": 3, "type": "buffer-chest", "prototype": "steel-chest", "item_filter": {"name": "nutrients", "quality": "normal"}, "storage_size": 48}],
            "inserters": [
                {"id": 1, "source": {"type": "belt", "id": 1}, "sink": {"type": "chest", "id": 3}, "filters": [ItemRef::normal(exclusion)], "filter_mode": "blacklist"},
                {"id": 2, "source": {"type": "chest", "id": 3}, "sink": {"type": "machine", "id": 1}}
            ]
        })).unwrap();
        let data = game_data();
        let allowed = config("stone");
        assert_eq!(items_put_into(&allowed, &data, 3, &|_| vec![], &|_| None), [ItemRef::normal("nutrients")]);
        assert!(fuel_reaches_machine(&allowed, &data, 1, &ItemRef::normal("nutrients")));
        let excluded = config("nutrients");
        assert!(items_put_into(&excluded, &data, 3, &|_| vec![], &|_| None).is_empty());
        assert!(!fuel_reaches_machine(&excluded, &data, 1, &ItemRef::normal("nutrients")));
        assert_eq!(build_for_run(&excluded, &data).err().as_deref(),
            Some("Inserter 1's blacklist excludes every item on Belt 1. No item reaches Chest 3."));
    }

    #[test]
    fn a_direct_coal_drop_does_not_compete_with_inserted_solid_fuel() {
        let mut config = furnace_config(None, &["iron-ore", "solid-fuel"], None);
        config.drills = Some(serde_json::from_value(json!({"configs": [{
            "id": 1, "type": "electric-mining-drill", "mined_item_name": {"name": "coal", "quality": "normal"}, "speed_bonus": 0, "productivity": 0, "target": {"type": "machine", "id": 1}
        }]})).unwrap());
        let data = game_data();
        let machine = machine_of(&data, &config.machines[0], |item| fuel_reaches_machine(&config, &data, 1, item)).unwrap();
        assert_eq!(machine.burner.unwrap().item.name, "solid-fuel");
    }

    #[test]
    fn a_chest_needs_stock_behind_a_slot_or_inserter_filter() {
        let data = game_data();
        for (slots, filters) in [(json!([{"slot": 1, "item": {"name": "wood", "quality": "normal"}}]), json!([])), (json!([]), json!([ItemRef::normal("wood")]))] {
            let mut config = furnace_config(None, &["iron-ore"], None);
            config.chests.as_mut().unwrap().push(serde_json::from_value(json!({
                "id": 3, "type": "car", "contents": [{"slot": 2, "item": {"name": "coal", "quality": "normal"}, "count": 10}], "slot_filters": slots
            })).unwrap());
            config.inserters.extend(serde_json::from_value::<Vec<InserterConfig>>(json!([
                {"id": 3, "source": {"type": "chest", "id": 3}, "sink": {"type": "machine", "id": 1}},
                {"id": 4, "source": {"type": "chest", "id": 1}, "sink": {"type": "chest", "id": 3}, "filters": filters}
            ])).unwrap());
            let machine = machine_of(&data, &config.machines[0], |item| fuel_reaches_machine(&config, &data, 1, item)).unwrap();
            assert_eq!(machine.burner.unwrap().item.name, "coal");
        }
    }

    /// A later copy's furnace burns what its twin in the config burns, as TypeScript gives a copy's entry its twin's fuel:
    /// here a part copy that holds the furnace and its ore inserter but not the inserter of the coal chest
    #[test]
    fn a_later_copy_burns_the_fuel_of_its_twin() {
        let config = json!({
            "setpoint": { "item": {"name": "iron-plate", "quality": "normal"}, "items_per_second": 0.1, "copies": 1.5 },
            "machines": [{ "id": 1, "recipe": {"name": "iron-plate", "quality": "normal"}, "crafting_speed": 1, "productivity": 0, "prototype": "stone-furnace" }],
            "belts": [],
            "chests": [
                { "type": "infinity-chest", "id": 1, "item_filter": [{ "item_name": {"name": "iron-ore", "quality": "normal"}, "request_count": 100 }] },
                { "type": "infinity-chest", "id": 2, "item_filter": [], "remove_unfiltered_items": true },
                { "type": "infinity-chest", "id": 3, "item_filter": [{ "item_name": {"name": "coal", "quality": "normal"}, "request_count": 50 }] },
            ],
            "inserters": [
                { "id": 1, "source": { "type": "chest", "id": 1 }, "sink": { "type": "machine", "id": 1 }, "prototype": "fast-inserter" },
                { "id": 2, "source": { "type": "machine", "id": 1 }, "sink": { "type": "chest", "id": 2 }, "prototype": "fast-inserter" },
                { "id": 3, "source": { "type": "chest", "id": 3 }, "sink": { "type": "machine", "id": 1 }, "prototype": "fast-inserter" },
            ],
        });
        let part = crate::copies::Holds::Part(["machine:1", "chest:1", "chest:2", "inserter:1", "inserter:2"].map(String::from).to_vec());
        let with_copies = config_of_input(&crate::copies::config_with_copies(&serde_json::from_value(config.clone()).unwrap(), &[part]).expect("the copies")).expect("the config");
        let original = config_of_value(config).expect("the original config");
        let build = build_of_copies(&with_copies, &original, &game_data()).expect("the build");
        let burned: Vec<(u64, &str)> = build.machines.iter().map(|(id, m)| (*id, m.burner.as_ref().expect("a burner").item.name.as_str())).collect();
        assert_eq!(burned, [(1, "coal"), (100_001, "coal")]);
    }

    /// A machine that names its fuel burns it, whatever the build supplies: named wood beside the chest's coal is refused
    /// with the missing inserter, as before, and named coal is built
    #[test]
    fn a_burner_that_names_its_fuel_burns_it() {
        assert_eq!(furnace_fuel(Some("wood"), &["iron-ore", "coal"], None), Err(REFUSED.to_string()));
        assert_eq!(furnace_fuel(Some("coal"), &["iron-ore", "coal", "wood"], None), Ok("coal".to_string()));
    }

    /// Four inserters from chest 1 onto belt 1 at spots, each naming `lane` or not; belt 1 lists `lanes`
    fn spot_drops(lanes: Value, spot_lanes: [Option<u8>; 4]) -> Value {
        json!({
            "setpoint": {"item": {"name": "iron-plate", "quality": "normal"}, "items_per_second": 1, "copies": 1},
            "machines": [],
            "belts": [{"id": 1, "type": "turbo-transport-belt", "lanes": lanes}],
            "chests": [{"id": 1, "type": "infinity-chest", "item_filter": [{"item_name": {"name": "iron-plate", "quality": "normal"}, "request_count": 100}]}],
            "inserters": spot_lanes.iter().enumerate().map(|(k, lane)| {
                let mut drop = json!({"position": -94.0 + 6.0 * k as f64});
                if let Some(lane) = lane {
                    drop["lane"] = json!(lane);
                }
                json!({"id": k + 1, "source": {"type": "chest", "id": 1}, "sink": {"type": "belt", "id": 1, "drop": drop},
                    "prototype": "stack-inserter", "quality": "legendary", "stack_size": 16})
            }).collect::<Vec<_>>(),
        })
    }

    fn build_error(value: Value) -> Option<String> {
        let config = config_of_value(value).map_err(|e| e.to_string());
        match config {
            Err(e) => Some(e),
            Ok(config) => build_of(&config, &game_data()).err(),
        }
    }

    /// A recycler places its results into chest 14. A chest that cannot take them is refused in words for the user,
    /// whichever way the target counts; a buffer chest of its only result is accepted
    #[test]
    fn a_chest_that_cannot_take_placed_results_is_refused_in_words_for_the_user() {
        let normal = |name: &str| json!({"name": name, "quality": "normal"});
        let infinity = json!({"id": 14, "type": "infinity-chest", "item_filter": []});
        let buffer = |item: &str| json!({"id": 14, "type": "buffer-chest", "storage_size": 10, "item_filter": normal(item)});
        for target in [
            json!({"item": normal("iron-plate"), "items_per_second": 1, "copies": 1}),
            json!({"item": normal("iron-gear-wheel"), "items_per_second": 1, "copies": 1, "counts": "destroyed"}),
        ] {
            let says = |recipe: &str, chest: Value| build_error(json!({
                "setpoint": target.clone(),
                "belts": [],
                "machines": [{"id": 1, "recipe": normal(recipe), "crafting_speed": 1, "productivity": 0, "prototype": "recycler", "result_target": {"type": "chest", "id": 14}}],
                "chests": [chest],
                "inserters": [],
            }));
            assert_eq!(says("iron-gear-wheel-recycling", infinity.clone()).as_deref(),
                Some("Machine 1 places its results into infinity chest 14. The clock generator cannot clock that yet."));
            // a buffer chest of another item, and one of only one of the results
            for (recipe, item) in [("iron-gear-wheel-recycling", "copper-plate"), ("electronic-circuit-recycling", "iron-plate")] {
                assert_eq!(says(recipe, buffer(item)).as_deref(),
                    Some("Machine 1 places its results into buffer chest 14. The clock generator cannot clock that yet."));
            }
            assert_eq!(says("iron-gear-wheel-recycling", buffer("iron-plate")), None);
        }
    }

    /// Every belt has two lanes: a belt that lists one is refused
    #[test]
    fn a_belt_with_one_lane_is_refused() {
        let error = build_error(spot_drops(json!([{"ingredient": {"name": "iron-plate", "quality": "normal"}, "stack_size": 4}]), [Some(1); 4]));
        assert_eq!(error.as_deref(), Some("belt:1: 1 lanes"));
    }

    /// The drops onto one belt all name a lane or none does
    #[test]
    fn drops_onto_one_belt_name_a_lane_all_or_none() {
        let lanes = json!([{"ingredient": {"name": "iron-plate", "quality": "normal"}, "stack_size": 4}, {"ingredient": null, "stack_size": 4}]);
        assert_eq!(build_error(spot_drops(lanes.clone(), [None; 4])), None);
        assert_eq!(build_error(spot_drops(lanes, [Some(1), None, None, None])).as_deref(), Some("Give every drop onto belt 1 a lane, or none."));
    }

    /// A belt whose drops name no lane lists their item on lane 1 and leaves lane 2 empty
    #[test]
    fn an_either_lane_belt_lists_its_item_on_lane_one_only() {
        let message = Some("A belt whose drops name no lane lists its item on lane 1 and leaves lane 2 empty.");
        for lanes in [
            json!([{"ingredient": null, "stack_size": 4}, {"ingredient": {"name": "iron-plate", "quality": "normal"}, "stack_size": 4}]),
            json!([{"ingredient": {"name": "iron-plate", "quality": "normal"}, "stack_size": 4}, {"ingredient": {"name": "iron-plate", "quality": "normal"}, "stack_size": 4}]),
        ] {
            assert_eq!(build_error(spot_drops(lanes, [None; 4])).as_deref(), message);
        }
    }

    /// Gears on both lanes of a belt: the hand of 6 and its drop are those of the lane the drop names, else of lane 1
    #[test]
    fn a_drop_is_planned_with_the_stack_size_of_its_lane() {
        let gear = json!({"name": "iron-gear-wheel", "quality": "normal"});
        let planned = |stacks: [u8; 2], lane: Option<u8>| {
            let mut sink = json!({"type": "belt", "id": 1});
            if let Some(lane) = lane {
                sink["drop"] = json!({"lane": lane, "position": 0.5});
            }
            let config = config_of_value(json!({
                "setpoint": {"item": gear, "items_per_second": 1, "copies": 1},
                "machines": [{"id": 1, "recipe": gear, "prototype": "assembling-machine-3", "crafting_speed": 1.25, "productivity": 0}],
                "belts": [{"id": 1, "type": "turbo-transport-belt", "lanes": stacks.map(|stack| json!({"ingredient": gear, "stack_size": stack}))}],
                "chests": [],
                "inserters": [{"id": 2, "source": {"type": "machine", "id": 1}, "sink": sink, "prototype": "stack-inserter", "quality": "legendary", "stack_size": 6}],
            })).expect("the gear build parses");
            let plan = build_of(&config, &game_data()).expect("the gear build").plan_build();
            (plan.inserters[0].hands.clone(), plan.inserters[0].drop_ticks.clone())
        };
        let (stacks_of_4, stacks_of_1) = ((vec![4.0], Ok(1.0)), (vec![6.0], Ok(9.0)));
        let got = [([1, 4], Some(2)), ([4, 1], Some(2)), ([4, 1], Some(1)), ([1, 4], Some(1)), ([4, 1], None), ([1, 4], None)]
            .map(|(stacks, lane)| planned(stacks, lane));
        assert_eq!(got, [stacks_of_4.clone(), stacks_of_1.clone(), stacks_of_4.clone(), stacks_of_1.clone(), stacks_of_4, stacks_of_1]);
    }
}
