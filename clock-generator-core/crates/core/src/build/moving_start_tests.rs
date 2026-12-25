//! Where the stacks of a moving pickup lane stand when a run starts
use super::{build_of, seed_moving_phases, world_of};
use crate::belts::Stock;
use crate::config::{config_of_value, FactorioGameData, RadiusTable};
use serde_json::{json, Value};

/// The start of each lane of a pickup from two lanes of plates, in 1/256 tile, with `phases` seeded where they are given;
/// None for a lane that is backed up
fn starts(source: Value, end: &str, phases: Option<Vec<f64>>) -> Vec<Option<f64>> {
    let data: FactorioGameData = serde_json::from_str(include_str!("../../../../../clock-generator/resources/data-filtered.json")).unwrap();
    let plate = json!({"name": "iron-plate", "quality": "normal"});
    let lane = json!({"ingredient": plate, "stack_size": 4, "lane_end": {"kind": end}});
    let mut from = json!({"type": "belt", "id": 1, "near_lane": 1});
    from.as_object_mut().unwrap().extend(source.as_object().unwrap().clone());
    let config = config_of_value(json!({
        "setpoint": {"item": {"name": "iron-gear-wheel", "quality": "normal"}, "items_per_second": 1, "copies": 1},
        "machines": [{"id": 1, "recipe": {"name": "iron-gear-wheel", "quality": "normal"}, "crafting_speed": 10, "productivity": 0}],
        "belts": [{"id": 1, "type": "turbo-transport-belt", "lanes": [lane, lane]}],
        "inserters": [{"id": 1, "prototype": "stack-inserter", "quality": "legendary", "stack_size": 16, "source": from,
            "sink": {"type": "machine", "id": 1}}]
    })).unwrap();
    let (mut world, labels) = world_of(&build_of(&config, &data).unwrap(), &data, &RadiusTable::builtin(), false).unwrap();
    if let Some(phases) = phases {
        seed_moving_phases(&mut world, &labels, &[("inserter:1".into(), phases)]).unwrap();
    }
    world.belts.stocks.iter().map(|stock| if let Stock::Moving { phase, .. } = stock { Some(*phase) } else { None }).collect()
}

fn bend(layout: &str) -> Value {
    json!({"pickup_layout": layout, "pickup_lane_lines": [1, 2]})
}

#[test]
fn a_moving_lane_at_a_bend_starts_where_the_recorded_stacks_stand() {
    for place in ["upstream", "open-side"] {
        // line 1 is the outer one of a right bend, line 2 that of a left bend
        assert_eq!(starts(bend(&format!("bend-right-{place}")), "infinite", None), [Some(7.0), Some(10.0)]);
        assert_eq!(starts(bend(&format!("bend-left-{place}")), "infinite", None), [Some(10.0), Some(7.0)]);
        assert_eq!(starts(bend(&format!("bend-left-{place}")), "dead_end", None), [None, None]);
    }
}

#[test]
fn a_moving_lane_at_any_other_place_starts_at_the_end_of_its_piece() {
    for layout in ["side-straight", "side-entrance", "side-exit"] {
        assert_eq!(starts(json!({"pickup_layout": layout}), "infinite", None), [Some(0.0), Some(0.0)]);
    }
}

#[test]
fn a_start_phase_counts_from_the_start_of_its_own_lane() {
    assert_eq!(starts(bend("bend-right-upstream"), "infinite", Some(vec![0.0, 4.0])), [Some(7.0), Some(42.0)]);
    // on by 56 of the 64 between two stacks: the stack behind stands there
    assert_eq!(starts(bend("bend-right-upstream"), "infinite", Some(vec![7.0, 7.0])), [Some(63.0), Some(2.0)]);
    assert_eq!(starts(json!({}), "infinite", Some(vec![0.0, 4.0])), [Some(0.0), Some(32.0)]);
}
