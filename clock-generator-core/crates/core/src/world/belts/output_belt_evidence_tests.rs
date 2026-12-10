//! What a hand meets on its way to the end of the output lines: the put the belt refuses, the queue a placed stack stands
//! in before a merge, and the join at the head of that queue, traced through feeds, side loads and splitters.
use super::*;
use crate::output_belt_hands::{Blocker, HandRecord};

/// A line with no stacks; its links are set by `belt_of`
fn line(length: i64, feeds: Option<usize>, end: End) -> JoinLine {
    JoinLine { length, feeds, end, side: None, splitter_input: None, ups: vec![], senders: vec![], stacks: vec![], cap: 16 }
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
    OutputBelt { done: 0, next_id: id, put: vec![], put_cap: 1, order, lines, splitters, drops: vec![drop], ends: Ends::default(), hands: Default::default() }
}

const TRAFFIC: usize = 7;

/// An output inserter's hand of `items` (stacks of 4) put down from tick `from`, one stack a tick where the belt takes it;
/// in tick `open` each line of `shut` gets a loader end
fn drop_a_hand(belt: &mut OutputBelt, from: i64, items: f64, open: i64, shut: &[usize], until: i64) {
    let mut held = items;
    for tick in from..=until {
        if tick == open {
            belt.advance_to(tick);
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
    assert_eq!((hand.inserter, hand.copy, hand.line, hand.arrival, hand.stacks), (2, 1, 0, 1, 3));
    assert_eq!(hand.blocked, Some(3));
    assert_ne!(hand.blocked, Some(hand.arrival));
    assert_eq!(hand.join, Some(Blocker::End { line: 2 }));
    // the hand is done at its last stack: the wait's length is from the refused put to that tick
    let done = belt.hands.done[0].1[0];
    assert_eq!(hand.last, Some(done.last));
    assert!(done.last > 10, "the third stack goes down only after the end opens: {done:?}");
    assert_eq!(hand.last.unwrap() - hand.blocked.unwrap(), done.last - 3);
    assert_eq!(hand.terminal, Some(2));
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
    assert_eq!((hand.last, hand.crossed, hand.blocked, hand.held, hand.terminal), (Some(3), Some(3), None, None, Some(1)));
}
