//! Loss trials the generator sent the core for two public samples, run again without a search for a clock

use crate::config::RadiusTable;
use serde_json::{Value, json};
use std::io::Read;

fn trials(fixture: &[u8]) -> Vec<Value> {
    let mut text = String::new();
    ruzstd::decoding::StreamingDecoder::new(fixture).unwrap().read_to_string(&mut text).unwrap();
    let data = serde_json::from_str(include_str!("../../../../../clock-generator/resources/data-filtered.json")).unwrap();
    let mut session = crate::session::Session::new(data, RadiusTable::builtin());
    let answer = crate::request::Request::read(&text).and_then(|request| request.run(&mut session)).unwrap();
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
    let trials = trials(include_bytes!("../../tests/fixtures/recovery-failure-automation-240-copies.json.zst"));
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
