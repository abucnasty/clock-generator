//! `record_next_repeat` against the same run made again from tick 0 with the repeat in its span.
use crate::run::Members;
use crate::{config::RadiusTable, session::Session};
use serde_json::{json, Value};

pub(super) const DATA: &str = include_str!("../../../../../clock-generator/resources/data-filtered.json");

pub(super) fn answer_of(config: &Value, options: &Value) -> Value {
    let members = Members { stock: true, shadow: true, ..Default::default() };
    let mut session = Session::new(serde_json::from_str(DATA).unwrap(), RadiusTable::builtin());
    let answer = session.run(&config.to_string(), &options.to_string(), None, members);
    serde_json::from_str(&answer.unwrap_or_else(|refused| panic!("{refused}"))).unwrap()
}

pub(super) fn with(options: &Value, more: Value) -> Value {
    let mut options = options.clone();
    options.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
    options
}

/// Every series of a stock cut to its first `ticks` ticks
pub(super) fn cut(stock: &Value, ticks: usize) -> Value {
    let mut stock = stock.clone();
    stock["ticks"] = json!(ticks);
    for list in ["machines", "inserters"] {
        for entity in stock[list].as_array_mut().unwrap() {
            for (key, member) in entity.as_object_mut().unwrap() {
                match member.as_array_mut() {
                    Some(items) if key == "inputs" || key == "outputs" => for item in items {
                        item["series"].as_array_mut().unwrap().truncate(ticks);
                    },
                    Some(series) => series.truncate(ticks),
                    None => {}
                }
            }
        }
    }
    stock
}

/// The run that goes on past its repeat against the run made again from tick 0, and against the run that stops there
fn same_as_a_second_run(config: &Value, options: &Value) {
    let first_options = with(options, json!({"detect_repeat": true, "observe_repeat_proof": true}));
    let mut first = answer_of(config, &first_options);
    let mut continued = answer_of(config, &with(&first_options, json!({"record_next_repeat": true})));
    let repeat = &first["fields"]["state_repeat"];
    let member = |name: &str| repeat[name].as_f64().unwrap_or_else(|| panic!("no repeat: {repeat}"));
    let closing = ((member("from_bin") + member("cycle_bins")) * member("bin_ticks")) as usize;
    let through = closing + (member("cycle_bins") * member("bin_ticks")) as usize + 1;
    let again = answer_of(config, &with(options, json!({"observation_ticks": through})));

    assert_eq!(continued["stock"]["ticks"], through);
    assert_eq!(continued["stock"], again["stock"], "the stock of the run made again");
    assert_eq!(cut(&continued["stock"], closing), first["stock"], "the stock of the span");
    // a run on orbit judging can step on after its span, and its timetable with it: the rows up to the stock's end are compared
    let (rows, rows_again) = (continued["timetable"].as_array(), again["timetable"].as_array());
    assert_eq!(rows.is_some(), options.get("record_timetable").is_some());
    if let (Some(rows), Some(rows_again)) = (rows, rows_again) {
        assert_eq!(rows.len(), rows_again.len());
        for (record, record_again) in rows.iter().zip(rows_again) {
            for key in ["id", "first_tick", "window_cycle_ticks"] {
                assert_eq!(record[key], record_again[key], "{key}");
            }
            let (record, record_again) = (record["rows"].as_array().unwrap(), record_again["rows"].as_array().unwrap());
            assert!(record.len() >= through && record_again.len() >= record.len());
            assert_eq!(record[..], record_again[..record.len()], "the timetable of the run made again");
        }
    }

    // the copy's ticks are counted, and nothing else of the answer moves
    let added = (through - closing) as u64;
    for (at, counted) in [("/loops/span", added), ("/ticks", added), ("/loop_ledger/span/stepped", added)] {
        let ticks = first.pointer_mut(at).unwrap();
        *ticks = json!(ticks.as_u64().unwrap() + counted);
    }
    for answer in [&mut first, &mut continued] {
        for apart in ["stock", "timetable"] {
            answer.as_object_mut().unwrap().remove(apart);
        }
    }
    assert_eq!(continued, first, "the rest of the answer");
}

fn fixture(text: &str) -> (Value, Value) {
    let mut request: Value = serde_json::from_str(text).unwrap();
    let mut options = request["options"].take();
    options.as_object_mut().unwrap().remove("disturbance_trial");
    (request["config"].take(), with(&options, json!({"machine_stock": true, "simulate_window_cycles": 1000})))
}

pub(super) fn processing_units() -> (Value, Value) {
    fixture(include_str!("../../tests/fixtures/processing-unit-recovery.json"))
}

#[test]
fn a_build_with_belts_goes_on_as_if_run_again() {
    let (config, options) = processing_units();
    for (detail, orbit_judging) in [("full", false), ("loop-windows", true), ("wake-ups", true), ("hands", false)] {
        same_as_a_second_run(&config, &with(&options, json!({"stock_detail": detail, "orbit_judging": orbit_judging})));
    }
}

#[test]
fn a_fractional_window_cycle_goes_on_as_if_run_again() {
    let (mut config, options) = fixture(include_str!("../../tests/fixtures/fractional-loss.json"));
    // the output is taken away and nothing runs dry, so the build repeats
    config["chests"][1] = json!({"type": "infinity-chest", "id": 2, "item_filter": [], "remove_unfiltered_items": true});
    config.as_object_mut().unwrap().remove("drills");
    for orbit_judging in [false, true] {
        same_as_a_second_run(&config, &with(&options, json!({"orbit_judging": orbit_judging})));
    }
}

#[test]
fn the_timetable_goes_on_with_the_stock() {
    let (config, options) = processing_units();
    for more in [json!({"orbit_judging": true}), json!({"timetable_span_only": true})] {
        same_as_a_second_run(&config, &with(&with(&options, json!({"record_timetable": true, "record_histories": false})), more));
    }
    // the maker log's: counted toward the session's bounds as the run without it, so its marks change no other member
    let logged = answer_of(&config, &with(&options, json!({"detect_repeat": true, "record_next_repeat": true, "record_timetable": true, "log_timetable": true})));
    let quiet = answer_of(&config, &with(&options, json!({"detect_repeat": true, "record_next_repeat": true})));
    assert_eq!(logged["stock"], quiet["stock"]);
}

/// A run that finds no repeat, or that prices one, records its span alone
#[test]
fn a_run_without_a_repeat_or_with_a_priced_one_records_its_span() {
    let (config, options) = processing_units();
    let short = with(&options, json!({"simulate_window_cycles": 2, "observation_ticks": 24, "detect_repeat": true}));
    let mut asked = answer_of(&config, &with(&short, json!({"record_next_repeat": true})));
    assert_eq!(asked["fields"]["state_repeat"], json!({"~": "u"}));
    assert_eq!(asked["stock"]["ticks"], 24);
    assert_eq!(asked, answer_of(&config, &short));

    let priced = with(&options, json!({"detect_repeat": true, "prove_repeat_cycles": 400}));
    asked = answer_of(&config, &with(&priced, json!({"record_next_repeat": true})));
    assert!(asked["fields"]["state_repeat"]["bin_ticks"].is_number());
    assert_eq!(asked, answer_of(&config, &priced));
}
