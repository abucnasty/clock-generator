//! The configuration as supplied by the caller.
use crate::contracts::output_lines::OutputLines;
use crate::game_data::item_key;
use crate::serialization::OrderedJsonValue;
use serde::{Deserialize, Deserializer, de};
use serde_json::Value;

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
    /// The output belt (`OutputBeltSchema`): fromConfig does not read it; a run puts it in (build/output_belt.rs)
    pub output_belt: Option<OrderedJsonValue>,
    /// The output lines the import reads from the blueprint (`OutputLinesSchema`, contracts/output_lines.rs): decoded and
    /// refused beside `output_belt`; no run reads it yet
    pub output_lines: Option<OutputLines>,
    pub fluid_topology: Option<Value>,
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
    // The supplied speed already includes machine quality.
    pub quality: Option<String>,
    pub recipe_quality: Option<String>,
    pub use_recipe_quality: Option<bool>,
    pub position: Option<Value>,
    pub direction: Option<u8>,
    pub mirror: Option<bool>,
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
    /// The lane by its place in the belt's lanes, 1 or 2; none for an either-lane drop (the belt lists the item on lane
    /// 1 and leaves lane 2 empty, `either_lane_rules`), which lands on lane 1's traffic
    pub lane: Option<u8>,
    pub position: f64,
    /// Downstream edge of a straight last tile, in the same lane coordinates as the drop position
    pub front_end_position: Option<f64>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BeltPathPosition {
    #[serde(rename = "1")]
    pub lane_1: Option<f64>,
    #[serde(rename = "2")]
    pub lane_2: Option<f64>,
}

#[derive(Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct SplitterFeed {
    pub inserter: u64,
    pub belt: u64,
    pub lane: usize,
    pub item: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct End {
    pub id: u64,
    #[serde(rename = "type")]
    pub kind: String,
    pub near_lane: Option<u8>,
    pub pickup_layout: Option<String>,
    pub pickup_lane_lines: Option<Vec<u8>>,
    #[serde(default)]
    pub splitter_feeds: Vec<SplitterFeed>,
    pub pickup_length: Option<f64>,
    /// Pickup midpoints used by the host's shared-lane layout.
    pub path_position: Option<BeltPathPosition>,
    pub front_end_supply: Option<String>,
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
    /// "machine", "chest" or "belt"
    #[serde(rename = "type")]
    pub kind: String,
    pub id: u64,
    /// Items added to the larger of the stack and the machine's input limit.
    #[serde(default, deserialize_with = "drill_stop_margin")]
    pub stop_margin: Option<f64>,
    pub drop: Option<DrillBeltDrop>,
}

#[derive(Deserialize, Clone, Copy)]
#[serde(deny_unknown_fields)]
pub struct DrillBeltDrop {
    pub kind: Option<DrillDropKind>,
    pub lane: Option<u8>,
    pub tile: Option<u64>,
    pub front_end_position: Option<f64>,
}

#[derive(Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum DrillDropKind {
    SideStraight,
    #[serde(other)]
    Unsupported,
}

fn drill_stop_margin<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Option<f64>, D::Error> {
    let margin = f64::deserialize(deserializer)?;
    if margin.fract() == 0.0 && (0.0..=9_007_199_254_740_991.0).contains(&margin) {
        Ok(Some(margin))
    } else {
        Err(de::Error::custom("a drill's stop_margin must be a nonnegative whole number of items"))
    }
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
    let mut config: Config = input.decode().map_err(|e| format!("config member: {e}"))?;
    normalize_item_keys(&mut config)?;
    for drill in config.drills.iter().flat_map(|drills| &drills.configs) {
        if drill.target.stop_margin.is_some() && drill.target.kind != "machine" {
            return Err(format!("drill:{}: stop_margin requires a machine target", drill.id));
        }
    }
    super::drill_belt::check(&config)?;
    if let Some(lines) = &config.output_lines {
        if config.output_belt.is_some() {
            return Err("The config states output_belt and output_lines. A config states one of them: output_lines is what the import reads from \
                the blueprint, output_belt is written by hand. Remove one."
                .into());
        }
        lines.decoded()?;
    }
    Ok(config)
}

fn normalize_item_keys(config: &mut Config) -> Res<()> {
    fn value(item: &mut Value) -> Res<()> {
        if let Value::String(key) = item {
            item_key::normalize(key)?;
        }
        Ok(())
    }

    fn entries(list: &mut OrderedJsonValue, member: &str) -> Res<()> {
        if let OrderedJsonValue::Array(entries) = list {
            for entry in entries {
                if let OrderedJsonValue::Object(object) = entry {
                    if let Some((_, OrderedJsonValue::Scalar(item))) = object.0.iter_mut().find(|(key, _)| key == member) {
                        value(item)?;
                    }
                }
            }
        }
        Ok(())
    }

    if let Some(item) = config.setpoint.get_mut("item") {
        value(item)?;
    }
    for fuel in config.machines.iter_mut().filter_map(|machine| machine.fuel.as_mut()) {
        item_key::normalize(fuel)?;
    }
    for filter in config.inserters.iter_mut().flat_map(|arm| arm.filters.iter_mut().flatten()) {
        item_key::normalize(filter)?;
    }
    for lane in config.belts.iter_mut().flat_map(|belt| &mut belt.lanes) {
        item_key::normalize(&mut lane.ingredient)?;
    }
    for chest in config.chests.iter_mut().flatten() {
        match &mut chest.item_filter {
            Some(OrderedJsonValue::Scalar(item)) => value(item)?,
            Some(filters) => entries(filters, "item_name")?,
            None => {}
        }
        for list in [&mut chest.slot_filters, &mut chest.contents].into_iter().flatten() {
            entries(list, "item")?;
        }
    }
    Ok(())
}

#[cfg(test)]
pub fn config_of_value(value: Value) -> Res<Config> {
    config_of_input(&serde_json::from_value(value).expect("a JSON value"))
}

#[cfg(test)]
mod format_two_tests {
    use super::*;
    use serde_json::json;

    fn build(item: Value, first_lane: Value) -> Value {
        json!({
            "setpoint": {"item": item, "items_per_second": 1, "copies": 1},
            "machines": [],
            "inserters": [],
            "belts": [{"id": 1, "type": "turbo-transport-belt",
                "lanes": [first_lane, {"stack_size": 4, "ingredient": null}]}]
        })
    }

    #[test]
    fn rejects_encoded_item_names() {
        let normal_plate = json!({"name": "iron-plate"});
        for legacy in [json!("iron-ore/uncommon"), json!({"name": "iron-ore/uncommon"})] {
            assert!(config_of_value(build(legacy.clone(), json!({"stack_size": 4}))).is_err());
            assert!(config_of_value(build(
                normal_plate.clone(),
                json!({"stack_size": 4, "ingredient": legacy}),
            )).is_err());
        }
    }

    #[test]
    fn defaults_quality_and_serializes_it() {
        let config = config_of_value(build(
            json!({"name": "iron-plate"}),
            json!({"stack_size": 4, "ingredient": {"name": "iron-plate"}}),
        )).unwrap();
        let normal_plate = json!({"name": "iron-plate", "quality": "normal"});
        assert_eq!(serde_json::to_value(config.belts[0].lanes[0].ingredient.clone()).unwrap(), normal_plate);
    }

    #[test]
    fn uses_null_for_empty_lanes() {
        let plate = json!({"name": "iron-plate", "quality": "normal"});
        for lane in [json!({"stack_size": 4}), json!({"stack_size": 4, "ingredient": null})] {
            let config = config_of_value(build(plate.clone(), lane)).unwrap();
            assert_eq!(serde_json::to_value(config.belts[0].lanes[0].ingredient.clone()).unwrap(), Value::Null);
        }
        assert!(config_of_value(build(plate, json!({"stack_size": 4, "ingredient": ""}))).is_err());
    }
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
