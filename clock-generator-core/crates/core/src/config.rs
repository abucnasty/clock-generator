//! A config and the game data to the World of `SimulationContext.fromConfig` after `World.of`, before the first tick
//! (or of `coldControlledTrialBuild`, each inserter on its config's control), with `Labels`: the ids and channel names a
//! description needs and the World never reads. A part of a config this does not build is refused by name (`Err`),
//! never given a default. A description in the exporter's form is written by test scaffolding outside this workspace.
#![forbid(unsafe_code)]

use crate::belts::{Arm, Belt as BeltState, Belts, Lane, Motion, Stock, Traffic};
use crate::fraction::Fraction;
use crate::numbers::js_min;
use crate::scheduling::{Member, Scheduling};
use crate::world::{Burner, ByProduct, Container, ContainerKind, Control, ControlKind, CraftNeed, Drop, InputView, InvKind, Inserter as InserterState, InserterPhase, Inventory, Machine as MachineState, MachineStatus, Pickup, Slot, SlotCell, SlotFilter, Target, World};
use crate::input::OrderedJsonValue;
use serde::Deserialize;
use serde_json::Value;
use std::collections::BTreeSet;

type Res<T> = Result<T, String>;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Config {
    pub belts: Vec<BeltConfig>,
    pub machines: Vec<MachineConfig>,
    pub chests: Option<Vec<ChestConfig>>,
    pub inserters: Vec<InserterConfig>,
    pub drills: Option<DrillsConfig>,
    /// The run layer's (lcm, swing counts, kick start items); fromConfig reads only `backed_up_belts` of it
    pub overrides: Option<Value>,
    /// The target rate: fromConfig reads none of it for the world
    pub setpoint: Value,
    /// The output belt (`OutputBeltSchema`): fromConfig does not read it; a run puts it in (output_belt_config.rs)
    pub output_belt: Option<OrderedJsonValue>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BeltConfig {
    pub id: u64,
    #[serde(rename = "type")]
    pub kind: String,
    pub lanes: Vec<LaneConfig>,
    /// A lane fact the world does not read
    pub flow_direction: Option<f64>,
    pub strategy: Option<Value>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LaneConfig {
    pub ingredient: String,
    pub stack_size: f64,
    pub lane_end: Option<LaneEndConfig>,
    pub consumption_per_second: Option<Value>,
    pub supply_rate: Option<Value>,
    pub sharing: Option<OrderedJsonValue>,
    /// Where the copies' shared lane is cut into lines (read by `copies::install_shared_lanes` only, as by
    /// `installSharedLanes`; the World's build does not read it)
    pub underground_entrances: Option<Vec<f64>>,
    /// The belt before copy 1's pickup (schema.ts 624): read only above the run (`sharedLaneLayoutOf`, a copies run's row
    /// entry, which comes in its request); nothing on the run's path reads it
    pub supply_tiles: Option<f64>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LaneEndConfig {
    pub kind: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MachineConfig {
    pub id: u64,
    pub recipe: String,
    pub crafting_speed: f64,
    pub productivity: f64,
    pub prototype: Option<String>,
    pub result_target: Option<OrderedJsonValue>,
    pub fuel: Option<String>,
    /// The energy consumption effect in percent (a burner's fuel burn reads it)
    pub energy_consumption_bonus: Option<f64>,
    // labels fromConfig does not read
    pub quality: Option<String>,
    pub recipe_quality: Option<String>,
    pub position: Option<Value>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ChestConfig {
    pub id: u64,
    #[serde(rename = "type")]
    pub kind: String,
    /// A buffer or an infinity chest's; a slot chest (car, tank, cargo wagon) has none
    pub item_filter: Option<OrderedJsonValue>,
    pub remove_unfiltered_items: Option<bool>,
    /// A slot chest's members: refused by name (`chest_of`)
    pub quality: Option<OrderedJsonValue>,
    pub slot_filters: Option<OrderedJsonValue>,
    pub contents: Option<OrderedJsonValue>,
    pub storage_size: Option<f64>,
    pub prototype: Option<String>,
    pub position: Option<Value>,
    /// A rocket silo's (`RocketSiloConfig`): the quality of its fixed recipe (its input slots' items), and the crafting
    /// speed and productivity its input slots' limits are worked out with (the input slots are refused by name)
    pub recipe_quality: Option<String>,
    pub crafting_speed: Option<f64>,
    pub productivity: Option<f64>,
}

#[derive(Deserialize, Clone, Copy)]
#[serde(deny_unknown_fields)]
pub struct DropSpot {
    pub lane: u8,
    pub position: f64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct End {
    pub id: u64,
    #[serde(rename = "type")]
    pub kind: String,
    pub near_lane: Option<u8>,
    pub pickup_layout: Option<String>,
    pub pickup_length: Option<f64>,
    /// What the recorder captured of the pickup: a check that only throws (assertPickupCaptureSupported)
    pub pickup_capture: Option<Value>,
    /// The way the sink belt runs: read by the config checks (drop-side.ts, drop-spacing.ts) only
    pub belt_direction: Option<Value>,
    pub drop: Option<DropSpot>,
    /// The Sidecar's side-load mark on a belt sink (`SideLoadedDropCaptureSchema`): read by the config checks and the
    /// result's notes only (drop-side.ts, drop-spacing.ts, side-loaded-drop.ts), never by a run
    pub drop_capture: Option<Value>,
}

#[derive(Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Range {
    pub start: f64,
    pub end: f64,
}

#[derive(Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct EnableControl {
    pub mode: String,
    pub ranges: Option<Vec<Range>>,
    pub window_cycle_ticks: Option<f64>,
    pub latency_ticks: Option<f64>,
    pub decider_build_order: Option<f64>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct InserterOverrides {
    pub enable_control: Option<EnableControl>,
    pub animation: Option<Value>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct InserterConfig {
    pub id: Option<u64>,
    pub source: End,
    pub sink: End,
    pub filters: Option<Vec<String>>,
    pub filter_mode: Option<String>,
    pub stack_size: Option<f64>,
    pub prototype: Option<String>,
    pub quality: Option<String>,
    pub overrides: Option<InserterOverrides>,
    // placement labels fromConfig does not read
    pub direction: Option<Value>,
    pub position: Option<Value>,
}

/// The mining drills (schema.ts `DrillsConfigSchema`)
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DrillsConfig {
    pub configs: Vec<DrillConfig>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DrillConfig {
    pub id: u64,
    #[serde(rename = "type")]
    pub kind: String,
    pub mined_item_name: String,
    pub speed_bonus: f64,
    /// In percent, as a machine's
    pub productivity: f64,
    pub target: DrillTargetConfig,
    pub overrides: Option<DrillOverrides>,
    // placement labels fromConfig does not read
    pub position: Option<Value>,
    pub direction: Option<Value>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DrillTargetConfig {
    /// "machine" or "chest"
    #[serde(rename = "type")]
    pub kind: String,
    pub id: u64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DrillOverrides {
    pub enable_control: Option<EnableControl>,
    /// Read by the generator's windows of a drill into a chest only
    pub extra_window_ticks: Option<f64>,
}

/// The config text as the corpus holds it: the codec's undefined (`{"~":"u"}`) is an absent member; any other marker
/// is refused by name
pub fn parse_config(text: &str) -> Res<Config> {
    config_of_input(&config_input(text)?)
}

pub(crate) fn config_input(text: &str) -> Res<OrderedJsonValue> {
    let mut input: OrderedJsonValue = serde_json::from_str(text).map_err(|e| format!("config text: {e}"))?;
    input.strip_undefined()?;
    Ok(input)
}

pub(crate) fn config_of_input(input: &OrderedJsonValue) -> Res<Config> {
    check_conditions(&input.clone().value())?;
    input.decode().map_err(|e| format!("config member: {e}"))
}

#[cfg(test)]
pub fn config_of_value(value: Value) -> Res<Config> {
    config_of_input(&serde_json::from_value(value).expect("a JSON value"))
}

fn check_conditions(value: &Value) -> Res<()> {
    // The schema accepts explicit condition rules. The core does not compile their expression trees.
    if let Some(inserters) = value.get("inserters").and_then(Value::as_array) {
        for (i, inserter) in inserters.iter().enumerate() {
            let control = inserter.pointer("/overrides/enable_control");
            if control.and_then(|c| c.get("mode")).and_then(Value::as_str) == Some("CONDITIONAL") {
                let id = inserter.get("id").and_then(Value::as_u64).unwrap_or(i as u64 + 1);
                return Err(format!("inserter:{id}: an explicit CONDITIONAL rule_set is unsupported"));
            }
        }
    }
    Ok(())
}

/// The pickup arm's target radius (`pickupTargetRadius`, trigonometry in V8) by layout, preferred lane, lane and whole
/// position, as TypeScript exported it (`pickupTargetRadius` of common/belt-pickup-layout.ts, data/pickup-radius.json)
pub struct RadiusTable {
    pub source_commit: String,
    /// (layout, [preferred lane - 1][lane - 1] the radius of each whole position)
    layouts: Vec<(String, Vec<Vec<Vec<f64>>>)>,
}

impl RadiusTable {
    pub fn parse(text: &str) -> Res<RadiusTable> {
        let v: Value = serde_json::from_str(text).map_err(|e| format!("radius table: {e}"))?;
        let bits = |x: &Value| -> Res<f64> {
            let t = x.as_str().and_then(|t| t.strip_prefix("0x")).ok_or("radius table: a value that is no bit pattern")?;
            u64::from_str_radix(t, 16).map(f64::from_bits).map_err(|e| format!("radius table: {e}"))
        };
        let list = |x: &Value| -> Res<Vec<Value>> { x.as_array().cloned().ok_or("radius table: a list expected".into()) };
        let mut layouts = Vec::new();
        for l in list(&v["layouts"])? {
            let name = l["layout"].as_str().ok_or("radius table: a layout without a name")?.to_string();
            let by_preferred = list(&l["radius"])?
                .iter()
                .map(|p| list(p)?.iter().map(|lane| list(lane)?.iter().map(bits).collect::<Res<Vec<f64>>>()).collect::<Res<Vec<_>>>())
                .collect::<Res<Vec<_>>>()?;
            layouts.push((name, by_preferred));
        }
        Ok(RadiusTable { source_commit: v["source_commit"].as_str().unwrap_or("").to_string(), layouts })
    }

    fn row(&self, layout: &str, preferred: u8, lane: usize, length: f64) -> Res<Vec<f64>> {
        let rows = &self.layouts.iter().find(|(l, _)| l == layout).ok_or(format!("the radius table has no layout {layout}"))?.1;
        let row = rows.get(preferred as usize - 1).and_then(|p| p.get(lane)).ok_or(format!("the radius table has no lane {} of {layout}", lane + 1))?;
        if row.len() as f64 != length {
            return Err(format!("the radius table's {layout} lane {} holds {} positions, the lane {length}", lane + 1, row.len()));
        }
        Ok(row.clone())
    }
}

/// The session's Factorio reference tables, indexed by name, with fuel names in prototype order.
#[derive(Debug, Default, Deserialize)]
#[serde(from = "OrderedJsonValue")]
pub struct FactorioGameData {
    tables: Value,
    fuels: Option<Vec<String>>,
}

impl From<OrderedJsonValue> for FactorioGameData {
    fn from(input: OrderedJsonValue) -> Self {
        let fuels = input.get("item_prototype").and_then(OrderedJsonValue::object).map(|items|
            items.0.iter().filter(|(_,v)| v.get("fuel_value").is_some()).map(|(name,_)| name.clone()).collect()
        );
        Self { tables: input.value(), fuels }
    }
}

impl std::ops::Deref for FactorioGameData {
    type Target = Value;
    fn deref(&self) -> &Value { &self.tables }
}

impl FactorioGameData {
    fn entry(&self, table: &str, name: &str) -> Option<&Value> {
        self.tables.get(table)?.get(name)
    }
    fn stack_size(&self, item: &str) -> Res<f64> {
        self.entry("item", item).and_then(|i| i["stack_size"].as_f64()).ok_or(format!("item {item} not in the game data"))
    }
    fn rank(&self, item: &str) -> Res<usize> {
        let order = self.tables["item_order"].as_array().ok_or("no item_order")?;
        order.iter().position(|n| n == item).ok_or(format!("item {item} has no place in the item order"))
    }
}

/// An item result of a recipe (recipe-metadata.ts): its amount, chance, extra count fraction and the part productivity
/// does not multiply
struct Output {
    name: String,
    stack: f64,
    amount: f64,
    /// `chanceOf`
    chance: f64,
    extra: f64,
    /// `expectedAmount`: (amount + extra) * chance
    expected: f64,
    /// `amountIgnoredByProductivity`
    ignored: f64,
}

struct Recipe {
    energy_required: f64,
    /// Item ingredients (name, amount) in the recipe's order
    ingredients: Vec<(String, f64)>,
    /// The main product first, then the by-products in the recipe's order
    outputs: Vec<Output>,
    /// No ingredient of any kind
    discards_overflow: bool,
}

impl Recipe {
    fn main(&self) -> &Output {
        &self.outputs[0]
    }
}

fn output_of(data: &FactorioGameData, recipe: &str, res: &Value) -> Res<Output> {
    let name = res["name"].as_str().ok_or("a result without a name")?.to_string();
    let amount = res["amount"].as_f64().ok_or(format!("recipe {recipe}: a result without an amount"))?;
    let number = |key: &str| res.get(key).and_then(Value::as_f64);
    // chanceOf
    let chance = match res.get("shared_probability") {
        Some(s) => s["max"].as_f64().ok_or("a shared probability")? - s["min"].as_f64().ok_or("a shared probability")?,
        None => number("independent_probability").or(number("probability")).unwrap_or(1.0),
    };
    let extra = number("extra_count_fraction").unwrap_or(0.0);
    let expected = (amount + extra) * chance;
    let ignored = js_min(number("ignored_by_productivity").or(number("ignored_by_stats")).unwrap_or(0.0), expected);
    Ok(Output { stack: data.stack_size(&name)?, name, amount, chance, extra, expected, ignored })
}

fn recipe_of(data: &FactorioGameData, name: &str) -> Res<Recipe> {
    let r = data.entry("recipe", name).ok_or(format!("recipe {name} was not found"))?;
    let list = |key: &str| r.get(key).and_then(Value::as_array).cloned().unwrap_or_default();
    let all_ingredients = list("ingredients");
    let items = |l: &[Value]| -> Vec<Value> { l.iter().filter(|x| x["type"] != "fluid").cloned().collect() };
    let mut ingredients = Vec::new();
    for i in items(&all_ingredients) {
        let n = i["name"].as_str().ok_or("an ingredient without a name")?.to_string();
        data.stack_size(&n)?;
        if ingredients.iter().any(|(m, _)| *m == n) {
            return Err(format!("recipe {name}: an ingredient named twice"));
        }
        ingredients.push((n, i["amount"].as_f64().ok_or("an ingredient without an amount")?));
    }
    let results = items(&list("results")).iter().map(|res| output_of(data, name, res)).collect::<Res<Vec<_>>>()?;
    if results.is_empty() {
        return Err(format!("recipe {name}: no item product"));
    }
    // fromRecipe: the main product is the first of the largest expected amount
    let mut main = 0;
    for (k, o) in results.iter().enumerate() {
        if o.expected > results[main].expected {
            main = k;
        }
    }
    let mut outputs = results;
    let first = outputs.remove(main);
    outputs.insert(0, first);
    Ok(Recipe {
        energy_required: r.get("energy_required").and_then(Value::as_f64).unwrap_or(0.5),
        outputs,
        discards_overflow: all_ingredients.is_empty(),
        ingredients,
    })
}

struct Machine {
    id: String,
    /// The config's recipe name (`metadata.recipe.name`)
    recipe_name: String,
    crafting_speed: f64,
    productivity: f64,
    recipe: Recipe,
    blocked_at: f64,
    limits: Vec<f64>,
    /// The prototype has `vector_to_place_result` (placesResultsItself)
    places_results: bool,
    /// The machine it places its results into (a `result_target` of type machine)
    target: Option<u64>,
    /// The chest it places its results into (a `result_target` of type chest: a slot chest or matching single-item buffer)
    chest_target: Option<u64>,
    /// Each by-product's amount a craft (`amountPerCraftOf`)
    by_product_amounts: Vec<f64>,
    /// The fuel a burner machine burns (machineEnergy); None on any other energy source
    burner: Option<BurnerOf>,
    /// recipeLoopOf: the ingredients the recipe also makes, and those it makes at least a craft's worth of
    self_ingredients: Vec<String>,
    looping: Vec<String>,
}

/// What a burner machine burns (traits/energy.ts burnerFuelOf, fuel-consumption.ts, fuel-slot.ts)
struct BurnerOf {
    item: String,
    supplied: bool,
    fuel_value_mj: f64,
    /// Fuel items a craft burns (FuelConsumption.amount_per_craft)
    per_craft: f64,
    /// Fuel items a tick burns while crafting (FuelConsumption.rate_per_tick)
    per_tick: f64,
    energy_per_craft_mj: f64,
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
/// else the burner's first that the build supplies, `supplied`, else the burner's first), its burn a craft and the fuel
/// slot's limit, in the TypeScript's double arithmetic
fn burner_of(data: &FactorioGameData, id: &str, prototype: &Value, m: &MachineConfig, supplied: impl Fn(&str) -> bool, energy_required: f64) -> Res<BurnerOf> {
    let source = &prototype["energy_source"];
    let categories: Vec<&str> = match source.get("fuel_categories").and_then(Value::as_array) {
        Some(list) => list.iter().filter_map(Value::as_str).collect(),
        None => vec!["chemical"],
    };
    let effectivity = source.get("effectivity").and_then(Value::as_f64).unwrap_or(1.0);
    let mut fuels = Vec::new();
    for item in data.fuels.as_ref().ok_or("no item_prototype")? {
        let fields = &data.tables["item_prototype"][item];
        let burns = fields.get("fuel_categories").and_then(Value::as_array).is_some_and(|l| l.iter().any(|c| c.as_str().is_some_and(|c| categories.contains(&c))));
        if let (Some(value), true) = (fields.get("fuel_value").and_then(Value::as_str), burns) {
            fuels.push((item.clone(), energy_value(value, 'J')? / 1e6));
        }
    }
    let usage_kw = energy_value(prototype["energy_usage"].as_str().ok_or(format!("{id}: no energy_usage"))?, 'W')? / 1000.0;
    // machineFuelOf, BurnerEnergySource.selectFuel: with no fuel named, the first of the data's order the build supplies,
    // else the first
    let (item, fuel_value_mj) = match &m.fuel {
        None => fuels.iter().find(|(i, _)| supplied(i)).or(fuels.first()).cloned().ok_or(format!("{id}: a burner with no fuel in the game data"))?,
        Some(name) => fuels.iter().find(|(i, _)| i == name).cloned().ok_or_else(|| {
            format!("Unsupported fuel {name}; accepted fuels: {}", fuels.iter().map(|(i, _)| i.as_str()).collect::<Vec<_>>().join(", "))
        })?,
    };
    // FuelConsumption.fromCraftingSpeed
    let bonus = crate::numbers::js_max(m.energy_consumption_bonus.unwrap_or(0.0), -80.0);
    let kw = usage_kw * (100.0 + bonus) / 100.0 / effectivity;
    let items_per_second = kw / (fuel_value_mj * 1000.0);
    let seconds_per_craft = energy_required / m.crafting_speed;
    let per_craft = items_per_second * seconds_per_craft;
    let per_tick = items_per_second / 60.0;
    // FuelSlot.create
    let slot_limit = crate::numbers::js_max(5.0, (per_tick * (16.0 / 15.0) * 180.0 - 1e-9).ceil());
    Ok(BurnerOf { supplied: supplied(&item), item, fuel_value_mj, per_craft, per_tick, energy_per_craft_mj: per_craft * fuel_value_mj, slot_limit })
}

/// A machine of the config, with its burner reading the fuels its input hands can supply.
fn machine_of(data: &FactorioGameData, m: &MachineConfig, supplied: impl Fn(&str) -> bool) -> Res<Machine> {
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
    // OverloadMultiplier.fromCraftingSpeed, AutomatedInsertionLimit.fromIngredient
    let overload = ((1.166 / (recipe.energy_required / m.crafting_speed)).ceil() + 1.0).clamp(2.0, 100.0);
    let limits = recipe.ingredients.iter().map(|(_, a)| (a * overload).ceil()).collect();
    // mainOutputBlock: a furnace-class machine and a recipe of no item ingredient block at the stack, any other at the
    // overload times the main product's amount
    let main = recipe.main();
    let blocked_at = if furnace || recipe.ingredients.is_empty() { main.stack } else { overload * main.amount };
    // byProductOf: amountPerCraftOf, the expected amount, which productivity multiplies but for the ignored part (Fraction
    // arithmetic), as the tick reads it (`amount_per_craft.toDecimal()`, yield.ts 191)
    let by_product_amounts = recipe.outputs[1..]
        .iter()
        .map(|o| {
            let p = Fraction::parse;
            Ok(p(o.expected - o.ignored)?.mul(&p(1.0)?.add(&p(m.productivity)?.div(&p(100.0)?)?)?)?.add(&p(o.ignored)?)?.to_decimal())
        })
        .collect::<Res<Vec<_>>>()?;
    // recipeLoopOf over the outputs, the main product first, with amountPerCraftOf's Fraction arithmetic
    let ingredient_amount = |name: &str| recipe.ingredients.iter().find(|(n, _)| n == name).map(|(_, a)| *a);
    let mut self_ingredients: Vec<String> = Vec::new();
    let mut looping: Vec<String> = Vec::new();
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
        recipe_name: m.recipe.clone(),
        crafting_speed: m.crafting_speed,
        productivity: m.productivity,
        recipe,
        blocked_at,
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
    filters: Vec<(String, f64)>,
    remove_unfiltered: bool,
    /// A buffer chest (SingleItemStorage): its item and capacity
    buffer: Option<(String, f64)>,
    /// A car, tank or cargo wagon (SlotContainer)
    slots: Option<SlotChest>,
}

/// A slot's filter by item name, as the config gives it (SlotFilter of common/slot-filter.ts)
#[derive(Clone, PartialEq)]
enum NamedFilter {
    Free,
    Only(String),
    Blocked,
}

/// A slot chest: one filter a slot, what it holds at the start and the items the build puts into it (`itemsPutInto`)
struct SlotChest {
    filters: Vec<NamedFilter>,
    /// The config's contents in its order: (slot from 1, item, count)
    contents: Vec<(usize, String, u32)>,
    put_in: Vec<String>,
    /// A rocket silo taken as a chest: a slot chest of no fixed slots for every reader of `slots` (silo.rs)
    silo: Option<SiloParts>,
}

/// A rocket silo's (RocketSiloChest.fromConfig): its rocket's lift weight and the items its input slots take (its fixed
/// recipe's ingredients where the recipe is of quality level 0, else none)
struct SiloParts {
    lift_weight: f64,
    input_items: Vec<String>,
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
    let quality = c.recipe_quality.as_deref().unwrap_or("normal");
    let level = data.entry("quality", quality).ok_or(format!("{quality} is not a quality of the game data"))?["level"].as_f64();
    let ingredients = data.entry("recipe", recipe).ok_or(format!("{recipe} is not a recipe of the game data"))?["ingredients"].clone();
    let input_items = if level == Some(0.0) {
        ingredients.as_array().into_iter().flatten().filter_map(|i| i["name"].as_str().map(str::to_string)).collect()
    } else {
        vec![]
    };
    Ok(SlotChest { filters: vec![], contents: vec![], put_in: vec![], silo: Some(SiloParts { lift_weight, input_items }) })
}

impl SlotChest {
    /// SlotContainer.getItemFilters: the contents' items, the slots' items, then the items put in, each once
    fn item_filters(&self) -> Vec<&str> {
        let mut items: Vec<&str> = Vec::new();
        let slot_items = self.filters.iter().filter_map(|f| match f {
            NamedFilter::Only(item) => Some(item.as_str()),
            _ => None,
        });
        let content_items = self.contents.iter().map(|(_, item, _)| item.as_str());
        for item in content_items.chain(slot_items).chain(self.put_in.iter().map(String::as_str)) {
            if !items.contains(&item) {
                items.push(item);
            }
        }
        items
    }
}

impl Chest {
    /// What it gives (`getItemFilters`)
    fn gives(&self) -> Vec<&str> {
        match (&self.buffer, &self.slots) {
            (Some((item, _)), _) => vec![item.as_str()],
            (_, Some(s)) => s.item_filters(),
            _ => self.filters.iter().filter(|(_, n)| *n > 0.0).map(|(i, _)| i.as_str()).collect(),
        }
    }
    fn accepts(&self, item: &str) -> bool {
        match (&self.buffer, &self.slots) {
            (Some((own, _)), _) => own == item,
            // RocketSiloChest.acceptsItem: any item of the game (`item` is one of the build's)
            (_, Some(s)) if s.silo.is_some() => true,
            // acceptsItem: any item of the game with a slot it may go into (free or filtered to it); `item` is one of
            // the build's, so of the game data (the reader looked its stack up)
            (_, Some(s)) => s.filters.iter().any(|f| *f == NamedFilter::Free || *f == NamedFilter::Only(item.to_string())),
            _ => self.remove_unfiltered || self.filters.iter().any(|(i, _)| i == item),
        }
    }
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
        let multiplier = data.tables["quality_inventory"][quality]["cargo_wagon_inventory_size_multiplier"].as_f64().unwrap_or(1.0);
        (size * multiplier).floor()
    } else {
        size
    };
    let slots = count as usize;
    let mut filters = vec![NamedFilter::Free; slots];
    let where_ = format!("{} {}", c.kind, c.id);
    for f in c.slot_filters.as_ref().map(|v| v.array().cloned().ok_or(format!("{id}: slot_filters that is no list"))).transpose()?.unwrap_or_default() {
        let slot = f.member("slot").as_f64().filter(|s| s.fract() == 0.0 && *s >= 1.0).ok_or(format!("{id}: a slot filter {f} with no slot"))? as usize;
        if slot > slots {
            return Err(format!("{where_}: slot filter {slot} is past its {slots} slots"));
        }
        if filters[slot - 1] != NamedFilter::Free {
            return Err(format!("{where_}: slot {slot} is filtered twice"));
        }
        if f.member("blocked").as_bool() == Some(true) {
            filters[slot - 1] = NamedFilter::Blocked;
            continue;
        }
        let item = f.member("item").as_str().ok_or(format!("{id}: a slot filter {f} with no item"))?;
        data.stack_size(item)?;
        filters[slot - 1] = NamedFilter::Only(item.to_string());
    }
    // the contents, each checked in the TypeScript's order: its slot, given once, its item, a stack at most, a slot
    // that may hold it
    let mut contents = Vec::new();
    for content in c.contents.as_ref().map(|v| v.array().cloned().ok_or(format!("{id}: contents that is no list"))).transpose()?.unwrap_or_default() {
        let whole = |name: &str| content.member(name).as_f64().filter(|n| n.fract() == 0.0 && *n >= 1.0);
        let slot = whole("slot").ok_or(format!("{id}: contents {content} with no slot"))? as usize;
        let item = content.member("item").as_str().filter(|i| !i.is_empty()).ok_or(format!("{id}: contents {content} with no item"))?;
        let count = whole("count").ok_or(format!("{id}: contents {content} with no count"))?;
        if slot > slots {
            return Err(format!("{where_}: contents in slot {slot}, past its {slots} slots"));
        }
        if contents.iter().any(|&(s, _, _)| s == slot) {
            return Err(format!("{where_}: slot {slot} is given contents twice"));
        }
        let stack = data.stack_size(item)?;
        if count > stack {
            return Err(format!("{where_}: {count} {item} in slot {slot}, more than a stack of {stack}"));
        }
        match &filters[slot - 1] {
            NamedFilter::Blocked => return Err(format!("{where_}: slot {slot} is blocked and cannot hold {item}")),
            NamedFilter::Only(filter) if filter != item => {
                return Err(format!("{where_}: slot {slot} is filtered to {filter} and cannot hold {item}"));
            }
            _ => {}
        }
        let count = SlotCell::count_of(count).ok_or_else(|| format!("{where_}: {count} {item} in slot {slot} exceeds u32"))?;
        contents.push((slot, item.to_string(), count));
    }
    Ok(SlotChest { filters, contents, put_in: vec![], silo: None })
}

fn chest_of(data: &FactorioGameData, c: &ChestConfig) -> Res<Chest> {
    let id = format!("chest:{}", c.id);
    if ["car", "tank", "cargo-wagon"].contains(&c.kind.as_str()) {
        let slots = slot_chest_of(data, &id, c)?;
        return Ok(Chest { id, filters: vec![], remove_unfiltered: false, buffer: None, slots: Some(slots) });
    }
    if c.kind == "rocket-silo" {
        let slots = silo_chest_of(data, &id, c)?;
        return Ok(Chest { id, filters: vec![], remove_unfiltered: false, buffer: None, slots: Some(slots) });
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
        let item = item_filter.scalar().as_str().ok_or(format!("{id}: a buffer chest's item_filter that is no item"))?.to_string();
        let slots = c.storage_size.ok_or(format!("{id}: a buffer chest without storage_size"))?;
        if c.remove_unfiltered_items.is_some() {
            return Err(format!("{id}: remove_unfiltered_items on a buffer chest"));
        }
        let capacity = slots * data.stack_size(&item)?;
        return Ok(Chest { id, filters: vec![], remove_unfiltered: false, buffer: Some((item, capacity)), slots: None });
    }
    if c.kind != "infinity-chest" {
        return Err(format!("{id}: a chest of type {}", c.kind));
    }
    let mut filters: Vec<(String, f64)> = Vec::new();
    for f in item_filter.array().ok_or(format!("{id}: an item_filter that is no list"))? {
        let (Some(item), Some(count)) = (f.member("item_name").as_str(), f.member("request_count").as_f64()) else {
            return Err(format!("{id}: an infinity filter {f}"));
        };
        if count <= 0.0 || filters.iter().any(|(i, _)| i == item) || f.object().map_or(0, |o| o.0.len()) != 2 {
            return Err(format!("{id}: an infinity filter {f} (none, twice or with other members)"));
        }
        filters.push((item.to_string(), count));
    }
    Ok(Chest { id, filters, remove_unfiltered: c.remove_unfiltered_items.unwrap_or(false), buffer: None, slots: None })
}

/// A lane of a belt: its item, belt stack and whether a pickup on it meets a dead end (None: the config does not state
/// its end, which the lane roles would give: not ported)
struct BeltLaneOf {
    item: String,
    stack: f64,
    dead_end: Option<bool>,
    /// `consumption_per_second` of an export lane (items a second taken off it outside the build)
    consumption: Option<f64>,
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
    if b.lanes.is_empty() || b.lanes.len() > 2 {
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
    // not state the switch; any other lane without an end has the end its role gives (not ported: None)
    let stated: Vec<Option<bool>> = b.lanes.iter().map(|l| l.lane_end.as_ref().map(|e| e.kind == "dead_end").or(consumes(l).then_some(false))).collect();
    for l in b.lanes.iter().filter_map(|l| l.lane_end.as_ref()) {
        if !["dead_end", "infinite", "unknown"].contains(&l.kind.as_str()) {
            return Err(format!("{id}: a lane end {}", l.kind));
        }
    }
    let lanes = b
        .lanes
        .iter()
        .enumerate()
        .map(|(k, l)| {
            let other = b.lanes.get(1 - k);
            let dead_end = if l.ingredient.is_empty() && l.lane_end.is_none() && !consumes(l) && !switch_stated && other.is_some_and(|o| !o.ingredient.is_empty()) {
                stated[1 - k]
            } else {
                stated[k]
            };
            BeltLaneOf { item: l.ingredient.clone(), stack: l.stack_size, dead_end, consumption: l.consumption_per_second.as_ref().and_then(Value::as_f64) }
        })
        .collect();
    Ok(Belt { id, speed, lanes })
}

/// A belt source as the hand reaches it: its layout, the lane nearest the inserter, the exposed length in tiles
struct BeltSource {
    layout: String,
    near_lane: Option<u8>,
    length: f64,
}

const LAYOUTS: [&str; 7] = ["side-straight", "side-entrance", "side-exit", "front-entrance", "front-exit", "over-hood-exit", "bend-right-upstream"];

/// pickupLengthForLayout
fn length_for_layout(layout: &str) -> f64 {
    if layout == "side-straight" || layout == "bend-right-upstream" {
        1.0
    } else {
        0.5
    }
}

/// pickupLaneLength, in tiles
fn lane_length(layout: &str, lane: usize, exposed: f64) -> f64 {
    if layout == "bend-right-upstream" {
        (if lane == 0 { 295.0 } else { 106.0 }) / 256.0
    } else {
        exposed
    }
}

struct Inserter {
    id: String,
    number: u64,
    /// Its place in the config's list (the order of the planner graph's edges)
    listed: usize,
    source: (String, u64),
    sink: (String, u64),
    /// The items it carries, in order (`filtered_items`)
    items: Vec<String>,
    /// Its hand by item (`hand_sizes`); the configured hand for any other
    hands: Vec<f64>,
    stack_size: f64,
    swing_ticks: f64,
    waits_for_full_hand: bool,
    /// The arm's reach a tick in 1/256 tile, for a kind of the belt pickup calibration (legendary stack inserter)
    arm_extension: Option<f64>,
    belt_source: Option<BeltSource>,
    /// The drop spot on a belt sink, if the config gives one
    drop_spot: Option<DropSpot>,
    control: Option<EnableControl>,
}

fn inserter_of(data: &FactorioGameData, index: usize, c: &InserterConfig, machines: &[(u64, Machine)], chests: &[(u64, Chest)], belts: &[(u64, Belt)]) -> Res<Inserter> {
    let number = c.id.unwrap_or(index as u64 + 1);
    let id = format!("inserter:{number}");
    match c.filter_mode.as_deref() {
        None | Some("whitelist") => {}
        Some("blacklist") if c.filters.as_ref().is_none_or(Vec::is_empty) => {}
        Some(mode) => return Err(format!("Inserter {number}: `filter_mode` \"{mode}\" is refused")),
    }
    if c.source.kind == "belt" && c.sink.kind == "belt" {
        return Err(format!("{id}: Source and sink cannot both be a belt"));
    }
    let belt_members = |e: &End| e.near_lane.is_some() || e.pickup_layout.is_some() || e.pickup_length.is_some() || e.pickup_capture.is_some();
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
            let research = &data.tables["inserter_research"];
            let bonus = if proto["bulk"] == true { &research["bulk_inserter_capacity_bonus"] } else { &research["inserter_stack_size_bonus"] };
            1.0 + proto["stack_size_bonus"].as_f64().unwrap_or(0.0) + bonus.as_f64().ok_or("no research bonus")?
        }
    };
    let machine = |n: u64| machines.iter().find(|(k, _)| *k == n).map(|(_, m)| m).ok_or(format!("{id}: no machine {n}"));
    let chest = |n: u64| chests.iter().find(|(k, _)| *k == n).map(|(_, m)| m).ok_or(format!("{id}: no chest {n}"));
    let belt = |n: u64| belts.iter().find(|(k, _)| *k == n).map(|(_, m)| m).ok_or(format!("{id}: no belt {n}"));
    // inserterEndItems: Sets, first place kept
    let mut source_items: Vec<String> = Vec::new();
    let add = |list: &mut Vec<String>, item: &str| {
        if !list.iter().any(|i| i == item) {
            list.push(item.to_string());
        }
    };
    match c.source.kind.as_str() {
        "machine" => machine(c.source.id)?.recipe.outputs.iter().for_each(|o| add(&mut source_items, &o.name)),
        "chest" => chest(c.source.id)?.gives().into_iter().for_each(|i| add(&mut source_items, i)),
        "belt" => belt(c.source.id)?.lanes.iter().for_each(|l| add(&mut source_items, &l.item)),
        other => return Err(format!("{id}: a source of type {other}")),
    }
    let mut sink_items: Vec<String> = Vec::new();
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
                return Err(format!("{id}: an empty infinity chest as an output without remove unfiltered items"));
            }
            source_items.iter().filter(|i| ch.accepts(i)).for_each(|i| add(&mut sink_items, i));
        }
        "belt" => source_items.iter().for_each(|i| add(&mut sink_items, i)),
        other => return Err(format!("{id}: a sink of type {other}")),
    }
    let filters = c.filters.clone().unwrap_or_default();
    for f in &filters {
        let ok = match c.sink.kind.as_str() {
            "machine" => sink_items.contains(f),
            "chest" => data.entry("item", f).is_some() && chest(c.sink.id)?.accepts(f),
            _ => data.entry("item", f).is_some(),
        };
        if !ok {
            return Err(format!("{id}: filter {f} is not taken by its sink"));
        }
    }
    // carriedItems: a Set, first place kept; the near lane's item first where the config names the near lane
    let mut items: Vec<String> = Vec::new();
    let chosen: Vec<String> = if filters.is_empty() { sink_items.iter().filter(|i| source_items.contains(i)).cloned().collect() } else { filters };
    chosen.iter().for_each(|i| add(&mut items, i));
    let mut belt_source = None;
    if c.source.kind == "belt" {
        let b = belt(c.source.id)?;
        if let Some(near) = c.source.near_lane {
            if near != 1 && near != 2 {
                return Err(format!("{id}: near lane {near}"));
            }
            // nearestLaneFirst
            if let Some(near_item) = b.lanes.get(near as usize - 1).map(|l| &l.item) {
                if items.contains(near_item) {
                    let rest: Vec<String> = items.iter().filter(|i| *i != near_item).cloned().collect();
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
        if layout.as_deref() == Some("bend-right-upstream") && c.source.near_lane != Some(1) {
            return Err(format!("{id}: Right-bend upstream pickups use lane 1 first."));
        }
        let layout = layout.unwrap_or_else(|| "side-straight".into());
        let length = c.source.pickup_length.unwrap_or(length_for_layout(&layout));
        if length != length_for_layout(&layout) {
            return Err(format!("{id}: pickup layout and exposed length disagree (or an underground pickup without its layout)"));
        }
        if layout == "bend-right-upstream" && b.speed != 60.0 {
            return Err(format!("{id}: Right-bend upstream pickup timing is calibrated for turbo belts only."));
        }
        belt_source = Some(BeltSource { layout, near_lane: c.source.near_lane, length });
    }
    // inserterHands, effectiveHandSize: onto a belt, a hand of at least a lane stack is floored to whole lane stacks
    let sink_lanes: Option<&[BeltLaneOf]> = if c.sink.kind == "belt" { Some(&belt(c.sink.id)?.lanes) } else { None };
    if let (Some(lanes), Some(spot)) = (sink_lanes, c.sink.drop) {
        if spot.lane as usize > lanes.len() || spot.lane == 0 {
            return Err(format!("{id}: drops on lane {} of belt {}, which has {}", spot.lane, c.sink.id, lanes.len()));
        }
    }
    let mut hands = Vec::new();
    for item in &items {
        let capacity = js_min(stack_size, data.stack_size(item).unwrap_or(f64::INFINITY));
        let hand = match sink_lanes {
            None => capacity,
            Some(lanes) => {
                // the lane that carries the item, else selectLaneForDrop: the first lane of a carried item, else the
                // first of the largest stack
                let lane = lanes.iter().find(|l| l.item == *item).or_else(|| lanes.iter().find(|l| items.contains(&l.item))).unwrap_or_else(|| {
                    let mut max = &lanes[0];
                    for l in &lanes[1..] {
                        if l.stack > max.stack {
                            max = l;
                        }
                    }
                    max
                });
                if capacity < lane.stack {
                    capacity
                } else {
                    (capacity / lane.stack).floor() * lane.stack
                }
            }
        };
        hands.push(hand);
    }
    // beltPickupCalibrated: the arm model only for the legendary stack inserter; BeltHandPickup's extension
    let arm_extension = if c.source.kind == "belt" && prototype == "stack-inserter" && quality == "legendary" {
        Some(proto["extension_speed"].as_f64().ok_or("no extension speed")? * (1.0 + 0.3 * level) * 256.0)
    } else {
        None
    };
    Ok(Inserter {
        id,
        number,
        listed: index,
        source: (c.source.kind.clone(), c.source.id),
        sink: (c.sink.kind.clone(), c.sink.id),
        items,
        hands,
        stack_size,
        swing_ticks,
        waits_for_full_hand: proto["wait_for_full_hand"] == true,
        arm_extension,
        belt_source,
        drop_spot: c.sink.drop,
        control: overrides.and_then(|o| o.enable_control.clone()),
    })
}

/// A mining drill (MiningDrill.fromConfig, components/mining.ts): what its bars move a tick, in the TypeScript's doubles
struct Drill {
    id: String,
    /// The item it mines (the resource's `minable.result`)
    item: String,
    mining_time: f64,
    step: f64,
    bonus_step: f64,
    /// ("machine" or "chest", the config's number)
    target: (String, u64),
    control: Option<EnableControl>,
    /// `production_rate.amount_per_tick.toDecimal()` (`ProductionRate.fromCraftingRate`)
    out_per_tick: f64,
    /// A burner drill's energy a tick of work, in MJ (`burnerEnergyPerTick(drillEnergy(spec))`); none for an electric drill
    burner_per_tick: Option<f64>,
}

/// `burnerEnergyPerTick(drillEnergy(spec))` (entities/traits/energy.ts 161-176) of a burner drill: the usage with no
/// energy consumption bonus (0, clamped at -80%) over the effectivity, a tick's share, in the TypeScript's order
fn drill_burner_per_tick(id: &str, spec: &Value) -> Res<f64> {
    let usage_kw = energy_value(spec["energy_usage"].as_str().ok_or(format!("{id}: no energy_usage"))?, 'W')? / 1000.0;
    let effectivity = spec["energy_source"].get("effectivity").and_then(Value::as_f64).unwrap_or(1.0);
    let bonus = crate::numbers::js_max(0.0, -80.0);
    Ok(usage_kw * (100.0 + bonus) / 100.0 / effectivity / 1000.0 / 60.0)
}

/// MiningDrill.fromConfig and Mining's steps; an electric drill, or a burner drill whose fuel is supplied
/// (`Energy.ofDrill`: SuppliedBurnerEnergy)
fn drill_of(data: &FactorioGameData, d: &DrillConfig) -> Res<Drill> {
    let id = format!("drill:{}", d.id);
    let resource = data.entry("resource", &d.mined_item_name).ok_or(format!("Resource {} was not found", d.mined_item_name))?;
    let minable = &resource["minable"];
    let mining_time = minable["mining_time"].as_f64().ok_or(format!("{id}: a resource without a mining time"))?;
    let item = minable["result"].as_str().ok_or(format!("{id}: a resource without one result (minable.results)"))?.to_string();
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
    let amount_per_tick = amount_per_tick_exact.to_decimal();
    // ProductionRate.fromCraftingRate: fraction(the crafting rate's amount a second, a double) x (1 + productivity / 100),
    // a second to a tick (what the planner's `forDrill` reads)
    let amount_per_second = amount_per_tick_exact.mul(&p(60.0)?)?.to_decimal();
    let bonus = p(1.0)?.add(&p(d.productivity)?.div(&p(100.0)?)?)?;
    let out_per_tick = p(amount_per_second)?.mul(&bonus)?.div(&p(60.0)?)?.to_decimal();
    // Mining: the bars move by the mining speed a tick; the bonus bar by that times the productivity (normalized)
    let step = amount_per_tick * mining_time;
    let bonus_step = step * (d.productivity / 100.0);
    if !["machine", "chest"].contains(&d.target.kind.as_str()) {
        return Err(format!("{id}: a target of type {}", d.target.kind));
    }
    Ok(Drill {
        id,
        item,
        mining_time,
        step,
        bonus_step,
        target: (d.target.kind.clone(), d.target.id),
        control: d.overrides.as_ref().and_then(|o| o.enable_control.clone()),
        out_per_tick,
        burner_per_tick,
    })
}

/// A recipe's item results by name; none for a recipe the data does not hold
fn recipe_items(data: &FactorioGameData, recipe: &str) -> Vec<String> {
    let results = data.entry("recipe", recipe).and_then(|r| r.get("results")).and_then(Value::as_array);
    results.into_iter().flatten().filter(|r| r["type"] != "fluid").filter_map(|r| r["name"].as_str().map(str::to_string)).collect()
}

/// What a drill mines (its resource's `minable.result`); none for a resource the data does not hold
fn mined_item(data: &FactorioGameData, resource: &str) -> Option<String> {
    data.entry("resource", resource).and_then(|r| r["minable"]["result"].as_str()).map(str::to_string)
}

/// itemsPutInto a slot chest (items-put-into.ts 16-49), each item once in this order: per inserter whose sink it is, its
/// filters, else what its source gives (a machine's outputs, `outputs_of`, a belt's lanes' items, a buffer chest's item,
/// an infinity chest's filter items, a slot chest's contents' items); then each machine whose result
/// target it is, its outputs; then each drill into it, what it mines (`mined_of`)
fn items_put_into(config: &Config, chest: u64, outputs_of: &dyn Fn(u64) -> Vec<String>, mined_of: &dyn Fn(&DrillConfig) -> Option<String>) -> Vec<String> {
    let mut items: Vec<String> = Vec::new();
    let mut add = |item: &str| {
        if !items.iter().any(|i| i == item) {
            items.push(item.to_string());
        }
    };
    for a in config.inserters.iter().filter(|a| a.sink.kind == "chest" && a.sink.id == chest) {
        if let Some(filters) = a.filters.as_ref().filter(|f| !f.is_empty()) {
            filters.iter().for_each(|i| add(i));
            continue;
        }
        match a.source.kind.as_str() {
            "machine" => outputs_of(a.source.id).iter().for_each(|i| add(i)),
            "belt" => config.belts.iter().filter(|b| b.id == a.source.id).flat_map(|b| &b.lanes).for_each(|l| add(&l.ingredient)),
            "chest" => {
                let Some(source) = config.chests.iter().flatten().find(|s| s.id == a.source.id) else { continue };
                match source.kind.as_str() {
                    "buffer-chest" => {
                        if let Some(item) = source.item_filter.as_ref().and_then(|v| v.scalar().as_str()) {
                            add(item);
                        }
                    }
                    "infinity-chest" => {
                        for f in source.item_filter.as_ref().and_then(OrderedJsonValue::array).into_iter().flatten() {
                            if let Some(item) = f.member("item_name").as_str() {
                                add(item);
                            }
                        }
                    }
                    // a slot chest's contents (a rocket silo's are refused by name: `silo_chest_of`)
                    _ => {
                        for content in source.contents.as_ref().and_then(OrderedJsonValue::array).into_iter().flatten() {
                            if let Some(item) = content.member("item").as_str() {
                                add(item);
                            }
                        }
                    }
                }
            }
            _ => {}
        }
    }
    let target = |m: &&MachineConfig| m.result_target.as_ref().is_some_and(|t| t.member("type") == "chest" && t.member("id").as_u64() == Some(chest));
    for m in config.machines.iter().filter(target) {
        outputs_of(m.id).iter().for_each(|i| add(i));
    }
    // a drill that drops into the chest puts in what it mines
    for d in config.drills.iter().flat_map(|d| &d.configs).filter(|d| d.target.kind == "chest" && d.target.id == chest) {
        if let Some(item) = mined_of(d) {
            add(&item);
        }
    }
    items
}

/// Trace one fuel back from the machine's input hands. Finite chests need stock or an
/// incoming transfer; the items a slot or hand allows only constrain that transfer.
fn fuel_reaches_machine(config: &Config, data: &FactorioGameData, machine: u64, item: &str) -> bool {
    fn carries(config: &Config, data: &FactorioGameData, arm: &InserterConfig, item: &str, visited: &mut BTreeSet<u64>) -> bool {
        let filters = arm.filters.as_deref().unwrap_or_default();
        if !filters.is_empty() && !filters.iter().any(|f| f == item) {
            return false;
        }
        let source = arm.source.id;
        let outputs = |id| config.machines.iter().find(|m| m.id == id).map(|m| recipe_items(data, &m.recipe)).unwrap_or_default();
        let mined = |d: &DrillConfig| mined_item(data, &d.mined_item_name);
        match arm.source.kind.as_str() {
            "belt" => return config.belts.iter().any(|b| b.id == source && b.lanes.iter().any(|lane| lane.ingredient == item)),
            "machine" => return outputs(source).iter().any(|result| result == item),
            "chest" => {}
            _ => return false,
        }
        let Some(c) = config.chests.iter().flatten().find(|c| c.id == source) else { return false };
        if visited.contains(&source) {
            return false;
        }
        if c.kind == "infinity-chest" {
            return c.item_filter.as_ref().and_then(OrderedJsonValue::array).into_iter().flatten()
                .any(|f| f.member("item_name") == item && f.member("request_count").as_f64().is_some_and(|n| n > 0.0));
        }
        // Invalid or unsupported chest configurations are refused by the build's chest reader.
        let Ok(mut chest) = chest_of(data, c) else { return false };
        if !chest.accepts(item) {
            return false;
        }
        if let Some(slots) = &mut chest.slots {
            if slots.silo.as_ref().is_some_and(|s| s.input_items.iter().any(|input| input == item)) {
                return false;
            }
            if slots.contents.iter().any(|(_, name, count)| name == item && *count > 0) {
                return true;
            }
            if filters.is_empty() {
                slots.put_in = items_put_into(config, source, &outputs, &mined);
                if !slots.item_filters().contains(&item) {
                    return false;
                }
            }
        }
        visited.insert(source);
        config.drills.iter().flat_map(|d| &d.configs).any(|d| d.target.kind == "chest" && d.target.id == source && mined(d).as_deref() == Some(item))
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
}

pub fn build_of(config: &Config, data: &FactorioGameData) -> Res<Build> {
    build_with_lane_ends(config, data, false, None)
}

/// A generator run requires a fuel route. A component replay can supply its own stock.
pub fn build_for_run(config: &Config, data: &FactorioGameData) -> Res<Build> {
    let build = build_of(config, data)?;
    for (id, machine) in &build.machines {
        if let Some(burner) = machine.burner.as_ref().filter(|b| !b.supplied) {
            return Err(format!("Machine {id} ({}): missing input inserter for '{}'", machine.recipe_name, burner.item));
        }
    }
    Ok(build)
}

/// Fuel belongs to the original machine even when a partial copy omits its fuel inserter.
pub fn build_of_copies(expanded: &Config, original: &Config, data: &FactorioGameData) -> Res<Build> {
    build_with_lane_ends(expanded, data, false, Some(original))
}

/// The build of the config with every lane's end a dead end (`withEveryLaneEnd(config, "dead_end")`; a lane with a
/// consumption it leaves as it is)
pub fn build_of_with_every_lane_dead_end(config: &Config, data: &FactorioGameData) -> Res<Build> {
    build_with_lane_ends(config, data, true, None)
}

fn build_with_lane_ends(config: &Config, data: &FactorioGameData, every_dead_end: bool, original: Option<&Config>) -> Res<Build> {
    let drills = config.drills.iter().flat_map(|d| &d.configs).map(|d| drill_of(&data, d)).collect::<Res<Vec<_>>>()?;
    let switch_stated = config.overrides.as_ref().is_some_and(|o| o.get("backed_up_belts").is_some());
    let mut belts = config.belts.iter().map(|b| Ok((b.id, belt_of(b, switch_stated)?))).collect::<Res<Vec<_>>>()?;
    if every_dead_end {
        belts.iter_mut().flat_map(|(_, b)| b.lanes.iter_mut()).filter(|l| l.consumption.is_none()).for_each(|l| l.dead_end = Some(true));
    }
    let machines = config.machines.iter().map(|m| {
        let (supply, id) = match original {
            Some(source) => (source, m.id % crate::copies::COPY_NUMBER_STRIDE),
            None => (config, m.id),
        };
        Ok((m.id, machine_of(&data, m, |item| fuel_reaches_machine(supply, &data, id, item))?))
    }).collect::<Res<Vec<_>>>()?;
    let mut chests = config.chests.iter().flatten().map(|c| Ok((c.id, chest_of(&data, c)?))).collect::<Res<Vec<_>>>()?;
    let outputs_of = |id: u64| -> Vec<String> {
        machines.iter().find(|(k, _)| *k == id).map(|(_, m)| m.recipe.outputs.iter().map(|o| o.name.clone()).collect()).unwrap_or_default()
    };
    // a drill of the build mines its resource's `minable.result` (`drill_of`)
    let mined_of = |d: &DrillConfig| mined_item(&data, &d.mined_item_name);
    let mut put_into: Vec<(u64, Vec<String>)> = Vec::new();
    for (n, c) in &chests {
        if c.slots.is_none() {
            continue;
        }
        put_into.push((*n, items_put_into(config, *n, &outputs_of, &mined_of)));
    }
    for (n, items) in put_into {
        let slots = chests.iter_mut().find(|(k, _)| *k == n).and_then(|(_, c)| c.slots.as_mut()).expect("a slot chest");
        slots.put_in = items;
    }
    // placeDrillInto: a chest by its own rules (a buffer chest of its item), a machine through its placement port
    for d in &drills {
        let (kind, n) = (&d.target.0, d.target.1);
        if kind == "chest" {
            let c = &chests.iter().find(|(k, _)| *k == n).ok_or(format!("{}: a target chest:{n} not in the build", d.id))?.1;
            if let Some((item, _)) = c.buffer.as_ref().filter(|(item, _)| *item != d.item) {
                return Err(format!("Drill {} mines {} into buffer chest {}, which holds {item}", d.id, d.item, c.id));
            }
        } else {
            let m = &machines.iter().find(|(k, _)| *k == n).ok_or(format!("{}: a target machine:{n} not in the build", d.id))?.1;
            if !m.self_ingredients.is_empty() || m.burner.is_some() {
                return Err(format!("{}: a drill into a machine with a self ingredient or a fuel slot (its placement port is not ported for them)", d.id));
            }
        }
    }
    for (_, m) in &machines {
        if let Some(t) = m.chest_target {
            let accepts_results = chests.iter().any(|(n, chest)| {
                *n == t && (chest.slots.is_some() || (m.places_results && chest.buffer.as_ref().is_some_and(|(item, _)|
                    matches!(m.recipe.outputs.as_slice(), [result] if &result.name == item))))
            });
            if !accepts_results {
                return Err(format!("{}: a result target chest:{t} that is no slot chest of the build", m.id));
            }
        }
    }
    // a rocket silo: what is not ported is refused by name before the run (silo.rs)
    for (n, c) in &chests {
        let Some(silo) = c.slots.as_ref().and_then(|s| s.silo.as_ref()) else { continue };
        let put_in = &c.slots.as_ref().expect("a slot chest").put_in;
        if machines.iter().any(|(_, m)| m.chest_target == Some(*n)) || drills.iter().any(|d| d.target.0 == "chest" && d.target.1 == *n) {
            return Err(format!("{}: a machine or a drill placing into a rocket silo (not ported)", c.id));
        }
        if let Some(item) = put_in.iter().find(|i| silo.input_items.contains(i)) {
            return Err(format!("{}: {item} into a rocket silo's input slots (not ported)", c.id));
        }
        if let Some(item) = put_in.iter().find(|i| !data.tables["item_weight"][i.as_str()].is_number()) {
            return Err(format!("{}: {item} into a rocket silo, an item without a weight in the game data", c.id));
        }
    }
    let listed = config.inserters.iter().enumerate().map(|(k, c)| inserter_of(&data, k, c, &machines, &chests, &belts)).collect::<Res<Vec<_>>>()?;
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
    Ok(Build { belts, machines, chests, inserters, drills })
}

impl Build {
    /// The World's inserters (this build's order) in the config's order, the entity registry's
    pub fn inserters_listed(&self) -> Vec<usize> {
        let mut order: Vec<usize> = (0..self.inserters.len()).collect();
        order.sort_by_key(|&k| self.inserters[k].listed);
        order
    }

    /// The drop of an inserter's animation: 1 tick into a machine or a chest; onto a belt `Belt.dropDuration` of the lane
    /// `selectLaneForDrop` picks (the first lane of an item it carries, else the first of the largest stack) and the hand
    /// of that lane's item, or the smallest hand (inserterHands' belt_drop)
    fn drop_ticks_of(&self, a: &Inserter) -> Res<f64> {
        if a.sink.0 != "belt" {
            return Ok(1.0);
        }
        let belt = &self.belts.iter().find(|(k, _)| *k == a.sink.1).ok_or("the sink belt")?.1;
        let lane = belt.lanes.iter().find(|l| a.items.contains(&l.item)).unwrap_or_else(|| {
            let mut max = &belt.lanes[0];
            for l in &belt.lanes[1..] {
                if l.stack > max.stack {
                    max = l;
                }
            }
            max
        });
        let hand = match a.items.iter().position(|i| *i == lane.item) {
            Some(k) => a.hands[k],
            None => a.hands.iter().fold(a.stack_size, |m, &h| js_min(m, h)),
        };
        crate::plan::belt_drop_ticks(belt.speed, lane.stack, hand)
    }

    /// The facts the plan reads (plan.rs), in the config's orders: the entity registry's and the planner graph's
    pub fn plan_build(&self) -> crate::plan::PlanBuild {
        use crate::plan::{PlanBuild, PlanInserter, PlanMachine, PlanOutput};
        let key = |end: &(String, u64)| format!("{}:{}", end.0, end.1);
        let mut inserters: Vec<&Inserter> = self.inserters.iter().collect();
        inserters.sort_by_key(|a| a.listed);
        PlanBuild {
            machines: self
                .machines
                .iter()
                .map(|(_, m)| PlanMachine {
                    key: m.id.clone(),
                    productivity: m.productivity,
                    crafting_speed: m.crafting_speed,
                    energy_required: m.recipe.energy_required,
                    ingredients: m.recipe.ingredients.clone(),
                    limits: m.limits.clone(),
                    outputs: m
                        .recipe
                        .outputs
                        .iter()
                        .map(|o| PlanOutput { item: o.name.clone(), amount: o.amount, chance: o.chance, extra: o.extra, expected: o.expected, ignored: o.ignored, stack: o.stack })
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
                    items: a.items.clone(),
                    hands: a.hands.clone(),
                    stack_size: a.stack_size,
                    swing_ticks: a.swing_ticks,
                    // InserterSpec: 4 ticks at a belt, 1 at a machine or a chest; onto a belt Belt.dropDuration
                    pickup_ticks: if a.source.0 == "belt" { 4.0 } else { 1.0 },
                    drop_ticks: self.drop_ticks_of(a),
                    always_by_config: a.control.as_ref().is_some_and(|c| c.mode == "ALWAYS"),
                })
                .collect(),
            // Chest.isFinite: every chest but the infinity chest
            finite_chests: self.chests.iter().filter(|(_, c)| c.buffer.is_some() || c.slots.is_some()).map(|(_, c)| c.id.clone()).collect(),
            // containerMeasureOf: the free slots (filter null; a blocked slot is neither free nor an item's own) and each
            // filtered item's own slots
            slot_chests: self
                .chests
                .iter()
                .filter_map(|(_, c)| {
                    c.slots.as_ref().map(|s| {
                        let free = s.filters.iter().filter(|f| **f == NamedFilter::Free).count() as f64;
                        let mut own: Vec<(String, f64)> = Vec::new();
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

/// `initializeMovingPickupPhases` (simulation-context.ts 92-110), on a built World before its first tick: each named
/// inserter's moving stock on each lane of its belt starts at `phase x 8` (1/256 tile units). A fresh stock and the built
/// one differ at tick 0 in the phase alone, so the slot keeps its stock and only the phase is set. What the TypeScript
/// asserts is refused by name.
pub fn seed_moving_phases(world: &mut World, labels: &Labels, phases: &[(String, Vec<f64>)]) -> Res<()> {
    if world.tick != 0 {
        return Err("pickup phases after the first tick".into());
    }
    for (id, lane_phases) in phases {
        let k = labels.inserters.iter().position(|(i, _)| i == id).ok_or(format!("pickup phases for an unknown {id}"))?;
        let Pickup::Belt { stocks, .. } = &world.inserters[k].pickup else {
            return Err(format!("pickup phases for {id}, whose source is not a belt"));
        };
        if lane_phases.len() < stocks.len() || !lane_phases.iter().all(|p| p.fract() == 0.0 && (0.0..8.0).contains(p)) {
            return Err(format!("pickup phases {lane_phases:?} for {id}: not a whole number from 0 through 7 a lane"));
        }
        if !stocks.iter().all(|&s| matches!(world.belts.stocks[s], Stock::Moving { .. })) {
            return Err(format!("pickup phases for {id}, a lane of which is a dead end"));
        }
        for (lane, &s) in stocks.clone().iter().enumerate() {
            if let Stock::Moving { phase, .. } = &mut world.belts.stocks[s] {
                *phase = lane_phases[lane] * 8.0;
            }
        }
    }
    Ok(())
}

/// What the description holds that the World never reads: ids, numbers, the containers' item filters, channel names
#[derive(Debug, Clone, Default)]
pub struct Labels {
    pub containers: Vec<(String, Vec<usize>)>,
    pub machines: Vec<String>,
    /// Each machine's recipe name
    pub recipes: Vec<String>,
    pub belts: Vec<String>,
    pub inserters: Vec<(String, u64)>,
    pub channels: Vec<String>,
    /// Each drill's id, in the World's order
    pub drills: Vec<String>,
    /// The output belt's lines by their TypeScript names, in the run's order (output_belt_config.rs), where one is in
    pub output_belt_lines: Vec<String>,
}

/// The always control, as fromConfig gives every inserter
fn always() -> Control {
    Control { is_game_clock: false, looks_ahead: true, decider_build_order: None, kind: ControlKind::Always }
}

/// The control coldControlledTrialBuild puts an inserter on from its config's override (ConfigurableEnableControlFactory),
/// after `resetAll(true)`: a clock of the game on a whole-tick window cycle starts at tick 0, dark for its latency
fn control_of(id: &str, c: &Option<EnableControl>, exact: Option<crate::fraction::Fraction>, plan: Option<&crate::plan::Plan>) -> Res<Control> {
    let Some(c) = c else { return Err(format!("{id}: planning control (no override)")) };
    match c.mode.as_str() {
        "ALWAYS" => Ok(always()),
        "CLOCKED" => {
            let (w, matching) = match (c.window_cycle_ticks, plan) {
                (Some(w), _) => (w, exact.filter(|p| p.to_decimal() == w)),
                (None, Some(plan)) => (plan.total_duration_ticks.to_decimal(), plan.exact.map(|_| plan.total_duration_ticks)),
                (None, None) => return Err(format!("{id}: a clock on the plan's window cycle")),
            };
            if !(w.is_finite() && w > 0.0) {
                return Err(format!("{id}: a clock on a window cycle of {w} ticks"));
            }
            let latency = c.latency_ticks.unwrap_or(0.0);
            if !(latency.fract() == 0.0 && latency.abs() < 2f64.powi(53)) {
                return Err(format!("{id}: a clock latency that is not whole"));
            }
            // the configurable factory clamps each window's end to the window cycle (configurable-enable-control-factory.ts
            // 113-121); the planner's factory does not
            let ranges: Vec<(f64, f64)> = c.ranges.iter().flatten().map(|r| (r.start, r.end.min(w))).collect();
            let kind = clock_kind(w, &ranges, matching, latency as i64).map_err(|e| format!("{id}: {e}"))?;
            Ok(Control {
                is_game_clock: true,
                looks_ahead: true,
                decider_build_order: c.decider_build_order,
                kind,
            })
        }
        "AUTO" => Err(format!("{id}: planning control")),
        other => Err(format!("{id}: a {other} control")),
    }
}

impl Build {
    /// The inserters the planner's factory makes the control of (`hasOverride` false: an override AUTO or none), by id,
    /// in the context's order
    pub fn planner_inserter_ids(&self) -> Vec<String> {
        self.inserters.iter().filter(|a| a.control.as_ref().is_none_or(|c| c.mode == "AUTO")).map(|a| a.id.clone()).collect()
    }

    /// Only configured overrides go in this map. Absent and AUTO use the entity's planner control.
    pub fn configured_controls(&self, exact: Option<crate::fraction::Fraction>, plan: &crate::plan::Plan) -> Res<std::collections::HashMap<String, Control>> {
        self.inserters.iter().map(|a| (&a.id, &a.control))
            .chain(self.drills.iter().map(|d| (&d.id, &d.control)))
            .filter(|(_, c)| c.as_ref().is_some_and(|c| c.mode != "AUTO"))
            .map(|(id, c)| Ok((id.clone(), control_of(id, c, exact, Some(plan))?)))
            .collect()
    }
}

/// Construct the clock of this duration. The decimal search applies only when the duration has no exact pair.
pub(crate) fn clock_kind(w: f64, ranges: &[(f64, f64)], exact: Option<crate::fraction::Fraction>, dark_until: i64) -> Res<ControlKind> {
    let (window_cycle_ticks, scale, starts, ends) = if w.fract() == 0.0 {
        clock_windows(w, ranges)?
    } else {
        let pair = match exact {
            Some(period) => exact_subtick_clock(period),
            None => subtick_clock_for_window_cycle(w),
        };
        let Some((p, q)) = pair else {
            return Ok(ControlKind::FloatClock(crate::world::FloatClock { period: w, ranges: merged_clock_windows(ranges), offset: 0, dark_until }));
        };
        if p == 0 {
            return Err(format!("a part-tick clock of {w} ticks, whose p/q has p = 0"));
        }
        scaled_clock_windows(p, q, ranges)
    };
    Ok(ControlKind::Clock { window_cycle_ticks, scale, starts, ends, offset: 0, dark_until, memo: Default::default() })
}

/// A clock's windows as `ClockWindows` keeps them (enable-control.ts 171-186): sorted by start (stable), merged where a
/// start is not past the last end, an end past the window cycle kept (a configured clock's ranges come clamped by its
/// factory, a planner's do not; no position reaches past the cycle, so both answer alike); then (window cycle, scale,
/// starts, ends) as `clock_ask` reads them: on a whole-tick window cycle (scale 1) each window as the whole ticks inside it
/// (`wholeBounds`, as the exported deciders are open for and the run cache answers), one with none dropped; else the whole
/// 1/q ticks of each window on p/q ticks (`SubtickPositions`).
pub fn clock_windows(w: f64, ranges: &[(f64, f64)]) -> Res<(i64, i64, Vec<i64>, Vec<i64>)> {
    if !(w.is_finite() && w > 0.0) {
        return Err(format!("a clock on a window cycle of {w} ticks"));
    }
    let (w, scale) = if w.fract() == 0.0 && w < 2f64.powi(53) {
        (w as i64, 1)
    } else {
        // a p/q-tick window cycle (`SubtickPositions`): each merged window as the whole 1/q ticks inside it
        let (p, q) = subtick_clock_for_window_cycle(w).ok_or("a part-tick clock with no small p/q (the float path)")?;
        if p == 0 {
            // a window cycle under 1e-6 ticks: TypeScript's positions are then NaN (a modulus of 0); the core's would divide by 0
            return Err(format!("a part-tick clock of {w} ticks, whose p/q has p = 0"));
        }
        (p, q)
    };
    Ok(scaled_clock_windows(w, scale, ranges))
}

pub(crate) fn merged_clock_windows(ranges: &[(f64, f64)]) -> Vec<(f64, f64)> {
    let mut sorted = ranges.to_vec();
    sorted.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut merged: Vec<(f64, f64)> = Vec::new();
    for (start, end) in sorted {
        match merged.last_mut() {
            Some(last) if start <= last.1 => last.1 = last.1.max(end),
            _ => merged.push((start, end)),
        }
    }
    merged
}

fn scaled_clock_windows(period: i64, scale: i64, ranges: &[(f64, f64)]) -> (i64, i64, Vec<i64>, Vec<i64>) {
    let (starts, ends) = merged_clock_windows(ranges).into_iter()
        .filter_map(|(s, e)| whole_bounds(s * scale as f64, e * scale as f64)).unzip();
    (period, scale, starts, ends)
}

/// The exact pair takes precedence over the decimal search, even when it cannot fit a subtick clock.
pub(crate) fn exact_subtick_clock(period: crate::fraction::Fraction) -> Option<(i64, i64)> {
    let (p, q) = (period.numerator(), period.denominator());
    ((2.0..=1000.0).contains(&q) && p * q < 2147483648.0).then_some((p as i64, q as i64))
}

/// `subtickClockForWindowCycle` (common/subtick-window-cycle.ts 19-36) from the float alone (no run gives the exact
/// ratio): a window cycle that is not whole as p/q ticks, the first q of 2 to 1000 with p = `Math.round(w q)` within 1e-6
/// of it and p q under 2^31; none for a whole one or where no q fits
pub fn subtick_clock_for_window_cycle(w: f64) -> Option<(i64, i64)> {
    if w.fract() == 0.0 {
        return None;
    }
    (2..=1000i64).find_map(|q| {
        let p = crate::numbers::js_round(w * q as f64);
        ((p / q as f64 - w).abs() < 1e-6 && p * (q as f64) < 2f64.powi(31)).then_some((p as i64, q))
    })
}

/// `wholeBounds` (subtick-window-cycle.ts 42-46): the whole values inside a window with these bounds, rounded inward
fn whole_bounds(start: f64, end: f64) -> Option<(i64, i64)> {
    let (s, e) = ((start - 1e-9).ceil(), (end + 1e-9).floor());
    (s <= e).then_some((s as i64, e as i64))
}

/// `withTakersInOrderOf`: the update list `list` (indices into `inserters`) with the takers of each machine, grouped in the
/// order of the list, put among their places in the rank `ordered` gives them; every other inserter where it is
fn takers_in_order_of(inserters: &[Inserter], list: &[usize], ordered: &[usize]) -> Vec<usize> {
    let rank = |k: usize| ordered.iter().position(|&o| o == k).expect("every inserter ranked");
    let mut sources: Vec<u64> = Vec::new();
    for &k in list {
        if inserters[k].source.0 == "machine" && !sources.contains(&inserters[k].source.1) {
            sources.push(inserters[k].source.1);
        }
    }
    let mut result = list.to_vec();
    for m in sources {
        let places: Vec<usize> = (0..list.len()).filter(|&p| inserters[list[p]].source == ("machine".into(), m)).collect();
        let mut members: Vec<usize> = places.iter().map(|&p| list[p]).collect();
        members.sort_by_key(|&k| rank(k));
        for (place, member) in places.into_iter().zip(members) {
            result[place] = member;
        }
    }
    result
}

/// `seeded` (competing-takers.ts 56-65): mulberry32, numbers in [0, 1); u32 wrapping arithmetic is the TypeScript's
/// `>>> 0`, `Math.imul` and int32 `^=` bit for bit, and the division by 2^32 is exact
fn mulberry32(seed: u32) -> impl FnMut() -> f64 {
    let mut state = seed;
    move || {
        state = state.wrapping_add(0x6D2B_79F5);
        let mut t = state;
        t = (t ^ (t >> 15)).wrapping_mul(t | 1);
        t ^= t.wrapping_add((t ^ (t >> 7)).wrapping_mul(t | 61));
        f64::from(t ^ (t >> 14)) / 4_294_967_296.0
    }
}

/// The World's inserter order (`inserterUpdateOrder`): the context's list, with the takers of one machine ranked among
/// their places (`rankedMembers`: by number, or by a draw for a top-level seed; highest first for "descending" and a
/// rotation, which then turns the group; lowest first for the others; a group already in rank is left as it is); then
/// (`orderWith`) a topological order where every taker stays ahead of the inserters that feed its machine and each group
/// keeps its rank, the earliest place first among those whose turn has come
fn inserter_update_order(list: &[Inserter], order: &TakerOrder) -> Vec<usize> {
    let mut groups: Vec<(Vec<usize>, Vec<usize>)> = Vec::new();
    let mut sources: Vec<u64> = Vec::new();
    for a in list.iter().filter(|a| a.source.0 == "machine") {
        if !sources.contains(&a.source.1) {
            sources.push(a.source.1);
        }
    }
    let mut draw = match order {
        TakerOrder::Single(Single::Seed(seed)) => Some(mulberry32(*seed)),
        _ => None,
    };
    for m in sources {
        let places: Vec<usize> = (0..list.len()).filter(|&k| list[k].source == ("machine".into(), m)).collect();
        if places.len() < 2 {
            continue;
        }
        // the draws are made before the skip, one a member in the list's order
        let key: Vec<f64> = places.iter().map(|&k| draw.as_mut().map_or(list[k].number as f64, |d| d())).collect();
        let local = order.of_machine(m);
        let sign = if matches!(local, Single::Descending | Single::Rotation(_)) { -1.0 } else { 1.0 };
        let mut ranked: Vec<usize> = (0..places.len()).collect();
        // a stable sort on the sign times the difference of the keys, as Array.prototype.sort with that comparator
        ranked.sort_by(|&a, &b| (sign * (key[a] - key[b])).partial_cmp(&0.0).expect("a key that is a number"));
        let mut ranked: Vec<usize> = ranked.into_iter().map(|i| places[i]).collect();
        if let Single::Rotation(r) = local {
            let by = (r % ranked.len() as u64) as usize;
            ranked.rotate_left(by);
        }
        if ranked != places {
            groups.push((places, ranked));
        }
    }
    if groups.is_empty() {
        return (0..list.len()).collect();
    }
    let mut placed: Vec<usize> = (0..list.len()).collect();
    for (places, ranked) in &groups {
        for (place, member) in places.iter().zip(ranked) {
            placed[*place] = *member;
        }
    }
    let place_of = |member: usize| placed.iter().position(|&p| p == member).expect("placed");
    let mut after: Vec<Vec<usize>> = vec![vec![]; list.len()];
    let mut waiting_for = vec![0usize; list.len()];
    let mut edge = |first: usize, then: usize| {
        after[first].push(then);
        waiting_for[then] += 1;
    };
    for (before, taker) in list.iter().enumerate() {
        if taker.source.0 != "machine" {
            continue;
        }
        for (later, feeder) in list.iter().enumerate() {
            if later > before && feeder.sink.0 == "machine" && feeder.sink.1 == taker.source.1 {
                edge(place_of(before), place_of(later));
            }
        }
    }
    for (_, ranked) in &groups {
        for w in ranked.windows(2) {
            edge(place_of(w[0]), place_of(w[1]));
        }
    }
    let mut done = vec![false; list.len()];
    let mut order = Vec::new();
    while order.len() < list.len() {
        let next = (0..list.len()).find(|&p| !done[p] && waiting_for[p] == 0).or_else(|| (0..list.len()).find(|&p| !done[p])).expect("one left");
        done[next] = true;
        order.push(placed[next]);
        for &then in &after[next] {
            waiting_for[then] -= 1;
        }
    }
    order
}

/// One lane's parts while the hands bind: its shared traffic, then each hand's own drop tile and reach, in binding order
struct LaneParts {
    shared: Traffic,
    drops: Vec<(usize, Traffic)>,
    pickups: Vec<(usize, Stock, usize)>,
}

/// The World of the build: of `SimulationContext.fromConfig` after `World.of`, every inserter always enabled; with
/// `controlled`, of `coldControlledTrialBuild`, every inserter on its config's control (no build here has a recipe to kick
/// start or an output belt, the other two steps of its cold start)
pub fn world_of(build: &Build, data: &FactorioGameData, radius: &RadiusTable, controlled: bool) -> Res<(World, Labels)> {
    world_of_in(build, data, radius, controlled, TakerOrder::DESCENDING, &[])
}

/// One machine's taker order (`SingleTakerOrder`, simulation/competing-takers.ts 14)
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Single {
    Descending,
    Ascending,
    /// The descending order turned round by this many places in each group
    Rotation(u64),
    /// An order drawn from mulberry32 of this seed (`seed >>> 0`)
    Seed(u32),
}

/// In what order the takers of one machine are updated (`TakerOrder`, simulation/competing-takers.ts 14-15): one order
/// for every machine, or one by machine number (`source_orders`, descending where a machine is not named)
#[derive(Clone, PartialEq, Eq, Debug)]
pub enum TakerOrder {
    Single(Single),
    BySource(Vec<(u64, Single)>),
}

impl Default for TakerOrder {
    fn default() -> Self {
        TakerOrder::DESCENDING
    }
}

impl TakerOrder {
    pub const DESCENDING: TakerOrder = TakerOrder::Single(Single::Descending);

    /// The run option's value (`RunOptions.competing_takers_order`); absent is the default
    pub fn of(value: Option<&OrderedJsonValue>) -> Res<TakerOrder> {
        let Some(v) = value else { return Ok(TakerOrder::DESCENDING) };
        if let Some(by) = v.object().filter(|o| o.0.len() == 1).and_then(|o| o.get("source_orders")) {
            let by = by.object().ok_or_else(|| format!("the taker order {v}: source_orders not an object"))?;
            let mut list = Vec::new();
            for (id,single) in &by.0 {
                let n = id.strip_prefix("machine:").and_then(|n| n.parse::<u64>().ok())
                    .ok_or_else(|| format!("the taker order {v}: a source that is no machine id"))?;
                list.push((n, Self::single(&single.clone().value()).map_err(|why| format!("the taker order {v}: {why}"))?));
            }
            return Ok(TakerOrder::BySource(list));
        }
        Self::single(&v.clone().value()).map(TakerOrder::Single).map_err(|why| format!("the taker order {v}: {why}"))
    }

    fn single(v: &Value) -> Res<Single> {
        let whole = |x: Option<&Value>| x.and_then(Value::as_f64).filter(|x| x.fract() == 0.0 && x.abs() < 9_007_199_254_740_992.0);
        match (v.as_str(), v.as_object().filter(|o| o.len() == 1)) {
            (Some("descending"), _) => Ok(Single::Descending),
            (Some("ascending"), _) => Ok(Single::Ascending),
            (_, Some(o)) if o.contains_key("rotation") => {
                whole(o.get("rotation")).filter(|r| *r >= 0.0).map(|r| Single::Rotation(r as u64)).ok_or("a rotation that is not a whole number at or above 0".into())
            }
            // `seed >>> 0`: ToUint32, the whole number modulo 2^32
            (_, Some(o)) if o.contains_key("seed") => {
                whole(o.get("seed")).map(|s| Single::Seed((s as i64).rem_euclid(1 << 32) as u32)).ok_or("a seed that is not a whole number".into())
            }
            _ => Err("an order the core does not know".into()),
        }
    }

    /// The order of one machine's takers (`source_orders[id] ?? DEFAULT_TAKER_ORDER`)
    fn of_machine(&self, machine: u64) -> Single {
        match self {
            TakerOrder::Single(s) => *s,
            TakerOrder::BySource(list) => list.iter().find(|(m, _)| *m == machine).map_or(Single::Descending, |(_, s)| *s),
        }
    }
}

/// The World of the build with the takers of one machine in `order` (`SimulationContext.competing_takers_order`, set
/// before the first World): `World.of`'s inserter order and the update list's start follow it. `planner`: in a
/// controlled build, the control of each inserter whose override is AUTO (or none) as the run's planner factory makes
/// it (run.rs `cold_planner_controls`), by inserter id; an AUTO inserter not in it is refused ("planning control")
pub fn world_of_in(build: &Build, data: &FactorioGameData, radius: &RadiusTable, controlled: bool, order: TakerOrder, planner: &[(String, Control)]) -> Res<(World, Labels)> {
    world_on_period(build, data, radius, controlled, order, planner, None, None)
}

pub(crate) fn world_on_period(build: &Build, data: &FactorioGameData, radius: &RadiusTable, controlled: bool, order: TakerOrder, planner: &[(String, Control)], exact: Option<crate::fraction::Fraction>, plan: Option<&crate::plan::Plan>) -> Res<(World, Labels)> {
    let (belts, machines, chests, inserters) = (&build.belts, &build.machines, &build.chests, &build.inserters);
    let mut names: BTreeSet<&str> = BTreeSet::new();
    for (_, c) in chests {
        names.extend(c.filters.iter().map(|(i, _)| i.as_str()));
        // a slot chest's items (getItemFilters: its contents, its slots' filters and what is put in), as the exporter
        // lists them
        names.extend(c.gives());
    }
    for (_, m) in machines {
        names.extend(m.recipe.ingredients.iter().map(|(i, _)| i.as_str()));
        names.extend(m.recipe.outputs.iter().map(|o| o.name.as_str()));
    }
    for a in inserters {
        names.extend(a.items.iter().map(String::as_str));
    }
    for (_, b) in belts {
        names.extend(b.lanes.iter().map(|l| l.item.as_str()));
    }
    names.extend(build.drills.iter().map(|d| d.item.as_str()));
    if !names.iter().all(|n| n.is_ascii()) {
        return Err("an item name that is not ASCII (the exporter sorts by UTF-16 units)".into());
    }
    // The world indexes fuel by its item among the build's entities, including in part replays.
    for (id, m) in machines {
        if let Some(b) = m.burner.as_ref().filter(|b| !names.contains(b.item.as_str())) {
            return Err(format!("Machine {id} ({}): missing input inserter for '{}'", m.recipe_name, b.item));
        }
    }
    let items: Vec<&str> = names.into_iter().collect();
    let item = |n: &str| items.iter().position(|i| *i == n).expect("every item listed");
    let chest_index = |n: u64| chests.iter().position(|(k, _)| *k == n).expect("a chest of the build");
    let machine_index = |n: u64| machines.iter().position(|(k, _)| *k == n).expect("a machine of the build");
    let belt_index = |n: u64| belts.iter().position(|(k, _)| *k == n).expect("a belt of the build");

    // InserterScheduling over the inserters by number, highest first; in another taker order each machine's takers go
    // among their places as the World's order ranks them (`withTakersInOrderOf`)
    let mut built: Vec<usize> = (0..inserters.len()).collect();
    built.sort_by(|&a, &b| inserters[b].number.cmp(&inserters[a].number));
    let world_inserter_order = inserter_update_order(inserters, &order);
    // `order === DEFAULT_TAKER_ORDER`: only the string "descending" keeps the built list as it is
    if order != TakerOrder::DESCENDING {
        built = takers_in_order_of(inserters, &built, &world_inserter_order);
    }
    // the channels are made in the update list's order, as InserterScheduling makes them (inserter-scheduling.ts 86-93):
    // the order the builds need to match the TypeScript's byte for byte (an earlier order named them in the
    // default list's order, to match a record whose layout came from a build in the default order)
    let channel_order = built.clone();

    // the belts' lanes as the hands bind them (bindHandPorts, in the context's order: the drop first, then the pickup)
    let speed_units = |b: &Belt| b.speed / 15.0 * 8.0;
    let mut parts: Vec<Vec<LaneParts>> = belts
        .iter()
        .map(|(_, b)| {
            let traffic = Traffic { positions: vec![], tick: 0, last_spot_units: f64::NEG_INFINITY, speed: speed_units(b), output_drop: None };
            b.lanes.iter().map(|_| LaneParts { shared: traffic.clone(), drops: vec![], pickups: vec![] }).collect()
        })
        .collect();
    let mut tracked: Vec<Vec<bool>> = belts.iter().map(|(_, b)| vec![false; b.lanes.len()]).collect();
    for (k, a) in inserters.iter().enumerate() {
        if a.sink.0 == "belt" {
            let bi = belt_index(a.sink.1);
            let b = &belts[bi].1;
            // spotTicks: Belt.ticksPerTile (480 / speed, a reduced fraction's quotient) times the spot's position
            let ticks_per_tile = 480.0 / b.speed;
            match a.drop_spot {
                Some(spot) => parts[bi][spot.lane as usize - 1].shared.register_spot(ticks_per_tile * spot.position),
                None => {
                    for lane in parts[bi].iter_mut() {
                        let mut own = Traffic { positions: vec![], tick: 0, last_spot_units: f64::NEG_INFINITY, speed: speed_units(b), output_drop: None };
                        own.register_spot(ticks_per_tile * 0.5);
                        lane.drops.push((k, own));
                    }
                }
            }
        }
        if let Some(src) = &a.belt_source {
            let bi = belt_index(a.source.1);
            let b = &belts[bi].1;
            for (li, lane) in b.lanes.iter().enumerate() {
                let length = lane_length(&src.layout, li, src.length) * 256.0;
                let speed = speed_units(b);
                let dead_end = lane.dead_end.ok_or(format!("{}: a pickup lane of belt:{} whose end the config does not state (lane roles)", a.id, a.source.1))?;
                let (stock, cap) = if dead_end {
                    let n = (length / 64.0).ceil() as usize + 1;
                    let stock = (0..n).map(|i| (i as f64 * 64.0, lane.stack)).collect();
                    (Stock::Backpressure { stock, speed, length, stack_size: lane.stack, head_offset: 0.0, tick: 0, last_take_tick: f64::NEG_INFINITY }, n)
                } else {
                    let cap = (length / 64.0).ceil() as usize + 2;
                    (Stock::Moving { remaining: vec![], speed, length, stack_size: lane.stack, phase: 0.0, last_take_tick: f64::NEG_INFINITY }, cap)
                };
                parts[bi][li].pickups.push((k, stock, cap));
            }
            // useNotificationScheduling: the lanes' motion only at a straight side pickup
            if src.layout == "side-straight" {
                tracked[bi].iter_mut().for_each(|t| *t = true);
            }
        }
    }
    // the flat lists of the exporter: every lane of every belt; per lane its shared traffic, then its own drop tiles;
    // per lane its pickup stocks
    let (mut lanes, mut traffics, mut stocks, mut stock_caps) = (Vec::new(), Vec::new(), Vec::new(), Vec::new());
    let mut belt_states = Vec::new();
    let mut drop_traffic: Vec<Vec<(usize, usize)>> = vec![vec![]; inserters.len()];
    let mut pickup_stock: Vec<Vec<usize>> = vec![vec![]; inserters.len()];
    let mut shared_of = Vec::new();
    for (bi, ((_, b), lane_parts)) in belts.iter().zip(parts).enumerate() {
        let mut inventory = Inventory { records: vec![], constant: true, writes: 0 };
        let mut lane_indices = Vec::new();
        for (li, (lane, p)) in b.lanes.iter().zip(lane_parts).enumerate() {
            // BeltInventoryState.fromBelt: the lane stack times 4 a lane, added up by item in the order first written
            let it = item(&lane.item);
            match inventory.records.iter_mut().find(|(i, _)| *i == it) {
                Some(r) => r.1 += lane.stack * 4.0,
                None => inventory.records.push((it, lane.stack * 4.0)),
            }
            let shared = traffics.len();
            traffics.push(p.shared);
            shared_of.push(shared);
            for (k, t) in p.drops {
                drop_traffic[k].push((lanes.len(), traffics.len()));
                traffics.push(t);
            }
            for (k, s, cap) in p.pickups {
                pickup_stock[k].push(stocks.len());
                stocks.push(s);
                stock_caps.push(cap);
            }
            lane_indices.push(lanes.len());
            lanes.push(Lane {
                item: it,
                stack_size: lane.stack,
                shared,
                motion: Motion { tracked: tracked[bi][li], speed: speed_units(b), gap: 0.0, moving: false, at: 0 },
            });
        }
        belt_states.push(BeltState { inventory, withheld: vec![false; items.len()], refused: vec![false; items.len()], lanes: lane_indices });
    }

    let mut channels: Vec<String> = Vec::new();
    let mut channel = |name: String| -> usize {
        if let Some(k) = channels.iter().position(|c| *c == name) {
            return k;
        }
        channels.push(name);
        channels.len() - 1
    };
    let mut members = Vec::new();
    let full_id = |e: &(String, u64)| format!("{}:{}", e.0, e.1);
    for &k in &channel_order {
        channel(format!("{}:output", full_id(&inserters[k].source)));
        channel(format!("{}:input", full_id(&inserters[k].sink)));
    }
    for &k in &built {
        let a = &inserters[k];
        let source_channel = channel(format!("{}:output", full_id(&a.source)));
        let sink_channel = channel(format!("{}:input", full_id(&a.sink)));
        let machine_source = (a.source.0 == "machine").then_some(source_channel);
        // requiresReadinessPolling: a belt drop always; a machine drop where an item has no slot (the fuel has one)
        let polling_sink = match a.sink.0.as_str() {
            "belt" => true,
            "machine" => {
                let m = &machines[machine_index(a.sink.1)].1;
                a.items.iter().any(|i| !m.recipe.ingredients.iter().any(|(n, _)| n == i) && m.burner.as_ref().is_none_or(|b| b.item != *i))
            }
            _ => false,
        };
        let machine_sink = (a.sink.0 == "machine" && !polling_sink).then_some(sink_channel);
        members.push(Member::new(
            k,
            machine_source,
            machine_sink,
            polling_sink,
            machine_source.into_iter().collect(),
            std::iter::once(sink_channel).chain(machine_source).collect(),
            machine_sink.into_iter().collect(),
        ));
    }
    let subscribers = |name: String| -> Vec<usize> { channels.iter().position(|c| *c == name).into_iter().collect() };

    // SlotStorage.forChest: every slot empty with its filter, each item it gives at 0 (getItemFilters' order); the stack
    // of every item of the build
    let stack_sizes = items.iter().map(|i| {
        SlotCell::stack_size(data.stack_size(i)?).ok_or_else(|| format!("physical slot stack size for {i} must be a positive u32"))
    }).collect::<Res<Vec<_>>>();
    let slot_filter = |f: &NamedFilter| match f {
        NamedFilter::Free => SlotFilter::Free,
        NamedFilter::Only(name) => SlotFilter::Only(item(name)),
        NamedFilter::Blocked => SlotFilter::Blocked,
    };
    let containers: Vec<Container> = chests
        .iter()
        .map(|(_, c)| match (&c.buffer, &c.slots) {
            (Some((i, capacity)), _) => Ok(Container {
                kind: ContainerKind::Single { item: item(i), capacity: *capacity },
                inventory: Inventory { records: vec![(item(i), 0.0)], constant: false, writes: 0 },
                withheld: vec![],
                refused: vec![],
            }),
            // WeightStorage.forChest: no slot, each item it gives at 0; the weights read here only (a build without a
            // silo reads none)
            (_, Some(s)) if s.silo.is_some() => {
                let lift_weight = s.silo.as_ref().expect("a rocket silo").lift_weight;
                let stack_sizes = stack_sizes.clone()?;
                let weights: Vec<Option<f64>> =
                    items.iter().map(|i| data.tables["item_weight"][*i].as_f64().map(|w| crate::numbers::js_round(w * 65536.0))).collect();
                let lift = crate::numbers::js_round(lift_weight * 65536.0);
                let gives: Vec<usize> = s.item_filters().into_iter().map(item).collect();
                let slot_cap = crate::silo::WeightSlots::slot_cap_of(lift, &gives, &weights, &stack_sizes);
                Ok(Container {
                    kind: ContainerKind::Weight(crate::silo::WeightSlots {
                        slots: vec![],
                        stack_sizes,
                        weights,
                        lift,
                        used: 0.0,
                        put_in: s.put_in.iter().map(|i| item(i)).collect(),
                        gives,
                        slot_cap,
                    }),
                    inventory: Inventory { records: s.item_filters().into_iter().map(|i| (item(i), 0.0)).collect(), constant: false, writes: 0 },
                    withheld: vec![],
                    refused: vec![],
                })
            }
            // placeInSlot for each of the contents: its slot holds it, the item's total counts it (the contents' items
            // lead getItemFilters, so the records keep its order)
            (_, Some(s)) => {
                let mut slots: Vec<SlotCell> = s.filters.iter().map(|f| SlotCell { filter: slot_filter(f), item: None, count: 0 }).collect();
                let mut records: Vec<(usize, f64)> = s.item_filters().into_iter().map(|i| (item(i), 0.0)).collect();
                for (slot, name, count) in &s.contents {
                    let i = item(name);
                    slots[slot - 1].item = Some(i);
                    slots[slot - 1].count = *count;
                    records.iter_mut().find(|r| r.0 == i).expect("a content's item among the items it gives").1 += f64::from(*count);
                }
                Ok(Container {
                    kind: ContainerKind::Slots {
                        slots,
                        stack_sizes: stack_sizes.clone()?,
                        put_in: s.put_in.iter().map(|i| item(i)).collect(),
                        gives: s.item_filters().into_iter().map(item).collect(),
                    },
                    inventory: Inventory { records, constant: false, writes: 0 },
                    withheld: vec![],
                    refused: vec![],
                })
            }
            _ => Ok(Container {
                kind: ContainerKind::Constant,
                inventory: Inventory { records: c.filters.iter().map(|(i, n)| (item(i), *n)).collect(), constant: true, writes: 0 },
                withheld: vec![],
                refused: vec![],
            }),
        })
        .collect::<Res<Vec<_>>>()?;

    let mut machine_states = Vec::new();
    for (_, m) in machines {
        let r = &m.recipe;
        let main = r.main();
        let out = item(&main.name);
        let mut inventory: Vec<(usize, f64)> = r.ingredients.iter().map(|(i, _)| (item(i), 0.0)).collect();
        for o in &r.outputs {
            if !inventory.iter().any(|(i, _)| *i == item(&o.name)) {
                inventory.push((item(&o.name), 0.0));
            }
        }
        // Yield: the carry slots, the main product's then each new by-product name's
        let mut carry_names: Vec<&str> = vec![&main.name];
        let by_products: Vec<ByProduct> = r.outputs[1..]
            .iter()
            .zip(&m.by_product_amounts)
            .map(|(o, amount)| {
                let slot = carry_names.iter().position(|n| *n == o.name).unwrap_or_else(|| {
                    carry_names.push(&o.name);
                    carry_names.len() - 1
                });
                ByProduct { item: item(&o.name), max_stack_size: o.stack, amount_per_craft: *amount, carry_slot: slot }
            })
            .collect();
        // CraftingMachineArchetype.create: into a machine through its placement port, each result up to the target
        // ingredient's stop (directMachineStop: the larger of its stack and its insertion limit, + 64)
        let target = match m.target {
            // into a container's storage, as far as it has room (its item support was checked in the build)
            None => m.chest_target.map(|t| Target::Container { container: chest_index(t) }),
            Some(t) => {
                let ti = machines.iter().position(|(k, _)| *k == t).ok_or(format!("{}: a result target machine:{t} not in the build", m.id))?;
                let tm = &machines[ti].1;
                if !tm.self_ingredients.is_empty() || tm.burner.is_some() {
                    return Err(format!("{}: a placer into a machine with a self ingredient or a fuel slot (its placement port is not ported for them)", m.id));
                }
                let inputs = r
                    .outputs
                    .iter()
                    .map(|o| {
                        let k = tm.recipe.ingredients.iter().position(|(n, _)| *n == o.name)?;
                        Some((InvKind::Inventory, data.stack_size(&o.name).ok()?.max(tm.limits[k]) + 64.0))
                    })
                    .collect();
                Some(Target::Machine { machine: ti, inputs })
            }
        };
        let expected_is_amount = main.expected == main.amount;
        {
            let is_self = |i: &str| m.self_ingredients.iter().any(|s| s == i);
            let kind = |i: &str| if is_self(i) { InvKind::SelfIngredients } else { InvKind::Inventory };
            let needs = r.ingredients.iter().map(|(i, a)| CraftNeed { inventory: kind(i), item: item(i), required: *a }).collect::<Vec<_>>();
            // forMachine: the fuel slot holds the fuel at 0; the self inventory each looping ingredient at its limit
            let fuel_inventory = Inventory { records: m.burner.iter().map(|b| (item(&b.item), 0.0)).collect(), constant: false, writes: 0 };
            let self_records = m
                .looping
                .iter()
                .map(|n| Ok((item(n), m.limits[r.ingredients.iter().position(|(i, _)| i == n).ok_or("a looping ingredient that is no ingredient")?])))
                .collect::<Res<Vec<_>>>()?;
            // Energy.of: a tick of work burns the MJ a craft times the crafts a tick (CraftingRate's Fraction path)
            let burner = match &m.burner {
                None => None,
                Some(b) => {
                    let p = Fraction::parse;
                    let ticks_per_craft = p(r.energy_required)?.div(&p(m.crafting_speed)?)?.mul(&p(60.0)?)?;
                    let crafts_per_tick = p(1.0)?.div(&ticks_per_craft)?.to_decimal();
                    Some(Burner {
                        energy_remaining_mj: 0.0,
                        energy_buffer_mj: 0.0,
                        fuel_taken: 0.0,
                        fuel_put_in: 0.0,
                        fuel_item: item(&b.item),
                        fuel_value_mj: b.fuel_value_mj,
                        energy_per_tick: b.energy_per_craft_mj * crafts_per_tick,
                        buffer_ticks: 16.0 / 15.0,
                        fuel_limit: b.slot_limit,
                    })
                }
            };
            // Ingress: a slot each ingredient (fuel and ingredient where the fuel is one), then the fuel's own slot
            let fuel_item = m.burner.as_ref().map(|b| b.item.as_str());
            let mut slots: Vec<Slot> = r.ingredients.iter().enumerate().map(|(k, (i, _))| if Some(i.as_str()) == fuel_item { Slot::FuelAndIngredient(k) } else { Slot::Ingredient(k) }).collect();
            let mut slot_of: Vec<(usize, usize)> = r.ingredients.iter().enumerate().map(|(k, (i, _))| (item(i), k)).collect();
            if let Some(f) = fuel_item {
                if !r.ingredients.iter().any(|(i, _)| i == f) {
                    slot_of.push((item(f), slots.len()));
                    slots.push(Slot::Fuel);
                }
            }
            machine_states.push(MachineState {
                inventory: Inventory { records: inventory, constant: false, writes: 0 },
                fuel_inventory,
                self_inventory: Inventory { records: self_records, constant: false, writes: 0 },
                seconds: 0.0,
                craft_count: 0,
                crafts_started: 0,
                total_crafted: 0.0,
                status: MachineStatus::ItemIngredientShortage,
                recipe_seconds: r.energy_required,
                crafting_speed: m.crafting_speed,
                powered_share: 1.0,
                burner,
                craft_takes: needs.clone(),
                craft_needs: needs,
                pending_output: 0.0,
                products_finished: 0,
                bonus_progress: 0.0,
                carry: vec![-1.0; carry_names.len()],
                output_item: out,
                output_amount: main.amount + if main.extra > 0.0 { 1.0 } else { 0.0 },
                output_stack_size: main.stack,
                amount_per_bonus: (if expected_is_amount { main.amount } else { main.expected }) - main.ignored,
                bonus_per_craft: if m.productivity == 0.0 { 0.0 } else { m.productivity / 100.0 },
                ingredients_blocked_at: m.blocked_at,
                output_by_chance: if expected_is_amount { None } else { Some(main.expected) },
                places_results: m.places_results,
                discards_overflow: r.discards_overflow,
                results: r.outputs.iter().map(|o| (item(&o.name), o.stack)).collect(),
                by_products,
                inputs: r.ingredients.iter().zip(&m.limits).map(|((i, _), l)| InputView { item: item(i), limit: *l, self_kept: is_self(i) }).collect(),
                // Ingress (ingress.ts 137): a machine that places its results views every output at its stack, any other
                // only its main product, which blocks by its rule
                output_views: if m.places_results {
                    r.outputs.iter().map(|o| (item(&o.name), o.stack)).collect()
                } else {
                    vec![(out, m.blocked_at)]
                },
                slots,
                slot_of,
                self_ingredients: m.self_ingredients.iter().map(|n| item(n)).collect(),
                output_blocked_after_last_tick: false,
                finished_craft_in_last_tick: false,
                started_craft_in_last_tick: false,
                window_opening_take_decider: None,
                crafts_seen: 0,
                starts_seen: 0,
                results_placed: 0.0,
                // Placement.placeInto: a placer counts its own output with no target or a machine target
                counts_own_output: m.places_results && m.chest_target.is_none(),
                target,
                input_subscribers: subscribers(format!("{}:input", m.id)),
                output_subscribers: subscribers(format!("{}:output", m.id)),
            });
        }
    }

    let mut inserter_states = Vec::new();
    for (k, a) in inserters.iter().enumerate() {
        let lets = |i: &str| a.items.is_empty() || a.items.iter().any(|x| x == i);
        let mut arm = None;
        let pickup = match a.source.0.as_str() {
            "machine" => {
                let mi = machine_index(a.source.1);
                let m = &machines[mi].1;
                Pickup::Machine { machine: mi, offered: m.recipe.outputs.iter().map(|o| o.name.as_str()).filter(|i| lets(i)).map(item).collect() }
            }
            "belt" => {
                let src = a.belt_source.as_ref().expect("a belt source");
                let bi = belt_index(a.source.1);
                let b = &belts[bi].1;
                let sink_is_chest = a.sink.0 == "chest" && {
                    let chest = &chests[chest_index(a.sink.1)].1;
                    // A belt carrying nothing this slot container accepts has no item to pick up.
                    chest.buffer.is_some() || (chest.slots.is_some() && a.items.is_empty())
                };
                if a.sink.0 != "machine" && !sink_is_chest {
                    return Err(format!("{}: a belt pickup into neither a machine nor a buffer chest", a.id));
                }
                let mut rows = Vec::new();
                if let Some(extension) = a.arm_extension {
                    arm = Some(Arm { extension, radius: None, last_move_tick: f64::NEG_INFINITY });
                    for li in 0..b.lanes.len() {
                        rows.push(radius.row(&src.layout, src.near_lane.unwrap_or(1), li, lane_length(&src.layout, li, src.length) * 256.0)?);
                    }
                }
                Pickup::Belt {
                    belt: bi,
                    stocks: pickup_stock[k].clone(),
                    lane_order: if src.near_lane == Some(2) { vec![1, 0] } else { vec![0, 1] },
                    radius: rows,
                    side_straight: src.layout == "side-straight",
                    sink_is_chest,
                }
            }
            _ => {
                let ci = chest_index(a.source.1);
                let c = &chests[ci].1;
                let mut pick_order: Vec<usize> = (0..a.items.len()).collect();
                if pick_order.len() >= 2 {
                    let ranks = a.items.iter().map(|i| data.rank(i)).collect::<Res<Vec<_>>>()?;
                    pick_order.sort_by(|&x, &y| ranks[y].cmp(&ranks[x]));
                }
                // a slot chest's is a mixed pickup (hand-ports.ts 69-70)
                Pickup::Container { container: ci, offered: c.gives().into_iter().filter(|i| lets(i)).map(item).collect(), pick_order, mixed: c.slots.is_some() }
            }
        };
        let drop = match a.sink.0.as_str() {
            "machine" => {
                let mi = machine_index(a.sink.1);
                let m = &machines[mi].1;
                // Ingress.slotOf: an ingredient's slot, else the fuel's own slot after the ingredients, else -1
                let slot = |i: &String| match m.recipe.ingredients.iter().position(|(n, _)| n == i) {
                    Some(k) => k as isize,
                    None if m.burner.as_ref().is_some_and(|b| b.item == *i) => m.recipe.ingredients.len() as isize,
                    None => -1,
                };
                Drop::Machine { machine: mi, slots: a.items.iter().map(slot).collect() }
            }
            "belt" => {
                let bi = belt_index(a.sink.1);
                let ticks_per_tile = 480.0 / belts[bi].1.speed;
                match a.drop_spot {
                    Some(spot) => {
                        let lane = belt_states[bi].lanes[spot.lane as usize - 1];
                        Drop::Belt { belt: bi, lanes: vec![lane], traffics: vec![shared_of[lane]], spot_ticks: ticks_per_tile * spot.position, at_spot: true }
                    }
                    None => Drop::Belt {
                        belt: bi,
                        lanes: drop_traffic[k].iter().map(|(l, _)| *l).collect(),
                        traffics: drop_traffic[k].iter().map(|(_, t)| *t).collect(),
                        spot_ticks: ticks_per_tile * 0.5,
                        at_spot: false,
                    },
                }
            }
            _ => Drop::Container { container: chest_index(a.sink.1) },
        };
        let hand_of = |name: &str| a.items.iter().position(|i| i == name).map_or(a.stack_size, |k| a.hands[k]);
        inserter_states.push(InserterState {
            index: k,
            held: None,
            items_picked_up: 0.0,
            items_dropped: 0.0,
            status: InserterPhase::Idle,
            waits_for_sink: false,
            enabled: true,
            inventory: Inventory { records: vec![], constant: false, writes: 0 },
            phase: InserterPhase::Idle,
            swings_part_hands: !a.waits_for_full_hand,
            swing_ticks: a.swing_ticks as i64,
            notification_scheduling: true,
            items: a.items.iter().map(|i| item(i)).collect(),
            hand_size_of: items.iter().map(|i| hand_of(i)).collect(),
            pickup_ticks: 0,
            window_opened: false,
            ticks_in_pickup: 0,
            drop_ticks: 0,
            saw_sink_blocked: false,
            window_opens: false,
            swing_entered_tick: None,
            swing_from: None,
            belt_grab_decided: true,
            after_swap: false,
            from_belt: a.source.0 == "belt",
            arm,
            pickup,
            drop,
            control: match (controlled, planner.iter().find(|(id, _)| *id == a.id)) {
                (false, _) => always(),
                (true, Some((_, c))) if a.control.as_ref().is_none_or(|c| c.mode == "AUTO") => c.clone(),
                (true, _) => control_of(&a.id, &a.control, exact, plan)?,
            },
        });
    }
    // MiningDrillArchetype.create (placeDrillInto): WORKING, holding its item at 0, both bars at 0, on always (fromConfig)
    // or its override (the cold controlled build); into a machine through its port: the item's input and stop
    // (directMachineStop: the larger of its stack and the input's limit, + 64), none where the machine takes no such item
    let mut drill_states = Vec::new();
    for d in &build.drills {
        let target = if d.target.0 == "chest" {
            Target::Container { container: chest_index(d.target.1) }
        } else {
            let mi = machine_index(d.target.1);
            let tm = &machines[mi].1;
            let input = match tm.recipe.ingredients.iter().position(|(n, _)| *n == d.item) {
                Some(k) => Some((InvKind::Inventory, data.stack_size(&d.item)?.max(tm.limits[k]) + 64.0)),
                None => None,
            };
            Target::Machine { machine: mi, inputs: vec![input] }
        };
        drill_states.push(crate::world::Drill {
            item: item(&d.item),
            status: crate::world::DRILL_WORKING,
            held: Inventory { records: vec![(item(&d.item), 0.0)], constant: false, writes: 0 },
            progress: 0.0,
            bonus: 0.0,
            mining_time: d.mining_time,
            step: d.step,
            bonus_step: d.bonus_step,
            results_placed: 0.0,
            target,
            control: if controlled { control_of(&d.id, &d.control, exact, plan)? } else { always() },
            // SuppliedBurnerEnergy: a drill that has not worked yet holds no energy
            energy: d.burner_per_tick.map(|per_tick| crate::world::SuppliedBurner { per_tick, buffer: 0.0 }),
        });
    }
    let n = inserters.len();
    let world = World {
        tick: 0,
        items: items.iter().map(|s| s.to_string()).collect(),
        containers,
        machines: machine_states,
        inserters: inserter_states,
        world_inserter_order,
        drills: drill_states,
        sched: Scheduling::new(members, channels.len(), n, &(0..n).collect::<Vec<_>>(), 0, false, false),
        belts: Belts {
            belts: belt_states,
            lanes,
            traffics,
            stocks,
            shared_lanes: vec![],
            traffic_cap: 32,
            stock_caps,
            shared_caps: vec![],
            output_belt: None,
            arm_waits: None,
        },
        disturb: vec![],
        leads: None,
        transfers: None,
        states: None,
        copies_record: None,
        drops_record: None,
        timetable: None,
        wakes: Default::default(),
    };
    let labels = Labels {
        containers: chests.iter().map(|(_, c)| (c.id.clone(), c.gives().iter().map(|i| item(i)).collect())).collect(),
        machines: machines.iter().map(|(_, m)| m.id.clone()).collect(),
        recipes: machines.iter().map(|(_, m)| m.recipe_name.clone()).collect(),
        belts: belts.iter().map(|(_, b)| b.id.clone()).collect(),
        inserters: inserters.iter().map(|a| (a.id.clone(), a.number)).collect(),
        channels,
        drills: build.drills.iter().map(|d| d.id.clone()).collect(),
        output_belt_lines: vec![],
    };
    Ok((world, labels))
}

#[cfg(test)]
mod tests {
    use serde_json::json;
    use super::*;

    const DATA: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../clock-generator/resources/data-filtered.json");
    const RADIUS: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../data/pickup-radius.json");

    #[test]
    fn configured_clock_uses_the_exact_trial_period_only_at_its_own_duration() {
        let period = crate::fraction::Fraction::of(10499999999.0, 100000000.0).unwrap();
        let configured = |w| Some(EnableControl {
            mode: "CLOCKED".into(), ranges: Some(vec![Range { start: 104.0, end: 110.0 }]),
            latency_ticks: Some(2.0), window_cycle_ticks: Some(w), decider_build_order: None,
        });
        let same = control_of("inserter:2", &configured(period.to_decimal()), Some(period), None).unwrap();
        let ControlKind::FloatClock(clock) = same.kind else { panic!("the matching noneligible pair uses float positions") };
        assert_eq!(clock.ranges, vec![(104.0, period.to_decimal())]);
        assert_eq!(clock.dark_until, 2);
        let different = control_of("inserter:2", &configured(640.0 / 3.0), Some(period), None).unwrap();
        assert!(matches!(different.kind, ControlKind::Clock { window_cycle_ticks: 640, scale: 3, .. }));
    }

    #[test]
    fn unscaled_car_clock_keeps_its_fractional_position_and_next_tick_wake() {
        let period = 356.52389205248824;
        let configured = Some(EnableControl {
            mode: "CLOCKED".into(), ranges: Some(vec![Range { start: 3.0, end: 48.0 },
                Range { start: 122.0, end: 179.0 }, Range { start: 241.0, end: 286.0 }]),
            latency_ticks: Some(2.0), window_cycle_ticks: Some(period), decider_build_order: None,
        });
        let mut control = control_of("inserter:1", &configured, None, None).unwrap();
        assert!(control.is_game_clock && control.looks_ahead && matches!(control.kind, ControlKind::FloatClock(_)));
        // Consecutive-tick decisions of the original car clock, including where flooring its period opens a tick early.
        for (tick, enabled, next) in [(0, false, false), (1, false, false), (2, false, true), (3, true, true),
            (359, false, true), (478, false, true), (597, false, true), (715, false, false), (716, false, true), (761, true, false)] {
            assert_eq!((control.enabled(tick), control.enabled_in(tick, 1)), (enabled, next), "tick {tick}");
            assert_eq!(crate::world::next_due(&mut control, tick), tick + 1);
        }
    }

    const REFUSED: &str = "Machine 1 (iron-plate): missing input inserter for 'wood'";

    /// A stone furnace making iron plates from an infinity chest of `stock`, through an inserter of `filters`, its plates
    /// taken to a second infinity chest; `fuel` the machine's fuel member
    fn furnace_config(fuel: Option<&str>, stock: &[&str], filters: Option<&[&str]>) -> Config {
        let mut machine = json!({ "id": 1, "recipe": "iron-plate", "crafting_speed": 1, "productivity": 0, "prototype": "stone-furnace" });
        if let Some(fuel) = fuel {
            machine["fuel"] = json!(fuel);
        }
        let mut feed = json!({ "id": 1, "source": { "type": "chest", "id": 1 }, "sink": { "type": "machine", "id": 1 }, "prototype": "fast-inserter" });
        if let Some(filters) = filters {
            feed["filters"] = json!(filters);
        }
        let item_filter: Vec<Value> = stock.iter().map(|item| json!({ "item_name": item, "request_count": 50 })).collect();
        config_of_value(json!({
            "setpoint": { "item": "iron-plate", "items_per_second": 0.1, "copies": 1 },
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
        machine["recipe"] = json!(recipe);
        let config = config_of_value(json!({
            "setpoint": { "item": recipe, "items_per_second": 1, "copies": 1 },
            "machines": [machine], "inserters": [], "belts": []
        })).unwrap();
        let data = game_data();
        let radius = RadiusTable::parse(&std::fs::read_to_string(RADIUS).unwrap()).unwrap();
        let build = build_of(&config, &data).unwrap();
        world_of(&build, &data, &radius, false).unwrap().0
    }

    #[test]
    fn a_full_stack_of_plastic_still_allows_the_coal_hand_at_69_but_blocks_at_73() {
        let mut world = machine_for_acceptance("plastic-bar", json!({"crafting_speed": 61.5, "productivity": 300}));
        let machine = &mut world.machines[0];
        assert_eq!(world.items[machine.output_item], "plastic-bar");
        assert_eq!((machine.output_stack_size, machine.ingredients_blocked_at), (100.0, 146.0));
        let coal = world.items.iter().position(|item| item == "coal").unwrap();
        let slot = machine.slot_of(coal);
        machine.inventory.set(machine.output_item, 100.0);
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
        assert_eq!(world.items[nutrients], "nutrients");
        assert_eq!(machine.ingredients_blocked_at, 14.0);
        let slot = machine.slot_of(nutrients);
        machine.fuel_inventory.set(nutrients, limit);
        machine.inventory.set(machine.output_item, 13.0);
        assert!(!machine.blocked_at(slot));
        machine.inventory.set(machine.output_item, 14.0);
        assert!(machine.blocked_at(slot));
        machine.fuel_inventory.set(nutrients, limit - 1.0);
        assert!(!machine.blocked_at(slot));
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
        let radius = RadiusTable::parse(&std::fs::read_to_string(RADIUS).unwrap()).unwrap();
        let (mut world, labels) = world_of(&build_of(&config, &data).unwrap(), &data, &radius, false).unwrap();
        let arm = labels.inserters.iter().position(|(_, n)| *n == 1).unwrap();
        let pack = world.items.iter().position(|i| i == "electromagnetic-science-pack").unwrap();
        let accumulator = world.items.iter().position(|i| i == "accumulator").unwrap();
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
        assert_eq!(value["events"], json!([
            ["inserter:1", "drop", 1.0, 3.0, "electromagnetic-science-pack"],
            ["inserter:1", "drop", 2.0, 7.0, "electromagnetic-science-pack"],
            ["inserter:1", "pickup", 3.0, 4.0, "accumulator"]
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
            ["machine:1", "produce", 1.0, 9.0, "electromagnetic-science-pack"]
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
        assert_eq!(world.items[nutrients], "nutrients");
        let ids = ["machine:1".to_owned()];
        let put = |world: &mut World, items, energy| {
            world.machines[0].fuel_inventory.set(nutrients, items);
            world.machines[0].burner.as_mut().unwrap().energy_remaining_mj = energy;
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
        let radius = RadiusTable::parse(&std::fs::read_to_string(RADIUS).expect("the radius table"))?;
        let build = build_of(&furnace_config(fuel, stock, filters), &data)?;
        let burned = build.machines[0].1.burner.as_ref().expect("a burner").item.clone();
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

    #[test]
    fn a_direct_coal_drop_does_not_compete_with_inserted_solid_fuel() {
        let mut config = furnace_config(None, &["iron-ore", "solid-fuel"], None);
        config.drills = Some(serde_json::from_value(json!({"configs": [{
            "id": 1, "type": "electric-mining-drill", "mined_item_name": "coal", "speed_bonus": 0, "productivity": 0, "target": {"type": "machine", "id": 1}
        }]})).unwrap());
        let data = game_data();
        let machine = machine_of(&data, &config.machines[0], |item| fuel_reaches_machine(&config, &data, 1, item)).unwrap();
        assert_eq!(machine.burner.unwrap().item, "solid-fuel");
    }

    #[test]
    fn a_chest_needs_stock_behind_a_slot_or_inserter_filter() {
        let data = game_data();
        for (slots, filters) in [(json!([{"slot": 1, "item": "wood"}]), json!([])), (json!([]), json!(["wood"]))] {
            let mut config = furnace_config(None, &["iron-ore"], None);
            config.chests.as_mut().unwrap().push(serde_json::from_value(json!({
                "id": 3, "type": "car", "contents": [{"slot": 2, "item": "coal", "count": 10}], "slot_filters": slots
            })).unwrap());
            config.inserters.extend(serde_json::from_value::<Vec<InserterConfig>>(json!([
                {"id": 3, "source": {"type": "chest", "id": 3}, "sink": {"type": "machine", "id": 1}},
                {"id": 4, "source": {"type": "chest", "id": 1}, "sink": {"type": "chest", "id": 3}, "filters": filters}
            ])).unwrap());
            let machine = machine_of(&data, &config.machines[0], |item| fuel_reaches_machine(&config, &data, 1, item)).unwrap();
            assert_eq!(machine.burner.unwrap().item, "coal");
        }
    }

    /// A later copy's furnace burns what its twin in the config burns, as TypeScript gives a copy's entry its twin's fuel:
    /// here a part copy that holds the furnace and its ore inserter but not the inserter of the coal chest
    #[test]
    fn a_later_copy_burns_the_fuel_of_its_twin() {
        let config = json!({
            "setpoint": { "item": "iron-plate", "items_per_second": 0.1, "copies": 1.5 },
            "machines": [{ "id": 1, "recipe": "iron-plate", "crafting_speed": 1, "productivity": 0, "prototype": "stone-furnace" }],
            "belts": [],
            "chests": [
                { "type": "infinity-chest", "id": 1, "item_filter": [{ "item_name": "iron-ore", "request_count": 100 }] },
                { "type": "infinity-chest", "id": 2, "item_filter": [], "remove_unfiltered_items": true },
                { "type": "infinity-chest", "id": 3, "item_filter": [{ "item_name": "coal", "request_count": 50 }] },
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
        let burned: Vec<(u64, &str)> = build.machines.iter().map(|(id, m)| (*id, m.burner.as_ref().expect("a burner").item.as_str())).collect();
        assert_eq!(burned, [(1, "coal"), (100_001, "coal")]);
    }

    /// A machine that names its fuel burns it, whatever the build supplies: named wood beside the chest's coal is refused
    /// with the missing inserter, as before, and named coal is built
    #[test]
    fn a_burner_that_names_its_fuel_burns_it() {
        assert_eq!(furnace_fuel(Some("wood"), &["iron-ore", "coal"], None), Err(REFUSED.to_string()));
        assert_eq!(furnace_fuel(Some("coal"), &["iron-ore", "coal", "wood"], None), Ok("coal".to_string()));
    }
}
