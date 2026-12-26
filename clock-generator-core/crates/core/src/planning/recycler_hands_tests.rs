use crate::config::{build_for_run, config_of_value};
use crate::plan::{destroyed_plan_of, targets_of};
use serde_json::json;

/// Recyclers of circuits, one (id, crafting speed, hand) each, place their results into car 2, which one inserter empties.
/// Each recycler is fed by its own inserter, whose stack size is its hand.
fn cycle_ticks(machines: &[(u32, f64, u64)]) -> f64 {
    let normal = |name: &str| json!({"name": name, "quality": "normal"});
    let legendary = |hand: u64| json!({"prototype": "stack-inserter", "quality": "legendary", "stack_size": hand});
    let machines_json: Vec<_> = machines.iter().map(|&(id, speed, _)| json!({"id": id, "recipe": normal("electronic-circuit-recycling"),
        "crafting_speed": speed, "productivity": 0, "prototype": "recycler", "result_target": {"type": "chest", "id": 2}})).collect();
    let mut inserters: Vec<_> = machines.iter().map(|&(id, _, hand)| {
        let mut feed = legendary(hand);
        feed["id"] = json!(10 + id);
        feed["source"] = json!({"type": "chest", "id": 1});
        feed["sink"] = json!({"type": "machine", "id": id});
        feed
    }).collect();
    inserters.push(json!({"id": 3, "prototype": "bulk-inserter", "quality": "legendary", "stack_size": 12,
        "source": {"type": "chest", "id": 2}, "sink": {"type": "chest", "id": 3},
        "filters": [normal("iron-plate"), normal("copper-cable")]}));
    let config = config_of_value(json!({
        "setpoint": {"item": normal("electronic-circuit"), "items_per_second": 4.0, "copies": 1, "counts": "destroyed"},
        "belts": [], "machines": machines_json,
        "chests": [{"id": 1, "type": "infinity-chest", "item_filter": [{"item_name": normal("electronic-circuit"), "request_count": 100}]},
            {"id": 2, "type": "car"}, {"id": 3, "type": "infinity-chest", "item_filter": [], "remove_unfiltered_items": true}],
        "inserters": inserters,
    }))
    .unwrap();
    let data = serde_json::from_str(include_str!("../../../../../clock-generator/resources/data-filtered.json")).unwrap();
    let build = build_for_run(&config, &data).unwrap();
    let (target, overrides) = targets_of(&config.setpoint, None).unwrap();
    destroyed_plan_of(&build.plan_build(), &target, &overrides).unwrap().total_duration_ticks.to_decimal()
}

#[test]
fn feeding_hands_of_16_and_8_circuits_give_a_cycle_of_360_ticks_in_either_order() {
    assert_eq!(cycle_ticks(&[(1, 1.0, 16), (2, 0.6, 8)]), 360.0);
    assert_eq!(cycle_ticks(&[(2, 0.6, 8), (1, 1.0, 16)]), 360.0);
}
