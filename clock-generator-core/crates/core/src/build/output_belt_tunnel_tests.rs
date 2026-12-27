//! Drops onto an underground entrance by the length of its tunnel, from both sections: the ticks and places that the recordings of
//! clock-generator/tests/game/mechanics/belt-drop-timing have, and what the run records of such hands. An entrance with 2 free tiles or
//! more is apart from its tunnel for a drop from beside or from upstream (world/belts/output_belt_edge.rs).
use super::*;
use crate::output_belt::{JoinStack, GAP, STEP};
use crate::output_belt_hands::{Blocker, HandRecord};
use serde_json::json;

/// The first four stacks of a hand on an empty lane after the split, from beside and from upstream: free tiles, ticks (`tunnels-turbo`,
/// README.md, "Entrances by the length of the tunnel")
const RECORDED: [(i64, [i64; 4]); 5] = [(0, [0, 1, 2, 4]), (1, [0, 1, 2, 4]), (2, [0, 1, 3, 5]), (3, [0, 1, 3, 5]), (4, [0, 1, 3, 5])];
/// Where they land, as the distance behind the drop spot: on one line, and on two (landing.test.ts, "an underground end and its tunnel")
const ON_ONE_LINE: [i64; 4] = [-32, 0, 32, 32];
const AT_THE_EDGE: [i64; 4] = [0; 4];
const FROM_DOWNSTREAM: i64 = 51;

/// A lane by the import's lines: five belts, an entrance with `free` tiles to its exit, the exit, three belts and what they end in. Number
/// 1 drops at `spot` of the entrance, number 2 on the first belt
fn imported(free: i64, spot: i64, end: &str) -> OutputBelt {
    let mut lines = vec![
        json!({ "id": "0/1", "length": 256, "feeds": "1/1" }), json!({ "id": "1/1", "length": 256, "feeds": "1/2" }),
        json!({ "id": "1/2", "length": 256, "feeds": "2/1" }), json!({ "id": "2/1", "length": 256, "feeds": "3/1" }),
        json!({ "id": "3/1", "length": 256, "feeds": "4/1" }), json!({ "id": "4/1", "length": 128, "feeds": "4/3" }),
        json!({ "id": "4/3", "length": 256 * (free + 1), "feeds": "5/1" }), json!({ "id": "5/1", "length": 128, "feeds": "6/1" }),
        json!({ "id": "6/1", "length": 256, "feeds": "7/1" }), json!({ "id": "7/1", "length": 256, "feeds": "8/1" }),
    ];
    let (mut side_loads, mut splitters) = (vec![], vec![]);
    match end {
        "loader" => lines.push(json!({ "id": "8/1", "length": 128, "end": "loader" })),
        "side load" => {
            lines.push(json!({ "id": "8/1", "length": 256 }));
            lines.push(json!({ "id": "9/1", "length": 256, "feeds": "10/1" }));
            lines.push(json!({ "id": "10/1", "length": 128, "end": "loader" }));
            side_loads.push(json!({ "sender": "8/1", "receiver": "9/1", "side": "downstream", "onto": "belt" }));
        }
        _ => {
            lines.push(json!({ "id": "8/1", "length": 179 }));
            for id in ["8/2", "8/3", "8/4"] {
                lines.push(json!({ "id": id, "length": 179 }));
            }
            for (id, end) in [("8/5", "9/1"), ("8/6", "9/2"), ("8/7", "10/1"), ("8/8", "10/2")] {
                lines.push(json!({ "id": id, "length": 128, "feeds": end }));
                lines.push(json!({ "id": end, "length": 128, "end": "loader" }));
            }
            splitters.push(json!({ "inputs": { "left": ["8/1", "8/2"], "right": ["8/3", "8/4"] }, "outputs": { "left": ["8/5", "8/6"], "right": ["8/7", "8/8"] },
                "input_priority": "left", "output_priority": "left" }));
        }
    }
    let section: crate::contracts::output_lines::OutputLines = serde_json::from_value(json!({
        "copies": 1, "fallbacks": [], "terminal_lanes": [], "lines": lines, "side_loads": side_loads, "splitters": splitters,
        "drops": [{ "inserter": 1, "copy": 1, "entity": null, "line": "4/1", "spot": spot }, { "inserter": 2, "copy": 1, "entity": null, "line": "0/1", "spot": 128 }],
    })).expect("a section");
    let mut belt = replay_output_lines(&section.decoded().expect("a graph")).expect("a belt").0;
    for number in [1, 2] {
        belt.hands.add_drop(number, 1);
    }
    belt
}

/// The same lane as `imported` with a loader has, written by hand
fn written(free: i64, inserter: &str, tunnel_tiles: Option<i64>) -> OutputBelt {
    let mut tile = json!({ "underground": "entrance", "inserter": inserter });
    if let Some(tiles) = tunnel_tiles {
        tile["tunnel_tiles"] = tiles.into();
    }
    let section: Section = serde_json::from_value(json!({ "stretches": [{ "points": [
        { "drop": 2, "lane": "right" }, { "tiles": 5, "drop": 1, "lane": "right", "drop_tile": tile }, { "tiles": free + 5, "lane_end": { "kind": "infinite" } },
    ] }] })).expect("a section");
    let mut belt = model_of(&join_of(&geometry(&section, 0.0).expect("a geometry")).expect("a join"), 0).expect("a model").0;
    for number in [1, 2] {
        belt.hands.add_drop(number, 1);
    }
    belt
}

/// The distance of a line's end from the end of the way on
fn way_on(belt: &OutputBelt, line: usize) -> i64 {
    std::iter::successors(belt.lines[line].feeds, |&l| belt.lines[l].feeds).map(|l| belt.lines[l].length).sum()
}

fn spot_of(belt: &OutputBelt, number: i64) -> i64 {
    let &(_, line, spot) = belt.drops.iter().find(|drop| drop.0 == number).expect("a drop");
    way_on(belt, line) + spot
}

/// The stacks on the way of number 1's drop, as the distance behind its spot
fn stacks(belt: &OutputBelt) -> Vec<i64> {
    let mut found: Vec<i64> = (0..belt.lines.len())
        .flat_map(|l| belt.lines[l].stacks.iter().map(move |s| (l, s.position))).map(|(l, position)| way_on(belt, l) + position - spot_of(belt, 1)).collect();
    found.sort_unstable();
    found
}

/// The hands of number 1, each of `count` stacks and ready `every` ticks after the one before, up to tick `until`: the tick of each stack
/// from its hand's first try, and its distance behind the drop spot. Number 2 puts one down every `other` ticks, and `at_tick` is asked first
fn puts(belt: &mut OutputBelt, count: usize, every: i64, other: Option<i64>, until: i64, mut at_tick: impl FnMut(&mut OutputBelt, i64)) -> Vec<Vec<(i64, i64)>> {
    let spot = spot_of(belt, 1);
    let mut hands: Vec<Vec<(i64, i64)>> = vec![];
    let mut first_try = 1 - every;
    for tick in 1..=until {
        at_tick(belt, tick);
        if hands.last().is_none_or(|hand| hand.len() == count) && tick >= first_try + every {
            first_try = tick;
            hands.push(vec![]);
        }
        if let Some(hand) = hands.last_mut().filter(|hand| hand.len() < count) {
            let room = belt.has_room(1, tick);
            let down = belt.try_place_held(1, 1, tick, 4.0 * (count - hand.len()) as f64, 4.0);
            assert_eq!(room, down, "tick {tick}");
            if down {
                let &(line, position) = belt.put.last().expect("a put");
                hand.push((tick - first_try, way_on(belt, line) + position - spot));
            }
        }
        if other.is_some_and(|other| tick % other == 0) {
            belt.put_down(2, tick);
        }
    }
    hands
}

fn a_hand(belt: &mut OutputBelt, count: usize) -> (Vec<i64>, Vec<i64>) {
    puts(belt, count, 100, None, 60, |_, _| {}).remove(0).into_iter().unzip()
}

#[test]
fn a_hand_drops_at_the_recorded_ticks_for_each_length_of_the_tunnel() {
    for (free, ticks) in RECORDED {
        let places = if ticks == [0, 1, 3, 5] { AT_THE_EDGE } else { ON_ONE_LINE };
        for inserter in ["beside", "upstream"] {
            assert_eq!(a_hand(&mut written(free, inserter, Some(free)), 4), (ticks.to_vec(), places.to_vec()), "{free} free tiles, from {inserter}");
        }
        for end in ["loader", "side load", "splitter"] {
            assert_eq!(a_hand(&mut imported(free, 0, end), 4), (ticks.to_vec(), places.to_vec()), "{free} free tiles, imported, before a {end}");
        }
    }
}

#[test]
fn a_hand_from_downstream_drops_by_the_rule_for_one_line_for_each_length() {
    for free in 0..=4 {
        for mut belt in [written(free, "downstream", None), written(free, "downstream", Some(free)), imported(free, FROM_DOWNSTREAM, "loader")] {
            assert_eq!(a_hand(&mut belt, 4), (vec![0, 1, 2, 4], ON_ONE_LINE.to_vec()), "{free} free tiles");
            assert!(belt.hands.done[0].1.iter().all(|hand| hand.free_span.is_none()));
        }
    }
}

#[test]
fn both_sections_give_the_same_ticks_for_the_same_tunnel() {
    for free in 0..=10 {
        for other in [None, Some(7)] {
            let run = |mut belt: OutputBelt| puts(&mut belt, 4, 13, other, 600, |_, _| {});
            let hands = run(imported(free, 0, "loader"));
            assert!(hands.len() > 30);
            if other.is_none() {
                let first = hands[0].iter().map(|put| put.0).collect::<Vec<_>>();
                assert_eq!(first, if free < 2 { [0, 1, 2, 4] } else { [0, 1, 3, 5] }, "{free} free tiles");
            }
            assert_eq!(run(written(free, "beside", Some(free))), hands, "{free} free tiles");
            assert_eq!(run(written(free, "upstream", Some(free))), hands, "{free} free tiles");
        }
    }
}

/// The hands and the state that the base gives for a hand-written entrance, whatever its tunnel
#[test]
fn a_hand_written_entrance_without_the_length_is_one_line_with_its_tunnel() {
    let key = |belt: &mut OutputBelt| {
        let mut words = vec![];
        belt.key_into_advanced(&mut words);
        words
    };
    for free in [1, 2, 4] {
        for inserter in ["beside", "upstream", "downstream"] {
            let mut belt = written(free, inserter, None);
            assert!(belt.ends.apart.is_empty());
            assert!(belt.ends.splits.iter().any(Option::is_some) && belt.ends.splits[belt.ends.loaders[1]].is_none(), "the drop lane's places are not known");
            let mut short = written(free, inserter, Some(1));
            let hands = puts(&mut belt, 4, 40, None, 400, |_, _| {});
            assert_eq!(hands, vec![[0, 1, 2, 4].into_iter().zip(ON_ONE_LINE).collect::<Vec<_>>(); 10]);
            assert_eq!(puts(&mut short, 4, 40, None, 400, |_, _| {}), hands);
            assert_eq!(key(&mut belt), key(&mut short));
            assert_eq!(serde_json::to_string(&belt.hands.member()).unwrap(), format!("{{\"hands\":[[1,[{}]]]}}",
                (0..10).map(|k| format!("{{\"arrival\":{},\"last\":{},\"stacks\":4}}", 1 + 40 * k, 5 + 40 * k)).collect::<Vec<_>>().join(",")));
        }
    }
}

#[test]
fn a_joined_path_gives_the_hands_of_its_separate_lines() {
    for free in 0..=5 {
        for end in ["loader", "side load"] {
            for (every, other) in [(40, None), (9, Some(5)), (23, Some(11))] {
                let run = |joined: bool, by_tick: bool| {
                    let mut belt = imported(free, 0, end);
                    if joined {
                        belt.join_paths();
                        assert!(!belt.ends.sections.is_empty());
                    }
                    let mut keys = vec![];
                    let hands = puts(&mut belt, 4, every, other, 1400, |belt, tick| {
                        match tick {
                            50 => belt.shut_infinite_end(tick),
                            900 => belt.open_infinite_end(tick),
                            _ => {}
                        }
                        if by_tick || tick % 50 == 0 {
                            belt.advance_to(tick);
                        }
                        if tick % 50 == 0 {
                            belt.key_into_advanced(&mut keys);
                        }
                    });
                    (hands, keys)
                };
                let separate = run(false, true);
                assert!(separate.0.iter().any(|hand| hand.last().is_some_and(|last| last.0 > 100)), "a queue from the shut end holds a hand");
                for (joined, by_tick) in [(false, false), (true, true), (true, false)] {
                    assert_eq!(run(joined, by_tick), separate, "{free} free tiles, {end}, every {every}, joined {joined}, by tick {by_tick}");
                }
            }
        }
    }
}

/// A row of two-line-ticks.json: in how many recorded ticks, whether the hand's stack landed, the other stacks as their distance behind the
/// edge, and the first of the ticks
type Row = (usize, u8, Vec<i64>, String);

/// The recorded ticks of the runs `tunnels-turbo`, `ends-turbo` and `age-turbo` in which a hand from beside or from upstream was ready at an
/// entrance that was apart from its tunnel. two-line-ticks.test.ts writes the file and holds that every drop landed at the edge. In the 3 ticks
/// that are not right the game dropped with a stack just behind the edge and none ahead on the 128 that the recording keeps
#[test]
fn the_rule_at_the_edge_gives_the_recorded_ticks() {
    const FILE: &str = include_str!(concat!(env!("CARGO_MANIFEST_DIR"), "/../../../clock-generator/tests/game/mechanics/belt-drop-timing/two-line-ticks.json"));
    let rows: Vec<Row> = serde_json::from_str(FILE).expect("the rows");
    for joined in [false, true] {
        let mut empty = imported(2, 0, "loader");
        if joined {
            empty.join_paths();
        }
        let &(_, line, edge) = empty.drops.iter().find(|drop| drop.0 == 1).expect("a drop");
        let (mut ticks, mut drops, mut wrong) = (0, 0, vec![]);
        for (times, landed, places, first) in &rows {
            let mut belt = empty.clone();
            let mut lines = vec![vec![]; belt.lines.len()];
            for (id, &place) in places.iter().enumerate() {
                let (mut l, mut position) = (line, edge + place);
                while position < 0 {
                    l = belt.lines[l].feeds.expect("the tunnel");
                    position += belt.lines[l].length;
                }
                while position >= belt.lines[l].length {
                    position -= belt.lines[l].length;
                    l = belt.lines[l].ups[0];
                }
                lines[l].push(JoinStack { id: 100 + id as i64, position });
            }
            for (l, stacks) in lines.into_iter().enumerate() {
                belt.lines[l].stacks = stacks.into();
            }
            ticks += times;
            drops += times * usize::from(*landed);
            if belt.put_down(1, 0) != (*landed == 1) {
                wrong.push((*times, first.as_str(), places.clone()));
            } else if *landed == 1 {
                assert_eq!(belt.put, [(line, edge)], "{first}");
            }
        }
        assert_eq!((ticks, drops), (24_702, 11_774));
        assert_eq!(wrong, [
            (1, "ends-turbo entrance-left-east-legendary-stack-uneven8-young tick 700", vec![48]),
            (1, "ends-turbo entrance-right-east-legendary-stack-uneven2-late tick 786", vec![2]),
            (1, "ends-turbo entrance-from-upstream-east-legendary-stack-uneven7-late tick 719", vec![7]),
        ], "joined {joined}");
    }
}

/// The hands of number 1 as the evidence has them, on a lane with a side load ahead, so that a stack can be held before a merge
fn records(belt: &mut OutputBelt, count: usize, every: i64, until: i64, at_tick: impl FnMut(&mut OutputBelt, i64)) -> Vec<HandRecord> {
    belt.record_evidence(&[(1, 1, 1)]);
    puts(belt, count, every, None, until, at_tick);
    belt.hand_records(until)
}

#[test]
fn a_free_hand_at_the_edge_meets_no_queue() {
    for free in [2, 3, 5] {
        for by_tick in [false, true] {
            let mut belt = imported(free, 0, "side load");
            let hands = records(&mut belt, 4, 40, 400, |belt, tick| if by_tick { belt.advance_to(tick) });
            assert_eq!(hands.len(), 10);
            for hand in &hands {
                assert_eq!(hand.stacks.iter().map(|s| s.put - hand.arrival).collect::<Vec<_>>(), [0, 1, 3, 5]);
                assert_eq!((hand.queued, hand.held, hand.join, hand.free_cadence, hand.blocked), (None, None, None, true, Some(hand.arrival + 2)));
            }
            let e = belt.hands.evidence.as_ref().expect("recorded");
            assert!(e.settling.is_empty() && e.slowed.is_empty());
        }
    }
}

#[test]
fn a_hand_at_the_edge_behind_a_shut_end_is_queued_and_held() {
    let mut belt = imported(2, 0, "side load");
    let end = belt.ends.loaders[0];
    let hands = records(&mut belt, 4, 40, 1000, |belt, tick| if tick == 1 { belt.shut_infinite_end(tick) });
    let last = hands.last().expect("a hand");
    assert!(last.queued.is_some() && !last.free_cadence && last.last.is_none(), "{last:?}");
    assert_eq!(last.join, Some(Blocker::End { line: end }));
    assert!(hands.iter().any(|hand| hand.held.is_some() && hand.join == Some(Blocker::End { line: end })), "{hands:?}");
}

/// A stack lands 40 behind another one. While that one moves full steps the new one settles; where it stands or moves less, it is a hold
#[test]
fn a_stack_that_settles_behind_one_that_slows_down_is_held() {
    // the other stack, and one before it that stands: 64 before it, 80, or none
    for (standing, held) in [(Some(GAP), true), (Some(GAP + 16), true), (None, false)] {
        for oracle in [false, true] {
            let mut belt = imported(2, 0, "side load");
            belt.record_evidence(&[(1, 1, 1)]);
            let &(_, entrance, _) = &belt.drops[0];
            let tunnel = belt.lines[entrance].feeds.expect("the tunnel");
            let ahead = belt.lines[tunnel].length - 40;
            let mut stacks = vec![JoinStack { id: 51, position: ahead }];
            if let Some(gap) = standing {
                // the lane stands: a stack every GAP from there to its end
                let mut position = ahead - gap + way_on(&belt, tunnel);
                stacks.insert(0, JoinStack { id: 50, position: ahead - gap });
                let mut line = tunnel;
                let mut id = 52;
                let mut queue = vec![];
                while position >= GAP {
                    position -= GAP;
                    queue.push((id, position));
                    id += 1;
                }
                let head = queue.last().expect("a queue").1;
                let mut lanes: Vec<(usize, Vec<JoinStack>)> = vec![];
                loop {
                    let from = way_on(&belt, line);
                    let to = from + belt.lines[line].length;
                    lanes.push((line, queue.iter().rev().filter(|s| s.1 >= from && s.1 < to).map(|s| JoinStack { id: s.0, position: s.1 - from }).collect()));
                    let Some(next) = belt.lines[line].feeds else { break };
                    line = next;
                }
                assert!(head < GAP);
                for (l, mut on) in lanes {
                    if l == tunnel {
                        on.append(&mut stacks);
                    }
                    belt.lines[l].stacks = on.into();
                }
                // the side load is refused by a full receiving belt before a shut end
                let (receiver, _) = belt.lines[line].side.expect("the side load");
                let loader = belt.lines[receiver].feeds.expect("the loader");
                belt.lines[loader].end = End::Shut;
                belt.lines[loader].stacks = [0, 64].map(|position| JoinStack { id: 100 + position, position }).into_iter().collect();
                belt.lines[receiver].stacks = [0, 64, 128, 192].map(|position| JoinStack { id: 200 + position, position }).into_iter().collect();
            } else {
                belt.lines[tunnel].stacks = stacks.into();
            }
            belt.next_id = 1000;
            assert!(belt.try_place_held(1, 1, 0, 4.0, 4.0));
            assert_eq!(belt.put, [(entrance, 0)]);
            if oracle { belt.advance_by_tick(20) } else { belt.advance_to(20) }
            let hand = &belt.hand_records(20)[0];
            assert_eq!(hand.held.is_some(), held, "a stack {standing:?} before the one ahead: {hand:?}");
            if standing == Some(GAP) {
                assert_eq!(hand.held, Some(1));
            }
        }
    }
}

#[test]
fn a_hand_at_the_edge_carries_the_span_of_a_free_drop() {
    for (count, span) in [(1, 0), (2, 1), (3, 3), (4, 5), (5, 7)] {
        for mut belt in [imported(2, 0, "loader"), written(3, "beside", Some(3))] {
            let (ticks, _) = a_hand(&mut belt, count);
            assert_eq!(ticks.last(), Some(&span), "{count} stacks on an empty lane");
            assert_eq!(serde_json::to_string(&belt.hands.member()).unwrap(),
                format!("{{\"hands\":[[1,[{{\"arrival\":1,\"free_span\":{span},\"last\":{},\"stacks\":{count}}}]]]}}", 1 + span));
        }
        for mut belt in [imported(1, 0, "loader"), imported(2, FROM_DOWNSTREAM, "loader"), written(3, "beside", None), written(3, "downstream", Some(3))] {
            a_hand(&mut belt, count);
            assert_eq!(belt.hands.done[0].1[0].free_span, None);
            assert!(!serde_json::to_string(&belt.hands.member()).unwrap().contains("free_span"));
        }
    }
}

/// Also beside other close stacks on the entrance, with which the whole lane moves as close stacks do
#[test]
fn a_second_stack_at_the_edge_does_not_go_back_on_a_lane_with_known_places() {
    for upstream in [&[][..], &[72, 112]] {
        let mut belt = imported(2, 0, "loader");
        let (_, entrance, _) = belt.drops[0];
        let tunnel = belt.lines[entrance].feeds.expect("the tunnel");
        assert_eq!(belt.ends.splits[belt.ends.loaders[0]], Some(vec![way_on(&belt, entrance), way_on(&belt, entrance) + 128 + 2 * 256]), "the edge is a place");
        belt.lines[entrance].stacks = upstream.iter().enumerate().map(|(id, &position)| JoinStack { id: 90 + id as i64, position }).collect();
        belt.lines[tunnel].stacks = std::iter::once(JoinStack { id: 80, position: belt.lines[tunnel].length - STEP }).collect();
        belt.next_id = 100;
        assert!(belt.put_down(1, 0));
        belt.advance_to(1);
        assert_eq!(stacks(&belt)[..2], [-GAP, 0], "stands until the gap is GAP");
        belt.advance_to(2);
        assert_eq!(stacks(&belt)[..2], [-GAP - STEP, -STEP]);
    }
}

#[test]
fn an_exit_with_the_length_of_a_tunnel_is_refused() {
    let tile = DropTile::Underground(UndergroundDropTile { underground: "exit".into(), inserter: "beside".into(), tunnel_tiles: Some(2) });
    assert_eq!(drop_spot_on(&tile, 1), Err("output_belt: a drop tile's tunnel_tiles on an underground exit".into()));
}
