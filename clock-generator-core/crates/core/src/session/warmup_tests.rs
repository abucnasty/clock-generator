use super::*;
use crate::config::RadiusTable;
use crate::session::Session;
use serde_json::json;

#[derive(PartialEq)]
struct Asked {
    config: String,
    options: String,
    copies: Option<String>,
    members: Members,
}

fn session(kept_bytes: usize) -> Session {
    let data = serde_json::from_str(include_str!("../../../../../clock-generator/resources/data-filtered.json")).unwrap();
    let mut session = Session::new(data, RadiusTable::builtin());
    session.limit_kept_warm_ups(kept_bytes);
    session
}

fn sample(text: &str) -> Value {
    let mut config: Value = serde_json::from_str(text).unwrap();
    config.as_object_mut().unwrap().remove("format");
    config
}

/// A machine that a belt feeds, with a clocked output hand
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

/// One drill on a chest line, whose cold warm-up may leave out its repeats
fn drill() -> Value {
    let mut config = sample(include_str!(
        "../../../../../clock-generator/resources/config-samples/smelting/stone-brick/stone-brick-120-drill-direct-insert.json"
    ));
    config["setpoint"]["copies"] = json!(1);
    config["setpoint"]["items_per_second"] = json!(20);
    config["chests"] = json!([{"id": 1, "type": "infinity-chest", "item_filter": []}]);
    for lane in config["belts"][0]["lanes"].as_array_mut().unwrap() {
        lane["lane_end"] = json!({"kind": "infinite"});
    }
    config["inserters"][0]["overrides"] = json!({"enable_control": {"mode": "ALWAYS"}});
    config["drills"]["configs"][0]["overrides"] = json!({"enable_control": {"mode": "ALWAYS"}});
    config
}

/// Two loaders that wait at a full chest, asleep most of the time, and a taker that makes room by its clock
fn waiting_loaders() -> Value {
    let mut config = gears();
    let plate = json!({"name": "iron-plate", "quality": "normal"});
    config["belts"] = json!([]);
    config["chests"] = json!([
        {"id": 1, "type": "infinity-chest", "item_filter": [], "remove_unfiltered_items": true},
        {"id": 2, "type": "buffer-chest", "storage_size": 1, "item_filter": plate},
        {"id": 3, "type": "infinity-chest", "item_filter": [{"item_name": plate, "request_count": 100}]}
    ]);
    config["inserters"][0]["source"] = json!({"type": "chest", "id": 2});
    config["inserters"][0]["overrides"] = json!({"enable_control": {"mode": "CLOCKED", "window_cycle_ticks": 240, "ranges": [{"start": 0, "end": 99}]}});
    for id in [3, 4] {
        config["inserters"].as_array_mut().unwrap().push(json!({"id": id, "source": {"type": "chest", "id": 3}, "sink": {"type": "chest", "id": 2},
            "stack_size": 12, "overrides": {"enable_control": {"mode": "ALWAYS"}}}));
    }
    config
}

/// A machine whose output hand of 16 needs more hands of its input than one window can take, so that its input runs on its
/// latch alone where `belt_inputs_on_latch` asks for it
fn chests() -> Value {
    let mut config = gears();
    config["setpoint"]["items_per_second"] = json!(2);
    config["setpoint"]["item"]["name"] = json!("iron-chest");
    config["machines"][0]["recipe"]["name"] = json!("iron-chest");
    config["chests"][0]["item_filter"]["name"] = json!("iron-chest");
    for inserter in config["inserters"].as_array_mut().unwrap() {
        inserter["stack_size"] = json!(16);
        inserter.as_object_mut().unwrap().remove("overrides");
    }
    config
}

fn with(options: &Value, more: Value) -> Value {
    let mut options = options.clone();
    for (name, value) in more.as_object().unwrap() { options[name] = value.clone(); }
    options
}

fn inputs(options: &Value) -> Arc<WarmUpInputs> {
    WarmUpInputs::of("{}", &options.to_string(), None, Members::default()).unwrap()
}

/// Runs of a few builds that share some of their warm-ups: every recorder with and without, and options on both sides of
/// the key
fn requests() -> Vec<Asked> {
    let none = Members::default();
    let states = Members { transitions: true, ..none };
    let members = [none, states, Members { shadow: true, ..none }, Members { output_lines: Some(true), ..none },
        Members { transitions: true, shadow: true, stock: true, transfers: true, wake_activations: true, output_lines: Some(false), ..none }];
    let belt: Value = serde_json::from_str(include_str!("../../tests/fixtures/fractional-loss.json")).unwrap();
    let cold = json!({"cold_start": true, "fill_start": true, "window_cycle_ticks": 240, "warmup_window_cycles": 3});
    let planning = json!({"warmup_window_cycles": 4});
    let mut asked = Vec::new();
    let mut ask = |config: &Value, options: Value, copies: Option<Value>, members: Members| asked.push(Asked {
        config: config.to_string(), options: options.to_string(), copies: copies.map(|copies| copies.to_string()), members,
    });
    for (config, start) in [(&gears(), &cold), (&gears(), &planning), (&drill(), &with(&cold, json!({"warmup_window_cycles": 9}))), (&drill(), &planning),
        (&belt["config"], &with(&belt["options"], json!({"output_belt": true})))] {
        for members in members {
            for after in [json!({}), json!({"factorio_states": false}), json!({"factorio_states": false, "simulate_window_cycles": 3, "detect_repeat": true}),
                json!({"simulate_window_cycles": 2, "machine_stock": true, "record_histories": false}),
                json!({"record_timetable": true, "simulate_window_cycles": 2}), json!({"record_timetable": true, "timetable_span_only": true}),
                json!({"timeline_recording": {"window_cycle_ticks": 240, "max_ticks": 0}})] {
                ask(config, with(start, after), None, members);
            }
        }
    }
    for before in [json!({"fill_late_output_hands": true}), json!({"fill_late_output_hands": true, "belt_inputs_on_latch": true}),
        json!({"keep_output_buffers": true}), json!({"pickup_start": "entry"}), json!({"warmup_window_cycles": 5})] {
        for after in [json!({}), json!({"simulate_window_cycles": 2})] {
            ask(&gears(), with(&with(&planning, before.clone()), after.clone()), None, states);
            ask(&chests(), with(&with(&planning, before.clone()), after), None, states);
        }
    }
    for before in [json!({"align_fill": true}), json!({"on_context": {}}), json!({"counter_runs_through": true}), json!({"fill_start": false})] {
        for after in [json!({}), json!({"simulate_window_cycles": 2})] {
            ask(&gears(), with(&with(&cold, before.clone()), after), None, states);
        }
    }
    let mut two = gears();
    two["setpoint"]["copies"] = json!(2);
    for members in [none, Members { copies: true, ..none }, Members { copies: true, shadow: true, ..none }] {
        for after in [json!({}), json!({"simulate_window_cycles": 2})] {
            ask(&two, with(&with(&cold, json!({"build_copies": {"later": ["whole"]}})), after),
                Some(json!({"rows": [], "copies": {"later": ["whole"]}})), members);
        }
    }
    // a request asked twice would be answered from its kept answer
    let mut different: Vec<Asked> = Vec::new();
    for one in asked { if !different.contains(&one) { different.push(one); } }
    different
}

/// The answer, and what each loop of its ledger stepped or took over
fn answer(session: &mut Session, asked: &Asked) -> Result<(Value, Vec<(String, u64)>), String> {
    let mut answer: Value = serde_json::from_str(&session.run(&asked.config, &asked.options, asked.copies.as_deref(), asked.members)?).unwrap();
    let ledger = answer.as_object_mut().unwrap().remove("loop_ledger").unwrap();
    let work = ["fill", "warm_up", "span"].into_iter().filter(|&name| !ledger[name].is_null()).map(|name| {
        let row = &ledger[name];
        let taken = row["warmup_reused"].as_u64();
        assert!(taken.is_none() || row["stepped"] == 0, "{ledger}");
        (name.to_string(), taken.unwrap_or_else(|| row["stepped"].as_u64().unwrap()))
    }).collect();
    Ok((answer, work))
}

#[test]
fn the_order_of_the_runs_changes_no_answer() {
    let requests = requests();
    let alone: Vec<_> = requests.iter().map(|asked| answer(&mut session(0), asked)).collect();
    let made = alone.iter().filter(|answer| answer.is_ok()).count();
    assert!(made * 10 > requests.len() * 9, "{made} of {}: {:?}", requests.len(), alone.iter().filter_map(|answer| answer.as_ref().err()).next());
    let n = requests.len();
    assert!(n % 37 != 0 && n % 101 != 0, "{n} requests");
    let forward: Vec<usize> = (0..n).collect();
    let backward = forward.iter().rev().copied().collect();
    // every request once, in steps that share no factor with their number
    let strides = [37, 101].map(|step| (0..n).map(|k| k * step % n).collect::<Vec<_>>());
    let [near, far] = strides;
    for order in [forward, backward, near, far] {
        let mut every = order.clone();
        every.sort_unstable();
        assert!(every.into_iter().eq(0..n), "an order that leaves a request out");
        // off, as a session has it, and with room for few warm-ups, so that they are dropped on the way
        for bytes in [0, WARM_UPS_KEPT_BYTES, 60_000] {
            let mut session = session(bytes);
            for &k in &order {
                assert_eq!(answer(&mut session, &requests[k]), alone[k], "request {k} {} with {bytes} bytes", requests[k].options);
                assert!(session.warm_ups_kept().2 <= bytes);
            }
            let (taken, ..) = session.warm_ups_kept();
            assert_eq!(taken > 0, bytes > 0, "{taken} warm-ups taken with {bytes} bytes");
        }
    }
}

#[test]
fn belt_inputs_on_their_latch_warm_up_apart() {
    let ask = |on_latch: Option<bool>, cycles: u32| Asked {
        config: chests().to_string(), copies: None, members: Members::default(),
        options: json!({"fill_late_output_hands": true, "belt_inputs_on_latch": on_latch, "simulate_window_cycles": cycles}).to_string(),
    };
    let mut kept = session(WARM_UPS_KEPT_BYTES);
    let windowed = answer(&mut kept, &ask(None, 1)).unwrap().0;
    let on_latch = answer(&mut kept, &ask(Some(true), 1)).unwrap().0;
    assert_ne!(windowed, on_latch);
    assert_eq!(kept.warm_ups_kept().0, 0);
    let longer = answer(&mut kept, &ask(Some(true), 2)).unwrap();
    assert_eq!(kept.warm_ups_kept().0, 1);
    assert_eq!(longer, answer(&mut session(0), &ask(Some(true), 2)).unwrap());
}

#[test]
fn every_option_of_the_key_tells_warm_ups_apart() {
    let base = json!({"cold_start": true, "window_cycle_ticks": 240});
    for &name in IN_THE_KEY {
        assert_ne!(inputs(&base), inputs(&with(&base, json!({name: "asked otherwise"}))), "{name}");
    }
    for &name in LEFT_OUT {
        assert_eq!(inputs(&base), inputs(&with(&base, json!({name: "asked otherwise"}))), "{name}");
    }
    for name in ["belt_inputs_on_latch", "exact_output_hands", "one_output_cycle"] {
        assert!(IN_THE_KEY.contains(&name), "{name}");
    }
    assert_eq!(inputs(&with(&base, json!({"align_fill": true}))), inputs(&with(&base, json!({"on_context": {}}))));
    // the order of the options and an option that says nothing are no difference
    assert_eq!(inputs(&base), WarmUpInputs::of("{}", r#"{"window_cycle_ticks":240,"fill_start":null,"cold_start":true}"#, None, Members::default()).unwrap());
    let of = |config: &str, copies: Option<&str>, members: Members| WarmUpInputs::of(config, &base.to_string(), copies, members).unwrap();
    let none = Members::default();
    for other in [of(r#"{"machines":[]}"#, None, none), of("{}", Some("{}"), none), of("{}", None, Members { copies: true, ..none }), of("{}", None, Members { drops: true, ..none })] {
        assert_ne!(of("{}", None, none), other);
    }
}

#[test]
fn a_run_takes_a_warm_up_with_the_recorders_it_asks_for() {
    let options = |states: bool, cycles: u32| json!({"cold_start": true, "fill_start": true, "window_cycle_ticks": 240,
        "warmup_window_cycles": 2, "simulate_window_cycles": cycles, "factorio_states": states}).to_string();
    let config = gears().to_string();
    let members = Members { transitions: true, ..Default::default() };
    let mut kept = session(WARM_UPS_KEPT_BYTES);
    let mut taken = |states, cycles, members| {
        kept.run(&config, &options(states, cycles), None, members).unwrap();
        (kept.warm_ups_kept().0, kept.warm_ups_kept().1)
    };
    assert_eq!(taken(false, 1, members), (0, 1));
    // the game's states were not recorded: the run makes its own warm-up, which then serves for both
    assert_eq!(taken(true, 1, members), (0, 1));
    assert_eq!(taken(false, 2, members), (1, 1));
    assert_eq!(taken(true, 2, members), (2, 1));
    // no warm-up kept has a shadow, and this one has no game states: both stay
    assert_eq!(taken(true, 1, Members { shadow: true, ..Default::default() }), (2, 2));
    // a timetable of the whole run is asked of the warm-up, one of the span alone is not
    let mut kept = session(WARM_UPS_KEPT_BYTES);
    for (more, runs) in [(json!({}), 0), (json!({"record_timetable": true, "timetable_span_only": true}), 1), (json!({"record_timetable": true}), 1),
        (json!({"simulate_window_cycles": 2}), 2)] {
        kept.run(&config, &with(&serde_json::from_str(&options(false, 1)).unwrap(), more).to_string(), None, Members::default()).unwrap();
        assert_eq!((kept.warm_ups_kept().0, kept.warm_ups_kept().1), (runs, 1));
    }
}

/// The timetable is a recorder and no part of the key: a run without one goes on from a warm-up that recorded one, and a run
/// with one makes its own warm-up after a run without. Each gives the answer of the run made whole.
#[test]
fn a_timetable_on_the_warm_up_changes_no_later_run() {
    let cold = json!({"cold_start": true, "fill_start": true, "window_cycle_ticks": 240, "warmup_window_cycles": 9,
        "simulate_window_cycles": 2, "machine_stock": true, "record_histories": true});
    let members = Members { transitions: true, transfers: true, stock: true, shadow: true, ..Default::default() };
    let mut two = gears();
    two["setpoint"]["copies"] = json!(2);
    let layout = json!({"rows": [], "copies": {"later": ["whole"]}}).to_string();
    let copied = with(&cold, json!({"build_copies": {"later": ["whole"]}}));
    for (config, options, copies) in [(gears(), &cold, None), (drill(), &cold, None), (drill(), &with(&cold, json!({"factorio_states": false})), None), (two, &copied, Some(&layout))] {
        let ask = |timetable: bool| Asked {
            config: config.to_string(), copies: copies.cloned(), members,
            options: if timetable { with(options, json!({"record_timetable": true})) } else { options.clone() }.to_string(),
        };
        let [without, recorded] = [false, true].map(|timetable| answer(&mut session(0), &ask(timetable)).unwrap());
        assert!(recorded.0["timetable"].as_array().is_some_and(|rows| !rows.is_empty()) && without.0["timetable"].is_null());
        for (first, taken) in [(true, 1), (false, 0)] {
            let mut kept = session(WARM_UPS_KEPT_BYTES);
            for timetable in [first, !first] {
                assert_eq!(&answer(&mut kept, &ask(timetable)).unwrap(), if timetable { &recorded } else { &without }, "{options}");
            }
            assert_eq!(kept.warm_ups_kept().0, taken, "{options}");
        }
    }
}

#[test]
fn a_panic_forgets_the_kept_warm_ups() {
    let mut kept = session(WARM_UPS_KEPT_BYTES);
    kept.run(&gears().to_string(), r#"{"warmup_window_cycles":2}"#, None, Members::default()).unwrap();
    assert!(kept.warm_ups_kept().2 > 0);
    kept.forget_prepared();
    assert_eq!(kept.warm_ups_kept(), (0, 0, 0));
}

#[test]
fn a_warm_up_over_the_limit_is_not_kept() {
    let mut small = session(1_000);
    small.run(&gears().to_string(), r#"{"warmup_window_cycles":2}"#, None, Members::default()).unwrap();
    assert_eq!(small.warm_ups_kept(), (0, 0, 0));
}

/// A build on its output lines: a run that does not read its hands joins the lines before its first tick, and one that
/// does keeps them apart. Each goes on from the warm-up of the other kind as from its own.
#[test]
fn joined_output_lines_go_on_from_a_kept_warm_up() {
    let mut config = sample(include_str!(
        "../../../../../clock-generator/resources/config-samples/science/electromagnetic/electromagnetic-480.json"
    ));
    config.as_object_mut().unwrap().remove("research");
    let config = config.to_string();
    let ask = |output_lines: bool, cycles: u32| Asked {
        config: config.clone(), copies: None, members: Members { output_lines: Some(output_lines), transitions: true, ..Members::default() },
        options: json!({"output_belt": true, "warmup_window_cycles": 4, "simulate_window_cycles": cycles}).to_string(),
    };
    let requests = [ask(false, 1), ask(false, 2), ask(true, 1), ask(false, 3), ask(true, 2)];
    let alone: Vec<_> = requests.iter().map(|asked| answer(&mut session(0), asked).unwrap()).collect();
    assert!(!alone[2].0["output_lines"].is_null(), "the lines are not in the run");
    for order in [[0, 1, 2, 3, 4], [2, 0, 4, 1, 3], [4, 3, 2, 1, 0]] {
        let mut kept = session(WARM_UPS_KEPT_BYTES);
        for k in order {
            assert_eq!(answer(&mut kept, &requests[k]).unwrap(), alone[k], "request {k} in {order:?}");
        }
        assert!(kept.warm_ups_kept().0 >= 3, "{order:?}");
    }
}

/// The count of the wake-ups only reads the recording: a run that asks for it and one that does not share a warm-up, give the same
/// answer beside it, and weigh the same among the kept answers, so that a session drops the same ones
#[test]
fn a_count_of_the_wake_ups_changes_no_warm_up_and_no_kept_answer() {
    let plain = json!({"cold_start": true, "fill_start": true, "window_cycle_ticks": 240, "warmup_window_cycles": 2, "simulate_window_cycles": 9,
        "machine_stock": true, "stock_detail": "wake-ups", "detect_repeat": true, "record_next_repeat": true, "record_histories": false});
    let inserter = |id: u32, source: Value, sink: Value| json!({"inserter_id": format!("inserter:{id}"), "source_machine_id": source, "sink_machine_id": sink,
        "source_placer_ids": [], "return_ticks": 5, "hand_size": 2, "stack_size": 2, "hand_sizes": [], "belt_lines": []});
    let counted = with(&plain, json!({"wake_count": {"inserters": [inserter(1, Value::Null, json!("machine:1")), inserter(2, json!("machine:1"), Value::Null)]}}));
    for log in [json!({}), json!({"record_timetable": true, "log_timetable": true})] {
        let ask = |options: &Value| Asked { config: gears().to_string(), options: with(options, log.clone()).to_string(), copies: None, members: Members { stock: true, ..Default::default() } };
        let weight = |options: &Value| {
            let mut session = session(WARM_UPS_KEPT_BYTES);
            answer(&mut session, &ask(options)).unwrap();
            (session.answers_kept(), session.warm_ups_kept())
        };
        assert_eq!(weight(&counted), weight(&plain));
        for (first, second) in [(&counted, &plain), (&plain, &counted)] {
            let mut kept = session(WARM_UPS_KEPT_BYTES);
            let answers = [first, second].map(|options| answer(&mut kept, &ask(options)).unwrap().0);
            assert_eq!((kept.warm_ups_kept().0, kept.warm_ups_kept().1), (1, 1));
            let counts = answers.clone().map(|mut answer| answer.as_object_mut().unwrap().remove("wake_count").map(|count| (count, answer)));
            let (count, rest) = counts.into_iter().flatten().next().unwrap();
            assert_eq!(count["inserters"].as_array().unwrap().len(), 2);
            assert!(answers.contains(&rest), "the answer without the count");
        }
    }
}

/// A run that ends where its output is off shares the warm-up of the whole run, and neither is ever given for the other
#[test]
fn a_run_that_ends_early_and_the_whole_run_are_two_answers_in_both_orders() {
    let whole = json!({"cold_start": true, "fill_start": true, "window_cycle_ticks": 240, "warmup_window_cycles": 2, "simulate_window_cycles": 9,
        "machine_stock": true, "record_histories": false});
    let stopped = with(&whole, json!({"stop_off_output": {"from_tick": 240, "bin_ticks": 240, "expected": 100, "tolerance": 2}}));
    let ask = |options: &Value| Asked { config: gears().to_string(), options: options.to_string(), copies: None, members: Members { stock: true, ..Default::default() } };
    let alone = [&whole, &stopped].map(|options| answer(&mut session(0), &ask(options)).unwrap());
    assert_eq!(alone.clone().map(|it| it.0["stock"]["ticks"].clone()), [json!(2160), json!(480)]);
    for order in [[0, 1], [1, 0]] {
        let mut kept = session(WARM_UPS_KEPT_BYTES);
        for k in order {
            assert_eq!(answer(&mut kept, &ask([&whole, &stopped][k])).unwrap(), alone[k], "request {k} in {order:?}");
        }
        assert_eq!((kept.warm_ups_kept().0, kept.answers_kept().0), (1, 0), "{order:?}");
        // asked again, each is its own kept answer
        for k in order {
            assert_eq!(answer(&mut kept, &ask([&whole, &stopped][k])).unwrap().0, alone[k].0, "request {k} again in {order:?}");
        }
        assert_eq!(kept.answers_kept().0, 2, "{order:?}");
    }
}

/// Who sleeps at a container, and since when, is part of a finished warm-up: a run that starts from one goes on as the
/// run that made it does
#[test]
fn loaders_asleep_at_a_chest_are_kept_with_the_warm_up() {
    let ask = |cycles: u32| Asked {
        config: waiting_loaders().to_string(), copies: None, members: Members { transitions: true, stock: true, wake_activations: true, ..Members::default() },
        options: json!({"cold_start": true, "fill_start": true, "window_cycle_ticks": 240, "warmup_window_cycles": 3, "machine_stock": true,
            "simulate_window_cycles": cycles}).to_string(),
    };
    let mut kept = session(WARM_UPS_KEPT_BYTES);
    answer(&mut kept, &ask(1)).unwrap();
    let from_kept = answer(&mut kept, &ask(2)).unwrap();
    assert_eq!(kept.warm_ups_kept().0, 1);
    assert_eq!(from_kept, answer(&mut session(0), &ask(2)).unwrap());
}
