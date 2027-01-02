use super::*;
use crate::config::{RadiusTable, config_of_value};
use crate::run::{ClockResult, Members, RunInput, RunOptions, clock_run};
use serde_json::json;

fn item(name: &str) -> Value {
    json!({"name": name, "quality": "normal"})
}

fn arm(id: u32, source: Value, sink: Value, ranges: &[(u32, u32)], window_cycle_ticks: u32) -> Value {
    let ranges: Vec<Value> = ranges.iter().map(|(start, end)| json!({"start": start, "end": end})).collect();
    json!({"id": id, "source": source, "sink": sink, "prototype": "stack-inserter", "quality": "legendary", "stack_size": 16,
        "overrides": {"enable_control": {"mode": "CLOCKED", "ranges": ranges, "window_cycle_ticks": window_cycle_ticks,
            "decider_build_order": id - 1, "latency_ticks": 2}}})
}

/// A build with a watched export, on the clock the generator makes for it
struct Clocked {
    config: Value,
    ticks: u32,
    output: u32,
    supply: &'static str,
    exported: &'static str,
}

/// Molten iron at 50/s, its stone put on an export belt by one inserter or by two
fn molten_iron(exporters: usize) -> Clocked {
    let (chest, machine, belt) = (json!({"type": "chest", "id": 1}), json!({"type": "machine", "id": 1}), json!({"type": "belt", "id": 1}));
    let ticks = 7200 * exporters as u32;
    let inserters = if exporters == 1 {
        vec![arm(1, chest, machine.clone(), &[(3, 8)], ticks), arm(2, machine, belt, &[(248, 2175), (2408, 3387), (3608, 3855)], ticks)]
    } else {
        vec![
            arm(1, chest, machine.clone(), &[(3, 8), (7203, 7208)], ticks),
            arm(2, machine.clone(), belt.clone(), &[(488, 495), (728, 1455), (1688, 2415), (2888, 2895), (3368, 3375), (3848, 7687),
                (7928, 8655), (8888, 9375), (9608, 10579), (10808, 11055)], ticks),
            arm(3, machine, belt, &[(248, 259), (968, 975), (1208, 1459), (1928, 1935), (2168, 3375), (3608, 3855), (7448, 7927),
                (8168, 8175), (8408, 8659)], ticks),
        ]
    };
    let config = json!({
        "setpoint": {"item": item("molten-iron"), "items_per_second": 50, "copies": 1},
        "machines": [{"id": 1, "recipe": item("molten-iron-from-lava"), "prototype": "foundry", "crafting_speed": 4, "productivity": 50}],
        "belts": [{"id": 1, "type": "turbo-transport-belt", "strategy": "export", "lanes": [
            {"ingredient": item("stone"), "stack_size": 4, "consumption_per_second": 1}, {"ingredient": null, "stack_size": 4}]}],
        "chests": [{"id": 1, "type": "infinity-chest", "item_filter": [{"item_name": item("calcite"), "request_count": 100}]}],
        "inserters": inserters,
    });
    Clocked { config, ticks, output: 50 * ticks / 60, supply: "calcite", exported: "stone" }
}

/// Gears at 2/s, with copper plates put on an export belt by an inserter of their own
fn gears_beside_copper() -> Clocked {
    let end = |kind: &str, id: u32| json!({"type": kind, "id": id});
    let stock = |id: u32, name: &str| json!({"id": id, "type": "infinity-chest", "item_filter": [{"item_name": item(name), "request_count": 100}]});
    let always = json!({"enable_control": {"mode": "ALWAYS"}});
    let config = json!({
        "setpoint": {"item": item("iron-gear-wheel"), "items_per_second": 2, "copies": 1},
        "machines": [{"id": 1, "recipe": item("iron-gear-wheel"), "crafting_speed": 1, "productivity": 0}],
        "belts": [{"id": 1, "type": "turbo-transport-belt", "strategy": "export", "lanes": [
            {"ingredient": item("copper-plate"), "stack_size": 4, "consumption_per_second": 1}, {"ingredient": null, "stack_size": 4}]}],
        "chests": [stock(1, "iron-plate"), stock(2, "copper-plate"), {"id": 3, "type": "infinity-chest", "item_filter": [], "remove_unfiltered_items": true}],
        "inserters": [
            {"id": 1, "source": end("chest", 1), "sink": end("machine", 1), "stack_size": 2, "overrides": always},
            {"id": 2, "source": end("machine", 1), "sink": end("chest", 3), "stack_size": 1, "overrides": always},
            arm(3, end("chest", 2), end("belt", 1), &[(20, 21)], 60),
        ],
    });
    Clocked { config, ticks: 60, output: 2, supply: "iron-plate", exported: "copper-plate" }
}

/// The loss's trials, and the exported items all inserters had dropped by each bin's start and end in the last of them
fn tried(build: &Clocked, loss: &Value, places: Option<f64>) -> (Outcome, Vec<f64>) {
    let config = config_of_value(build.config.clone()).unwrap();
    let mut trial = json!({"loss": loss, "window_cycle_ticks": build.ticks, "expected_output_items": build.output});
    if let Some(place) = places {
        trial["places"] = json!([place]);
    }
    let options = RunOptions::parse(&json!({"cold_start": true, "window_cycle_ticks": build.ticks, "factorio_states": false,
        "fill_start": true, "disturbance_trial": trial}).to_string()).unwrap();
    let data = serde_json::from_str(include_str!("../../../../../clock-generator/resources/data-filtered.json")).unwrap();
    let input = RunInput { config: &config, options: &options, data: &data, radius: &RadiusTable::builtin(), prepared: None,
        loss_series: false, members: Members::default(), copies: None };
    let mut dropped = Vec::new();
    let mut read = |stage: &str, world: &World| {
        if stage == "recovery_start" {
            dropped.clear();
        }
        if matches!(stage, "recovery_start" | "key" | "key_repeat") {
            let exporters = world.inserters.iter().filter(|a| a.items.iter().any(|&item| world.items[item].name == build.exported));
            dropped.push(exporters.map(|a| a.items_dropped).sum());
        }
    };
    let ClockResult::Run(run) = clock_run(&input, Some(&mut read)).unwrap() else { panic!("expected a clock run") };
    (run.fields.disturbance_trial.unwrap(), dropped)
}

/// Every loss is tried to its end. Then the belt asks for more than the build makes of anything, which changes nothing in the
/// simulation: the shortfall names what the trial counted as exported.
fn counts_what_its_exporters_drop(mut build: Clocked) {
    let losses = [json!({"kind": "none"}), json!({"kind": "supply", "item": item(build.supply)}), json!({"kind": "output", "item": item(build.exported)})];
    for loss in &losses {
        let (outcome, _) = tried(&build, loss, None);
        assert!(outcome.recovers, "{loss}: {outcome:?}");
        assert_eq!(outcome.trials.len() as f64, outcome.planned_trials, "{loss}");
    }
    build.config["belts"][0]["lanes"][0]["consumption_per_second"] = json!(100);
    for (loss, place) in losses.iter().flat_map(|loss| [0.0, 0.25].map(|place| (loss, place))) {
        let (outcome, dropped) = tried(&build, loss, Some(place));
        let trial = &outcome.trials[0];
        assert!(trial.judged.proven && !trial.judged.recovers, "{loss} at {place}");
        let bins = trial.judged.ends_in.len();
        let items = dropped[dropped.len() - 1] - dropped[dropped.len() - 1 - bins];
        assert!(items > 0.0, "{loss} at {place}");
        let counted: Vec<f64> = trial.export_shortfalls.iter().map(|short| short.delivered_per_second).collect();
        assert_eq!(counted, [items * 60.0 / (build.ticks as f64 * bins as f64)], "{loss} at {place}: items/s counted, and dropped");
    }
}

#[test]
fn a_fluid_target_counts_the_exports_of_two_inserters() {
    counts_what_its_exporters_drop(molten_iron(2));
}

#[test]
fn a_fluid_target_counts_the_exports_of_one_inserter() {
    counts_what_its_exporters_drop(molten_iron(1));
}

#[test]
fn a_solid_target_counts_the_exports_beside_it() {
    // the trials as they were before a fluid target's exports were counted from their inserters
    for (loss, bins) in [("supply", [1.0, 2.0]), ("output", [2.0, 2.0])] {
        let build = gears_beside_copper();
        let name = if loss == "supply" { build.supply } else { build.exported };
        let (outcome, _) = tried(&build, &json!({"kind": loss, "item": item(name)}), None);
        let trials: Vec<_> = outcome.trials.iter().map(|trial| (trial.loss_ticks, &trial.output_per_bin[..])).collect();
        let expected: Vec<_> = [12000.0, 3000.0, 6000.0, 9000.0].iter().flat_map(|&ticks| [(ticks, &bins[..]); 4]).collect();
        assert_eq!(trials, expected, "{loss}");
    }
    counts_what_its_exporters_drop(gears_beside_copper());
}

#[test]
fn an_export_may_be_short_by_a_hand_of_its_item() {
    // the belt gets 24 barrels in one bin and none in the next, 12 off each: more than the 8 that a hand of 16 holds of them on this lane
    let mut build = gears_beside_copper();
    build.config["chests"][1]["item_filter"][0]["item_name"] = item("barrel");
    build.config["belts"][0]["lanes"][0] = json!({"ingredient": item("barrel"), "stack_size": 4, "consumption_per_second": 12});
    build.config["inserters"][2] = arm(3, json!({"type": "chest", "id": 2}), json!({"type": "belt", "id": 1}), &[(10, 29)], 120);
    let (outcome, _) = tried(&build, &json!({"kind": "none"}), Some(0.0));
    let short: Vec<_> = outcome.trials[0].export_shortfalls.iter().map(|it| (it.delivered_per_second, it.expected_per_second)).collect();
    assert_eq!((outcome.recovers, short), (false, vec![(12.0, 12.0)]));
}

#[test]
fn an_export_an_item_short_over_a_proven_repeat_does_not_recover() {
    // the belt gets one hand of 16 plates in each window cycle of a second, and the build repeats with every window cycle
    for (taken, recovers) in [(17, false), (16, true)] {
        let mut build = gears_beside_copper();
        build.config["belts"][0]["lanes"][0]["consumption_per_second"] = json!(taken);
        let (outcome, dropped) = tried(&build, &json!({"kind": "supply", "item": item(build.supply)}), Some(0.0));
        let trial = &outcome.trials[0];
        assert!(trial.judged.proven, "{taken} taken");
        assert_eq!(trial.judged.ends_in.len(), 1, "{taken} taken");
        assert_eq!(dropped[dropped.len() - 1] - dropped[dropped.len() - 2], 16.0, "{taken} taken");
        let short: Vec<_> = trial.export_shortfalls.iter().map(|it| (it.delivered_per_second, it.expected_per_second)).collect();
        assert_eq!(short, if recovers { vec![] } else { vec![(16.0, 17.0)] });
        assert_eq!((trial.judged.recovers, outcome.recovers), (recovers, recovers), "{taken} taken");
    }
}
