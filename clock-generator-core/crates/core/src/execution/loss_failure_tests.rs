//! Loss trials the generator sent the core for two public samples, run again without a search for a clock

use super::{Short, failure_of};
use crate::config::{Labels, RadiusTable};
use crate::world::World;
use serde_json::{Value, json};
use std::io::Read;

const DATA: &str = include_str!("../../../../../clock-generator/resources/data-filtered.json");

fn trials(fixture: &[u8]) -> Vec<Value> {
    trials_of(&request_of(fixture))
}

/// The same loss with the places of its cuts stated, which gives every trial a cut of its own instead of one for all: the
/// losses then last as long as when the fixture was recorded
fn trials_with_own_cuts(fixture: &[u8]) -> Vec<Value> {
    let mut request: Value = serde_json::from_str(&request_of(fixture)).unwrap();
    let mut options: Value = serde_json::from_str(request["options"].as_str().unwrap()).unwrap();
    options["disturbance_trial"]["places"] = json!([0.0, 0.25, 0.5, 0.75]);
    request["options"] = json!(options.to_string());
    trials_of(&request.to_string())
}

fn request_of(fixture: &[u8]) -> String {
    let mut text = String::new();
    ruzstd::decoding::StreamingDecoder::new(fixture).unwrap().read_to_string(&mut text).unwrap();
    text
}

fn trials_of(text: &str) -> Vec<Value> {
    let data = serde_json::from_str(DATA).unwrap();
    let mut session = crate::session::Session::new(data, RadiusTable::builtin());
    let answer = crate::request::Request::read(text).and_then(|request| request.run(&mut session)).unwrap();
    let mut answer: Value = serde_json::from_str(&answer).unwrap();
    let trials: Vec<Value> = serde_json::from_value(answer["fields"]["disturbance_trial"]["trials"].take()).unwrap();
    for trial in &trials {
        assert_eq!(trial.get("failure").is_some(), trial["recovers"] == false, "only a trial that fails saves a state");
    }
    trials
}

fn entity<'a>(state: &'a Value, kind: &str, id: &str) -> &'a Value {
    state[kind].as_array().unwrap().iter().find(|entity| entity["id"] == id).unwrap()
}

/// Utility science: a hand comes back with low density structures its full machine does not take, and so never brings the
/// processing units the machine waits for
#[test]
fn a_copy_that_stops_for_good_shows_the_hand_that_blocks_it() {
    let trials = trials(include_bytes!("../../tests/fixtures/recovery-failure-utility-120-copies.json.zst"));
    let failure = &trials.last().unwrap()["failure"];
    assert_eq!(failure["copy"], 5.0);
    assert_eq!(failure["last_full_tick"], Value::Null);
    let hand = entity(&failure["end"], "inserters", "inserter:400002");
    assert_eq!(hand["hand"], json!({"low-density-structure": 12.0}));
    assert_eq!((&hand["hand_size"], &hand["waits_for"], &hand["phase"]), (&json!(16.0), &json!("target_room"), &json!("waiting_for_target")));
    assert_eq!(hand["target"], json!({"id": "machine:400001", "holds": {"low-density-structure": 16.0, "processing-unit": 0.0}}));
    let machine = entity(&failure["end"], "machines", "machine:400001");
    assert_eq!((&machine["status"], &machine["lacks"]), (&json!("ingredient_shortage"), &json!({"processing-unit": 2.0})));
    assert_eq!(failure["stopped_first"], "inserter:400002");
    assert!(hand["last_moved_tick"].as_f64() < failure["restored_tick"].as_f64(), "it stopped during the loss");
}

/// Automation science: one hand brings copper plates and gears, and in one of every 20 window cycles its window closes on 12
/// of the 16 gears. The end of the trial does not show it.
#[test]
fn a_copy_short_now_and_then_shows_the_cycle_it_fell_short_in() {
    let trials = trials_with_own_cuts(include_bytes!("../../tests/fixtures/recovery-failure-automation-240-copies.json.zst"));
    assert_eq!(trials.len(), 5, "the trials before it recover");
    let failure = &trials[4]["failure"];
    assert_eq!((&failure["copy"], &failure["stopped_first"]), (&json!(2.0), &Value::Null));
    assert_eq!(failure["last_full_tick"], failure["first_short"]["tick"]);
    let hand = entity(&failure["first_short"], "inserters", "inserter:100001");
    assert_eq!((&hand["hand"], &hand["window_open"], &hand["waits_for"]), (&json!({"iron-gear-wheel": 12.0}), &json!(false), &json!("window")));
    let machine = entity(&failure["first_short"], "machines", "machine:100001");
    assert_eq!(machine["inputs"], json!({"copper-plate": 32.0, "iron-gear-wheel": 0.0}));
    let log = entity(failure, "hands", "inserter:100001");
    let short = failure["first_short"]["tick"].as_f64().unwrap() as i64;
    assert_eq!(log["window_closed"][0], json!([short - 31, 12]), "part-full as its window closes");
    let next = log["moves"].as_array().unwrap().iter().find(|it| it[0].as_i64().unwrap() > short).unwrap();
    assert_eq!(*next, json!([short + 18, "iron-gear-wheel", 4]), "the last gears come in the next cycle");
}

fn sample(text: &str) -> (World, Labels) {
    let mut config: Value = serde_json::from_str(text).unwrap();
    config.as_object_mut().unwrap().remove("format");
    let config = crate::config::parse_config(&config.to_string()).unwrap();
    let data = serde_json::from_str(DATA).unwrap();
    let build = crate::build::build_of(&config, &data).unwrap();
    crate::config::world_of(&build, &data, &RadiusTable::builtin(), false).unwrap()
}

#[test]
fn what_did_nothing_since_the_cut_is_named_beside_what_stopped_first() {
    let (world, labels) = sample(include_str!("../../../../../clock-generator/resources/config-samples/intermediates/iron-gear-wheel/iron-gear-wheel-bulk.json"));
    let feeds = labels.inserters.iter().position(|(id, _)| id == "inserter:1").unwrap();
    let mut ahead = world.clone();
    while ahead.inserters[feeds].items_picked_up == 0.0 {
        crate::step(&mut ahead).unwrap();
    }
    let (start, bin) = (world.tick, ahead.tick - world.tick);
    let failure = failure_of(world, &labels, start, |_| {}, (bin, 1), Some(Short { copy: 0, bin: 0, stopped: true })).unwrap();
    assert_eq!(failure.idle_since_cut, ["inserter:2", "machine:1"], "only the hand that feeds the machine has moved");
}

/// Nutrients are an ingredient of pentapod eggs and the fuel of the biochamber that makes them
#[test]
fn a_target_that_burns_what_the_hand_carries_shows_its_fuel() {
    let (mut world, labels) = sample(include_str!("../../../../../clock-generator/resources/config-samples/science/agricultural/agricultural-250.json"));
    let nutrients = world.items.iter().position(|item| item.name == "nutrients").unwrap();
    world.machines[2].inventory.set(nutrients, 40.0);
    world.machines[2].fuel_inventory.set(nutrients, 3.0);
    let start = world.tick;
    let failure = failure_of(world, &labels, start, |_| {}, (1, 0), None).unwrap();
    let hand = failure.end.inserters.iter().find(|hand| hand.id == "inserter:3").unwrap();
    assert_eq!((hand.target.id.as_str(), &hand.target.holds), ("machine:3", &Some(vec![("nutrients".into(), 43.0)])));
}

/// Automation science: a hand is part-full as its window closes because the packs in its machine keep it from taking more
/// plates. It brings the rest in the next window and plates again after that, and the machine runs out of gears.
#[test]
fn a_window_that_closes_on_a_part_full_hand_tells_what_the_hand_waited_for() {
    let trials = trials_with_own_cuts(include_bytes!("../../tests/fixtures/recovery-failure-automation-240-full-output.json.zst"));
    let log = entity(&trials.last().unwrap()["failure"], "hands", "inserter:100001");
    let [hand] = log["closed_part_full"].as_array().unwrap().as_slice() else { panic!("{log}") };
    assert_eq!((&hand["hand"], &hand["waits_for"]), (&json!({"copper-plate": 8.0}), &json!("target_output")));
    assert_eq!(log["window_closed"][0][1], 8);
}
