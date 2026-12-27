use super::*;

fn new_line(length: i64) -> JoinLine {
    JoinLine { length, feeds: None, end: End::None, side: None, splitter_input: None, cut: NO_CUT, ups: vec![], senders: vec![], stacks: Default::default(), cap: 8 }
}

pub(super) struct Rng(pub(super) u64);

impl Rng {
    pub(super) fn below(&mut self, limit: i64) -> i64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 % limit as u64) as i64
    }
}

/// The layout of `random_belt` in which a lane that side-loads onto the first of two feeders stands before the second one in the order
const TWO_FEEDERS: i64 = 4;

fn random_belt(rng: &mut Rng, layout: i64, evidence: bool) -> OutputBelt {
    let mut lines: Vec<_> = (0..match layout {
        0 => 3,
        1 | TWO_FEEDERS => 5,
        2 => 12,
        _ => 14,
    })
        .map(|_| JoinLine {
            length: 80 + rng.below(290),
            feeds: None,
            end: End::None,
            side: None,
            splitter_input: None, cut: NO_CUT,
            ups: vec![],
            senders: vec![],
            stacks: Default::default(),
            cap: 8,
        })
        .collect();
    let mut feed = |from: usize, to: usize| {
        lines[from].feeds = Some(to);
        lines[to].ups.push(from);
    };
    let mut splitters = vec![];
    let (order, loaders) = match layout {
        0 => {
            feed(1, 0);
            feed(2, 1);
            (vec![0, 1, 2], vec![0])
        }
        1 => {
            feed(1, 0);
            feed(2, 1);
            for sender in [3, 4] {
                // Both shared receivers and joins on different parts of the same lane.
                let receiver = 1 + rng.below(2) as usize;
                let point = 35 + rng.below(lines[receiver].length - 35);
                lines[sender].side = Some((receiver, point));
                lines[receiver].senders.push(sender);
            }
            let mut order = vec![0, 1, 2];
            order.extend(lines[2].senders.iter().copied());
            order.extend(lines[1].senders.iter().copied());
            (order, vec![0])
        }
        TWO_FEEDERS => {
            feed(1, 0);
            feed(2, 0);
            feed(4, 3);
            lines[3].side = Some((1, 35 + rng.below(lines[1].length - 35)));
            lines[1].senders.push(3);
            (vec![0, 1, 3, 4, 2], vec![0])
        }
        _ => {
            for lane in 0..4 {
                feed(4 + lane, lane);
            }
            let input_priority = rng.below(2) as usize;
            let output_priority = rng.below(2) as usize;
            let inputs = [[8, 9], [10, 11]];
            for pair in inputs {
                for (lane, input) in pair.into_iter().enumerate() {
                    lines[input].length = 192 + rng.below(65);
                    lines[input].splitter_input = Some((0, lane));
                    if rng.below(2) == 0 {
                        lines[input].cut = 100 + rng.below(400);
                    }
                }
            }
            splitters.push(JoinSplitter { inputs, outputs: [[4, 5], [6, 7]], input_priority, output_priority });
            let mut order = vec![0, 4, 1, 5, 2, 6, 3, 7];
            if layout == 3 {
                // Side loads feed both into and out of the splitter's route.
                lines[12].side = Some((5, 35 + rng.below(lines[5].length - 35)));
                lines[5].senders.push(12);
                order.insert(4, 12);
                let receiver = inputs[rng.below(2) as usize][rng.below(2) as usize];
                lines[13].side = Some((receiver, 35 + rng.below(lines[receiver].length - 35)));
                lines[receiver].senders.push(13);
            }
            for line in inputs[input_priority].into_iter().chain(inputs[1 - input_priority]) {
                order.push(line);
                order.extend(lines[line].senders.iter().copied());
            }
            (order, vec![0, 1, 2, 3])
        }
    };
    for &loader in &loaders {
        lines[loader].end = match rng.below(4) {
            0 => End::Loader,
            1 => End::Opening,
            _ => End::Shut,
        };
    }
    let drops: Vec<_> = lines.iter().enumerate().map(|(l, line)| (l as i64, l, rng.below(line.length))).collect();
    let splits = lines.iter().enumerate().map(|(l, line)| {
        let mut places: Vec<_> = (0..rng.below(4)).map(|_| GAP + rng.below(900)).collect();
        places.sort_unstable();
        places.dedup();
        // a lane with two feeders has no known places (split_places.rs)
        (line.splitter_input.is_none() && l % 5 != 4 && !(layout == TWO_FEEDERS && l == 0)).then_some(places)
    }).collect();
    let mut belt = OutputBelt {
        closing: vec![], done: 0, resting: false, next_id: 1, put: vec![], put_cap: drops.len(), order, lines, splitters, drops,
        ends: Ends { loaders, splits, ..Ends::default() }, hands: Default::default(),
    };
    // on every second belt, some drops at the front of a line that feeds another one land as at an entrance apart from its tunnel
    if rng.0 % 2 == 0 {
        let mut apart = vec![];
        for k in 0..belt.drops.len() {
            if belt.lines[belt.drops[k].1].feeds.is_some() && (k as u64 + rng.0 / 2) % 3 < 2 {
                belt.drops[k].2 = 0;
                apart.push(belt.drops[k].0);
            }
        }
        belt.ends.apart = apart.into();
    }
    let named: Vec<_> = (0..belt.drops.len()).map(|l| (l, 10 + l as u64, l as i64)).collect();
    for &(l, _, _) in &named {
        belt.hands.add_drop(l, 1 + l as i64 / 2);
    }
    if evidence {
        belt.record_evidence(&named);
    }
    belt
}

/// The random belts have drops at an edge, with side loads and other drops on the same lane and behind a shut end
#[test]
fn some_random_belts_drop_at_an_edge() {
    let belts: Vec<_> = (1..=256).map(|seed| random_belt(&mut Rng(seed * 0x9e37_79b9), (seed % 4) as i64, false)).filter(|belt| !belt.ends.apart.is_empty()).collect();
    assert!(belts.len() > 80, "{}", belts.len());
    let shut = |belt: &&OutputBelt| belt.ends.loaders.iter().any(|&l| belt.lines[l].end == End::Shut);
    let sides = |belt: &&OutputBelt| belt.lines.iter().any(|line| line.side.is_some());
    assert!(belts.iter().filter(shut).filter(sides).count() > 20);
}

fn assert_same(belt: &OutputBelt, oracle: &OutputBelt, seed: u64) {
    let context = || format!("seed {seed}, tick {}", oracle.done);
    assert_eq!(belt.done, oracle.done, "{}", context());
    assert_eq!(belt.next_id, oracle.next_id, "{}", context());
    assert_eq!(belt.put, oracle.put, "{}", context());
    assert_eq!(belt.ends.pending, oracle.ends.pending, "{}", context());
    assert_eq!(belt.ends.cuts, oracle.ends.cuts, "{}", context());
    for (i, (line, expected)) in belt.lines.iter().zip(&oracle.lines).enumerate() {
        assert_eq!(line.stacks, expected.stacks, "line {i}, {}", context());
        assert_eq!(line.end, expected.end, "line {i}, {}", context());
        assert_eq!(belt.blocker(i), oracle.blocker(i), "line {i}, {}", context());
    }
    assert_eq!(belt.hands.drops, oracle.hands.drops, "{}", context());
    assert_eq!(belt.hands.done, oracle.hands.done, "{}", context());
    assert_eq!(belt.hands.evidence, oracle.hands.evidence, "{}", context());
}

#[test]
fn computed_movement_matches_the_tick_model() {
    for (seed, layout) in (1..=256).map(|seed| (seed, (seed % 4) as i64)).chain((1..=96).map(|seed| (seed, TWO_FEEDERS))) {
        for evidence in [false, true] {
            let mut rng = Rng(seed * 0x9e37_79b9);
            let mut belt = random_belt(&mut rng, layout, evidence);
            let mut oracle = belt.clone();
            let mut tick = 0;
            for _ in 0..220 {
                tick += match rng.below(16) {
                    0 => rng.below(90),
                    1..=3 => rng.below(14),
                    _ => rng.below(3),
                };
                belt.advance_to(tick);
                oracle.advance_tick_oracle(tick);
                assert_same(&belt, &oracle, seed);

                let at = rng.below(belt.drops.len() as i64);
                match rng.below(32) {
                    0 => {
                        belt.shut_infinite_end(tick);
                        oracle.shut_infinite_end(tick);
                    }
                    1 => {
                        belt.open_infinite_end(tick);
                        oracle.open_infinite_end(tick);
                    }
                    2..=4 => assert_eq!(belt.put_down(at, tick), oracle.put_down(at, tick), "seed {seed}, tick {tick}"),
                    _ => {
                        let held = if rng.below(3) == 0 { 4.0 } else { 8.0 };
                        assert_eq!(belt.try_place_held(at as usize, at, tick, held, 4.0), oracle.try_place_held(at as usize, at, tick, held, 4.0),
                            "seed {seed}, tick {tick}");
                    }
                }
                assert_same(&belt, &oracle, seed);
            }
        }
    }
}

/// A non-priority splitter input waits while the other output drains past `back - GAP`.
#[test]
fn splitter_gap_boundary_in_a_long_advance() {
    let mut lines: Vec<JoinLine> = vec![new_line(256), new_line(1000), new_line(256), new_line(256)];
    lines[0].end = End::Shut;
    lines[1].end = End::Loader;
    lines[2].end = End::Shut;
    lines[3].end = End::Shut;
    for _ in 0..4 {
        let mut line = new_line(200);
        line.splitter_input = Some((0, 0));
        lines.push(line);
    }
    lines[5].splitter_input = Some((0, 1));
    lines[7].splitter_input = Some((0, 1));
    for (i, position) in [0, 64, 128, 192].into_iter().enumerate() {
        lines[0].stacks.push(JoinStack { id: 100 + i as i64, position });
    }
    lines[1].stacks.push(JoinStack { id: 200, position: 999 });
    lines[6].stacks.push(JoinStack { id: 300, position: 0 });
    let splitters = vec![JoinSplitter {
        inputs: [[4, 5], [6, 7]], outputs: [[0, 2], [1, 3]], input_priority: 0, output_priority: 0,
    }];
    let mut belt = OutputBelt {
        closing: vec![], done: 0, resting: false, next_id: 1, put: vec![], put_cap: 0, order: vec![0, 1, 2, 3, 4, 5, 6, 7], lines, splitters,
        drops: vec![], ends: Ends { loaders: vec![1], ..Ends::default() }, hands: Default::default(),
    };
    let mut oracle = belt.clone();
    for tick in [2, 3, 40, 100] {
        belt.advance_to(tick);
        oracle.advance_tick_oracle(tick);
        assert_same(&belt, &oracle, 0);
    }

    // Both outputs can take the head at their back despite the input's natural lane
    // being longer. Input priority is side 0; output priority is side 1, so line 1 wins.
    let mut priority_lines: Vec<JoinLine> = (0..8).map(|_| new_line(200)).collect();
    priority_lines[0].length = 180;
    priority_lines[0].end = End::Shut;
    priority_lines[0].stacks.push(JoinStack { id: 400, position: 160 });
    priority_lines[1].length = 180;
    priority_lines[1].end = End::Shut;
    priority_lines[1].stacks.push(JoinStack { id: 402, position: 144 });
    priority_lines[2].end = End::Shut;
    priority_lines[3].end = End::Shut;
    priority_lines[4].length = 32;
    for input in [4, 5, 6, 7] {
        priority_lines[input].splitter_input = Some((0, usize::from(input == 5 || input == 7)));
    }
    priority_lines[4].stacks.push(JoinStack { id: 401, position: 0 });
    let mut priority_belt = OutputBelt {
        closing: vec![], done: 0, resting: false, next_id: 1, put: vec![], put_cap: 0, order: vec![0, 1, 2, 3, 4, 5, 6, 7],
        lines: priority_lines,
        splitters: vec![JoinSplitter {
            inputs: [[4, 5], [6, 7]], outputs: [[0, 2], [1, 3]], input_priority: 0, output_priority: 1,
        }],
        drops: vec![], ends: Ends { loaders: vec![1], ..Ends::default() }, hands: Default::default(),
    };
    let priority_initial = priority_belt.clone();
    for tick in [2, 100] {
        let mut candidate = priority_initial.clone();
        let mut oracle = priority_initial.clone();
        candidate.advance_to(tick);
        oracle.advance_tick_oracle(tick);
        assert_same(&candidate, &oracle, tick as u64);
    }
    let mut priority_oracle = priority_initial.clone();
    priority_belt.advance_to(100);
    priority_oracle.advance_tick_oracle(100);
    assert_same(&priority_belt, &priority_oracle, 1);
    assert!(priority_belt.lines[1].stacks.iter().any(|stack| stack.id == 401));
    assert!(!priority_belt.lines[0].stacks.iter().any(|stack| stack.id == 401));
}

#[test]
fn evidence_first_hold_matches_the_tick_model_during_a_long_advance() {
    let mut lines = vec![new_line(512), new_line(1000)];
    lines[0].end = End::Shut;
    lines[1].side = Some((0, 200));
    lines[0].senders.push(1);
    for (i, position) in [0, 64, 128, 192, 256].into_iter().enumerate() {
        lines[0].stacks.push(JoinStack { id: 100 + i as i64, position });
    }
    lines[1].stacks.push(JoinStack { id: 200, position: 0 });
    let mut belt = OutputBelt {
        closing: vec![], done: 0, resting: false, next_id: 1, put: vec![], put_cap: 1, order: vec![0, 1], lines, splitters: vec![],
        drops: vec![(0, 1, 640)], ends: Ends { loaders: vec![0], ..Ends::default() }, hands: Default::default(),
    };
    belt.hands.add_drop(0, 1);
    belt.record_evidence(&[(0, 10, 0)]);
    let mut oracle = belt.clone();
    assert!(belt.try_place_held(0, 0, 5, 4.0, 4.0));
    assert!(oracle.try_place_held(0, 0, 5, 4.0, 4.0));
    for tick in [6, 7, 300, 2000] {
        belt.advance_to(tick);
        oracle.advance_tick_oracle(tick);
        assert_same(&belt, &oracle, 640);
    }
    assert!(belt.hands.evidence.as_ref().unwrap().records[0].held.is_some());
}

#[test]
fn joined_paths_keep_the_original_lines_positions_and_keys() {
    for seed in 1..=96 {
        let mut rng = Rng(seed * 0x9e37_79b9);
        let mut belt = random_belt(&mut rng, (seed % 2) as i64, false);
        let mut oracle = belt.clone();
        belt.join_paths();
        assert!(belt.order.len() < oracle.order.len());
        let mut tick = 0;
        for _ in 0..320 {
            tick += if rng.below(8) == 0 { rng.below(36) } else { rng.below(3) };
            oracle.advance_tick_oracle(tick);
            belt.advance_to(tick);
            let at = rng.below(belt.drops.len() as i64);
            match rng.below(32) {
                0 => { belt.shut_infinite_end(tick); oracle.shut_infinite_end(tick); }
                1 => { belt.open_infinite_end(tick); oracle.open_infinite_end(tick); }
                _ => assert_eq!(belt.put_down(at, tick), oracle.put_down(at, tick), "seed {seed}, tick {tick}"),
            }
            let (mut key, mut expected) = (vec![], vec![]);
            belt.key_into_advanced(&mut key);
            oracle.key_into_advanced(&mut expected);
            assert_eq!(key, expected, "seed {seed}, tick {tick}");
            for (i, line) in oracle.lines.iter().enumerate() {
                assert!(belt.recorded_stacks(i).eq(line.stacks.iter()), "seed {seed}, tick {tick}, line {i}");
            }
        }
    }
}

#[test]
fn the_two_neighbors_give_the_same_landings_as_the_whole_line() {
    let mut rng = Rng(0x5f20_98ab);
    for _ in 0..20_000 {
        let point = 2 * STEP + rng.below(4 * GAP);
        let head = rng.below(STEP);
        let mut positions: Vec<_> = (0..rng.below(16)).map(|_| rng.below(8 * GAP)).collect();
        positions.sort_unstable();
        let stacks: LineStacks = positions.iter().enumerate().map(|(i, &position)| JoinStack { id: i as i64, position }).collect();
        let near = stacks.neighbors(point);
        assert_eq!(OutputBelt::landing_among(point, &near), OutputBelt::landing_among(point, &positions));
        assert_eq!(side_load_spot(point, head, &near), side_load_spot(point, head, &positions));
    }
}

fn belt_of(lines: Vec<JoinLine>, order: Vec<usize>, ends: Ends) -> OutputBelt {
    OutputBelt {
        closing: vec![], done: 0, resting: false, next_id: 100, put: vec![], put_cap: 0, order, lines, splitters: vec![], drops: vec![], ends, hands: Default::default(),
    }
}

/// A belt of these lines, moved one tick by the engine and by the tick model
fn after_a_tick(lines: Vec<JoinLine>, order: Vec<usize>, ends: Ends) -> OutputBelt {
    let mut belt = belt_of(lines, order, ends);
    let mut oracle = belt.clone();
    belt.advance_to(1);
    oracle.advance_tick_oracle(1);
    assert_same(&belt, &oracle, 0);
    belt
}

fn put_all(line: &mut JoinLine, positions: &[i64]) {
    for &position in positions {
        line.stacks.push(JoinStack { id: position, position });
    }
}

fn positions(belt: &OutputBelt, line: usize) -> Vec<i64> {
    belt.lines[line].stacks.iter().map(|s| s.position).collect()
}

/// No recording shows a near stack behind one that a loader takes, so the lane moves line by line in that tick, as join-model.ts
#[test]
fn a_near_stack_behind_one_that_a_loader_takes_moves_line_by_line() {
    let mut line = new_line(400);
    line.end = End::Loader;
    put_all(&mut line, &[40, 76, 200]);
    let belt = after_a_tick(vec![line], vec![0], Ends { loaders: vec![0], splits: vec![Some(vec![])].into(), ..Ends::default() });
    assert_eq!(positions(&belt, 0), [44, 168]);

    // a shut loader that opens takes its front stack at the end of the tick
    let mut line = new_line(400);
    line.end = End::Shut;
    put_all(&mut line, &[0, 53, 200]);
    let belt = after_a_tick(vec![line], vec![0], Ends { loaders: vec![0], splits: vec![Some(vec![])].into(), pending: vec![(0, End::Loader)], ..Ends::default() });
    assert_eq!(positions(&belt, 0), [53, 168]);
}

/// Two lines feed the same one, and a lane that side-loads onto the first stands between them in the order
#[test]
fn a_lane_that_moves_by_its_pieces_leaves_the_next_feeder_to_move() {
    let mut lines: Vec<_> = [256, 256, 106, 256].into_iter().map(new_line).collect();
    lines[0].end = End::Shut;
    lines[0].ups = vec![1, 3];
    lines[1].feeds = Some(0);
    lines[3].feeds = Some(0);
    lines[1].senders = vec![2];
    lines[2].side = Some((1, 67));
    put_all(&mut lines[2], &[21, 54]);
    put_all(&mut lines[3], &[160]);
    let belt = after_a_tick(lines, vec![0, 1, 2, 3], Ends { splits: vec![None, None, Some(vec![]), None].into(), ..Ends::default() });
    assert_eq!(positions(&belt, 3), [128]);
    assert_eq!(positions(&belt, 1), [56]);
    assert_eq!(positions(&belt, 2), [43]);
}

/// Whether a drop lands before a side load behind a stack near the lane's end, with one stack elsewhere: on line `at`, there already or put
/// there in this tick. Lines 1 and 3 feed line 0, in the order `ups`; line 4 and 5 feed line 1, which takes the side load of line 2
fn lands_with_a_stack_on(at: Option<usize>, put: bool, ups: [usize; 2], before: [usize; 2]) -> bool {
    let mut lines: Vec<_> = [256, 256, 106, 256, 256, 256].into_iter().map(new_line).collect();
    lines[0].end = End::Shut;
    lines[0].ups = ups.to_vec();
    lines[1].ups = before.to_vec();
    for (line, next) in [(1, 0), (3, 0), (4, 1), (5, 1)] {
        lines[line].feeds = Some(next);
    }
    lines[1].senders = vec![2];
    lines[2].side = Some((1, 67));
    put_all(&mut lines[2], &[60]);
    if let (Some(at), false) = (at, put) {
        put_all(&mut lines[at], &[160]);
    }
    let mut belt = belt_of(lines, vec![0, 1, 2, 3, 4, 5], Ends { splits: vec![None, None, Some(vec![]), None, None, None].into(), ..Ends::default() });
    belt.drops = vec![(0, 2, 53)];
    if let (Some(at), true) = (at, put) {
        belt.put.push((at, 160));
    }
    belt.has_room(0, 0)
}

/// The drop asks for a stack on the lane it side-loads onto: the receiver, the lines after it and all before it, in whatever order they
/// are listed. Another feeder of a line after the receiver is not on that lane
#[test]
fn a_drop_before_a_side_load_looks_at_the_lane_that_takes_it() {
    for ups in [[1, 3], [3, 1]] {
        for before in [[4, 5], [5, 4]] {
            assert!(!lands_with_a_stack_on(None, false, ups, before));
            for put in [false, true] {
                for (at, lands) in [(0, true), (1, true), (3, false), (4, true), (5, true)] {
                    assert_eq!(lands_with_a_stack_on(Some(at), put, ups, before), lands, "line {at}, put {put}, feeders {ups:?} and {before:?}");
                }
            }
        }
    }
}

/// The last lines of the lanes that the next tick may move otherwise than line by line: two stacks nearer than a gap in one piece of a
/// lane with known places, and no loader that can take the front stack in that tick. Written out here, not asked of the engine
fn lanes_with_near_stacks(belt: &OutputBelt) -> Vec<usize> {
    let mut next = belt.clone();
    for (line, end) in std::mem::take(&mut next.ends.pending) {
        next.lines[line].end = end;
    }
    for (k, (line, position)) in std::mem::take(&mut next.put).into_iter().enumerate() {
        insert(&mut next.lines[line], JoinStack { id: next.next_id + k as i64, position });
    }
    (0..next.lines.len()).filter(|&last| {
        let line = &next.lines[last];
        let Some(Some(places)) = next.ends.splits.get(last) else { return false };
        if line.feeds.is_some() || line.splitter_input.is_some() {
            return false;
        }
        let lane: Vec<i64> = line.stacks.iter().chain(next.stacks_before(last)).map(|s| s.position).collect();
        let near = lane.windows(2).any(|w| w[1] - w[0] < GAP && !places.iter().any(|&place| w[0] < place && place <= w[1]));
        near && (matches!(line.end, End::None | End::Shut) || lane[0] >= LOADER_TAKE_POSITION + STEP)
    }).collect()
}

/// The lines that can end the tick otherwise because the lanes `near` move by their pieces: those lanes, and in the order of the movement each
/// line that looks at one of these lines ahead of it or takes a stack from one
fn lines_that_can_differ(belt: &OutputBelt, near: &[usize]) -> Vec<bool> {
    let up = |l: &usize| belt.lines[*l].ups.first().copied();
    let feeds = |l: &usize| belt.lines[*l].feeds;
    let mut differs: Vec<bool> = (0..belt.lines.len()).map(|l| near.contains(&belt.last_line(l))).collect();
    for &l in &belt.order {
        let line = &belt.lines[l];
        let mut looks_at: Vec<usize> = std::iter::successors(line.feeds, feeds).collect();
        let mut gives_to = vec![];
        if let Some((receiver, _)) = line.side {
            looks_at.extend(std::iter::successors(Some(receiver), feeds));
            gives_to.extend(std::iter::successors(Some(receiver), up));
        }
        if let Some((splitter, _)) = line.splitter_input {
            gives_to.extend(belt.splitters[splitter].outputs.iter().flatten().copied());
            looks_at.extend(gives_to.iter().flat_map(|&output| std::iter::successors(Some(output), feeds)));
        }
        differs[l] |= looks_at.iter().chain(&gives_to).any(|&l| differs[l]);
        if differs[l] {
            gives_to.into_iter().for_each(|l| differs[l] = true);
        }
    }
    differs
}

/// Everything that is not recorded moves as it did before there was a rule for near stacks: with no places known every lane moves line by line
#[test]
fn every_other_lane_moves_line_by_line() {
    let (mut whole, mut beside, mut taken) = (0, 0, 0);
    for (seed, layout) in (1..=640).map(|seed| (seed, (seed % 5) as i64)) {
        let mut rng = Rng(seed * 0x9e37_79b9);
        let mut belt = random_belt(&mut rng, layout, false);
        for tick in 1..400 {
            let mut plain = belt.clone();
            plain.ends.splits = Default::default();
            plain.ends.near.clear();
            let near = lanes_with_near_stacks(&belt);
            let differs = lines_that_can_differ(&belt, &near);
            belt.advance_to(tick);
            plain.advance_tick_oracle(tick);
            for l in 0..belt.lines.len() {
                if differs[l] {
                    continue;
                }
                assert_eq!(belt.lines[l].stacks, plain.lines[l].stacks, "line {l}, seed {seed}, layout {layout}, tick {tick}");
                beside += usize::from(!near.is_empty());
                taken += usize::from(matches!(plain.lines[plain.last_line(l)].end, End::Loader) && belt.lines[l].stacks.first().is_some());
            }
            whole += usize::from(near.is_empty());
            match rng.below(24) {
                0 => belt.shut_infinite_end(tick),
                1 => belt.open_infinite_end(tick),
                2..=11 => drop(belt.put_down(rng.below(belt.drops.len() as i64), tick)),
                // near stacks as a hand cannot always make them
                12..=14 => {
                    let line = rng.below(belt.lines.len() as i64) as usize;
                    let position = rng.below(belt.lines[line].length);
                    belt.put.push((line, position));
                }
                _ => {}
            }
        }
    }
    assert!(whole > 10_000 && beside > 10_000 && taken > 10_000, "{whole} ticks without near stacks, {beside} lines beside them, {taken} before a loader");
}
