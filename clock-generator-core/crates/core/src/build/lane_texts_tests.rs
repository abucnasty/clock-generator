//! What a belt lane that the simulator cannot run is refused with, in the build and as the lane that copies share
use super::build_of;
use crate::config::{config_of_value, FactorioGameData};
use crate::copies::{feeders_fill, LaneRow};
use serde_json::{json, Value};

const DATA: &str = include_str!("../../../../../clock-generator/resources/data-filtered.json");

/// A belt with iron plates on lane 1, `lane` written over that lane
fn belt_of_plates(lane: Value) -> Value {
    let mut first = json!({"ingredient": {"name": "iron-plate", "quality": "normal"}, "stack_size": 4});
    first.as_object_mut().unwrap().extend(lane.as_object().unwrap().clone());
    json!({
        "setpoint": {"item": {"name": "iron-gear-wheel", "quality": "normal"}, "items_per_second": 1, "copies": 1},
        "machines": [], "inserters": [],
        "belts": [{"id": 1, "type": "turbo-transport-belt", "lanes": [first, {"ingredient": null, "stack_size": 4}]}],
    })
}

/// The build's refusal of the lane, or None where it builds
fn refused(lane: Value) -> Option<String> {
    let data: FactorioGameData = serde_json::from_str(DATA).unwrap();
    config_of_value(belt_of_plates(lane)).and_then(|config| build_of(&config, &data).map(|_| ())).err()
}

/// The refusal of the lane as the shared lane of two copies, which one feeder fills, before any tick
fn refused_as_a_shared_lane(lane: Value, drop_items: Option<f64>) -> Option<String> {
    let row: LaneRow = serde_json::from_value(json!({
        "belt_id": 1, "lane": 1, "copies": 2, "length_tiles": 10.0,
        "takers": [{"copy": 0, "inserter_id": "inserter:1", "edge_tiles": 2.0, "length_tiles": 1.0}],
        "feeders": [{"spot_tiles": 0.0, "hand_items": 16.0, "drop_items": drop_items, "rotation_ticks": 3.0, "pickup_ticks": 1.0}],
    })).unwrap();
    config_of_value(belt_of_plates(lane)).and_then(|config| feeders_fill(&config, &[row])).err()
}

fn says(text: &str) -> Option<String> { Some(text.to_owned()) }

#[test]
fn a_lane_that_no_belt_has_is_refused_by_name() {
    for (lane, text) in [
        (json!({"lane_end": {"kind": "foo"}}), "belt:1: a lane end foo"),
        (json!({"supply_rate": 0}), "belt:1: a lane's supply_rate must be a positive number"),
        (json!({"supply_rate": -1}), "belt:1: a lane's supply_rate must be a positive number"),
        (json!({"supply_rate": "5"}), "belt:1: a lane's supply_rate must be a positive number"),
        (json!({"consumption_per_second": "5"}), "belt:1: a lane's consumption_per_second that is no number"),
        (json!({"sharing": "foo"}), "belt:1: a lane's sharing \"foo\""),
        (json!({"supply_tiles": 0}), "belt:1: a lane's supply_tiles that is no positive number"),
        (json!({"stack_size": 0}), "Invalid stack size: 0"),
        (json!({"stack_size": -1}), "Invalid stack size: -1"),
        (json!({"stack_size": 2.5}), "Invalid stack size: 2.5"),
        (json!({"stack_size": 5}), "Invalid stack size: 5"),
    ] {
        assert_eq!(refused(lane.clone()), says(text), "{lane}");
    }
}

#[test]
fn a_member_that_is_null_or_stated_well_builds() {
    for lane in [
        json!({}), json!({"lane_end": null, "supply_rate": null, "consumption_per_second": null, "sharing": null}),
        json!({"lane_end": {"kind": "unknown"}}), json!({"supply_rate": 7.5}),
        // an export rate of 0 or less counts as stated
        json!({"consumption_per_second": 0}), json!({"consumption_per_second": -1}),
    ] {
        assert_eq!(refused(lane.clone()), None, "{lane}");
    }
}

/// With two faults the first of the order stack, supply, sharing, export rate, supply length is named; an end comes after all of them
#[test]
fn of_two_faults_the_same_one_is_named() {
    let stack = json!({"stack_size": 5, "supply_rate": 0});
    let supply = json!({"supply_rate": 0, "sharing": "foo", "lane_end": {"kind": "foo"}});
    let length = json!({"supply_tiles": 0, "lane_end": {"kind": "foo"}});
    assert_eq!(refused(stack), says("Invalid stack size: 5"));
    assert_eq!(refused(supply), says("belt:1: a lane's supply_rate must be a positive number"));
    assert_eq!(refused(length), says("belt:1: a lane's supply_tiles that is no positive number"));
}

#[test]
fn a_shared_lane_needs_a_stated_end() {
    let of = |lane: Value| refused_as_a_shared_lane(lane, None);
    assert_eq!(of(json!({"lane_end": {"kind": "dead_end"}})), None);
    assert_eq!(of(json!({"lane_end": {"kind": "infinite"}})), None);
    assert_eq!(of(json!({"lane_end": {"kind": "unknown"}})), says("belt 1 lane 1: a shared lane of a unknown end"));
    assert_eq!(of(json!({"lane_end": {"kind": "foo"}})), says("belt 1 lane 1: a shared lane of a foo end"));
    let by_role = says("belt 1 lane 1: a shared lane whose end its role gives (laneRolesOf, not ported)");
    assert_eq!(of(json!({})), by_role);
    assert_eq!(of(json!({"consumption_per_second": 5})), by_role);
}

/// No configuration file and no draft of the page gets here with such a lane (lane-values-before-the-core.test.ts)
#[test]
fn a_shared_lane_with_a_rate_or_a_stack_that_no_belt_has_says_what_the_build_says() {
    let of = |lane: Value, drop_items| {
        let mut lane = lane;
        lane["lane_end"] = json!({"kind": "dead_end"});
        refused_as_a_shared_lane(lane, drop_items)
    };
    for rate in [json!(0), json!(-1), json!("5")] {
        assert_eq!(of(json!({"supply_rate": rate}), Some(4.0)), says("belt:1: a lane's supply_rate must be a positive number"), "{rate}");
    }
    for stack in [json!(0), json!(-1), json!(2.5), json!(5)] {
        for drop_items in [Some(4.0), None] {
            assert_eq!(of(json!({"stack_size": stack}), drop_items), Some(format!("Invalid stack size: {stack}")));
        }
    }
}

/// The end that a pickup on lane 1 is judged by, with lane 1 and lane 2 as given: the cases of stated-lane.test.ts
#[test]
fn the_end_a_pickup_is_judged_by_comes_from_the_lane_that_gives_it() {
    let (dead_end, infinite, unknown) = (Some(true), Some(false), None);
    let plates = |stated: Value| {
        let mut lane = json!({"ingredient": {"name": "iron-plate", "quality": "normal"}, "stack_size": 4});
        lane.as_object_mut().unwrap().extend(stated.as_object().unwrap().clone());
        lane
    };
    let empty = |stated: Value| {
        let mut lane = plates(stated);
        lane["ingredient"] = Value::Null;
        lane
    };
    let judged = |first: Value, second: Value| {
        let mut config = belt_of_plates(json!({}));
        config["belts"][0]["lanes"] = json!([first, second]);
        super::judged_lane_ends(&config_of_value(config).unwrap().belts[0].lanes)[0]
    };
    let other = || plates(json!({"lane_end": {"kind": "unknown"}}));
    for (stated, end) in [
        (json!({}), dead_end),
        (json!({"lane_end": {"kind": "dead_end"}}), dead_end),
        (json!({"lane_end": {"kind": "infinite"}}), infinite),
        (json!({"lane_end": {"kind": "unknown"}}), unknown),
        (json!({"consumption_per_second": 5}), infinite),
        (json!({"consumption_per_second": 0}), infinite),
        (json!({"lane_end": {"kind": "dead_end"}, "consumption_per_second": 5}), dead_end),
    ] {
        assert_eq!(judged(plates(stated.clone()), other()), end, "{stated}");
        assert_eq!(judged(empty(json!({})), plates(stated.clone())), end, "an empty lane beside {stated}");
    }
    assert_eq!(judged(empty(json!({"consumption_per_second": 5})), plates(json!({"lane_end": {"kind": "dead_end"}}))), infinite);
    assert_eq!(judged(empty(json!({})), empty(json!({"lane_end": {"kind": "unknown"}}))), dead_end);
}
