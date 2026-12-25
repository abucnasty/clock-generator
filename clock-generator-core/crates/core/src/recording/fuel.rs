//! The fuel each burner machine held over the span (crafting/explain/fuel-view.ts `FuelLevelRecorder`, `seriesOf` and
//! `fewestTicksToBurn`), kept where the run asks for it: the option `fuel_levels` and the member `fuel_levels`
//! (`run::Members::fuel_levels`). A burner's fuel is the items in its fuel slot plus what is left of the burning one.
#![forbid(unsafe_code)]

use crate::serialization::json_numbers::{serialize_number, serialize_numbers, serialize_optional_number};
use crate::world::{Machine, World};

/// fuel-view.ts MAX_FUEL_LEVEL_SAMPLES: most samples a series is cut down to
const MAX_FUEL_LEVEL_SAMPLES: f64 = 480.0;
/// fuel-view.ts FUEL_EPSILON: absorbs floating point drift in the energy left of the burning item
const FUEL_EPSILON: f64 = 1e-6;

/// A burner's fuel slot at a tick: the items in the slot and the joules left of the burning item; None for an electric machine
pub fn fuel_reading(m: &Machine) -> Option<(f64, f64)> {
    let b = m.burner.as_ref()?;
    Some((m.fuel_inventory.get(b.fuel_item), b.energy_remaining_j))
}

/// `FuelLevelRecorder.levelOf`: the slot's items plus the burning item's share left, in items
fn level_of(m: &Machine) -> Option<f64> {
    let b = m.burner.as_ref()?;
    let (items, remaining) = fuel_reading(m)?;
    Some(items + remaining / b.fuel_value_j)
}

/// The recorder (`FuelLevelRecorder`): each burner machine of the World in its order, its insertion limit and its
/// level before the span (`levels[0]`) and after each tick of it
pub struct FuelLevels {
    machines: Vec<(usize, f64, Vec<f64>)>,
}

impl FuelLevels {
    /// Made where the stock recorder is made, before the span's first tick
    pub fn of(world: &World) -> FuelLevels {
        let machines = world
            .machines
            .iter()
            .enumerate()
            .filter_map(|(k, m)| Some((k, m.burner.as_ref()?.fuel_limit, vec![level_of(m)?])))
            .collect();
        FuelLevels { machines }
    }

    /// After a tick of the span
    pub fn record(&mut self, world: &World) {
        for (k, _, levels) in &mut self.machines {
            levels.push(level_of(&world.machines[*k]).expect("a burner machine"));
        }
    }

    /// The series of every burner machine (`series`), named by the config's machine ids
    pub fn series(&self, machine_ids: &[String]) -> Vec<Series> {
        self.machines.iter().map(|(k, limit, levels)| series_of(&machine_ids[*k], levels, *limit)).collect()
    }
}

/// `FuelLevelSeries`: the fuel a burner machine held over a run, in items
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct Series {
    pub machine_id: String,
    #[serde(serialize_with = "serialize_number")]
    pub machine_number: f64,
    /// Ticks of the run each entry of `min` and `max` covers
    #[serde(serialize_with = "serialize_number")]
    pub ticks_per_sample: f64,
    #[serde(serialize_with = "serialize_numbers")]
    pub min: Vec<f64>,
    #[serde(serialize_with = "serialize_numbers")]
    pub max: Vec<f64>,
    #[serde(serialize_with = "serialize_number")]
    pub start_level: f64,
    #[serde(serialize_with = "serialize_number")]
    pub end_level: f64,
    #[serde(serialize_with = "serialize_number")]
    pub min_level: f64,
    #[serde(serialize_with = "serialize_number")]
    pub max_level: f64,
    /// Fuel items put into the slot over the run
    #[serde(serialize_with = "serialize_number")]
    pub inserted: f64,
    /// Fuel items burned over the run
    #[serde(serialize_with = "serialize_number")]
    pub burned: f64,
    /// Ticks the machine had no fuel at all
    #[serde(serialize_with = "serialize_number")]
    pub empty_ticks: f64,
    /// First tick the machine had no fuel at all; None (null) when it always had some
    #[serde(serialize_with = "serialize_optional_number")]
    pub first_empty_tick: Option<f64>,
    /// The fewest ticks in which the machine burned its insertion limit's items; None (null) when it never did
    #[serde(serialize_with = "serialize_optional_number")]
    pub limit_lasts_ticks: Option<f64>,
}

/// `fewestTicksToBurn`: the fewest ticks in which `items` of fuel were burned, over every stretch of a run
pub fn fewest_ticks_to_burn(burned_per_tick: &[f64], items: f64) -> Option<f64> {
    let n = burned_per_tick.len();
    let mut fewest: Option<f64> = None;
    let mut end = 0;
    let mut burned = 0.0;
    for start in 0..n {
        while end < n && burned <= items + FUEL_EPSILON {
            burned += burned_per_tick[end];
            end += 1;
        }
        if burned <= items + FUEL_EPSILON {
            break;
        }
        // the tick that took it over is not one the fuel lasted
        let lasted = (end - start - 1) as f64;
        fewest = Some(fewest.map_or(lasted, |f| libm::fminimum(f, lasted)));
        burned -= burned_per_tick[start];
    }
    fewest
}

/// `seriesOf`: `levels[0]` is the fuel before the run, `levels[n]` after its n-th tick
fn series_of(machine_id: &str, levels: &[f64], insertion_limit: f64) -> Series {
    let ticks = levels.len() - 1;
    let ticks_per_sample = libm::fmaximum(1.0, (ticks as f64 / MAX_FUEL_LEVEL_SAMPLES).ceil());
    let round = |level: f64| (level * 100.0).round() / 100.0;
    let mut min: Vec<f64> = Vec::new();
    let mut max: Vec<f64> = Vec::new();
    let mut inserted = 0.0;
    let mut burned_per_tick: Vec<f64> = Vec::with_capacity(ticks);
    let mut empty_ticks = 0.0;
    let mut first_empty_tick: Option<f64> = None;
    let mut min_level = levels[0];
    let mut max_level = levels[0];
    for tick in 1..=ticks {
        let level = levels[tick];
        // a machine burns less than an item a tick, so a rise is the hand dropped in that tick less what was burned
        let rise = level - levels[tick - 1];
        let inserted_now = if rise > FUEL_EPSILON { (rise - FUEL_EPSILON).ceil() } else { 0.0 };
        inserted += inserted_now;
        burned_per_tick.push(libm::fmaximum(0.0, inserted_now - rise));
        if level <= FUEL_EPSILON {
            empty_ticks += 1.0;
            first_empty_tick.get_or_insert((tick - 1) as f64);
        }
        min_level = libm::fminimum(min_level, level);
        max_level = libm::fmaximum(max_level, level);
        let at = ((tick - 1) as f64 / ticks_per_sample).floor() as usize;
        // a sample starts from the fuel it began with, so a hand dropped in it shows as a step
        let before = if (tick - 1) as f64 % ticks_per_sample == 0.0 { levels[tick - 1] } else { level };
        if at == min.len() {
            min.push(f64::INFINITY);
            max.push(f64::NEG_INFINITY);
        }
        min[at] = libm::fminimum(libm::fminimum(min[at], level), before);
        max[at] = libm::fmaximum(libm::fmaximum(max[at], level), before);
    }
    let number = machine_id.rsplit_once(':').and_then(|(_, n)| n.parse::<f64>().ok()).unwrap_or(f64::NAN);
    Series {
        machine_id: machine_id.to_string(),
        machine_number: number,
        ticks_per_sample,
        min: min.into_iter().map(round).collect(),
        max: max.into_iter().map(round).collect(),
        start_level: round(levels[0]),
        end_level: round(levels[ticks]),
        min_level: round(min_level),
        max_level: round(max_level),
        inserted,
        burned: levels[0] + inserted - levels[ticks],
        empty_ticks,
        first_empty_tick,
        limit_lasts_ticks: fewest_ticks_to_burn(&burned_per_tick, insertion_limit),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fuel_series_serializes_number_markers_and_nulls_in_their_fields() {
        let mut series = series_of("machine:7", &[1.0, 1.0], 5.0);
        series.end_level = -0.0;
        series.min = vec![0.0, f64::NEG_INFINITY, f64::NAN];
        series.limit_lasts_ticks = Some(f64::INFINITY);
        let value = serde_json::to_value(series).unwrap();
        assert_eq!(value["end_level"], serde_json::json!({"~": "-0"}));
        assert_eq!(value["min"], serde_json::json!([0.0, {"~": "-Inf"}, {"~": "NaN"}]));
        assert_eq!(value["limit_lasts_ticks"], serde_json::json!({"~": "+Inf"}));
        assert_eq!(value.get("first_empty_tick"), Some(&serde_json::Value::Null));
    }

    // mirrored from src/crafting/explain/fuel-view.test.ts ("fewestTicksToBurn")
    #[test]
    fn fewest_ticks_to_burn_as_the_typescript() {
        assert_eq!(fewest_ticks_to_burn(&[0.5, 0.5, 0.5, 0.5], 1.0), Some(2.0));
        assert_eq!(fewest_ticks_to_burn(&[0.1, 0.1], 5.0), None);
        assert_eq!(fewest_ticks_to_burn(&[0.0, 1.0, 1.0, 0.0, 0.0, 1.0], 1.0), Some(1.0));
        assert_eq!(fewest_ticks_to_burn(&[], 1.0), None);
    }

    #[test]
    fn a_series_steps_at_a_dropped_hand_and_counts_the_empty_ticks() {
        // 2 items, burned down to empty over two ticks, then a hand of 3 dropped
        let s = series_of("machine:7", &[2.0, 1.0, 0.0, 3.0], 5.0);
        assert_eq!(s.machine_id, "machine:7");
        assert_eq!(s.machine_number, 7.0);
        assert_eq!(s.ticks_per_sample, 1.0);
        assert_eq!(s.min, vec![1.0, 0.0, 0.0]);
        assert_eq!(s.max, vec![2.0, 1.0, 3.0]);
        assert_eq!((s.start_level, s.end_level, s.min_level, s.max_level), (2.0, 3.0, 0.0, 3.0));
        assert_eq!((s.inserted, s.burned, s.empty_ticks), (3.0, 2.0, 1.0));
        assert_eq!(s.first_empty_tick, Some(1.0));
        assert_eq!(s.limit_lasts_ticks, None);
    }

    #[test]
    fn a_long_series_is_cut_to_at_most_480_samples() {
        let levels: Vec<f64> = (0..=1000).map(|t| 10.0 - t as f64 / 200.0).collect();
        let s = series_of("machine:1", &levels, 1.0);
        assert_eq!(s.ticks_per_sample, 3.0);
        assert_eq!(s.min.len(), 334);
        assert_eq!(s.limit_lasts_ticks, Some(200.0));
    }
}
