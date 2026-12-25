//! `stop_off_output`: where a span ends, and that it is the run without the option up to there.
use super::next_repeat_tests::{answer_of, cut, processing_units, with};
use crate::config::RadiusTable;
use crate::session::Session;
use serde_json::{json, Value};

/// A machine that a belt feeds and whose output hand of 2 is on a clock of 240 ticks: it makes 10 items in each, and starts empty
fn gears() -> Value {
    json!({
        "setpoint": {"item": {"name": "iron-gear-wheel", "quality": "normal"}, "items_per_second": 2.5, "copies": 1},
        "machines": [{"id": 1, "recipe": {"name": "iron-gear-wheel", "quality": "normal"}, "productivity": 0, "crafting_speed": 1.25}],
        "inserters": [
            {"id": 1, "source": {"type": "belt", "id": 1}, "sink": {"type": "machine", "id": 1}, "stack_size": 2,
                "overrides": {"enable_control": {"mode": "ALWAYS"}}},
            {"id": 2, "source": {"type": "machine", "id": 1}, "sink": {"type": "chest", "id": 1}, "stack_size": 2,
                "overrides": {"enable_control": {"mode": "CLOCKED", "window_cycle_ticks": 240, "ranges": [{"start": 0, "end": 59}]}}}
        ],
        "belts": [{"id": 1, "type": "turbo-transport-belt", "lanes": [
            {"ingredient": {"name": "iron-plate", "quality": "normal"}, "stack_size": 4, "lane_end": {"kind": "infinite"}},
            {"ingredient": null, "stack_size": 4}
        ]}],
        "chests": [{"id": 1, "type": "buffer-chest", "storage_size": 4800, "item_filter": {"name": "iron-gear-wheel", "quality": "normal"}}]
    })
}

/// A cold run without a warm-up, so that its first window cycles give less than the later ones
fn options() -> Value {
    json!({"cold_start": true, "fill_start": false, "window_cycle_ticks": 240, "warmup_window_cycles": 0, "simulate_window_cycles": 6,
        "machine_stock": true, "stock_detail": "full", "record_histories": false})
}

fn stop(from_tick: u32, bin_ticks: u32, expected: f64, tolerance: f64) -> Value {
    json!({"stop_off_output": {"from_tick": from_tick, "bin_ticks": bin_ticks, "expected": expected, "tolerance": tolerance}})
}

/// The items the output hand drops in each tick of a run
fn drops(answer: &Value) -> Vec<f64> {
    let held = answer["stock"]["inserters"].as_array().unwrap().iter().find(|it| it["inserter_id"] == "inserter:2").unwrap()["held"].as_array().unwrap();
    let held: Vec<f64> = held.iter().map(|it| it.as_f64().unwrap()).collect();
    (0..held.len()).map(|t| if t > 0 { (held[t - 1] - held[t]).max(0.0) } else { 0.0 }).collect()
}

#[test]
fn a_span_ends_at_the_first_bin_that_is_off_and_is_the_whole_one_until_then() {
    let whole = answer_of(&gears(), &options());
    let (drops, ticks) = (drops(&whole), whole["stock"]["ticks"].as_u64().unwrap() as usize);
    assert_eq!(ticks, 1440);
    let mut ends = std::collections::BTreeSet::new();
    for from in [0, 240, 700] {
        for bin in [60, 240, 480] {
            for expected in [0.0, 2.0, 10.0, 20.0] {
                for tolerance in [0.0, 2.0] {
                    let off = drops[from..].chunks_exact(bin).position(|it| (it.iter().sum::<f64>() - expected).abs() > tolerance);
                    let end = off.map_or(ticks, |at| from + (at + 1) * bin);
                    let stopped = answer_of(&gears(), &with(&options(), stop(from as u32, bin as u32, expected, tolerance)));
                    assert_eq!(stopped["stock"], cut(&whole["stock"], end), "from {from}, bins of {bin}, {expected} +- {tolerance}");
                    assert_eq!(stopped["fields"]["recorded_duration.ticks"].as_f64(), Some(end as f64));
                    if end == ticks { assert_eq!(stopped, whole); }
                    ends.insert(end);
                }
            }
        }
    }
    // some end at once, some later, some not at all
    assert!(ends.len() > 5 && ends.contains(&60) && ends.contains(&1440), "{ends:?}");
}

#[test]
fn a_span_that_repeats_first_or_at_the_same_tick_ends_at_its_repeat() {
    let (config, options) = processing_units();
    let options = with(&options, json!({"detect_repeat": true}));
    let repeats = answer_of(&config, &options);
    assert!(repeats["fields"]["state_repeat"]["bin_ticks"].is_number());
    let end = repeats["stock"]["ticks"].as_u64().unwrap() as u32;
    // off in every bin: the first ends at the repeat's tick, or would end after it
    for bin in [end, end + 1] {
        assert_eq!(answer_of(&config, &with(&options, stop(0, bin, 1e6, 0.0))), repeats);
    }
    let stopped = answer_of(&config, &with(&options, stop(0, end - 1, 1e6, 0.0)));
    assert_eq!((&stopped["fields"]["state_repeat"], &stopped["stock"]), (&json!({"~": "u"}), &cut(&repeats["stock"], end as usize - 1)));
}

#[test]
fn bins_that_cannot_be_read_and_a_span_that_must_be_whole_are_refused() {
    let refused = |options: &str| Session::new(serde_json::from_str(super::next_repeat_tests::DATA).unwrap(), RadiusTable::builtin())
        .run(&gears().to_string(), options, None, Default::default()).unwrap_err();
    let asked = with(&options(), stop(0, 240, 10.0, 2.0));
    for (is, bad) in [(r#""from_tick":0"#, r#""from_tick":-0"#), (r#""bin_ticks":240"#, r#""bin_ticks":0"#), (r#""expected":10.0"#, r#""expected":null"#)] {
        let text = asked.to_string();
        assert!(text.contains(is), "{text}");
        assert!(refused(&text.replace(is, bad)).starts_with("run option: "), "{bad}");
    }
    for more in [json!({"prove_repeat_cycles": 40, "detect_repeat": true}), json!({"orbit_judging": true})] {
        assert!(refused(&with(&asked, more).to_string()).contains("stop_off_output with"));
    }
}
