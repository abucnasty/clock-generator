use super::*;
use super::super::prepare::prepared;

#[test]
fn proven_orbit_exports_count_transfers_at_the_end_of_each_bin() {
    const BIN: i64 = 60;
    // The gear machine's 24-tick craft repeats across two bins. The separate export arm completes one hand per bin.
    let config = config::config_of_value(serde_json::json!({
        "setpoint": {"item": {"name": "iron-gear-wheel", "quality": "normal"}, "items_per_second": 2.5, "copies": 1},
        "machines": [{"id": 1, "recipe": {"name": "iron-gear-wheel", "quality": "normal"}, "productivity": 0, "crafting_speed": 1.25}],
        "belts": [{"id": 1, "type": "turbo-transport-belt", "strategy": "export", "lanes": [
            {"ingredient": {"name": "copper-plate", "quality": "normal"}, "stack_size": 4, "consumption_per_second": 4},
            {"ingredient": {"name": "copper-plate", "quality": "normal"}, "stack_size": 4}
        ]}],
        "chests": [
            {"id": 1, "type": "infinity-chest", "item_filter": [{"item_name": {"name": "iron-plate", "quality": "normal"}, "request_count": 100}]},
            {"id": 2, "type": "infinity-chest", "item_filter": [], "remove_unfiltered_items": true},
            {"id": 3, "type": "infinity-chest", "item_filter": [{"item_name": {"name": "copper-plate", "quality": "normal"}, "request_count": 100}]}
        ],
        "inserters": [
            {"id": 1, "prototype": "stack-inserter", "quality": "legendary", "stack_size": 2,
             "source": {"type": "chest", "id": 1}, "sink": {"type": "machine", "id": 1},
             "overrides": {"enable_control": {"mode": "ALWAYS"}}},
            {"id": 2, "prototype": "stack-inserter", "quality": "legendary", "stack_size": 1,
             "source": {"type": "machine", "id": 1}, "sink": {"type": "chest", "id": 2},
             "overrides": {"enable_control": {"mode": "ALWAYS"}}},
            {"id": 3, "prototype": "stack-inserter", "quality": "legendary", "stack_size": 4,
             "source": {"type": "chest", "id": 3}, "sink": {"type": "belt", "id": 1},
             "overrides": {"enable_control": {"mode": "CLOCKED", "ranges": [{"start": 52, "end": 53}],
                 "window_cycle_ticks": BIN}}}
        ]
    })).unwrap();
    let data = serde_json::from_str(include_str!("../../../../../clock-generator/resources/data-filtered.json")).unwrap();
    let input = RunInput {
        config: &config,
        options: &RunOptions {
            cold_start: Some(true),
            orbit_judging: Some(true),
            window_cycle_ticks: Some(BIN as f64),
            ..Default::default()
        },
        data: &data,
        radius: &RadiusTable::builtin(),
        prepared: None,
        loss_series: false,
        members: Members::default(),
        copies: None,
    };
    let mut export_transfers = Vec::new();
    let mut read = |stage: &str, world: &World| {
        if stage == "simulate_end" {
            let log = world.transfers.as_ref().unwrap().log.as_ref().unwrap();
            export_transfers = log.iter().flatten()
                .filter(|t| world.items[t.item].name == "copper-plate")
                .map(|t| (t.end, t.amount)).collect();
        }
    };
    let ClockResult::Run(result) = clock_run(&input, Some(&mut read)).unwrap() else {
        panic!("expected a clock run");
    };
    let stability = result.fields.stability_check;
    assert_eq!(stability.repeat_window_cycles, Some(2.0));
    assert_eq!(result.loops.extra_span, Some(BIN as u64));
    assert_eq!(export_transfers, [(BIN, 4.0), (2 * BIN, 4.0)]);
    assert!(stability.export_shortfalls.is_empty(), "{:?}", stability.export_shortfalls);
}

#[test]
fn a_recorded_span_does_not_repeat_before_a_delayed_drill_starts() {
    let mut value: Value = serde_json::from_str(include_str!(
        "../../../../../clock-generator/resources/config-samples/smelting/stone-brick/stone-brick-120-drill-direct-insert.json"
    )).unwrap();
    value.as_object_mut().unwrap().remove("format");
    for lane in value["belts"][0]["lanes"].as_array_mut().unwrap() {
        lane["lane_end"] = serde_json::json!({"kind":"infinite"});
    }
    value["inserters"][0]["overrides"] = serde_json::json!({"enable_control":{"mode":"ALWAYS"}});
    let data = serde_json::from_str(include_str!("../../../../../clock-generator/resources/data-filtered.json")).unwrap();
    let radius = RadiusTable::builtin();
    let options = RunOptions {
        cold_start: Some(true),
        warmup_window_cycles: Some(0.0),
        simulate_window_cycles: Some(120.0),
        detect_repeat: Some(true),
        ..Default::default()
    };
    let input = |config| RunInput {
        config, options: &options, data: &data, radius: &radius, prepared: None,
        loss_series: false, members: Members::default(), copies: None,
    };
    let plain = config::config_of_value(value.clone()).unwrap();
    let bin = prepared(&input(&plain)).unwrap().plan.total_duration_ticks.to_decimal() as i64;
    let latency = 3 * bin - 1;
    value["drills"]["configs"][0]["overrides"] = serde_json::json!({"enable_control":{
        "mode":"CLOCKED", "ranges":[{"start":0,"end":bin}], "window_cycle_ticks":bin,
        "latency_ticks":latency, "decider_build_order":7
    }});
    let config = config::config_of_value(value).unwrap();
    let ClockResult::Run(result) = clock_run(&input(&config), None).unwrap() else {
        panic!("expected a clock run");
    };
    assert!(result.fields.state_repeat.is_none_or(|repeat|
        repeat.from_bin * repeat.bin_ticks >= latency as f64), "repeat started during drill darkness");
}

#[test]
fn configured_controls_keep_the_own_clock_window_across_a_fractional_period() {
    let clock = plan::InserterClock {
        inserter: "inserter:11".into(),
        kind: "by-product",
        modulus: 1280.0 / 9.0,
        own_clock: false,
        start: 6.0,
        end: 10.0,
    };
    let mut world = crate::world::tests::belt_machine("iron-gear-wheel", 16);
    world.inserters[0].control = planning::unplanned_clock(&clock).unwrap();
    let control = &mut world.inserters[0].control;
    assert!(control.is_game_clock && control.looks_ahead);
    let ControlKind::Clock {
        window_cycle_ticks,
        scale,
        starts,
        ends,
        ..
    } = &control.kind
    else {
        panic!("expected ninth-tick positions")
    };
    assert_eq!(
        (*window_cycle_ticks, *scale, starts.as_slice(), ends.as_slice()),
        (1280, 9, &[54][..], &[90][..])
    );
    assert_eq!(crate::world::next_due(control, 0), 5);
    let opens = [
        (6, 10),
        (149, 152),
        (291, 294),
        (433, 436),
        (575, 578),
        (718, 721),
        (860, 863),
        (1002, 1005),
        (1144, 1147),
    ];
    let enabled = |tick: i64| opens.iter().any(|&(lo, hi)| (lo..=hi).contains(&(tick % 1280)));
    for tick in 0..=1287 {
        assert_eq!(control.enabled_in(tick, 0), enabled(tick), "tick {tick}");
    }
    for runs_through in [false, true] {
        let mut world = world.clone();
        world.tick = 137;
        reset_clocks(&mut world, false, runs_through, &[0, 0]);
        for elapsed in 0..160 {
            let now = 137 + elapsed;
            assert_eq!(
                world.inserters[0].control.enabled_in(now, 0),
                enabled(if runs_through { now } else { elapsed }),
                "tick {now}, runs through {runs_through}"
            );
        }
    }
}

#[test]
fn configured_controls_install_the_drills_implicit_period_latency_and_order() {
    let mut value: Value = serde_json::from_str(include_str!(
        "../../../../../clock-generator/resources/config-samples/smelting/stone-brick/stone-brick-120-drill-direct-insert.json"
    ))
    .unwrap();
    value.as_object_mut().unwrap().remove("format");
    for lane in value["belts"][0]["lanes"].as_array_mut().unwrap() {
        lane["lane_end"] = serde_json::json!({"kind":"infinite"});
    }
    value["inserters"][0]["overrides"] = serde_json::json!({"enable_control":{"mode":"ALWAYS"}});
    value["drills"]["configs"][0]["overrides"] = serde_json::json!({"enable_control":{
        "mode":"CLOCKED", "ranges":[{"start":0,"end":10000}], "latency_ticks":2, "decider_build_order":7
    }});
    let config = config::config_of_value(value).unwrap();
    let data = serde_json::from_str(include_str!("../../../../../clock-generator/resources/data-filtered.json")).unwrap();
    let radius = RadiusTable::builtin();
    for cold_start in [false, true] {
        let options = RunOptions {
            cold_start: Some(cold_start),
            ..Default::default()
        };
        let input = RunInput {
            config: &config,
            options: &options,
            data: &data,
            radius: &radius,
            prepared: None,
            loss_series: false,
            members: Members::default(),
            copies: None,
        };
        let prepared = prepared(&input).unwrap();
        let period = prepared.plan.total_duration_ticks.to_decimal() as i64;
        let input = RunInput {
            prepared: Some(&prepared),
            ..input
        };
        let mut seen = false;
        let mut check = |stage: &str, world: &World| {
            if stage != "warmup_start" {
                return;
            }
            seen = true;
            assert!(matches!(world.inserters[0].control.kind, ControlKind::Always));
            let control = &world.drills[0].control;
            assert_eq!(control.decider_build_order, Some(7.0));
            assert!(control.is_game_clock && control.looks_ahead);
            let ControlKind::Clock {
                window_cycle_ticks,
                scale,
                starts,
                ends,
                ..
            } = &control.kind
            else {
                panic!("expected whole drill clock")
            };
            assert_eq!(
                (*window_cycle_ticks, *scale, starts.as_slice(), ends.as_slice()),
                (period, 1, &[0][..], &[period][..])
            );
            assert!(!control.enabled_in(world.tick, 1));
            assert!(control.enabled_in(world.tick, 2));
        };
        clock_run(&input, Some(&mut check)).unwrap();
        assert!(seen);
    }
}
