use crate::config::{build_for_run, config_of_value};
use crate::plan::{destroyed_plan_of, targets_of};
use serde_json::{json, Value};

/// Recyclers destroy processing units, `rate` a second each, and each places its results into a car of its own. The
/// inserters that take them out are of the prototype given for that machine.
fn planned(takers: &[&str], rate: f64) -> Result<(), String> {
    let normal = |name: &str| json!({"name": name, "quality": "normal"});
    let unit = normal("processing-unit");
    let mut machines: Vec<Value> = vec![];
    let mut chests = vec![
        json!({"id": 11, "type": "infinity-chest", "item_filter": [{"item_name": unit, "request_count": 100}]}),
        json!({"id": 15, "type": "infinity-chest", "item_filter": [], "remove_unfiltered_items": true}),
    ];
    let mut inserters: Vec<Value> = vec![];
    for (k, prototype) in takers.iter().enumerate() {
        let (id, car) = (k + 1, 20 + k);
        machines.push(json!({"id": id, "recipe": normal("processing-unit-recycling"), "crafting_speed": 1, "productivity": 0,
            "prototype": "recycler", "result_target": {"type": "chest", "id": car}}));
        chests.push(json!({"id": car, "type": "car"}));
        inserters.push(json!({"id": 10 * id, "prototype": "stack-inserter", "source": {"type": "chest", "id": 11}, "sink": {"type": "machine", "id": id}}));
        for (n, result) in ["electronic-circuit", "advanced-circuit"].into_iter().enumerate() {
            inserters.push(json!({"id": 10 * id + n + 1, "prototype": prototype, "source": {"type": "chest", "id": car},
                "sink": {"type": "chest", "id": 15}, "filters": [normal(result)]}));
        }
    }
    let config = config_of_value(json!({
        "setpoint": {"item": unit, "items_per_second": rate * takers.len() as f64, "copies": 1, "counts": "destroyed"},
        "belts": [], "machines": machines, "chests": chests, "inserters": inserters
    }))
    .unwrap();
    let data = serde_json::from_str(include_str!("../../../../../clock-generator/resources/data-filtered.json")).unwrap();
    let build = build_for_run(&config, &data).unwrap();
    let (target, overrides) = targets_of(&config.setpoint, None).unwrap();
    destroyed_plan_of(&build.plan_build(), &target, &overrides).map(|_| ())
}

fn too_slow(machine: u32) -> Result<(), String> {
    Err(format!("Machine {machine} makes some of its results too slowly to fill an inserter's hand in each part of the period. The clock generator cannot clock that yet."))
}

#[test]
fn results_too_slow_for_whole_hands_are_refused_in_words_for_the_user() {
    assert_eq!(planned(&["bulk-inserter"], 0.1), too_slow(1));
    assert_eq!(planned(&["bulk-inserter"], 0.5), Ok(()));
}

#[test]
fn the_refusal_names_the_machine_whose_results_are_too_slow() {
    // the hands of a basic inserter are small enough to come out whole at this rate
    assert_eq!(planned(&["inserter"], 0.1), Ok(()));
    assert_eq!(planned(&["inserter", "bulk-inserter"], 0.1), too_slow(2));
}
