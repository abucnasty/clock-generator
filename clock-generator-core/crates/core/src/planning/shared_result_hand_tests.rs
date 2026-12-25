use crate::config::{build_for_run, config_of_value};
use crate::plan::{destroyed_plan_of, targets_of};
use serde_json::json;

/// A recycler destroys circuits and places both results into a car, and one inserter of the kind takes both out
fn planned(prototype: &str) -> Result<(), String> {
    let circuit = json!({"name": "electronic-circuit", "quality": "normal"});
    let config = config_of_value(json!({
        "setpoint": {"item": circuit, "items_per_second": 0.5, "copies": 1, "counts": "destroyed"},
        "belts": [],
        "machines": [{"id": 1, "recipe": {"name": "electronic-circuit-recycling", "quality": "normal"}, "crafting_speed": 0.5, "productivity": 0,
            "prototype": "recycler", "result_target": {"type": "chest", "id": 14}}],
        "chests": [
            {"id": 11, "type": "infinity-chest", "item_filter": [{"item_name": circuit, "request_count": 100}]},
            {"id": 14, "type": "car"},
            {"id": 15, "type": "infinity-chest", "item_filter": [], "remove_unfiltered_items": true}
        ],
        "inserters": [
            {"id": 2, "source": {"type": "chest", "id": 11}, "sink": {"type": "machine", "id": 1}},
            {"id": 7, "prototype": prototype, "source": {"type": "chest", "id": 14}, "sink": {"type": "chest", "id": 15},
                "filters": [{"name": "copper-cable", "quality": "normal"}, {"name": "iron-plate", "quality": "normal"}]}
        ]
    }))
    .unwrap();
    let data = serde_json::from_str(include_str!("../../../../../clock-generator/resources/data-filtered.json")).unwrap();
    let build = build_for_run(&config, &data).unwrap();
    let (target, overrides) = targets_of(&config.setpoint, None).unwrap();
    destroyed_plan_of(&build.plan_build(), &target, &overrides).map(|_| ())
}

#[test]
fn only_an_inserter_that_waits_for_a_full_hand_is_refused_for_taking_several_results() {
    for prototype in ["bulk-inserter", "fast-inserter", "long-handed-inserter", "inserter"] {
        assert_eq!(planned(prototype), Ok(()), "{prototype}");
    }
    assert_eq!(planned("stack-inserter"), Err("inserter:7 takes several results of machine:1 out of chest:14 (sharedHandRefusal)".into()));
}
