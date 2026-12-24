use super::{plan_of, targets_of};
use crate::config::{build_for_run, config_of_value};
use serde_json::{json, Value};

/// The steel wagon sample: one cargo wagon that the steel furnace's inserter fills with steel, the iron furnace's with
/// iron plates
fn steel_wagon() -> Value {
    let mut config: Value = serde_json::from_str(include_str!(
        "../../../../../clock-generator/resources/config-samples/smelting/steel-plate/steel-plate-26-wagon-chest.json"
    )).unwrap();
    config.as_object_mut().unwrap().remove("format");
    config
}

/// The hands each inserter moves a cycle at one output swing; balance.test.ts holds the TypeScript plan to the same
fn hands_of(config: Value) -> Vec<(String, (f64, f64))> {
    let config = config_of_value(config).unwrap();
    let data = serde_json::from_str(include_str!("../../../../../clock-generator/resources/data-filtered.json")).unwrap();
    let b = build_for_run(&config, &data).unwrap().plan_build();
    let (target, overrides) = targets_of(&config.setpoint, Some(&json!({"terminal_swing_count": 1}))).unwrap();
    let plan = plan_of(&b, &target, &overrides, &[1, 1], false, &mut || unreachable!()).unwrap();
    plan.transfers.into_iter().map(|t| (t.entity, (t.total.numerator(), t.total.denominator()))).collect()
}

fn hands(expected: &[(u32, (f64, f64))]) -> Vec<(String, (f64, f64))> {
    expected.iter().map(|(id, hands)| (format!("inserter:{id}"), *hands)).collect()
}

/// Steel out of and into the wagon, plates into the steel furnace, plates into the wagon, ore into the iron furnace
const ONE_CARRIER_AN_ITEM: [(u32, (f64, f64)); 5] = [(3, (1.0, 1.0)), (2, (1.0, 1.0)), (1, (5.0, 4.0)), (4, (5.0, 4.0)), (5, (5.0, 6.0))];

#[test]
fn the_one_inserter_that_carries_an_item_brings_all_of_it() {
    assert_eq!(hands_of(steel_wagon()), hands(&ONE_CARRIER_AN_ITEM));
}

#[test]
fn two_inserters_share_their_item_and_not_with_the_third_that_brings_another() {
    let mut config = steel_wagon();
    let plates = config["inserters"][3].clone();
    config["inserters"].as_array_mut().unwrap().push(plates);
    assert_eq!(hands_of(config), hands(&[(3, (1.0, 1.0)), (2, (1.0, 1.0)), (1, (5.0, 4.0)), (4, (5.0, 8.0)), (6, (5.0, 8.0)), (5, (5.0, 6.0))]));
}

/// The sixth inserter's belt has only copper plates, which the wagon takes none of
#[test]
fn an_inserter_that_carries_nothing_does_not_share() {
    let mut config = steel_wagon();
    config["belts"].as_array_mut().unwrap().push(json!({"id": 2, "type": "turbo-transport-belt", "lanes": [
        {"ingredient": {"name": "copper-plate", "quality": "normal"}, "stack_size": 4}, {"ingredient": null, "stack_size": 4}]}));
    config["inserters"].as_array_mut().unwrap().push(json!({"id": 6, "source": {"type": "belt", "id": 2}, "sink": {"type": "chest", "id": 2},
        "prototype": "stack-inserter", "quality": "legendary", "stack_size": 16}));
    assert_eq!(hands_of(config), hands(&ONE_CARRIER_AN_ITEM));
}
