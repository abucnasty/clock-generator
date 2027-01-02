//! Export belts (crafting/trial/export-delivery.ts): the belt lanes with a consumption rate, which consumers outside the build
//! empty, and whether the inserters that fill them delivered that rate: over a window cycle from the final history
//! (`checkOutput`), over bins from the fillers' drops (the loss trials).
#![forbid(unsafe_code)]

use crate::serialization::json_numbers::{serialize_number, serialize_numbers};
use crate::plan::PlanBuild;
use crate::world::World;
use crate::{ItemRef, Quality, RecipeRef};
use serde_json::Value;

/// `LCM_STABILITY_TOLERANCE`, for one window cycle: an item
const TOLERANCE: f64 = 1.0;

/// `PROVEN_CYCLE_TOLERANCE` (export-delivery.ts), in items: what floating point sums can be off
const PROVEN_CYCLE_TOLERANCE: f64 = 1e-6;

/// `ExportedItem`: a belt with a consumption of an item, and the inserters that fill it with the item
#[derive(Debug, Clone, PartialEq)]
pub struct Exported {
    pub belt_number: f64,
    pub item: ItemRef,
    /// The consumption rates of the belt's lanes of the item, summed in lane order
    pub items_per_second: f64,
    /// The fillers' keys ("inserter:16"), in the registry's (the config's) order
    pub fillers: Vec<String>,
    pub filler_numbers: Vec<f64>,
    /// The largest hand of the item in the fillers, at least 1
    pub hand: f64,
}

/// `ExportShortfall`
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct Shortfall {
    #[serde(serialize_with = "serialize_number")]
    pub belt_id: f64,
    pub item: ItemRef,
    pub item_label: String,
    #[serde(serialize_with = "serialize_number")]
    pub expected_per_second: f64,
    #[serde(serialize_with = "serialize_number")]
    pub delivered_per_second: f64,
    #[serde(serialize_with = "serialize_numbers")]
    pub inserter_ids: Vec<f64>,
}

fn number_of(key: &str) -> f64 {
    key.rsplit(':').next().and_then(|n| n.parse().ok()).unwrap_or(f64::NAN)
}

/// `exportedItemsOf(registry, output_inserter_ids, target)`: per belt in the config's order, per item in the order its lanes
/// first carry it (`if (lane.consumption_per_second)`: none or 0 is no consumption); a belt item none fills is left
/// out, and so is the target that an output inserter puts there
pub fn exported_items(b: &PlanBuild, output_ids: &[String], target: Option<&ItemRef>) -> Vec<Exported> {
    let mut out = Vec::new();
    for (belt, lanes) in &b.belt_lane_exports {
        let mut rates: Vec<(ItemRef, f64)> = Vec::new();
        for (item, consumption) in lanes {
            let (Some(item), Some(c)) = (item, consumption.filter(|c| *c != 0.0 && !c.is_nan())) else { continue };
            match rates.iter_mut().find(|(i, _)| i == item) {
                Some(r) => r.1 += c,
                None => rates.push((item.clone(), 0.0 + c)),
            }
        }
        for (item, items_per_second) in rates {
            let fillers: Vec<&crate::plan::PlanInserter> = b.inserters.iter().filter(|a| a.sink == *belt && a.items.contains(&item)).collect();
            if fillers.is_empty() || target == Some(&item) && fillers.iter().any(|a| output_ids.contains(&a.key)) {
                continue;
            }
            let hand = fillers.iter().fold(1.0, |m, a| libm::fmaximum(m, a.hand_for(&item)));
            out.push(Exported {
                belt_number: number_of(belt),
                item,
                items_per_second,
                fillers: fillers.iter().map(|a| a.key.clone()).collect(),
                filler_numbers: fillers.iter().map(|a| number_of(&a.key)).collect(),
                hand,
            });
        }
    }
    out
}

/// `itemNameInSentence`: the data's English name of the item (`names.item`), else the id with dashes as spaces and its
/// first letter in lower case. The quality precedes the name when it is above normal.
pub fn item_label(data: &Value, item: &ItemRef) -> String {
    let id = &item.name;
    let name = match data["names"]["item"].get(id).and_then(Value::as_str) {
        Some(n) => n.to_string(),
        None => {
            let words = id.replace('-', " ");
            let mut c = words.chars();
            c.next().map_or(String::new(), |f| f.to_uppercase().collect::<String>() + c.as_str())
        }
    };
    let mut c = name.chars();
    let words = c.next().map_or(String::new(), |f| f.to_lowercase().collect::<String>() + c.as_str());
    match item.quality {
        Quality::Normal => words,
        quality => format!("{} {words}", quality.as_str()),
    }
}

pub(crate) fn item_label_in_error(data: &Value, item: &ItemRef) -> String {
    let name = data["names"]["item"].get(&item.name).and_then(Value::as_str).unwrap_or(&item.name);
    format!("Item \"{name}\" ({} quality)", item.quality.as_str())
}

pub(crate) fn recipe_label_in_error(data: &Value, recipe: &RecipeRef) -> String {
    if recipe.name.is_empty() {
        return "A recipe with no name".to_owned();
    }
    let names = &data["names"];
    let name = names["recipe"].get(&recipe.name).and_then(Value::as_str)
        .or_else(|| names["item"].get(&recipe.name).and_then(Value::as_str)).unwrap_or(&recipe.name);
    format!("Recipe \"{name}\" ({} quality)", recipe.quality.as_str())
}

/// An export the loss trials watch (`WatchedExport`): its item's label made once, and its fillers' places in the World's
/// inserters (`inserter_states.get(id) ?? []`: a filler the World has not is left out)
#[derive(Debug, Clone, PartialEq)]
pub struct Watched {
    pub exported: Exported,
    pub label: String,
    pub fillers: Vec<usize>,
    /// The item's place in the World's items
    item: usize,
}

impl Watched {
    /// What its fillers have dropped of the item so far
    pub(super) fn dropped(&self, world: &World) -> f64 {
        self.fillers.iter().fold(0.0, |sum, &k| sum + world.inserters[k].dropped_of(self.item))
    }
}

pub fn watched(data: &Value, exported: Vec<Exported>, labels: &crate::config::Labels, items: &[ItemRef]) -> Vec<Watched> {
    exported
        .into_iter()
        .map(|e| Watched {
            label: item_label(data, &e.item),
            fillers: e.fillers.iter().filter_map(|id| labels.inserters.iter().position(|(l, _)| l == id)).collect(),
            item: items.iter().position(|i| *i == e.item).expect("an item an inserter of the build carries"),
            exported: e,
        })
        .collect()
}

fn shortfall_of(data: &Value, e: &Exported, delivered_per_second: f64) -> Shortfall {
    shortfall_labelled(item_label(data, &e.item), e, delivered_per_second)
}

fn shortfall_labelled(item_label: String, e: &Exported, delivered_per_second: f64) -> Shortfall {
    Shortfall {
        belt_id: e.belt_number,
        item: e.item.clone(),
        item_label,
        expected_per_second: e.items_per_second,
        delivered_per_second,
        inserter_ids: e.filler_numbers.clone(),
    }
}

/// `exportShortfallsOfWindowCycle` with `LCM_STABILITY_TOLERANCE`: `moved(filler, item)` the items of the final history
pub fn shortfalls_of_window_cycle(data: &Value, exported: &[Exported], moved: impl Fn(&str, &ItemRef) -> f64, window_cycle_ticks: f64) -> Vec<Shortfall> {
    let mut short = Vec::new();
    for e in exported {
        let delivered = e.fillers.iter().fold(0.0, |sum, id| sum + moved(id, &e.item));
        let expected = e.items_per_second * window_cycle_ticks / 60.0;
        if expected - delivered > TOLERANCE {
            short.push(shortfall_of(data, e, delivered * 60.0 / window_cycle_ticks));
        }
    }
    short
}

/// `exportShortfallOfBins`: short if a bin is more than a hand under, or the bins as a whole more than a hand under
/// (more than rounding where `proven`)
pub fn shortfall_of_bins(w: &Watched, delivered: &[f64], bin_ticks: f64, proven: bool) -> Option<Shortfall> {
    let e = &w.exported;
    let expected_per_bin = e.items_per_second * bin_ticks / 60.0;
    let total = delivered.iter().fold(0.0, |sum, items| sum + items);
    let bin_short = delivered.iter().any(|items| expected_per_bin - items > e.hand);
    let total_short = expected_per_bin * delivered.len() as f64 - total > if proven { PROVEN_CYCLE_TOLERANCE } else { e.hand };
    (bin_short || total_short).then(|| shortfall_labelled(w.label.clone(), e, total * 60.0 / (bin_ticks * delivered.len() as f64)))
}

#[cfg(test)]
mod item_label_tests {
    use super::{item_label, ItemRef, Quality};
    use serde_json::json;

    #[test]
    fn names_a_qualified_item_with_its_quality_first() {
        let data = json!({"names": {"item": {"iron-plate": "Iron plate"}}});
        assert_eq!(item_label(&data, &ItemRef::normal("iron-plate")), "iron plate");
        assert_eq!(item_label(&data, &ItemRef { name: "iron-plate".into(), quality: Quality::Uncommon }), "uncommon iron plate");
        assert_eq!(item_label(&data, &ItemRef::normal("iron-plate")), "iron plate");
        assert_eq!(item_label(&data, &ItemRef { name: "steel-plate".into(), quality: Quality::Rare }), "rare steel plate");
    }
}
