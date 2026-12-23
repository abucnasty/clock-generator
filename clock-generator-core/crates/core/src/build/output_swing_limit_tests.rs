use super::*;
use serde::Deserialize;
use std::io::Read;
use std::path::PathBuf;

use super::swing_limit::{blocked_burst_wait, replay_check_set, Buffer};

#[derive(Deserialize)]
struct Recording {
    name: String,
    factorio: String,
    belt_stack_size: usize,
    belt_tier: Option<String>,
    lines: Vec<(String, i64)>,
    put_ons: Vec<(i64, String, i64, u8)>,
    rows: Vec<Vec<(usize, i64)>>,
}

fn recordings() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../../clock-generator/tests/game/mechanics/belt-join/recordings")
}

fn read_recording(name: &str) -> Recording {
    let json = read_zstd(recordings().join(format!("{name}.json.zst")));
    serde_json::from_str(&json).unwrap()
}

fn read_zstd(path: PathBuf) -> String {
    let file = std::fs::File::open(path).unwrap();
    let mut json = String::new();
    ruzstd::decoding::StreamingDecoder::new(file)
        .unwrap()
        .read_to_string(&mut json)
        .unwrap();
    json
}

#[test]
fn curved_buffer_room_and_both_free_travel_observations_match_the_game() {
    let buffer = Buffer {
        route_after_drop: 295,
        spot: 128,
        step: 32,
        join_point: 67,
    };
    assert_eq!(buffer.room(), 8);
    assert_eq!(buffer.free_join(), ((12, 7), (13, 42)));
    for (name, drop_tick, sender, receiver) in [
        ("curve-free", 233, "9,2/2", "9,1/2"),
        ("pck-lone-exit-curved", 125, "5,3/1", "5,4/1"),
    ] {
        let copy = read_recording(name);
        assert_eq!((copy.put_ons[0].0, copy.put_ons[0].2), (drop_tick, 96));
        let line = |id| copy.lines.iter().position(|(name, _)| name == id).unwrap();
        let ((before, sender_pos), (after, receiver_pos)) = buffer.free_join();
        let sender = line(sender);
        let receiver = line(receiver);
        let before = &copy.rows[(drop_tick + before) as usize];
        let after = &copy.rows[(drop_tick + after) as usize];
        assert!(before.contains(&(sender, sender_pos)), "{name}");
        assert!(!before.iter().any(|&(line, _)| line == receiver), "{name}");
        assert!(after.contains(&(receiver, receiver_pos)), "{name}");
    }
}

#[test]
fn blocked_service_proves_only_the_wait_visible_in_both_judged_spans() {
    // First period [0, 40) with no service. The fourth put of the second
    // hand is refused at 16. Recovery cannot precede tick 28.
    let free_puts = [0, 1, 2, 4, 12, 13, 14, 16];
    assert_eq!(
        blocked_burst_wait(7, &free_puts, Some(28), &[0..40, 10..22]),
        Some(6)
    );
    assert_eq!(
        blocked_burst_wait(7, &free_puts, Some(28), &[0..40, 29..35]),
        None
    );
    assert_eq!(
        blocked_burst_wait(7, &free_puts, Some(28), &[0..40, 10..16]),
        None
    );
    assert_eq!(
        blocked_burst_wait(7, &free_puts, None, &[0..40, 10..22]),
        None
    );
}

#[test]
fn short_buffers_limit_one_and_two_swings_during_zero_service() {
    let puts = [
        100, 101, 102, 104, 112, 113, 114, 116, 124, 125, 126, 128, 136, 137, 138, 140, 148, 149,
        150, 152,
    ];
    // Straight two tiles: 4 + 3 queued stacks. Straight plus outside curve:
    // 5 + 3. The oldest upstream pack has the join closed through tick 152.
    for (path, room, limit) in [(256, 7, 1), (295, 8, 2)] {
        let buffer = Buffer {
            route_after_drop: path,
            spot: 128,
            step: 32,
            join_point: 67,
        };
        assert_eq!(buffer.room(), room);
        let allowed = (1..=5).filter(|n| {
            blocked_burst_wait(room, &puts[..4 * n], Some(153), &[80..160, 90..156]).unwrap_or(0)
                == 0
        });
        assert_eq!(allowed.last(), Some(limit));
    }
}

#[test]
fn replay_matches_the_measured_cadence_and_backups_of_the_check_set() {
    // Piece 6's published per-copy observations. A wait-free row only fixes a
    // lower bound on the room in the scheduled burst.
    let cases = [
        ("turbo-s4-b1-l0-n3", 3, None),
        ("turbo-s4-b2-l0-n3", 3, None),
        ("turbo-s4-b4-l0-n3", 3, None),
        ("turbo-s4-b1-l50-n1", 0, Some((185, 228))),
        ("turbo-s4-b1-l50-n2", 0, Some((185, 228))),
        ("turbo-s4-b2-l50-n2", 1, Some((189, 228))),
        ("turbo-s4-b2-l50-n3", 1, Some((189, 228))),
        ("turbo-s4-b4-l50-n4", 3, Some((197, 228))),
        ("turbo-s4-b4-l50-n5", 3, Some((197, 228))),
        ("turbo-s4-b1-l100-n1", 0, Some((197, 268))),
        ("turbo-s4-b2-l100-n1", 1, None),
        ("turbo-s4-b2-l100-n2", 1, Some((201, 268))),
        ("turbo-s4-b4-l100-n3", 3, None),
        ("turbo-s4-b4-l100-n4", 3, Some((209, 268))),
        ("yellow-s4-b2-l50-nfree", 1, Some((321, 444))),
        ("yellow-s4-b2-l50-nwait", 1, Some((321, 444))),
        ("red-s4-b2-l50-nfree", 1, Some((217, 284))),
        ("red-s4-b2-l50-nwait", 1, Some((217, 284))),
        ("blue-s4-b2-l50-nfree", 1, Some((197, 247))),
        ("blue-s4-b2-l50-nwait", 1, Some((197, 247))),
        ("turbo-s1-b2-h4-n1", 1, None),
        ("turbo-s1-b2-h4-n2", 1, Some((177, 228))),
    ];
    let committed = std::fs::read_dir(recordings())
        .unwrap()
        .filter(|entry| {
            entry
                .as_ref()
                .unwrap()
                .file_name()
                .to_str()
                .unwrap()
                .starts_with("pck-5c-")
        })
        .count();
    assert_eq!(committed, cases.len());
    for (name, free, wait) in cases {
        let copy = read_recording(&format!("pck-5c-{name}"));
        assert_eq!(copy.factorio, "2.1.24");
        assert_eq!(copy.rows.len(), 2401);
        let replay = replay_check_set(
            &copy.name,
            copy.belt_tier.as_deref().unwrap(),
            copy.belt_stack_size,
            &copy.lines,
            &copy.put_ons,
            &copy.rows,
        );
        assert_eq!(replay.free_swings, free, "{name}");
        assert_eq!(replay.first_wait, wait, "{name}");
        assert!(replay.clears_between_bursts, "{name}");
        let bound = replay.bound;
        if let Some((start, recovery)) = wait {
            assert!((0..=(recovery - start)).contains(&bound), "{name}: {bound}");
            if name.contains("l100") {
                assert!(bound > 0, "{name}");
            }
        } else {
            assert_eq!(bound, 0, "{name}");
        }
        println!("{name}: {free} free, wait {wait:?}, clears, bound {bound}");
    }
}

fn automation_output_lines() -> OutputLinesGraph {
    let section: crate::contracts::output_lines::OutputLines = serde_json::from_str(include_str!(
        "../../../../../clock-generator/src/entities/belt/join/fixtures/converted-output-lines/automation-240.json"
    ))
    .unwrap();
    section.decoded().unwrap()
}

#[test]
fn automation_travel_uses_the_recorded_departure_and_pass_events() {
    let graph = automation_output_lines();
    let entered = |copy: u64, prefixes: &[&str]| {
        let (mut belt, ids) = replay_output_lines(&graph).unwrap();
        let target = graph.drops.iter().position(|d| d.copy == copy).unwrap();
        assert!(belt.put_down((target + 1) as i64, 0));
        let mut ticks = vec![None; prefixes.len()];
        for tick in 1..240 {
            belt.hand_records(tick);
            for (id, line) in ids.iter().zip(&belt.lines) {
                if line.stacks.is_empty() {
                    continue;
                }
                for (k, prefix) in prefixes.iter().enumerate() {
                    if id.starts_with(prefix) {
                        ticks[k].get_or_insert(tick);
                    }
                }
            }
        }
        ticks.into_iter().map(Option::unwrap).collect::<Vec<_>>()
    };
    let first = entered(
        1,
        &[
            "stretch 1 right lane: the tile of the side load of copy 1",
            "stretch 1 right lane: side load of copy 1 to ",
            "stretch 1 right lane: side load of copy 2 to ",
        ],
    );
    assert_eq!(first, [13, 15, 87]); // Landing, exit-line departure, then 72 ticks to the next departure.
    let fifth = entered(
        5,
        &[
            "stretch 2 right lane: drop of copy 5 to ",
            "stretch 2 right lane: side load of copy 6 to ",
        ],
    );
    assert_eq!(fifth, [4, 88]); // 84 ticks from leaving the drop tile to leaving the exit line.
}

#[test]
fn automation_witness_holds_the_third_swing_of_copies_four_and_eight() {
    let graph = automation_output_lines();
    let (mut belt, ids) = replay_output_lines(&graph).unwrap();
    let named: Vec<_> = graph
        .drops
        .iter()
        .enumerate()
        .map(|(at, drop)| {
            belt.hands.add_drop(at, drop.copy as i64);
            (at, drop.inserter, (at + 1) as i64)
        })
        .collect();
    belt.record_evidence(&named);
    let mut next_phase = vec![0; named.len()];
    let mut in_hand = vec![0; named.len()];
    let mut peaks = vec![0; named.len()];
    let buffer_lines: Vec<_> = graph
        .drops
        .iter()
        .map(|drop| {
            drop.line
                .starts_with("side belt")
                .then(|| ids.iter().position(|id| id == &drop.line).unwrap())
        })
        .collect();
    let phases = [10, 22, 34, 118, 130, 142];
    let period = 216;
    for tick in 0..6 * period {
        for (at, &(_, _, drop)) in named.iter().enumerate() {
            let phase = next_phase[at];
            if in_hand[at] == 0
                && tick >= period * (phase / phases.len()) as i64 + phases[phase % phases.len()]
            {
                in_hand[at] = 16;
                next_phase[at] += 1;
            }
            if in_hand[at] > 0 && belt.try_place_held(at, drop, tick, f64::from(in_hand[at]), 4.0) {
                in_hand[at] -= 4;
            }
        }
        belt.hand_records(tick);
        for (at, line) in buffer_lines.iter().enumerate() {
            if let Some(line) = *line {
                let count = belt.lines[line].stacks.len()
                    + belt.put.iter().filter(|put| put.0 == line).count();
                peaks[at] = peaks[at].max(count);
            }
        }
    }
    let records = belt.hand_records(6 * period);
    for hand in &records {
        let judged = judged_wait(hand);
        let refused_put = refused_put_wait(hand, 6 * period);
        assert!(refused_put <= judged, "{hand:?}");
        if (2 * period..4 * period).contains(&hand.arrival)
            && (refused_put != ReplayWait::Ticks(0) || judged != ReplayWait::Ticks(0))
        {
            println!(
                "copy {} at {}: refused-put wait {refused_put:?}, judged wait {judged:?}",
                hand.copy, hand.arrival
            );
        }
    }
    let queued: Vec<_> = records
        .iter()
        .filter(|hand| hand.copy < 9 && refused_put_wait(hand, 6 * period) != ReplayWait::Ticks(0))
        .map(|hand| (hand.copy, hand.arrival, hand.queued, hand.last))
        .collect();
    let copies: std::collections::BTreeSet<_> = queued.iter().map(|row| row.0).collect();
    assert_eq!(copies, [4, 8].into_iter().collect(), "{queued:?}");
    assert!(
        queued
            .iter()
            .all(|row| [34, 142].contains(&(row.1 % period))),
        "{queued:?}"
    );
    let peak = |copy: usize| peaks[copy - 1];
    assert_eq!(
        [1, 2, 3, 6, 7].map(peak),
        [6; 5],
        "buffer peaks by copy: {peaks:?}"
    );

    let mut input: serde_json::Value = serde_json::from_str(include_str!(
        "../../../../../clock-generator/resources/config-samples/science/automation/automation-240.json"
    ))
    .unwrap();
    input.as_object_mut().unwrap().remove("format");
    let config = crate::contracts::config::config_of_value(input).unwrap();
    let window = judged_window(6 * period, period as f64);
    for end in window.0..=window.1 {
        for hand in records.iter().filter(|hand| hand.arrival < end) {
            let hand = hand.at(end);
            let judged = judged_wait(&hand);
            let refused_put = refused_put_wait(&hand, end);
            assert!(refused_put <= judged, "cutoff {end}: {hand:?}");
        }
    }
    let member = serde_json::to_value(lines_member(&[], window, &records, 0, &ids, &config)).unwrap();
    let hand = member["hands"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["copy"] == 5 && row["arrival"] == 442)
        .unwrap();
    println!("judged window {window:?}; copy 5 hand {hand}");
    assert!(hand["queued"].is_null(), "{hand}");
    assert_eq!(hand["last"], 446, "{hand}");
    assert_eq!(hand["held"], 672, "{hand}");
    assert_eq!(hand["crossed"], 806, "{hand}");
    assert_eq!(
        hand["crossed"].as_i64().unwrap() - hand["held"].as_i64().unwrap(),
        134
    );
}

/// As in `core-result.ts`, a merge hold starts at the earlier event and
/// recovers at the last merge. An unfinished wait sorts after any finite wait.
#[derive(Debug, PartialEq, Eq, PartialOrd, Ord)]
enum ReplayWait {
    Ticks(i64),
    Open,
}

fn judged_wait(hand: &crate::output_belt_hands::HandRecord) -> ReplayWait {
    let wait = |start: Option<i64>, recovery: Option<i64>| match start {
        None => ReplayWait::Ticks(0),
        Some(start) => recovery.map_or(ReplayWait::Open, |end| ReplayWait::Ticks(end - start)),
    };
    wait(
        hand.queued.into_iter().chain(hand.held).min(),
        if hand.held.is_some() {
            hand.crossed
        } else {
            hand.last
        },
    )
}

fn refused_put_wait(hand: &crate::output_belt_hands::HandRecord, cutoff: i64) -> ReplayWait {
    let first_missed = [0, 1, 2, 4]
        .into_iter()
        .enumerate()
        .find_map(|(i, offset)| {
            let expected = hand.arrival + offset;
            (expected < cutoff && hand.stacks.get(i).is_none_or(|stack| stack.put > expected))
                .then_some(expected)
        });
    match first_missed {
        None => ReplayWait::Ticks(0),
        Some(start) => hand
            .last
            .filter(|&last| last < cutoff)
            .map_or(ReplayWait::Open, |last| ReplayWait::Ticks(last - start)),
    }
}

#[test]
fn a_late_put_on_a_shared_straight_buffer_can_have_zero_judged_wait() {
    use serde_json::json;
    let section: crate::contracts::output_lines::OutputLines = serde_json::from_value(json!({
        "lines": [
            {"id":"upstream drop", "length":256, "feeds":"downstream drop"},
            {"id":"downstream drop", "length":256, "feeds":"sender"},
            {"id":"sender", "length":256},
            {"id":"receiver", "length":256, "feeds":"loader"},
            {"id":"loader", "length":128, "end":"loader"}
        ],
        "side_loads":[{"sender":"sender", "receiver":"receiver", "side":"downstream", "onto":"belt"}],
        "splitters":[],
        "drops":[
            {"inserter":1, "copy":1, "entity":null, "line":"upstream drop", "spot":128},
            {"inserter":2, "copy":1, "entity":null, "line":"downstream drop", "spot":128}
        ],
        "terminal_lanes":[{"line":"loader", "belt":1, "lane":1, "physical":1}],
        "copies":1,
        "fallbacks":[]
    })).unwrap();
    let (mut belt, _) = replay_output_lines(&section.decoded().unwrap()).unwrap();
    belt.hands.add_drop(0, 1);
    belt.hands.add_drop(1, 1);
    belt.record_evidence(&[(0, 1, 1), (1, 2, 2)]);
    let mut held = [16, 16];
    for tick in 0..64 {
        for (arm, start) in [1, 15].into_iter().enumerate() {
            if tick >= start
                && held[arm] > 0
                && belt.try_place_held(arm, (arm + 1) as i64, tick, f64::from(held[arm]), 4.0)
            {
                held[arm] -= 4;
            }
        }
    }
    let records = belt.hand_records(64);
    assert_eq!(records.len(), 2);
    let put_offsets = |hand: &crate::output_belt_hands::HandRecord| {
        hand.stacks
            .iter()
            .map(|stack| stack.put - hand.arrival)
            .collect::<Vec<_>>()
    };
    assert_eq!(put_offsets(&records[0]), [0, 1, 2, 4]);
    let hand = &records[1];
    let offsets = put_offsets(hand);
    let judged = judged_wait(hand);
    println!("downstream hand offsets {offsets:?}, record {hand:?}, judged {judged:?}");
    assert_eq!(offsets, [0, 2, 4, 6]);
    assert_eq!(refused_put_wait(hand, 64), ReplayWait::Ticks(5));
    assert_eq!(judged, ReplayWait::Ticks(0));
}

#[test]
fn shared_buffer_schedule_matches_the_recorded_rows_without_using_its_arm_puts() {
    let copy = read_recording("pck-shared-buffer-14-9-3-busy");
    let fixture = recordings()
        .with_file_name("core-fixtures")
        .join(format!("{}.json.zst", copy.name));
    let graph: serde_json::Value = serde_json::from_str(&read_zstd(fixture)).unwrap();
    let output_lines: crate::contracts::output_lines::OutputLines =
        serde_json::from_value(graph["output_lines"].clone()).unwrap();
    let graph = output_lines.decoded().unwrap();
    let (mut belt, ids) = replay_output_lines(&graph).unwrap();
    let mut held = vec![0; graph.drops.len()];
    let mut next_attempt = vec![0; graph.drops.len()];
    let mut hands = vec![0; graph.drops.len()];
    for (at, drop) in graph.drops.iter().enumerate() {
        belt.hands.add_drop(at, drop.copy as i64);
    }
    let named: Vec<_> = graph
        .drops
        .iter()
        .enumerate()
        .map(|(at, drop)| (at, drop.inserter, (at + 1) as i64))
        .collect();
    belt.record_evidence(&named);
    let mut feeds = copy.put_ons.iter().filter(|put| put.3 == 0).peekable();
    for (tick, row) in copy.rows.iter().enumerate() {
        let tick = tick as i64;
        while feeds.peek().is_some_and(|put| put.0 == tick) {
            let (_, name, pos, _) = feeds.next().unwrap();
            let line = ids.iter().position(|id| id == name).unwrap();
            belt.put.push((line, *pos));
            belt.hands.evidence.as_mut().unwrap().put_owner.push(None);
        }
        belt.hand_records(tick);
        // Each supply gets two hands every 128 ticks from tick 120, and its
        // first full hand reaches the belt five ticks after the refill.
        if tick >= 125 && (tick - 125) % 128 == 0 {
            hands.iter_mut().for_each(|n| *n += 2);
        }
        for at in (0..graph.drops.len()).rev() {
            if tick < next_attempt[at] {
                continue;
            }
            if held[at] == 0 && hands[at] > 0 {
                held[at] = 16;
                hands[at] -= 1;
            }
            if held[at] > 0
                && belt.try_place_held(at, (at + 1) as i64, tick, f64::from(held[at]), 4.0)
            {
                held[at] -= 4;
                next_attempt[at] = tick + if held[at] == 0 { 8 } else { 1 };
            }
        }
        let mut observed: Vec<_> = row
            .iter()
            .map(|&(line, pos)| (copy.lines[line].0.as_str(), pos))
            .collect();
        let mut replayed: Vec<_> = ids
            .iter()
            .zip(&belt.lines)
            .flat_map(|(id, line)| line.stacks.iter().map(move |s| (id.as_str(), s.position)))
            .chain(
                belt.put
                    .iter()
                    .map(|&(line, pos)| (ids[line].as_str(), pos)),
            )
            .collect();
        observed.sort_unstable();
        replayed.sort_unstable();
        assert_eq!(replayed, observed, "{} tick {tick}", copy.name);
    }
    let hands = belt.hand_records(copy.rows.len() as i64 - 1);
    for hand in &hands {
        let end = copy.rows.len() as i64;
        let hand_end = hand.last.unwrap_or(end - 1);
        for cutoff in hand.arrival + 1..=(hand_end + 1).min(end) {
            let cut = hand.at(cutoff);
            let refused_put_wait = refused_put_wait(&cut, cutoff);
            let judged = judged_wait(&cut);
            assert!(
                refused_put_wait <= judged,
                "{} cutoff {cutoff} hand {hand:?}: refused {refused_put_wait:?}, judged {judged:?}",
                copy.name
            );
        }
    }
}

#[test]
fn isolated_straight_buffers_still_need_a_bound_on_actual_hand_phases() {
    let graph: crate::config::OutputLines = serde_json::from_value(serde_json::json!({
        "copies": 2,
        "lines": [
            {"id": "upstream buffer", "length": 256},
            {"id": "downstream buffer", "length": 256},
            {"id": "upstream main", "length": 256, "feeds": "downstream main"},
            {"id": "downstream main", "length": 1280, "feeds": "loader"},
            {"id": "loader", "length": 128, "end": "loader"}
        ],
        "side_loads": [
            {"sender": "upstream buffer", "receiver": "upstream main", "side": "downstream", "onto": "belt"},
            {"sender": "downstream buffer", "receiver": "downstream main", "side": "downstream", "onto": "belt"}
        ],
        "splitters": [],
        "drops": [
            {"copy": 1, "inserter": 2, "line": "upstream buffer", "spot": 128},
            {"copy": 2, "inserter": 2, "line": "downstream buffer", "spot": 128}
        ],
        "terminal_lanes": [{"belt": 1, "lane": 1, "physical": 1, "line": "loader"}],
        "fallbacks": []
    })).unwrap();
    let graph = graph.decoded().unwrap();

    // The same period and geometry, with either simultaneous first
    // attempts or one copy's full hands ready eight ticks later.
    let replay = |offset: i64| {
        let (mut belt, _) = replay_output_lines(&graph).unwrap();
        belt.hands.add_drop(0, 1);
        belt.hands.add_drop(1, 2);
        belt.record_evidence(&[(0, 2, 1), (1, 2, 2)]);
        let mut held = [0.0; 2];
        for tick in 0..200 {
            for (arm, hand) in held.iter_mut().enumerate() {
                let first = 12 + if arm == 0 { 0 } else { offset };
                if tick >= first && (tick - first) % 40 == 0 {
                    assert_eq!(*hand, 0.0);
                    *hand = 16.0;
                }
                if *hand > 0.0 && belt.try_place_held(arm, (arm + 1) as i64, tick, *hand, 4.0) {
                    *hand -= 4.0;
                }
            }
        }
        belt.hand_records(200)
    };

    let aligned = replay(0);
    assert!(aligned.iter().any(|hand| hand.copy == 2 && hand.held.is_some()));
    let offset = replay(8);
    assert!(offset.iter().all(|hand| hand.queued.is_none() && hand.held.is_none()), "{offset:?}");
}
