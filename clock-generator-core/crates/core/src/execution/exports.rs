//! The products that leave on belts (crafting/trial/export-delivery.ts): each product after the first, with its output belts,
//! whose lanes consumers outside the build empty, and whether those belts got that rate: what the fillers dropped less what the
//! takers took back off them, over a window cycle from the recorded transfers (`checkOutput`), over bins (the loss trials).
#![forbid(unsafe_code)]

use crate::serialization::json_numbers::{serialize_number, serialize_numbers};
use crate::copies::COPY_NUMBER_STRIDE;
use crate::fraction::Fraction;
use crate::plan::{PlanBuild, PlanInserter};
use crate::world::World;
use crate::{ItemRef, Quality, RecipeRef};
use serde_json::Value;

/// `LCM_STABILITY_TOLERANCE`, for one window cycle: an item
const TOLERANCE: f64 = 1.0;

/// `PROVEN_CYCLE_TOLERANCE` (export-delivery.ts), in items: what floating point sums can be off
const PROVEN_CYCLE_TOLERANCE: f64 = 1e-6;

/// `ExportedProduct`: a product of one copy, its output belts, and the inserters that fill them and take it back off them
#[derive(Debug, Clone, PartialEq)]
pub struct Exported {
    pub item: ItemRef,
    /// The rate of its lanes on its output belts, summed as exact fractions: of one copy, or of every copy whose fillers drop
    /// onto a belt that copies share
    pub items_per_second: f64,
    /// Its output belts, by number, in the config's order
    pub belt_numbers: Vec<f64>,
    /// The fillers' keys ("inserter:16"), in the registry's (the config's) order
    pub fillers: Vec<String>,
    pub filler_numbers: Vec<f64>,
    /// The takers' keys: the inserters that take the item off an output belt, directly or through a splitter
    pub takers: Vec<String>,
    pub taker_numbers: Vec<f64>,
    /// The largest hand of the item in the fillers and the takers, at least 1
    pub hand: f64,
}

/// `ExportShortfall`
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct Shortfall {
    /// The first output belt
    #[serde(serialize_with = "serialize_number")]
    pub belt_id: f64,
    /// Every output belt, only where there is more than one
    #[serde(skip_serializing_if = "Option::is_none", serialize_with = "serialize_some_numbers")]
    pub belt_ids: Option<Vec<f64>>,
    pub item: ItemRef,
    pub item_label: String,
    #[serde(serialize_with = "serialize_number")]
    pub expected_per_second: f64,
    #[serde(serialize_with = "serialize_number")]
    pub delivered_per_second: f64,
    #[serde(serialize_with = "serialize_numbers")]
    pub inserter_ids: Vec<f64>,
    /// The takers, only where there are some
    #[serde(skip_serializing_if = "Option::is_none", serialize_with = "serialize_some_numbers")]
    pub taker_ids: Option<Vec<f64>>,
}

fn serialize_some_numbers<S: serde::Serializer>(values: &Option<Vec<f64>>, s: S) -> Result<S::Ok, S::Error> {
    serialize_numbers(values.as_deref().unwrap_or(&[]), s)
}

fn number_of(key: &str) -> f64 {
    key.rsplit(':').next().and_then(|n| n.parse().ok()).unwrap_or(f64::NAN)
}

/// The copy an entity belongs to in a run of the copies: 0 for the config's own
fn copy_of(key: &str) -> u64 {
    key.rsplit(':').next().and_then(|n| n.parse::<u64>().ok()).map_or(0, |n| n / COPY_NUMBER_STRIDE)
}

/// `exportedProductsOf` (`setpointsOf`): per item, in the order of the first belt that it leaves on, the belts where a lane of
/// it has a rate (none, 0 or NaN is none) and an inserter drops it. The setpoint's item counted as made is left out. In a run
/// of the copies (`of_copies`) each copy's belts are an entry of their own, so that a copy with too much hides no short one;
/// in any other run an entity's number says nothing of a copy, however high it is.
pub fn exported_items(b: &PlanBuild, of_copies: bool) -> Result<Vec<Exported>, String> {
    let carries = |a: &PlanInserter, item: &ItemRef| a.items.contains(item);
    let copy_of = |key: &str| if of_copies { copy_of(key) } else { 0 };
    let mut groups: Vec<(ItemRef, u64, Fraction, Vec<&String>)> = Vec::new();
    for (belt, lanes) in &b.belt_lane_exports {
        for (item, consumption) in lanes {
            let (Some(item), Some(c)) = (item, consumption.filter(|c| *c != 0.0 && !c.is_nan())) else { continue };
            if b.made_target.as_ref() == Some(item) || !b.inserters.iter().any(|a| a.sink == *belt && carries(a, item)) {
                continue;
            }
            let rate = Fraction::of_lane_rate(c)?;
            let copy = copy_of(belt);
            match groups.iter_mut().find(|(i, k, _, _)| i == item && *k == copy) {
                Some((_, _, sum, belts)) => {
                    *sum = sum.add(&rate)?;
                    if !belts.contains(&belt) { belts.push(belt); }
                }
                None => groups.push((item.clone(), copy, rate, vec![belt])),
            }
        }
    }
    groups.into_iter().map(|(item, _, per_copy, belts)| {
        let fillers: Vec<&PlanInserter> = b.inserters.iter().filter(|a| belts.contains(&&a.sink) && carries(a, &item)).collect();
        let takers = takers_of(b, &item, &fillers);
        // the copies whose fillers drop onto these belts: more than one where copies share a belt
        let mut copies: Vec<u64> = fillers.iter().map(|a| copy_of(&a.key)).collect();
        copies.sort_unstable();
        copies.dedup();
        let hand = fillers.iter().chain(&takers).fold(1.0, |m, a| libm::fmaximum(m, a.hand_for(&item)));
        Ok(Exported {
            items_per_second: per_copy.mul(&Fraction::parse(copies.len().max(1) as f64)?)?.to_decimal(),
            belt_numbers: belts.iter().map(|belt| number_of(belt)).collect(),
            fillers: fillers.iter().map(|a| a.key.clone()).collect(),
            filler_numbers: fillers.iter().map(|a| number_of(&a.key)).collect(),
            takers: takers.iter().map(|a| a.key.clone()).collect(),
            taker_numbers: takers.iter().map(|a| number_of(&a.key)).collect(),
            hand,
            item,
        })
    }).collect()
}

/// `takersOf`: the inserters that take `item` off the belts that `fillers` drop it onto, directly or through a splitter
fn takers_of<'a>(b: &'a PlanBuild, item: &ItemRef, fillers: &[&PlanInserter]) -> Vec<&'a PlanInserter> {
    b.inserters.iter().filter(|a| a.items.contains(item) && (fillers.iter().any(|f| f.sink == a.source && f.sink.starts_with("belt:"))
        || a.splitter_feeds.iter().any(|(feeder, i)| i == item && fillers.iter().any(|f| f.key == *feeder)))).collect()
}

/// The inserters that take the setpoint's item, counted as made, back off the belts that the output inserters (`is_output`)
/// drop it onto: what they take does not leave the build. None where nothing takes it back, it is counted destroyed or it
/// is put into chests only.
pub fn output_takers(b: &PlanBuild, is_output: impl Fn(&str) -> bool) -> Vec<String> {
    let Some(item) = b.made_target.as_ref() else { return Vec::new() };
    let fillers: Vec<&PlanInserter> = b.inserters.iter().filter(|a| is_output(&a.key) && a.items.contains(item)).collect();
    takers_of(b, item, &fillers).into_iter().map(|a| a.key.clone()).collect()
}

/// What the belts of `e` got from `moved(inserter)`, of its item: the fillers' less the takers'
pub(crate) fn delivered_of(e: &Exported, moved: impl Fn(&str) -> f64) -> f64 {
    e.fillers.iter().fold(0.0, |sum, id| sum + moved(id)) - e.takers.iter().fold(0.0, |sum, id| sum + moved(id))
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

/// A product the loss trials watch (`WatchedExport`): its item's label made once, and its fillers' and takers' places in the
/// World's inserters (`inserter_states.get(id) ?? []`: one the World has not is left out)
#[derive(Debug, Clone, PartialEq)]
pub struct Watched {
    pub exported: Exported,
    pub label: String,
    pub fillers: Vec<usize>,
    pub takers: Vec<usize>,
    /// The item's place in the World's items
    item: usize,
}

impl Watched {
    /// What its belts have got of the item so far: what its fillers dropped, less what its takers took. What a hand has
    /// taken is what it dropped and what it holds.
    pub(crate) fn delivered(&self, world: &World) -> f64 {
        self.fillers.iter().fold(0.0, |sum, &k| sum + world.inserters[k].dropped_of(self.item))
            - self.takers.iter().fold(0.0, |sum, &k| sum + world.inserters[k].taken_of(self.item))
    }

    /// The World's inserters whose records count: the fillers, then the takers
    pub(crate) fn counted(&self) -> impl Iterator<Item = usize> + '_ {
        self.fillers.iter().chain(&self.takers).copied()
    }
}

pub fn watched(data: &Value, exported: Vec<Exported>, labels: &crate::config::Labels, items: &[ItemRef]) -> Vec<Watched> {
    let places = |ids: &[String]| ids.iter().filter_map(|id| labels.inserters.iter().position(|(l, _)| l == id)).collect();
    exported
        .into_iter()
        .map(|e| Watched {
            label: item_label(data, &e.item),
            fillers: places(&e.fillers),
            takers: places(&e.takers),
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
        belt_id: e.belt_numbers[0],
        belt_ids: (e.belt_numbers.len() > 1).then(|| e.belt_numbers.clone()),
        item: e.item.clone(),
        item_label,
        expected_per_second: e.items_per_second,
        delivered_per_second,
        inserter_ids: e.filler_numbers.clone(),
        taker_ids: (!e.taker_numbers.is_empty()).then(|| e.taker_numbers.clone()),
    }
}

/// `exportShortfallsOfWindowCycle` with `LCM_STABILITY_TOLERANCE`: `moved(inserter, item)` the items of the final history,
/// the takers' taken off the fillers'
pub fn shortfalls_of_window_cycle(data: &Value, exported: &[Exported], moved: impl Fn(&str, &ItemRef) -> f64, window_cycle_ticks: f64) -> Vec<Shortfall> {
    let mut short = Vec::new();
    for e in exported {
        let delivered = delivered_of(e, |id| moved(id, &e.item));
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

#[cfg(test)]
mod copies_tests {
    use super::{exported_items, shortfalls_of_window_cycle, ItemRef};
    use crate::config::{build_for_run, config_of_value};
    use serde_json::{json, Value};

    /// Gears are the setpoint. Machine 2 makes sticks, which inserter 4 drops onto belt 2, whose lane takes 2 a second. The
    /// second copy has the same as the run of the copies numbers it: machine 100002, inserter 100004, belt 100002.
    fn two_copies() -> (Value, crate::plan::PlanBuild) {
        let stick = json!({"name": "iron-stick", "quality": "normal"});
        let arm = |id: u64, source: Value, sink: Value| json!({"id": id, "prototype": "stack-inserter", "quality": "legendary", "stack_size": 16, "source": source, "sink": sink});
        let sticks = |n: u64| json!({"id": n, "recipe": stick, "crafting_speed": 1, "productivity": 0});
        let belt = |n: u64| json!({"id": n, "type": "turbo-transport-belt", "strategy": "export", "lanes": [
            {"ingredient": stick, "stack_size": 4, "consumption_per_second": 2}, {"ingredient": null, "stack_size": 4}]});
        let config = config_of_value(json!({
            "setpoint": {"item": {"name": "iron-gear-wheel", "quality": "normal"}, "items_per_second": 1, "copies": 1},
            "belts": [belt(2), belt(100002)],
            "machines": [{"id": 1, "recipe": {"name": "iron-gear-wheel", "quality": "normal"}, "crafting_speed": 1, "productivity": 0}, sticks(2), sticks(100002)],
            "chests": [{"id": 1, "type": "infinity-chest", "item_filter": [{"item_name": {"name": "iron-plate", "quality": "normal"}, "request_count": 100}]},
                {"id": 2, "type": "infinity-chest", "item_filter": [], "remove_unfiltered_items": true}],
            "inserters": [
                arm(1, json!({"type": "chest", "id": 1}), json!({"type": "machine", "id": 1})),
                arm(2, json!({"type": "machine", "id": 1}), json!({"type": "chest", "id": 2})),
                arm(3, json!({"type": "chest", "id": 1}), json!({"type": "machine", "id": 2})),
                arm(4, json!({"type": "machine", "id": 2}), json!({"type": "belt", "id": 2})),
                arm(100003, json!({"type": "chest", "id": 1}), json!({"type": "machine", "id": 100002})),
                arm(100004, json!({"type": "machine", "id": 100002}), json!({"type": "belt", "id": 100002}))
            ]
        })).unwrap();
        let text = include_str!("../../../../../clock-generator/resources/data-filtered.json");
        let build = build_for_run(&config, &serde_json::from_str(text).unwrap()).unwrap();
        (serde_json::from_str(text).unwrap(), build.plan_build())
    }

    #[test]
    fn holds_each_copy_to_its_own_rate_so_that_a_copy_with_too_much_hides_no_short_one() {
        let (data, b) = two_copies();
        let exported = exported_items(&b, true).unwrap();
        let entries: Vec<_> = exported.iter().map(|e| (e.item.clone(), e.items_per_second, e.belt_numbers.clone(), e.filler_numbers.clone())).collect();
        assert_eq!(entries, vec![
            (ItemRef::normal("iron-stick"), 2.0, vec![2.0], vec![4.0]),
            (ItemRef::normal("iron-stick"), 2.0, vec![100002.0], vec![100004.0]),
        ]);
        // over a window cycle of 60 ticks each copy's belt takes 2: the first copy gets 4, the second none
        let moved = |id: &str, _: &ItemRef| if id == "inserter:4" { 4.0 } else { 0.0 };
        let short = shortfalls_of_window_cycle(&data, &exported, moved, 60.0);
        assert_eq!(short.iter().map(|s| (s.belt_id, s.inserter_ids.clone(), s.delivered_per_second)).collect::<Vec<_>>(), vec![(100002.0, vec![100004.0], 0.0)]);
        // both copies at their rate
        let even = |id: &str, _: &ItemRef| if id == "inserter:4" || id == "inserter:100004" { 2.0 } else { 0.0 };
        assert!(shortfalls_of_window_cycle(&data, &exported, even, 60.0).is_empty());
    }

    #[test]
    fn reads_no_copy_from_a_high_number_in_a_run_of_one_copy() {
        // the same build as a config of its own: belts 2 and 100002 are two output belts of one product, 4 a second together
        let (_, b) = two_copies();
        let exported = exported_items(&b, false).unwrap();
        assert_eq!(exported.iter().map(|e| (e.items_per_second, e.belt_numbers.clone(), e.filler_numbers.clone())).collect::<Vec<_>>(),
            vec![(4.0, vec![2.0, 100002.0], vec![4.0, 100004.0])]);
    }
}
