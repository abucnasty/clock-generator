//! The simulator's drill and shared lane against recorded drills on belts (Factorio 2.1.24): eight builds from their first
//! update on, every stack of the lane, both bars and the status in every update. Among them drills that always hold more than
//! one full drop, drills behind single items on all four kinds of belt, and six drills in a row.
use super::*;
use crate::config::{build_of, parse_config, world_of, RadiusTable};
use crate::world::belts::shared_lane::{SettledHead, SharedLane};
use crate::world::World;
use serde::Deserialize;
use std::io::Read;

const SAMPLE: &str = include_str!("../../../../../clock-generator/resources/config-samples/smelting/stone-brick/stone-brick-half-drill-belt.json");
const DATA: &str = include_str!("../../../../../clock-generator/resources/data-filtered.json");

#[derive(Deserialize)]
struct Build {
    name: String,
    speed: f64,
    tiles: f64,
    /// The recorded belt ends here; else it runs on and the probe takes what passes its last two tiles
    end: bool,
    drills: Vec<DrillFacts>,
    rows: Vec<Row>,
}

#[derive(Deserialize)]
struct DrillFacts {
    spot: f64,
    step: f64,
    bonus_step: f64,
    mining_time: f64,
    stack: f64,
    burner: bool,
}

/// An update: each drill's bars and status, the stacks downstream first with their items, the place of an item the probe put on
/// the belt after it, whether each drill was on, whether its status is to be compared, whether the probe empties the belt's end
#[derive(Deserialize)]
struct Row(Vec<(f64, f64, String)>, Vec<(f64, f64)>, Option<f64>, Vec<bool>, Vec<bool>, bool);

fn world_of_sample() -> World {
    let mut sample: serde_json::Value = serde_json::from_str(SAMPLE).unwrap();
    sample.as_object_mut().unwrap().remove("format");
    let data = serde_json::from_str(DATA).unwrap();
    let mut world = world_of(&build_of(&parse_config(&sample.to_string()).unwrap(), &data).unwrap(), &data, &RadiusTable::builtin(), false).unwrap().0;
    for arm in &mut world.inserters {
        arm.control = Control::never();
    }
    world
}

/// The first update in which the simulator differs from the recording, and what differs
fn first_difference(build: &Build) -> Option<String> {
    let mut world = world_of_sample();
    world.belts.shared_lanes[0] = SharedLane::empty_from_producer(build.speed, 4.0, build.tiles);
    let one = world.drills[0].clone();
    world.drills = build.drills.iter().map(|facts| {
        let mut drill = one.clone();
        (drill.step, drill.bonus_step, drill.mining_time) = (facts.step, facts.bonus_step, facts.mining_time);
        if let Target::Belt { spot, stack, .. } = &mut drill.target {
            (*spot, *stack) = (facts.spot, facts.stack);
        }
        if facts.burner {
            drill.energy = Some(SuppliedBurner { per_tick: 0.0025, buffer: 0.0 });
        }
        drill
    }).collect();
    let end = build.tiles * 256.0;
    for (tick, rows) in (1..).zip(build.rows.windows(2)) {
        let [before, Row(drills, stacks, _, on, compared, _)] = rows else { unreachable!() };
        let lane = &mut world.belts.shared_lanes[0];
        if let Some(x) = before.2 {
            let at = lane.stacks.partition_point(|stack| stack.0 > x);
            lane.stacks.insert(at, (x, 1.0));
        }
        if before.5 {
            lane.stacks.retain(|stack| if build.end { stack.0 < end } else { stack.0 <= end - 512.0 });
        }
        lane.settled = SettledHead(0);
        for (drill, &on) in world.drills.iter_mut().zip(on) {
            drill.control = if on { Control::always() } else { Control::never() };
        }
        world.controls_changed();
        world.run_tick().unwrap();
        let lane = &mut world.belts.shared_lanes[0];
        lane.advance_to(tick);
        if lane.stacks != *stacks {
            return Some(format!("{} update {tick}: stacks {:?}, the game {stacks:?}", build.name, lane.stacks));
        }
        for (k, (drill, (progress, bonus, status))) in world.drills.iter().zip(drills).enumerate() {
            if (drill.progress - progress).abs() > 1e-6 || (drill.bonus - bonus).abs() > 1e-6 {
                return Some(format!("{} update {tick}: drill {k} at {} and {}, the game {progress} and {bonus}", build.name, drill.progress, drill.bonus));
            }
            let shown = if drill.status == DRILL_WAITING_FOR_SPACE { "waiting_for_space_in_destination" } else { "working" };
            if compared[k] && shown != status {
                return Some(format!("{} update {tick}: drill {k} {shown}, the game {status}", build.name));
            }
        }
    }
    None
}

#[test]
fn drills_on_belts_do_what_the_recorded_ones_did_in_every_update() {
    let mut text = String::new();
    ruzstd::decoding::StreamingDecoder::new(&include_bytes!("../../tests/fixtures/recorded-drills-on-belts.json.zst")[..])
        .unwrap()
        .read_to_string(&mut text)
        .unwrap();
    let builds: Vec<Build> = serde_json::from_str(&text).unwrap();
    assert_eq!(builds.len(), 8);
    assert_eq!(builds.iter().filter_map(first_difference).collect::<Vec<_>>(), Vec::<String>::new());
}

/// Between stacks that stand 65 apart a stack fits each time, 64 behind one and 1 ahead of the other: almost two stacks for each
/// 64/256 of the lane. The raw record has room for them.
#[test]
fn a_shared_lane_as_full_as_drops_can_make_it_is_recorded() {
    let mut world = world_of_sample();
    let lane = &mut world.belts.shared_lanes[0];
    let end = lane.end;
    lane.stacks.clear();
    let mut at = end;
    while at >= 0.0 {
        lane.stacks.push((at, 4.0));
        at -= 65.0;
    }
    let apart = lane.stacks.clone();
    for pair in apart.windows(2) {
        assert!(lane.place_produced_stack(0, pair[1].0 + 21.0, 4.0), "no drop between {} and {}", pair[0].0, pair[1].0);
    }
    assert_eq!(lane.stacks.len(), 2 * apart.len() - 1);
    assert!(lane.stacks.len() > (end / 64.0) as usize + 1);
    let mut row = Vec::new();
    crate::record::record(&world, &mut row);
    assert!(apart.iter().all(|stack| row.contains(&stack.0)));
}
