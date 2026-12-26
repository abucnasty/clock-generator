//! The lines of a shared lane against their reference: each line walking every stack of the lane, tick by tick.
use super::tests::{compare_with_walking, pick, random};
use super::*;

impl SharedLane {
    /// `step_lines` with every line asking all stacks of the lane for theirs: what runs under FULL_WALK
    pub(super) fn step_lines_reference(&mut self) {
        // the lines move their stacks here, not through `move_stacks`: the settled head is not kept for them
        self.settled = SettledHead(0);
        // the takes of the tick before, downstream first (the TypeScript sorts in place, then empties the list)
        let mut taken = std::mem::take(&mut self.taken_at);
        sort_descending(&mut taken);
        for x in taken {
            let line = self.line_of(x);
            self.put_on(Some(line));
            self.put_on(line.checked_sub(1));
        }
        for x in std::mem::take(&mut self.put_on_at) {
            let line = self.line_of(x);
            self.put_on(Some(line));
        }
        let lines = self.cuts.as_ref().unwrap().len() + 1;
        let mut line_of: Vec<usize> = self.stacks.iter().map(|s| self.line_of(s.0)).collect();
        let mut updated = vec![false; lines];
        let mut got = vec![false; lines];
        let mut moved_this_tick = vec![false; self.stacks.len()];
        let mut at = 0;
        while at < self.active.len() {
            if updated[self.active[at]] {
                at += 1;
                continue;
            }
            let line = self.active[at];
            self.update_line_reference(line, lines, &mut line_of, &mut updated, &mut got, &mut moved_this_tick);
            at = 0;
        }
        if !self.entry_closed {
            self.enter();
        }
    }

    /// stepLines's `update`: a line first moves the line it feeds where that one is on the list and not yet updated
    fn update_line_reference(&mut self, line: usize, lines: usize, line_of: &mut [usize], updated: &mut [bool], got: &mut [bool], moved_this_tick: &mut [bool]) {
        updated[line] = true;
        if line + 1 < lines && !updated[line + 1] && self.active.contains(&(line + 1)) {
            self.update_line_reference(line + 1, lines, line_of, updated, got, moved_this_tick);
        }
        let mut moved = false;
        for index in 0..self.stacks.len() {
            if line_of[index] != line || moved_this_tick[index] {
                continue;
            }
            let stack = self.stacks[index];
            let limit = if index == 0 { self.end } else { self.stacks[index - 1].0 - STACK_SPACING };
            let x = libm::fmaximum(stack.0, libm::fminimum(stack.0 + self.speed, limit));
            if x == stack.0 {
                continue;
            }
            moved = true;
            moved_this_tick[index] = true;
            self.stacks[index].0 = x;
            let into = self.line_of(x);
            if into != line {
                line_of[index] = into;
                got[into] = true;
                self.put_on(Some(into));
            }
        }
        if moved || got[line] {
            self.put_on(line.checked_sub(1));
        } else {
            self.active.retain(|&it| it != line);
        }
    }
}

/// A random lane in up to eight lines, some shorter than a stack moves in a tick, with an entry that supplies or feeds
fn random_line_args(next: &mut impl FnMut() -> f64) -> SharedLaneArgs {
    let length_tiles = 4.0 + (next() * 24.0).floor();
    let mut cuts: Vec<f64> = (0..1 + (next() * 7.0) as usize).map(|_| (1.0 + (next() * (length_tiles * 16.0 - 2.0)).floor()) / 16.0).collect();
    cuts.sort_by(f64::total_cmp);
    cuts.dedup();
    let feeders = if next() < 0.4 {
        (0..1 + (next() * 3.0) as usize)
            .map(|at| FeederArgs {
                spot_tiles: at as f64 * (0.5 + (next() * 4.0).floor() / 4.0),
                hand_items: pick(next, &[1.0, 4.0, 12.0, 16.0]),
                drop_items: 1.0 + at as f64,
                rotation_ticks: pick(next, &[0.0, 3.0, 7.0, 13.0]),
                pickup_ticks: pick(next, &[0.0, 1.0, 2.0]),
            })
            .collect()
    } else {
        vec![]
    };
    SharedLaneArgs {
        speed: pick(next, &[8.0, 16.0, 24.0, 32.0]),
        stack_size: pick(next, &[1.0, 2.0, 3.0, 4.0]),
        supply: Ratio { numerator: pick(next, &[5.0, 15.0, 30.0, 45.0, 60.0, 90.0, 120.0, 240.0]), denominator: pick(next, &[1.0, 1.0, 3.0]) },
        infinite_end: None,
        length_tiles,
        feeders,
        cuts_tiles: Some(cuts),
    }
}

/// Every stack, list, bank and count is the reference's at each compared tick, and the stacks stand in order
#[test]
fn each_line_moves_its_own_stacks_as_the_walk_of_every_stack_does() {
    for (seeds, sparse) in [(1..301, false), (1001..1151, true)] {
        let mut stood = 0;
        for seed in seeds {
            let mut next = random(seed);
            let args = random_line_args(&mut next);
            let compared = compare_with_walking(args, next, seed, 1500, sparse);
            assert_eq!(compared.difference, None);
            stood += compared.stood;
        }
        assert!(stood > 100, "a lane stood still at {stood} compared ticks only");
    }
}

fn full_lane(cuts_tiles: Option<Vec<f64>>) -> SharedLane {
    SharedLane::new(SharedLaneArgs {
        speed: 32.0, stack_size: 4.0, supply: Ratio { numerator: 120.0, denominator: 1.0 }, infinite_end: None,
        length_tiles: 8.0, feeders: vec![], cuts_tiles,
    })
}

#[test]
fn a_line_finds_the_stacks_that_stand_in_it() {
    let lane = full_lane(Some(vec![2.0, 4.0, 4.0625, 6.0]));
    let found: Vec<_> = (0..5).map(|line| lane.unmoved_of_line(line, 0)).collect();
    // a stack every 64 units from 2048 to 0; one at a line's end is still in that line
    assert_eq!(found, [24..33, 16..24, 16..16, 8..16, 0..8]);
    assert_eq!(lane.unmoved_of_line(1, 3), 16..21);
}

/// A lane that nothing can change goes to any later tick at once, and a take starts it again
#[test]
fn a_full_lane_is_passed_over_until_a_take() {
    for cuts_tiles in [None, Some(vec![2.0, 4.0, 6.0])] {
        let mut lane = full_lane(cuts_tiles);
        lane.advance_to(10);
        assert!(lane.stands_still());
        let full = lane.stacks.clone();
        lane.advance_to(1 << 40);
        assert_eq!((lane.tick, &lane.stacks), (1 << 40, &full));
        lane.take_at(0, 4.0);
        assert!(!lane.stands_still());
        lane.advance_to((1 << 40) + 200);
        assert_eq!((lane.stacks, lane.supplied), (full, 4.0));
    }
}
