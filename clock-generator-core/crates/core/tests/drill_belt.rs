use engine::config::{build_of, parse_config, world_of, FactorioGameData, RadiusTable};
use engine::world::{ClockMemo, Control, ControlKind, Target, World};
use ruzstd::decoding::StreamingDecoder;
use std::io::Read;
use serde_json::{json, Value};

const SAMPLE: &str = include_str!("../../../../clock-generator/resources/config-samples/smelting/stone-brick/stone-brick-half-drill-belt.json");
const DATA: &str = include_str!("../../../../clock-generator/resources/data-filtered.json");

fn world() -> World {
    let data = serde_json::from_str(DATA).unwrap();
    let build = build_of(&parse_config(&sample().to_string()).unwrap(), &data).unwrap();
    world_of(&build, &data, &RadiusTable::builtin(), false).unwrap().0
}

fn sample() -> Value {
    let mut config: Value = serde_json::from_str(SAMPLE).unwrap();
    config.as_object_mut().unwrap().remove("format");
    config
}

fn refused(config: Value, field: &str) {
    let data: FactorioGameData = serde_json::from_str(DATA).unwrap();
    let error = parse_config(&config.to_string()).and_then(|config| build_of(&config, &data)).err().expect(field);
    assert!(error.contains(field), "{field}: {error}");
}

#[test]
fn rejects_unsupported_drill_belt_shapes_at_the_direct_entry() {
    let sample = sample();
    for (pointer, value, field) in [
        ("/drills/configs/0/type", json!("electric-mining-drill"), "electric-mining-drill"),
        ("/drills/configs/0/type", json!("burner-mining-drill"), "burner-mining-drill"),
        ("/drills/configs/0/type", json!("other-drill"), "other-drill"),
        ("/drills/configs/0/mined_item_name", json!({"name":"iron-ore","quality":"normal"}), "mined_item_name"),
        ("/drills/configs/0/speed_bonus", json!(5), "speed_bonus"),
        ("/drills/configs/0/productivity", json!(1), "productivity"),
        ("/drills/configs/0/position", Value::Null, "position"),
        ("/drills/configs/0/position/x", json!(1.5), "position"),
        ("/drills/configs/0/direction", Value::Null, "direction"),
        ("/drills/configs/0/direction", json!(4), "direction"),
        ("/drills/configs/0/target/id", json!(7), "target.id"),
        ("/drills/configs/0/target/drop", Value::Null, "target.drop"),
        ("/drills/configs/0/target/drop/kind", json!("front-straight"), "target.drop.kind"),
        ("/drills/configs/0/target/drop/lane", json!(1), "target.drop.lane"),
        ("/drills/configs/0/target/drop/tile", json!(7), "target.drop.tile"),
        ("/drills/configs/0/target/drop/front_end_position", Value::Null, "front_end_position"),
        ("/drills/configs/0/target/drop/front_end_position", json!(7), "front_end_position"),
        ("/belts/0/type", json!("express-transport-belt"), "type"),
        ("/belts/0/flow_direction", Value::Null, "flow_direction"),
        ("/belts/0/flow_direction", json!(8), "flow_direction"),
        ("/belts/0/lanes/0/ingredient", json!({"name":"stone","quality":"normal"}), "ingredient"),
        ("/belts/0/lanes/1/ingredient", json!({"name":"iron-ore","quality":"normal"}), "ingredient"),
        ("/belts/0/lanes/1/stack_size", json!(1), "stack_size"),
        ("/belts/0/lanes/0/lane_end/kind", json!("infinite"), "lane_end"),
        ("/belts/0/lanes/1/lane_end/kind", json!("infinite_end"), "lane_end"),
        ("/belts/0/lanes/1/lane_end/kind", json!("infinite"), "lane_end"),
        ("/inserters/0/source/pickup_layout", json!("front-straight-end"), "pickup_layout"),
        ("/inserters/0/source/pickup_layout", json!("bend-right-upstream"), "pickup_layout"),
        ("/inserters/0/source/pickup_length", json!(2), "pickup_length"),
        ("/inserters/0/source/near_lane", json!(1), "near_lane"),
        ("/inserters/0/position", Value::Null, "position"),
        ("/inserters/0/position/x", json!(3.5), "position"),
        ("/inserters/0/direction", Value::Null, "direction"),
        ("/inserters/0/direction", json!(8), "direction"),
        ("/inserters/1/sink", json!({"type": "belt", "id": 1}), "sink"),
        ("/setpoint/copies", json!(2), "copies"),
    ] {
        let mut config = sample.clone();
        *config.pointer_mut(pointer).unwrap() = value;
        refused(config, field);
    }
    for (pointer, key, value) in [
        ("/belts/0/lanes/1", "supply_rate", json!(4)),
        ("/belts/0/lanes/1", "underground_entrances", json!([-2])),
        ("/drills/configs/0", "overrides", json!({"enable_control": {"mode": "AUTO"}})),
    ] {
        let mut config = sample.clone();
        config.pointer_mut(pointer).unwrap()[key] = value;
        refused(config, key);
    }
    for status in ["unsupported", "unclassified"] {
        let mut config = sample.clone();
        config["inserters"][0]["source"]["pickup_capture"] = json!({"status": status, "reason": "inline"});
        refused(config, "pickup_layout");
    }
    let mut consumed = sample.clone();
    consumed["belts"][0]["lanes"][1]["consumption_per_second"] = json!(1);
    refused(consumed, "lane_end");
    // the whole words, which name the drill
    let words = |key: &str, value: Value| {
        let mut config = sample.clone();
        config["belts"][0]["lanes"][1][key] = value;
        let data: FactorioGameData = serde_json::from_str(DATA).unwrap();
        parse_config(&config.to_string()).and_then(|config| build_of(&config, &data)).err().unwrap()
    };
    assert_eq!(words("lane_end", json!({"kind": "infinite"})), "drill:1 belt.lanes.lane_end: both lanes must have a dead end");
    assert_eq!(words("supply_rate", json!(4)), "drill:1 belt.lanes.supply_rate: omit supply_rate on the drill-fed lane");
    let mut twice = sample.clone();
    let mut second = twice["drills"]["configs"][0].clone();
    second["id"] = json!(2);
    twice["drills"]["configs"].as_array_mut().unwrap().push(second);
    refused(twice, "target");
    let mut recycler = sample;
    recycler["machines"][0]["prototype"] = json!("recycler");
    recycler["machines"][0]["result_target"] = json!({"type": "belt", "id": 1});
    refused(recycler, "recycler");
}

#[test]
fn accepts_the_capture_of_a_pickup_that_the_import_supports() {
    let data: FactorioGameData = serde_json::from_str(DATA).unwrap();
    let mut config = sample();
    config["inserters"][0]["source"]["pickup_capture"] =
        json!({"status": "supported", "model": "belt", "model_version": 2, "entity_type": "transport-belt", "entity_name": "turbo-transport-belt"});
    let refusal = parse_config(&config.to_string()).and_then(|config| build_of(&config, &data)).err();
    assert_eq!(refusal, None);
}

/// Placed results of the drill and takes of its pickup over a fixed run, with the pickup on a clock.
fn outcome_of(config: Value) -> (f64, f64) {
    let data: FactorioGameData = serde_json::from_str(DATA).unwrap();
    let build = build_of(&parse_config(&config.to_string()).unwrap(), &data).unwrap();
    let mut world = world_of(&build, &data, &RadiusTable::builtin(), false).unwrap().0;
    let pickup = world.inserters.iter().position(|arm| arm.from_belt).unwrap();
    world.inserters[pickup].control = Control {
        is_game_clock: true, looks_ahead: true, decider_build_order: None,
        kind: ControlKind::Clock {
            window_cycle_ticks: 6000, scale: 1, starts: vec![0, 2960], ends: vec![340, 6000],
            offset: 0, dark_until: 0, memo: ClockMemo::default(),
        },
    };
    world.drills[0].control = Control::always();
    for _ in 0..2500 { world.run_tick().unwrap(); }
    (world.drills[0].results_placed, world.inserters[pickup].items_picked_up)
}

#[test]
fn an_omitted_lane_end_of_the_drill_belt_is_a_dead_end_with_the_same_outcome() {
    let stated = outcome_of(sample());
    assert!(stated.0 > 0.0, "stated: {stated:?}");
    for lanes in [vec![0], vec![1], vec![0, 1]] {
        let mut config = sample();
        for lane in &lanes {
            config["belts"][0]["lanes"][*lane].as_object_mut().unwrap().remove("lane_end");
        }
        assert_eq!(outcome_of(config), stated, "omitted lanes {lanes:?}");
    }
}

#[test]
fn pickup_gets_its_stone_from_the_drill_and_can_back_up_its_lane() {
    let mut world = world();
    let pickup = world.inserters.iter().position(|arm| arm.from_belt).unwrap();
    world.inserters[pickup].control = Control {
        is_game_clock: true, looks_ahead: true, decider_build_order: None,
        kind: ControlKind::Clock {
            window_cycle_ticks: 6000, scale: 1, starts: vec![0, 2960], ends: vec![340, 6000],
            offset: 0, dark_until: 0, memo: ClockMemo::default(),
        },
    };
    world.drills[0].control = Control::never();
    for _ in 0..240 { world.run_tick().unwrap(); }
    assert_eq!(world.inserters[pickup].items_picked_up, 0.0);

    world.drills[0].control = Control::always();
    for _ in 0..100 { world.run_tick().unwrap(); }
    assert_eq!(world.drills[0].results_placed, 4.0);
    assert_eq!(world.inserters[pickup].items_picked_up, 0.0);

    for _ in 0..2500 { world.run_tick().unwrap(); }
    let placed = world.drills[0].results_placed;
    let progress = world.drills[0].progress;
    assert_eq!(placed, 76.0);
    for _ in 0..120 { world.run_tick().unwrap(); }
    assert_eq!(world.drills[0].results_placed, placed);
    assert_eq!(world.drills[0].progress, progress);

    for _ in 0..240 { world.run_tick().unwrap(); }
    assert!(world.inserters[pickup].items_picked_up >= 16.0, "pickup: {:?}", world.inserters[pickup]);
    assert!(world.drills[0].results_placed > placed);
}

/// On a full lane the drill waits at the stack that the pickup takes next: its own next stack is there after the same update,
/// as in the recordings of a drill and an inserter that meet on one tile.
#[test]
fn a_drill_drops_in_the_update_in_which_the_pickup_takes_the_stack_at_its_spot() {
    // the world with a full, still lane and its drill stopped, the pickup free from tick 4001 on
    let full = || {
        let mut world = world();
        let pickup = world.inserters.iter().position(|arm| arm.from_belt).unwrap();
        world.inserters[pickup].control = Control {
            is_game_clock: true, looks_ahead: true, decider_build_order: None,
            kind: ControlKind::Clock {
                window_cycle_ticks: 6000, scale: 1, starts: vec![4000], ends: vec![6000], offset: 0, dark_until: 0, memo: ClockMemo::default(),
            },
        };
        world.drills[0].control = Control::always();
        for _ in 0..3990 { world.run_tick().unwrap(); }
        world.drills[0].control = Control::never();
        (world, pickup)
    };
    let stacks = |world: &mut World| {
        let tick = world.tick;
        let lane = &mut world.belts.shared_lanes[0];
        lane.advance_to(tick);
        lane.stacks.clone()
    };
    let (mut world, pickup) = full();
    let before = stacks(&mut world);
    for _ in 0..500 {
        if world.inserters[pickup].items_picked_up > 0.0 { break; }
        world.run_tick().unwrap();
    }
    assert_eq!(world.inserters[pickup].items_picked_up, 4.0);
    let first_take = world.tick;
    let after = stacks(&mut world);
    let taken = before.iter().find(|stack| !after.contains(stack)).unwrap().0;

    let (mut world, pickup) = full();
    let Target::Belt { spot, stack, .. } = &mut world.drills[0].target else { panic!("a drill onto a belt") };
    *spot = taken;
    let stack = *stack;
    let ore = world.drills[0].item;
    world.drills[0].held.add(ore, stack);
    world.drills[0].control = Control::always();
    let placed = world.drills[0].results_placed;
    while world.tick < first_take - 1 { world.run_tick().unwrap(); }
    assert_eq!((world.drills[0].results_placed, world.drills[0].status), (placed, engine::world::DRILL_WAITING_FOR_SPACE));
    world.run_tick().unwrap();
    assert_eq!(world.inserters[pickup].items_picked_up, stack);
    assert_eq!(world.drills[0].results_placed, placed + stack);
    assert_eq!(stacks(&mut world), before);
}

#[test]
fn b5_replays_recorded_drain_schedule() {
    // Independently reconstructed placement ticks from the B5 trace, after each Factorio update.
    const EXPECTED: &[u8] = include_bytes!("fixtures/drill-belt-b5-placements.csv.zst");
    let mut csv = String::new();
    StreamingDecoder::new(EXPECTED).unwrap().read_to_string(&mut csv).unwrap();
    let expected: Vec<_> = csv.lines().skip(1).map(|line| {
        let mut columns = line.split(',');
        let tick = columns.next().unwrap().parse::<i64>().unwrap();
        columns.next();
        assert_eq!(columns.next(), Some("0"));
        let placed = columns.next().unwrap().parse::<f64>().unwrap();
        (tick, placed)
    }).collect();

    let mut world = world();
    world.inserters.iter_mut().find(|arm| arm.from_belt).unwrap().control = Control::never();
    world.controls_changed();
    world.drills[0].control = Control::never();
    world.run_tick().unwrap(); // Update 1 powers the recorded drill. Mining starts on update 2.
    world.drills[0].control = Control::always();
    let mut placements = Vec::new();
    let mut drained = 0.0;
    let mut phase_counts = [0.0; 3];
    let mut previous = Vec::new();
    let mut paused_at = None;
    let mut wraps = Vec::new();
    for tick in 2..=7200 {
        let progress = world.drills[0].progress;
        let placed = world.drills[0].results_placed;
        world.run_tick().unwrap();
        let drill = &world.drills[0];
        let delta = drill.results_placed - placed;
        if delta != 0.0 {
            phase_counts[if tick <= 1800 { 0 } else if tick <= 5400 { 1 } else { 2 }] += delta;
            placements.push((tick, delta));
        }
        if tick < 100 && drill.progress < progress {
            wraps.push(tick);
        }
        assert_eq!(drill.bonus, 0.0);
        if (3500..=5400).contains(&tick) && drill.progress == progress {
            paused_at.get_or_insert(tick);
        }
        if tick == 99 || tick == 3650 || tick == 5401 {
            assert_eq!(drill.status, engine::world::DRILL_WORKING);
        }
        if (3651..=5400).contains(&tick) {
            assert_eq!(drill.status, engine::world::DRILL_WAITING_FOR_SPACE);
        }
        let lane = &mut world.belts.shared_lanes[0];
        lane.advance_to(tick);
        if tick == 3555 { assert_ne!(lane.stacks, previous); }
        if (3556..=5400).contains(&tick) { assert_eq!(lane.stacks, previous, "standing queue at {tick}"); }
        if tick == 5401 { assert!(drill.progress > progress); }
        previous.clone_from(&lane.stacks);
        if tick < 1800 || tick >= 5400 {
            while lane.stacks.first().is_some_and(|stack| stack.0 > 4.0 * 256.0) {
                drained += lane.take_at(0, 4.0);
            }
        }
        assert_eq!(drill.results_placed, drained + lane.items(), "stone conservation at {tick}");
    }
    assert_eq!(wraps, [26, 50, 74, 98]);
    assert_eq!(paused_at, Some(3651));
    assert_eq!(placements, expected);
    assert_eq!(phase_counts, [72.0, 76.0, 76.0]);
    assert_eq!(drained, 224.0);
    assert_eq!(world.belts.shared_lanes[0].items(), 0.0);
}

#[test]
fn ready_single_results_and_full_stacks_follow_belt_travel() {
    use engine::world::Target;
    for (speed, gaps) in [(8.0, &[8][..]), (16.0, &[4][..]), (24.0, &[3, 3, 2][..]), (32.0, &[2][..])] {
        for stack in [1.0, 4.0] {
            let mut world = world();
            world.belts.shared_lanes[0].speed = speed;
            let Target::Belt { stack: amount, .. } = &mut world.drills[0].target else { panic!("expected a belt target") };
            *amount = stack;
            let item = world.drills[0].item;
            world.drills[0].held.add(item, 10_000.0);
            world.inserters.iter_mut().find(|arm| arm.from_belt).unwrap().control = Control::never();
            world.controls_changed();
            let mut placements = Vec::new();
            for tick in 1..=320 {
                let before = world.drills[0].results_placed;
                world.run_tick().unwrap();
                let delta = world.drills[0].results_placed - before;
                if delta != 0.0 {
                    assert_eq!(delta, stack);
                    if tick >= 20 { placements.push(tick); }
                }
                let lane = &mut world.belts.shared_lanes[0];
                lane.advance_to(tick);
                while lane.stacks.first().is_some_and(|stack| stack.0 > 4.0 * 256.0) {
                    lane.take_at(0, stack);
                }
            }
            let actual: Vec<_> = placements.windows(2).map(|pair| pair[1] - pair[0]).collect();
            assert!(actual.len() >= 20);
            assert!((0..gaps.len()).any(|phase| actual.iter().enumerate()
                .all(|(index, actual)| *actual == gaps[(index + phase) % gaps.len()])),
                "speed {speed}, stack {stack}: {actual:?}");
        }
    }
}
