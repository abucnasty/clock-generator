//! The output lines of the import's fixtures as the join model runs them: a put on any spot of any line, by a line's
//! boundary included, lands on a line (fixture c2, whose stacks cross into an underground belt); the merge order of the
//! senders onto one receiving line reversed in both `lines` and `side_loads` still runs (fixture k); and drops whose side
//! loads land on two lanes of one belt do not compete (fixture h).
use super::*;
use crate::contracts::output_lines::OutputLines;
use crate::output_belt_hands::HandRecord;
use crate::output_belt::{JoinStack, GAP, STEP};
use serde_json::json;

const FIXTURES: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../clock-generator/src/import/fixtures/output-lines");

#[test]
fn kept_output_lines_go_in_as_a_fresh_install_puts_them() {
    let data = serde_json::from_str(include_str!("../../../../../clock-generator/resources/data-filtered.json")).unwrap();
    let mut sample: Value = serde_json::from_str(include_str!(
        "../../../../../clock-generator/resources/config-samples/science/electromagnetic/electromagnetic-480.json"
    )).unwrap();
    for member in ["format", "research"] { sample.as_object_mut().unwrap().remove(member); }
    let config = crate::config::config_of_value(sample).unwrap();
    let build = crate::config::build_of(&config, &data).unwrap();
    let radius = crate::config::RadiusTable::builtin();
    let kept = OneCopyLines::default();
    // the first install fills the store, and each later one takes a copy at the tick its own world stands at
    for (tick, record) in [(0, false), (700, true), (0, true), (90, false)] {
        let installed = |install: &dyn Fn(&mut World, &mut Labels) -> Option<Vec<DropStatus>>| {
            let (mut world, mut labels) = crate::config::world_of(&build, &data, &radius, false).unwrap();
            world.tick = tick;
            let statuses = install(&mut world, &mut labels);
            assert!(world.belts.output_belt.as_ref().is_some_and(|belt| belt.done == tick && belt.hands.evidence.is_some()));
            // later runs move and join only their own copy
            let state = format!("{:?} {:?}", world.belts, labels.output_belt_lines);
            let belt = world.belts.output_belt.as_mut().unwrap();
            belt.hands.evidence = None;
            belt.join_paths();
            assert!(!belt.ends.sections.is_empty());
            belt.put_down(belt.drops[0].0, tick + 1);
            belt.advance_to(tick + 2);
            (state, statuses.map(|statuses| format!("{statuses:?}")))
        };
        let fresh = installed(&|world, labels| install_one_copy(world, labels, &config).unwrap().statuses.filter(|_| record));
        let copied = installed(&|world, labels| kept.install(world, labels, &config, record).unwrap());
        assert_eq!(copied, fresh, "tick {tick}, record {record}");
    }
}

#[test]
fn a_front_drop_on_a_shut_output_line_matches_the_turbo_stack_four_recording() {
    let data = serde_json::from_str(include_str!("../../../../../clock-generator/resources/data-filtered.json")).unwrap();
    let config = crate::config::config_of_value(json!({
        "setpoint": {"item": {"name": "iron-plate", "quality": "normal"}, "items_per_second": 1, "copies": 1},
        "machines": [],
        "belts": [{"id": 1, "type": "turbo-transport-belt", "lanes": [
            {"ingredient": {"name": "copper-plate", "quality": "normal"}, "stack_size": 4}, {"ingredient": {"name": "iron-plate", "quality": "normal"}, "stack_size": 4}
        ]}],
        "chests": [{"id": 1, "type": "buffer-chest", "storage_size": 48, "item_filter": {"name": "iron-plate", "quality": "normal"}, "prototype": "steel-chest"}],
        "inserters": [{"id": 1, "prototype": "stack-inserter", "quality": "legendary",
            "source": {"type": "chest", "id": 1}, "sink": {"type": "belt", "id": 1}, "filters": [{"name": "iron-plate", "quality": "normal"}]}],
        "output_lines": {
            "copies": 1, "fallbacks": [], "splitters": [], "side_loads": [],
            "lines": [{"id": "last", "length": 256, "end": "shut"}, {"id": "upstream", "length": 1792, "feeds": "last"}],
            "drops": [{"inserter": 1, "copy": 1, "entity": null, "line": "last", "spot": 179}],
            "terminal_lanes": [{"line": "last", "belt": 1, "lane": 2, "physical": 2}]
        }
    })).unwrap();
    let build = crate::config::build_of(&config, &data).unwrap();
    let radius = crate::config::RadiusTable::builtin();
    // kinds-4, front-east-stack-inserter-legendary: offset from first attempt, position from the downstream end, items.
    let captures: [(i64, &[(i64, i64, f64)], f64); 4] = [
        (0, &[(0, 147, 4.0), (1, 179, 4.0), (2, 211, 4.0), (4, 211, 4.0)], 16.0),
        (2, &[(0, 147, 4.0), (1, 192, 4.0)], 8.0),
        (3, &[(0, 192, 4.0)], 12.0),
        (4, &[], 16.0),
    ];
    for (queue, expected, remaining) in captures {
        let (mut world, mut labels) = crate::config::world_of(&build, &data, &radius, false).unwrap();
        let installed = install_one_copy(&mut world, &mut labels, &config).unwrap().installed.expect("the output lines install");
        assert_eq!(installed.ids[0], "last");
        let belt = world.belts.output_belt.as_mut().unwrap();
        belt.lines[0].stacks = (0..queue).map(|id| JoinStack { id, position: id * GAP }).collect();
        belt.next_id = queue;

        let item = world.items.iter().position(|item| item.name == "iron-plate").unwrap();
        let mut actual = Vec::new();
        let mut held = 16.0;
        for offset in 0..=145 {
            world.tick = offset;
            if held == 0.0 {
                held = 16.0;
            }
            let arm = &mut world.inserters[0];
            arm.held = Some((item, held));
            arm.inventory.set(item, held);
            let room = world.drop_room_for_stack(0);
            let mut env = crate::world::Env {
                casting: None,
                machines: &mut world.machines, containers: &mut world.containers, belts: &mut world.belts,
                sched: &mut world.sched, rule_read: None, tick: world.tick,
            };
            crate::world::drop_drop(&mut world.inserters[0], &mut env).unwrap();
            let after = world.inserters[0].held.map_or(0.0, |(_, count)| count);
            assert_eq!(room, Some(after < held), "queue {queue}, offset {offset}");
            if after < held {
                let &(line, position) = world.belts.output_belt.as_ref().unwrap().put.last().expect("a placed stack");
                assert_eq!(line, 0, "queue {queue}, offset {offset}");
                actual.push((offset, position, held - after));
            }
            held = after;
        }
        assert_eq!(actual, expected, "queue {queue}");
        assert_eq!(held, remaining, "queue {queue}");
    }
}

fn fixture(name: &str) -> Value {
    serde_json::from_str(&std::fs::read_to_string(format!("{FIXTURES}/{name}/output_lines.json")).expect("the fixture")).expect("JSON")
}

fn graph_of_value(value: &Value) -> OutputLinesGraph {
    serde_json::from_value::<OutputLines>(value.clone()).expect("the section").decoded().expect("the full form")
}

/// The model of every line of the section, each drop numbered by its place in `drops` (from 1), its hands recorded as the
/// hands of traffic `100 + number`
fn model(value: &Value) -> OutputBelt {
    let graph = graph_of_value(value);
    let components = components_of(&graph);
    let all: Vec<usize> = (0..components.iter().copied().max().map_or(0, |m| m + 1)).collect();
    let join = join_of_graph(&graph, &components, &all, &|_, _, at| at as i64 + 1).expect("a join");
    let (mut belt, _, _) = model_of(&join, 0).expect("a model");
    let named: Vec<(usize, u64, i64)> = graph.drops.iter().enumerate().map(|(at, d)| (100 + at + 1, d.inserter, at as i64 + 1)).collect();
    for (at, d) in graph.drops.iter().enumerate() {
        belt.hands.add_drop(100 + at + 1, d.copy as i64);
    }
    belt.record_evidence(&named);
    belt
}

/// Each drop of `numbers` puts a hand of 16 (stacks of 4) down every `every` ticks from tick 1, a stack a tick where the
/// belt takes it, a hand starting only once the last is down; the records of the hands at `until`
fn hands(belt: &mut OutputBelt, numbers: &[i64], every: i64, until: i64) -> Vec<HandRecord> {
    let mut held: Vec<f64> = vec![0.0; numbers.len()];
    for tick in 1..=until {
        for (k, &at) in numbers.iter().enumerate() {
            if held[k] == 0.0 && (tick - 1) % every == 0 {
                held[k] = 16.0;
            }
            if held[k] > 0.0 && belt.try_place_held(100 + at as usize, at, tick, held[k], 4.0) {
                held[k] -= 4.0;
            }
        }
    }
    belt.hand_records(until)
}

#[test]
fn a_put_on_every_spot_by_a_line_boundary_lands_on_a_line_and_its_hands_cross_to_the_loader() {
    // c2: a lane runs 128 on its belt, 768 through an underground belt and on to a loader
    let section = fixture("c2");
    let lines: Vec<(String, i64)> = graph_of_value(&section).lines.iter().map(|l| (l.id.clone(), l.length)).collect();
    for (id, length) in lines {
        for spot in [0, 1, STEP - 1, STEP, length / 2, length - GAP - 1, length - GAP, length - STEP, length - 1] {
            if !(0..length).contains(&spot) {
                continue;
            }
            let mut moved = section.clone();
            moved["drops"][0]["line"] = Value::from(id.clone());
            moved["drops"][0]["spot"] = Value::from(spot);
            let mut belt = model(&moved);
            let records = hands(&mut belt, &[1], 64, 4000);
            // a hand of 16 every 64 ticks on an open lane: every hand started before the last 400 ticks is down and
            // has crossed to the loader
            assert!(records.len() >= 60, "{id} at {spot}: {} hands", records.len());
            // the belt takes a stack of a hand only as the one before has moved on (by a line's start, where no line is
            // upstream, a tick later): a put it refuses there is down within three ticks
            assert!(records.iter().all(|r| r.blocked.is_none_or(|b| r.last.is_some_and(|l| l - b <= 3))), "{id} at {spot}: {records:?}");
            assert!(records.iter().filter(|r| r.arrival < 3600).all(|r| r.last.is_some() && r.crossed.is_some()), "{id} at {spot}: {records:?}");
        }
    }
}

/// Fixture k with the two senders onto line 2/1 in the other order, in both `lines` and `side_loads`
fn reversed(mut section: Value) -> Value {
    let lines = section["lines"].as_array_mut().unwrap();
    let (a, b) = (lines.iter().position(|l| l["id"] == "6/2").unwrap(), lines.iter().position(|l| l["id"] == "6/1").unwrap());
    lines.swap(a, b);
    section["side_loads"].as_array_mut().unwrap().swap(0, 1);
    section
}

#[test]
fn the_merge_order_reversed_in_both_lines_and_side_loads_runs() {
    let section = fixture("k");
    let other = reversed(section.clone());
    assert_ne!(section, other);
    for value in [&section, &other] {
        let mut belt = model(value);
        let records = hands(&mut belt, &[1], 48, 3000);
        assert!(records.len() >= 60, "{} hands", records.len());
        assert!(records.iter().filter(|r| r.arrival < 2600).all(|r| r.crossed.is_some()), "{records:?}");
    }
}

#[test]
fn the_side_loads_of_fixture_b_take_its_three_drops_to_the_loader() {
    let mut belt = model(&fixture("b"));
    let records = hands(&mut belt, &[1, 2, 3], 96, 3000);
    for at in 1..=3u64 {
        let of: Vec<&HandRecord> = records.iter().filter(|r| r.inserter == at).collect();
        assert!(of.len() >= 30, "inserter {at}: {} hands", of.len());
        assert!(of.iter().filter(|r| r.arrival < 2600).all(|r| r.crossed.is_some()), "inserter {at}: {of:?}");
    }
}

#[test]
fn drops_that_side_load_onto_two_lanes_of_one_belt_do_not_compete() {
    // h: inserter 1's side belt lands on lane 2/1, inserter 2's on lane 2/2, from the opposite sides of belt 2
    let alone = hands(&mut model(&fixture("h")), &[1], 32, 2000);
    let together = hands(&mut model(&fixture("h")), &[1, 2], 32, 2000);
    let of_one = |records: &[HandRecord]| records.iter().filter(|r| r.inserter == 1).map(|r| (r.arrival, r.last, r.blocked, r.held, r.crossed)).collect::<Vec<_>>();
    assert_eq!(of_one(&together), of_one(&alone));
    assert!(together.iter().filter(|r| r.inserter == 2).count() >= 50);
}

const TWO_BELTS: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../clock-generator/src/entities/belt/join/fixtures/two-belts-of-fixture-i.json");
const SAMPLE: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../clock-generator/resources/config-samples/science/automation/automation-240.json");

/// The terminal lanes a hand's stacks reached by the window's end
fn terminals(hand: &Value) -> Vec<&Value> {
    hand["stacks"].as_array().unwrap().iter().map(|s| &s["terminal"]).filter(|t| !t.is_null()).collect()
}

#[test]
fn the_member_of_two_belts_of_fixture_i_gives_each_hand_the_terminal_lane_of_its_own_belt() {
    // fixture i twice: inserters 1 to 8 on the lines of belt 1, inserters 9 to 16 on a copy of them that ends on belt 2
    let section: Value = serde_json::from_str(&std::fs::read_to_string(TWO_BELTS).expect("the fixture")).expect("JSON");
    let mut value: Value = serde_json::from_str(&std::fs::read_to_string(SAMPLE).expect("the sample")).expect("JSON");
    let object = value.as_object_mut().expect("an object");
    object.remove("format");
    object.remove("output_belt");
    object["setpoint"]["copies"] = Value::from(1);
    object.insert("output_lines".into(), section.clone());
    let config = crate::config::config_of_value(value).expect("the config decodes");
    let graph = graph_of_value(&section);
    let components = components_of(&graph);
    let all: Vec<usize> = (0..components.iter().copied().max().map_or(0, |m| m + 1)).collect();
    let (_, _, ids) = model_of(&join_of_graph(&graph, &components, &all, &|_, _, at| at as i64 + 1).expect("a join"), 0).expect("a model");
    let mut belt = model(&section);
    let numbers: Vec<i64> = (1..=16).collect();
    let records = hands(&mut belt, &numbers, 96, 3000);
    let statuses: Vec<DropStatus> = graph.drops.iter().map(|d| DropStatus { inserter: d.inserter, copy: d.copy, status: Status::Graph }).collect();
    let window = judged_window(3000, 96.0);
    let member = serde_json::to_value(lines_member(&statuses, window, &records, 0, &ids, &config)).unwrap();
    assert_eq!(member["window"], serde_json::json!([window.0, window.1]));
    assert_eq!(member["statuses"].as_array().unwrap().len(), 16);
    let hands = member["hands"].as_array().unwrap();
    for inserter in 1..=16u64 {
        let of: Vec<&Value> = hands.iter().filter(|h| h["inserter"] == inserter).collect();
        assert!(of.len() >= 20, "inserter {inserter}: {} hands", of.len());
        let belt = if inserter <= 8 { 1 } else { 2 };
        assert!(of.iter().flat_map(|h| terminals(h)).all(|t| t["belt"] == belt), "inserter {inserter}: {:?}", of[0]["stacks"]);
    }
    // both lanes of both belts have their hands
    let mut lanes: Vec<(u64, u64)> = hands.iter().flat_map(|h| terminals(h)).map(|t| (t["belt"].as_u64().unwrap(), t["lane"].as_u64().unwrap())).collect();
    lanes.sort_unstable();
    lanes.dedup();
    assert_eq!(lanes, vec![(1, 1), (1, 2), (2, 1), (2, 2)]);
}

/// Recorded on turbo belts (Factorio 2.1.24, runs `age-turbo` and `ends-turbo` of the belt drop timing family): beside an exit
/// and from downstream of it the drop spot is 1/256 inside the exit's half tile, and the first stack on an empty belt lands
/// 33/256 into it, so 95/256 from the tile's end. A hand on one line with the tunnel then drops at 0, 1, 2 and 4 ticks.
#[test]
fn drops_beside_an_exit_and_from_downstream_land_where_the_game_puts_them() {
    for inserter in ["beside", "downstream"] {
        let spot = drop_spot_on(&DropTile::Underground(UndergroundDropTile { underground: "exit".into(), inserter: inserter.into(), tunnel_tiles: None }), 1).unwrap();
        assert_eq!(spot - STEP, 95, "{inserter}");
    }
    for (underground, inserter, spot) in [("exit", "upstream", 77), ("entrance", "beside", 128), ("entrance", "upstream", 128), ("entrance", "downstream", 179)] {
        assert_eq!(drop_spot_on(&DropTile::Underground(UndergroundDropTile { underground: underground.into(), inserter: inserter.into(), tunnel_tiles: None }), 1), Ok(spot), "{underground} {inserter}");
    }
}
