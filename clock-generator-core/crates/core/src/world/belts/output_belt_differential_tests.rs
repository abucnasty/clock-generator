use super::*;

pub(super) struct Rng(pub(super) u64);

impl Rng {
    pub(super) fn below(&mut self, limit: i64) -> i64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 % limit as u64) as i64
    }
}

fn random_belt(rng: &mut Rng, layout: i64, evidence: bool) -> OutputBelt {
    let mut lines: Vec<_> = (0..match layout {
        0 => 3,
        1 => 5,
        2 => 12,
        _ => 14,
    })
        .map(|_| JoinLine {
            length: 80 + rng.below(290),
            feeds: None,
            end: End::None,
            side: None,
            splitter_input: None,
            ups: vec![],
            senders: vec![],
            stacks: vec![],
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
    let mut belt = OutputBelt {
        done: 0, resting: false, next_id: 1, put: vec![], put_cap: drops.len(), order, lines, splitters, drops,
        ends: Ends { loaders, ..Ends::default() }, hands: Default::default(),
    };
    let named: Vec<_> = (0..belt.drops.len()).map(|l| (l, 10 + l as u64, l as i64)).collect();
    for &(l, _, _) in &named {
        belt.hands.add_drop(l, 1 + l as i64 / 2);
    }
    if evidence {
        belt.record_evidence(&named);
    }
    belt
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
    for seed in 1..=256 {
        for evidence in [false, true] {
            let mut rng = Rng(seed * 0x9e37_79b9);
            let mut belt = random_belt(&mut rng, (seed % 4) as i64, evidence);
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
