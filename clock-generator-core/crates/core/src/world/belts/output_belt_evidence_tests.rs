//! What a hand meets on its way to the end of the output lines: the put the belt refuses, the queue a placed stack stands
//! in before a merge, and the join at the head of that queue, traced through feeds, side loads and splitters.
use super::*;
use crate::output_belt_hands::{Blocker, HandRecord};

/// A line with no stacks; its links are set by `belt_of`
fn line(length: i64, feeds: Option<usize>, end: End) -> JoinLine {
    JoinLine { length, feeds, end, side: None, splitter_input: None, cut: NO_CUT, ups: vec![], senders: vec![], stacks: Default::default(), cap: 16 }
}

/// The model of the lines, with each line's stacks at the positions given (ids from 1 in that order), the ups and senders
/// made from the links, and the movement order given
fn belt_of(mut lines: Vec<JoinLine>, stacks: &[(usize, &[i64])], splitters: Vec<JoinSplitter>, order: Vec<usize>, drop: (i64, usize, i64)) -> OutputBelt {
    for k in 0..lines.len() {
        if let Some(f) = lines[k].feeds {
            lines[f].ups.push(k);
        }
        if let Some((receiver, _)) = lines[k].side {
            lines[receiver].senders.push(k);
        }
    }
    let mut id = 1;
    for &(l, positions) in stacks {
        for &position in positions {
            lines[l].stacks.push(JoinStack { id, position });
            id += 1;
        }
    }
    OutputBelt { closing: vec![], done: 0, resting: false, next_id: id, put: vec![], put_cap: 1, order, lines, splitters, drops: vec![drop], ends: Ends::default(), hands: Default::default() }
}

const TRAFFIC: usize = 7;

/// An output inserter's hand of `items` (stacks of 4) put down from tick `from`, one stack a tick where the belt takes it;
/// in tick `open` each line of `shut` gets a loader end
fn drop_a_hand(belt: &mut OutputBelt, from: i64, items: f64, open: i64, shut: &[usize], until: i64) {
    let mut held = items;
    for tick in from..=until {
        if tick == open {
            belt.advance_to(tick);
            belt.resting = false;
            for &l in shut {
                belt.lines[l].end = End::Loader;
            }
        }
        if held > 0.0 && belt.try_place_held(TRAFFIC, 1, tick, held, 4.0) {
            held -= 4.0;
        }
    }
}

fn the_hand(belt: &mut OutputBelt, tick: i64) -> HandRecord {
    let records = belt.hand_records(tick);
    assert_eq!(records.len(), 1, "one hand: {records:?}");
    records[0].clone()
}

/// A side belt (line 0, 512 long) whose queue reaches back from its side load onto line 1, which runs into a shut end
/// (line 2): both full, so the side belt's head cannot land. The drop is 64 from the side belt's back.
fn side_belt_queue(side_belt: &[i64]) -> OutputBelt {
    let mut lines = vec![line(512, None, End::None), line(256, Some(2), End::None), line(128, None, End::Shut)];
    lines[0].side = Some((1, 67));
    let mut belt = belt_of(lines, &[(2, &[0, 64]), (1, &[0, 64, 128, 192]), (0, side_belt)], vec![], vec![2, 1, 0], (1, 0, 448));
    belt.hands.add_drop(TRAFFIC, 1);
    belt.record_evidence(&[(TRAFFIC, 2, 1)]);
    belt
}

/// The first two stacks of a hand of 12 land behind the queue (ticks 1 and 2, at 416 and 448); the third finds no room
/// (tick 3). The wait starts at that refused put, not at the hand's first attempt, and lasts until its last stack is down,
/// after the end opens in tick 10. The queue's head stands at the side load, but the side load is not the blocker: the
/// receiving lane is a queue too, which runs into the shut end.
#[test]
fn a_hand_whose_third_stack_is_refused_waits_from_that_put_blocked_by_the_shut_end_behind_the_side_load() {
    let mut belt = side_belt_queue(&[0, 64, 128, 192, 256, 320]);
    drop_a_hand(&mut belt, 1, 12.0, 10, &[2], 200);
    let hand = the_hand(&mut belt, 200);
    assert_eq!((hand.inserter, hand.copy, hand.line, hand.arrival, hand.stacks.len()), (2, 1, 0, 1, 3));
    assert_eq!(hand.blocked, Some(3));
    assert_ne!(hand.blocked, Some(hand.arrival));
    assert_eq!(hand.join, Some(Blocker::End { line: 2 }));
    // the hand is done at its last stack: the wait's length is from the refused put to that tick
    let done = belt.hands.done[0].1[0];
    assert_eq!(hand.last, Some(done.last));
    assert!(done.last > 10, "the third stack goes down only after the end opens: {done:?}");
    assert_eq!(hand.last.unwrap() - hand.blocked.unwrap(), done.last - 3);
    assert!(hand.stacks.iter().all(|s| s.terminal == Some(2)), "{hand:?}");
}

/// A drop line (0) feeds the left input of a splitter whose other input has priority; both outputs run into shut ends,
/// full. The input's head is held at the splitter; the queue reaches back to the drop. The third stack is refused, and the
/// blocker is traced through the splitter, by its output priority, to the shut end of its left output.
#[test]
fn a_hand_held_behind_a_splitter_is_blocked_by_the_shut_end_past_the_splitter() {
    let mut lines = vec![line(512, Some(1), End::None)];
    lines.extend((0..4).map(|_| line(179, None, End::None)));
    lines.extend([9, 10, 11, 12].map(|end| line(128, Some(end), End::None)));
    lines.extend((0..4).map(|_| line(128, None, End::Shut)));
    for (input, lane) in [(1, 0), (2, 1), (3, 0), (4, 1)] {
        lines[input].splitter_input = Some((0, lane));
    }
    let splitter = JoinSplitter { inputs: [[1, 2], [3, 4]], outputs: [[5, 6], [7, 8]], input_priority: 1, output_priority: 0 };
    let order = vec![9, 5, 10, 6, 11, 7, 12, 8, 3, 4, 1, 0, 2];
    let stacks: &[(usize, &[i64])] = &[(9, &[0, 64]), (5, &[0, 64]), (11, &[0, 64]), (7, &[0, 64]), (1, &[0, 64, 128]), (0, &[13, 77, 141, 205, 269, 333])];
    let mut belt = belt_of(lines, stacks, vec![splitter], order, (1, 0, 448));
    belt.hands.add_drop(TRAFFIC, 1);
    belt.record_evidence(&[(TRAFFIC, 2, 1)]);
    drop_a_hand(&mut belt, 1, 12.0, 10, &[9, 11], 300);
    let hand = the_hand(&mut belt, 300);
    assert_eq!((hand.arrival, hand.blocked), (1, Some(3)));
    assert_eq!(hand.join, Some(Blocker::End { line: 9 }));
    assert_eq!(hand.last, Some(belt.hands.done[0].1[0].last));
}

/// Every put of a hand of 12 is taken (ticks 1 to 3) on an empty side belt, but its stacks stand in the queue at the side
/// load, whose receiving lane runs into a shut end, until the end opens in tick 60. No put was refused, yet the hand waited:
/// from the tick its first stack stood held (before tick 40) until its last stack landed (after tick 60). Its placement was
/// done long before; its crossing was not.
#[test]
fn a_hand_whose_every_put_is_taken_waits_where_its_stacks_stand_held_at_the_merge() {
    let mut belt = side_belt_queue(&[]);
    drop_a_hand(&mut belt, 1, 12.0, 60, &[2], 300);
    let hand = the_hand(&mut belt, 300);
    assert_eq!((hand.arrival, hand.last, hand.blocked), (1, Some(3), None));
    let held = hand.held.expect("held at the merge");
    assert!(held > 3 && held < 40, "held from tick {held}");
    assert_eq!(hand.join, Some(Blocker::End { line: 2 }));
    let crossed = hand.crossed.expect("crossed at last");
    assert!(crossed > 60, "crossed in tick {crossed}");
    // at tick 40 the hand is placed and not crossed: a cutoff there finds it held
    let at_40 = {
        let mut early = side_belt_queue(&[]);
        drop_a_hand(&mut early, 1, 12.0, 60, &[2], 40);
        the_hand(&mut early, 40)
    };
    assert_eq!((at_40.last, at_40.held, at_40.crossed), (Some(3), Some(held), None));
}

/// A hand on a way with no merge crosses where its placement completes
#[test]
fn a_hand_on_a_way_with_no_merge_crosses_at_its_placement() {
    let lines = vec![line(512, Some(1), End::None), line(128, None, End::Loader)];
    let mut belt = belt_of(lines, &[], vec![], vec![1, 0], (1, 0, 448));
    belt.hands.add_drop(TRAFFIC, 1);
    belt.record_evidence(&[(TRAFFIC, 2, 1)]);
    drop_a_hand(&mut belt, 1, 12.0, 0, &[], 50);
    let hand = the_hand(&mut belt, 50);
    assert_eq!((hand.last, hand.crossed, hand.blocked, hand.held), (Some(3), Some(3), None, None));
    assert!(hand.stacks.iter().all(|s| s.terminal == Some(1)), "{hand:?}");
}

/// D1: a hand of 16 (four stacks of 4) on an empty turbo lane that runs freely into a loader. Stacks land at the spot's
/// step, then a gap behind each other: puts at ticks 1 to 3 are taken, the fourth (tick 4) finds the third stack still a
/// step from the spot and is refused, and goes down at tick 5. That refusal is the hand's own stacks moving off at free
/// cadence: it is recorded as a raw refusal with `free_cadence`, and it is no queue delay (no `queued`, no join).
#[test]
fn a_free_hand_on_an_open_lane_is_refused_at_free_cadence_and_does_not_queue() {
    let lines = vec![line(512, Some(1), End::None), line(128, None, End::Loader)];
    let mut belt = belt_of(lines, &[], vec![], vec![1, 0], (1, 0, 448));
    belt.hands.add_drop(TRAFFIC, 1);
    belt.record_evidence(&[(TRAFFIC, 2, 1)]);
    drop_a_hand(&mut belt, 1, 16.0, 0, &[], 60);
    let hand = the_hand(&mut belt, 60);
    assert_eq!((hand.arrival, hand.last, hand.blocked), (1, Some(5), Some(4)));
    assert!(hand.free_cadence, "{hand:?}");
    assert_eq!((hand.queued, hand.held, hand.join), (None, None, None));
    assert_eq!(hand.stacks.iter().map(|s| s.put).collect::<Vec<_>>(), vec![1, 2, 3, 5]);
}

/// D1: the third stack of the side-belt queue case is refused by the hand's own two stacks, which stand held behind the
/// queue: a queue refusal, not free cadence
#[test]
fn a_refusal_behind_a_held_queue_is_queue_delay() {
    let mut belt = side_belt_queue(&[0, 64, 128, 192, 256, 320]);
    drop_a_hand(&mut belt, 1, 12.0, 10, &[2], 200);
    let hand = the_hand(&mut belt, 200);
    assert_eq!((hand.blocked, hand.queued, hand.free_cadence), (Some(3), Some(3), false));
    assert_eq!(hand.join, Some(Blocker::End { line: 2 }));
}

/// Finding 3: a spot one step from the start of its line, with a stack one unit into the line it feeds (local -1): the
/// stack is in the collision range, so the landing is pushed to GAP - 1 on the drop's line, not proposed at 0
#[test]
fn a_spot_a_step_from_its_line_start_sees_the_stack_on_the_line_it_feeds() {
    let lines = vec![line(512, Some(1), End::None), line(128, None, End::Shut)];
    let mut belt = belt_of(lines, &[(1, &[127])], vec![], vec![1, 0], (1, 0, STEP));
    assert!(belt.put_down(1, 0));
    assert_eq!(belt.put, vec![(0, GAP - 1)]);
}

/// Finding 3: a spot a gap from the back of its line, a stack of its own line a step before the spot and one at the
/// front of the line that feeds it in-line (local `length`): the landing, a gap behind the stack ahead, stays a step short of
/// the stack behind, so the put is taken. With the stack behind exactly at the landing it is refused.
#[test]
fn a_spot_a_gap_from_its_line_back_sees_the_stack_on_the_line_behind() {
    let mut lines = vec![line(128, None, End::Shut), line(512, Some(0), End::None), line(256, Some(1), End::None)];
    lines[1].end = End::None;
    let spot = 512 - GAP;
    let mut belt = belt_of(lines, &[(1, &[spot - STEP]), (2, &[0])], vec![], vec![0, 1, 2], (1, 1, spot));
    let mut closer = belt.clone();
    closer.lines[1].stacks.edit(|stacks| stacks[0].position = spot);
    assert!(!closer.has_room(1, 0), "a stack at the spot");
    closer.lines[1].stacks.edit(|stacks| stacks[0].position = spot - 1);
    assert!(closer.has_room(1, 0), "the landing is a unit short of the stack on the line behind");
    closer.lines[2].stacks.push(JoinStack { id: 9, position: -1 });
    assert!(!closer.has_room(1, 0), "a stack at the landing");
    assert!(belt.put_down(1, 0));
    assert_eq!(belt.put, vec![(1, spot - STEP + GAP)]);
}

/// Finding 4: a drop line feeds the left input of a splitter whose outputs run into loaders. A hand's stacks are put
/// down before the first cutoff (tick 4) and cross the splitter after it. The record read at tick 4 of a run stopped
/// there equals the record of the longer run cut back to tick 4: every event carries its tick, the stack's routing
/// (its merge and terminal) included.
#[test]
fn a_hand_crossing_a_splitter_after_a_cutoff_reads_at_the_cutoff_as_the_run_stopped_there() {
    let run = |until: i64| {
        let mut lines = vec![line(256, Some(1), End::None)];
        lines.extend((0..4).map(|_| line(179, None, End::None)));
        lines.extend([9, 10, 11, 12].map(|end| line(128, Some(end), End::None)));
        lines.extend((0..4).map(|_| line(128, None, End::Loader)));
        for (input, lane) in [(1, 0), (2, 1), (3, 0), (4, 1)] {
            lines[input].splitter_input = Some((0, lane));
        }
        let splitter = JoinSplitter { inputs: [[1, 2], [3, 4]], outputs: [[5, 6], [7, 8]], input_priority: 0, output_priority: 1 };
        let order = vec![9, 5, 10, 6, 11, 7, 12, 8, 3, 4, 1, 0, 2];
        let mut belt = belt_of(lines, &[], vec![splitter], order, (1, 0, 128));
        belt.hands.add_drop(TRAFFIC, 1);
        belt.record_evidence(&[(TRAFFIC, 2, 1)]);
        drop_a_hand(&mut belt, 1, 8.0, 0, &[], until);
        the_hand(&mut belt, until)
    };
    let early = run(4);
    let late = run(80);
    // the stacks reach the splitter's output, on the output priority's side (line 7, into loader 11), after tick 4
    assert!(late.stacks.iter().all(|s| s.merged.is_some_and(|m| m > 4) && s.terminal == Some(11)), "{late:?}");
    assert!(late.crossed.is_some_and(|c| c > 4));
    assert_eq!(early.stacks.iter().map(|s| (s.put, s.merged, s.terminal)).collect::<Vec<_>>(), vec![(1, None, None), (2, None, None)]);
    assert_eq!(late.at(4), early);
}

/// Round 3, finding 2: a put at the start of a line with no feed, one unit from a stack already on it. The landing a step
/// before the spot is past the line's start, so the stack stands at the start: one unit from the other, not a gap. The put
/// is refused (a gap behind the stack would be a gap or more past the spot).
#[test]
fn a_put_at_the_start_of_a_line_with_no_feed_keeps_a_gap_from_a_stack_on_it() {
    let lines = vec![line(512, None, End::Shut)];
    let mut belt = belt_of(lines, &[(0, &[1])], vec![], vec![0], (1, 0, 0));
    assert!(!belt.put_down(1, 0), "put down one unit from a stack: {:?}", belt.put);
    assert!(belt.put.is_empty());
}

/// Round 3, finding 2: the same with the stack put down in the same tick by another drop (at 33, landing at 1)
#[test]
fn a_put_at_the_start_of_a_line_with_no_feed_keeps_a_gap_from_a_stack_put_in_the_same_tick() {
    let lines = vec![line(512, None, End::Shut)];
    let mut belt = belt_of(lines, &[], vec![], vec![0], (1, 0, STEP + 1));
    belt.drops.push((2, 0, 0));
    assert!(belt.put_down(1, 0));
    assert_eq!(belt.put, vec![(0, 1)]);
    assert!(!belt.put_down(2, 0), "put down one unit from a stack of this tick: {:?}", belt.put);
    assert_eq!(belt.put, vec![(0, 1)]);
}

/// Round 3, finding 3: a side load at 67 onto a receiving line with a shut end. A stack of the receiver stands held at 0;
/// another moves freely from 99 to 67 in the tick the hand's stack comes to the side load, and is what refuses its landing:
/// without it the stack would land at 64, a gap behind the held one. The blocker is the side load, not the end of the
/// receiving line, though a stack of that line stood held in the tick.
#[test]
fn a_side_head_refused_by_a_receiver_stack_moving_freely_is_blocked_by_the_side_load() {
    let mut lines = vec![line(512, None, End::None), line(256, None, End::Shut)];
    lines[0].side = Some((1, 67));
    let mut belt = belt_of(lines, &[(1, &[0, 99])], vec![], vec![1, 0], (1, 0, 40));
    belt.hands.add_drop(TRAFFIC, 1);
    belt.record_evidence(&[(TRAFFIC, 2, 1)]);
    // without the moving stack the head lands at 64
    let mut alone = belt.clone();
    alone.lines[1].stacks.edit(|v| v.retain(|s| s.position == 0));
    drop_a_hand(&mut alone, 0, 4.0, -1, &[], 1);
    alone.advance_to(1);
    assert_eq!(alone.lines[1].stacks.iter().map(|s| s.position).collect::<Vec<_>>(), vec![0, 64]);
    drop_a_hand(&mut belt, 0, 4.0, -1, &[], 3);
    let hand = the_hand(&mut belt, 3);
    assert_eq!(hand.held, Some(1));
    assert_eq!(hand.join, Some(Blocker::SideLoad { sender: 0, receiver: 1 }));
}

/// Round 3, should-fix: the stacks the evidence keeps by id are the stacks on the lines; those a loader took leave them
#[test]
fn the_evidence_keeps_only_the_stacks_on_the_lines() {
    let lines = vec![line(512, Some(1), End::None), line(128, None, End::Loader)];
    let mut belt = belt_of(lines, &[], vec![], vec![1, 0], (1, 0, 448));
    belt.hands.add_drop(TRAFFIC, 1);
    belt.record_evidence(&[(TRAFFIC, 2, 1)]);
    // a hand of 16 every 20 ticks for 2000 ticks: 400 stacks, each taken by the loader within 20 ticks of its put
    let mut held = 0.0;
    for tick in 0..2000 {
        if tick % 20 == 0 {
            held = 16.0;
        }
        if held > 0.0 && belt.try_place_held(TRAFFIC, 1, tick, held, 4.0) {
            held -= 4.0;
        }
    }
    belt.advance_to(2100);
    assert!(belt.lines.iter().all(|l| l.stacks.is_empty()));
    let e = belt.hands.evidence.as_ref().expect("recorded");
    assert_eq!(e.records.len(), 100);
    assert_eq!((e.stack_of.len(), e.slowed.len()), (0, 0));
}

/// Round 3, finding 2 with free cadence: a refused put is at free cadence only where it would land without the hand's own
/// free stacks by the same landing rule, the start of a line with no feed included. The hand's own stack at 20 (free) and
/// another stack at 50: without the own stack, the landing at the line's start is within a gap of the other, so the put is
/// still refused, by the other stack, and that is no free cadence
#[test]
fn a_put_refused_at_a_line_start_by_another_stack_is_no_free_cadence() {
    let lines = vec![line(512, None, End::Shut)];
    let mut belt = belt_of(lines, &[], vec![], vec![0], (1, 0, 10));
    belt.hands.add_drop(TRAFFIC, 1);
    belt.record_evidence(&[(TRAFFIC, 2, 1)]);
    assert!(belt.try_place_held(TRAFFIC, 1, 0, 8.0, 4.0));
    belt.advance_to(1);
    // the hand's stack set free at 20, and another stack at 50
    let own = belt.lines[0].stacks.first().unwrap().id;
    belt.lines[0].stacks.edit(|v| v[0].position = 20);
    belt.hands.evidence.as_mut().expect("recorded").slowed.remove(&own);
    let other = belt.next_id;
    belt.next_id += 1;
    belt.lines[0].stacks.push(JoinStack { id: other, position: 50 });
    assert!(!belt.try_place_held(TRAFFIC, 1, 1, 4.0, 4.0));
    let hand = the_hand(&mut belt, 1);
    assert_eq!((hand.blocked, hand.free_cadence), (Some(1), false));
    assert_eq!(hand.queued, Some(1));
}

/// Round 4, finding 2, case a, the put: on a line with no feed, a drop at STEP with a stack at STEP + 1. The landing a step
/// before the spot is the line's start, where the stack rests in the next tick, 33 from the other where a gap is required:
/// the put is refused (a landing a gap behind the other is a gap or more past the spot)
#[test]
fn a_put_a_step_from_the_start_of_a_line_with_no_feed_keeps_a_gap_from_the_stack_behind_it() {
    let lines = vec![line(512, None, End::Shut)];
    let mut belt = belt_of(lines, &[(0, &[STEP + 1])], vec![], vec![0], (1, 0, STEP));
    assert!(!belt.put_down(1, 0), "put down 33 from a stack: {:?}", belt.put);
    assert!(belt.put.is_empty());
}

/// Round 4, finding 2, case a, every spot near the start of a line with no feed: with one other stack anywhere near it, a
/// put is refused, or one tick later every two stacks stand a gap apart
#[test]
fn a_put_near_the_start_of_a_line_with_no_feed_is_refused_or_leaves_the_stacks_a_gap_apart() {
    let mut bad = vec![];
    for spot in 0..=4 * STEP {
        for other in 0..=8 * STEP {
            let mut belt = belt_of(vec![line(512, None, End::Shut)], &[(0, &[other])], vec![], vec![0], (1, 0, spot));
            if !belt.put_down(1, 0) {
                continue;
            }
            belt.advance_to(1);
            let positions: Vec<i64> = belt.lines[0].stacks.iter().map(|s| s.position).collect();
            if positions.windows(2).any(|w| w[1] - w[0] < GAP) {
                bad.push((spot, other, positions));
            }
        }
    }
    assert!(bad.is_empty(), "{} puts leave two stacks less than a gap apart, the first: {:?}", bad.len(), bad.first());
}

/// Round 4, finding 2, case a, free cadence: the hand's own free stack at the line's start refuses the put; set aside, the
/// landing at the start would rest 33 from the other stack, so the put is still refused, and that is no free cadence
#[test]
fn a_put_a_step_from_a_line_start_still_refused_without_the_own_stack_is_no_free_cadence() {
    let lines = vec![line(512, None, End::Shut)];
    let mut belt = belt_of(lines, &[], vec![], vec![0], (1, 0, STEP));
    belt.hands.add_drop(TRAFFIC, 1);
    belt.record_evidence(&[(TRAFFIC, 2, 1)]);
    assert!(belt.try_place_held(TRAFFIC, 1, 0, 8.0, 4.0));
    belt.advance_to(1);
    // the hand's stack set free at the start, and another stack at STEP + 1
    let own = belt.lines[0].stacks.first().unwrap().id;
    belt.lines[0].stacks.edit(|v| v[0].position = 0);
    belt.hands.evidence.as_mut().expect("recorded").slowed.remove(&own);
    let other = belt.next_id;
    belt.next_id += 1;
    belt.lines[0].stacks.push(JoinStack { id: other, position: STEP + 1 });
    assert!(!belt.try_place_held(TRAFFIC, 1, 1, 4.0, 4.0));
    let hand = the_hand(&mut belt, 1);
    assert_eq!((hand.blocked, hand.free_cadence), (Some(1), false));
    assert_eq!(hand.queued, Some(1));
}

/// Round 4, finding 2, case b, the put: a drop at the back of a line with no line behind it, a stack one unit from the back.
/// The landing a gap behind that stack is past the line, where no line holds it: refused
#[test]
fn a_put_at_the_back_of_a_line_with_no_line_behind_pushed_past_it_is_refused() {
    let lines = vec![line(256, None, End::Shut)];
    let mut belt = belt_of(lines, &[(0, &[255])], vec![], vec![0], (1, 0, 256));
    assert!(!belt.put_down(1, 0), "put down past the line: {:?}", belt.put);
    assert!(belt.put.is_empty());
}

/// Round 4, finding 2, case b, free cadence: the same put with the hand's own free stack elsewhere on the line. Set aside, the
/// put is still pushed past the line by the stack at the back: refused, and that is no free cadence
#[test]
fn a_put_pushed_past_its_line_without_the_own_stack_is_no_free_cadence() {
    let lines = vec![line(256, None, End::Shut)];
    let mut belt = belt_of(lines, &[], vec![], vec![0], (1, 0, 256));
    belt.hands.add_drop(TRAFFIC, 1);
    belt.record_evidence(&[(TRAFFIC, 2, 1)]);
    assert!(belt.try_place_held(TRAFFIC, 1, 0, 8.0, 4.0));
    belt.advance_to(1);
    // the hand's stack free at 100, and another stack one unit from the back
    let own = belt.lines[0].stacks.first().unwrap().id;
    belt.lines[0].stacks.edit(|v| v[0].position = 100);
    belt.hands.evidence.as_mut().expect("recorded").slowed.remove(&own);
    let other = belt.next_id;
    belt.next_id += 1;
    belt.lines[0].stacks.push(JoinStack { id: other, position: 255 });
    assert!(!belt.try_place_held(TRAFFIC, 1, 1, 4.0, 4.0));
    let hand = the_hand(&mut belt, 1);
    assert_eq!((hand.blocked, hand.free_cadence), (Some(1), false));
    assert_eq!(hand.queued, Some(1));
}

/// Round 4, should-fix: the pruning with stacks the evidence marks slowed. A hand's four stacks stand held behind a shut end;
/// the end opens (opening, then a loader) and takes them: the evidence keeps none of them, slowed or owned
#[test]
fn the_evidence_drops_the_slowed_stacks_a_loader_takes() {
    let lines = vec![line(512, Some(1), End::None), line(128, None, End::Shut)];
    let mut belt = belt_of(lines, &[], vec![], vec![1, 0], (1, 0, 448));
    belt.hands.add_drop(TRAFFIC, 1);
    belt.record_evidence(&[(TRAFFIC, 2, 1)]);
    drop_a_hand(&mut belt, 0, 16.0, -1, &[], 60);
    belt.advance_to(60);
    {
        let e = belt.hands.evidence.as_ref().expect("recorded");
        assert_eq!(e.stack_of.len(), 4);
        assert!(!e.slowed.is_empty(), "no stack held behind the shut end");
    }
    belt.resting = false;
    belt.ends.loaders = vec![1];
    belt.lines[1].end = End::Opening;
    belt.advance_to(400);
    assert!(belt.lines.iter().all(|l| l.stacks.is_empty()));
    let e = belt.hands.evidence.as_ref().expect("recorded");
    assert_eq!((e.stack_of.len(), e.slowed.len()), (0, 0));
}

/// The puts near the start of `line` on belts made by `belt` (one other stack at `other` on that line, a drop at `spot` on
/// it) that leave two stacks of the line less than a gap apart one tick later
fn puts_less_than_a_gap_apart(line: usize, belt: impl Fn(i64, i64) -> OutputBelt) -> Vec<(i64, i64, Vec<i64>)> {
    let mut bad = vec![];
    for spot in 0..=4 * STEP {
        for other in 0..=8 * STEP {
            let mut belt = belt(spot, other);
            if !belt.put_down(1, 0) {
                continue;
            }
            belt.advance_to(1);
            let positions: Vec<i64> = belt.lines[line].stacks.iter().map(|s| s.position).collect();
            if positions.windows(2).any(|w| w[1] - w[0] < GAP) {
                bad.push((spot, other, positions));
            }
        }
    }
    bad
}

/// Round 4, finding 2, case a, on a side-load sender whose receiving line is full: the head the side load refuses stands at
/// the sender's start, so a put near it is refused, or one tick later every two stacks stand a gap apart
#[test]
fn a_put_near_the_start_of_a_side_sender_whose_receiver_is_full_is_refused_or_leaves_the_stacks_a_gap_apart() {
    let bad = puts_less_than_a_gap_apart(0, |spot, other| {
        let mut lines = vec![line(512, None, End::None), line(256, None, End::Shut)];
        lines[0].side = Some((1, 67));
        belt_of(lines, &[(1, &[0, 64, 128, 192]), (0, &[other])], vec![], vec![1, 0], (1, 0, spot))
    });
    assert!(bad.is_empty(), "{} puts leave two stacks less than a gap apart, the first: {:?}", bad.len(), bad.first());
}

/// Round 4, finding 2, case a, on a splitter's input whose outputs on its lane are both full: the head the splitter refuses
/// stands at the input's start, so a put near it is refused, or one tick later every two stacks stand a gap apart
#[test]
fn a_put_near_the_start_of_a_splitter_input_whose_outputs_are_full_is_refused_or_leaves_the_stacks_a_gap_apart() {
    let bad = puts_less_than_a_gap_apart(0, |spot, other| {
        let mut lines: Vec<JoinLine> = (0..4).map(|_| line(512, None, End::None)).collect();
        lines.extend((0..4).map(|_| line(129, None, End::Shut)));
        for (input, lane) in [(0, 0), (1, 1), (2, 0), (3, 1)] {
            lines[input].splitter_input = Some((0, lane));
        }
        let splitter = JoinSplitter { inputs: [[0, 1], [2, 3]], outputs: [[4, 5], [6, 7]], input_priority: 0, output_priority: 0 };
        belt_of(lines, &[(4, &[0, 64, 128]), (6, &[0, 64, 128]), (0, &[other])], vec![splitter], vec![4, 5, 6, 7, 0, 1, 2, 3], (1, 0, spot))
    });
    assert!(bad.is_empty(), "{} puts leave two stacks less than a gap apart, the first: {:?}", bad.len(), bad.first());
}

/// Round 5, finding 1: a loader's end is unchanged by the hold at a line's start. A drop a step from the start of a loader
/// line that the loader's shut holds for now (`shut_infinite_end`), a stack one unit past it: the put lands at the start, as a
/// put before the hold at a line's start did. A dead end (`End::Shut` on no loader line) still refuses it (above).
#[test]
fn a_put_a_step_from_the_start_of_a_shut_loader_line_lands_at_the_start() {
    let mut belt = belt_of(vec![line(512, None, End::Shut)], &[(0, &[STEP + 1])], vec![], vec![0], (1, 0, STEP));
    belt.ends.loaders = vec![0];
    assert!(belt.put_down(1, 0), "a put on a shut loader line refused");
    assert_eq!(belt.put, vec![(0, 0)]);
}

/// Round 5, finding 1: the same put where the loader's reopening is queued for the next tick (`open_infinite_end`): it
/// lands at the start
#[test]
fn a_put_a_step_from_the_start_of_a_loader_line_whose_reopening_is_queued_lands_at_the_start() {
    let mut belt = belt_of(vec![line(512, None, End::Shut)], &[(0, &[STEP + 1])], vec![], vec![0], (1, 0, STEP));
    belt.ends.loaders = vec![0];
    belt.open_infinite_end(0);
    assert_eq!(belt.ends.pending, vec![(0, End::Loader)]);
    assert!(belt.put_down(1, 0), "a put on a loader line whose reopening is queued refused");
    assert_eq!(belt.put, vec![(0, 0)]);
}

/// The game's own drops on turbo belts: a hand's put onto a line with the recorded stacks on it lands where the game put it
#[test]
fn a_put_lands_where_the_game_puts_it() {
    use crate::world::belts::recorded_landings::{recorded_drops, wrong_drops};
    let spot = 1024;
    let drops = recorded_drops();
    let turbo: Vec<_> = drops.iter().filter(|drop| drop.speed == STEP as f64 && drop.end.is_none()).collect();
    assert!(turbo.len() > 700, "{}", turbo.len());
    let wrong = wrong_drops(turbo, |drop| {
        let stacks: Vec<i64> = drop.stacks.iter().map(|&x| spot - x as i64).collect();
        let mut belt = belt_of(vec![line(2048, None, End::Shut)], &[(0, &stacks)], vec![], vec![0], (1, 0, spot));
        belt.put_down(1, 0).then(|| (spot - belt.put[0].1) as f64)
    });
    assert_eq!(wrong, (0, vec![]));
}
