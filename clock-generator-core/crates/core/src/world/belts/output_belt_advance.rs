//! Positions decrease towards the front. With the next stack ahead at `q(t)`, a stack at `p`
//! can move to `min(p, max(p - t * STEP, q(t) + GAP))` until membership changes. At a closed
//! end the first stack uses zero in place of `q(t) + GAP`.
//! Advance across the intervals where these bounds give either full speed or a stationary stack.
//! Resolve partial steps and transfers at their boundary ticks in movement order.

use super::*;

#[cfg(test)]
std::thread_local! {
    pub(super) static ADVANCE_BATCHES: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

#[derive(Clone, Copy)]
struct Motion {
    position: i64,
    step: i64,
}

impl Motion {
    fn still(position: i64) -> Self {
        Self { position, step: 0 }
    }

    fn offset(self, distance: i64) -> Self {
        Self { position: self.position + distance, ..self }
    }

    fn at(self, ticks: i64) -> i64 {
        self.position - self.step * ticks
    }

    /// Compare at the first movement, then keep only the ticks up to the first change in the comparison.
    fn less_than(self, other: Self, span: &mut i64) -> bool {
        let distance = other.at(1) - self.at(1);
        let gain = self.step - other.step;
        if distance > 0 && gain < 0 {
            *span = (*span).min(1 + (distance - 1) / -gain);
        } else if distance <= 0 && gain > 0 {
            *span = (*span).min(1 + (-distance) / gain);
        }
        distance > 0
    }
}

struct Shift {
    lines: Vec<Vec<Motion>>,
    near: Vec<Motion>,
}

impl Shift {
    fn new(lines: usize) -> Self {
        Self { lines: vec![vec![]; lines], near: vec![] }
    }

    fn last_on_path(&self, belt: &OutputBelt, mut line: usize) -> Option<Motion> {
        let mut offset = 0;
        loop {
            if let Some(last) = self.lines[line].last() {
                return Some(last.offset(offset));
            }
            line = belt.lines[line].feeds?;
            offset -= belt.lines[line].length;
        }
    }

    /// Follow the same comparisons as side_load_spot on the moving receiving lane. A refused head
    /// can wait until a stack enters the scan, the order changes, or a gap comparison changes.
    fn side_refuses(&mut self, belt: &OutputBelt, receiver: usize, point: i64, span: &mut i64) -> bool {
        let (low, high) = (point - STEP - GAP, point + GAP - 1);
        self.near.clear();
        belt.visit_receiving_lines(receiver, low, high, |line, offset| {
            for motion in &self.lines[line] {
                let position = motion.offset(offset);
                if position.at(1) < low || position.at(*span) > high {
                    continue;
                }
                position.less_than(Motion::still(low), span);
                if !Motion::still(high).less_than(position, span) {
                    self.near.push(position);
                }
            }
        });
        self.near.sort_unstable_by_key(|p| p.at(1));
        for pair in self.near.windows(2) {
            pair[1].less_than(pair[0], span);
        }
        let point = Motion::still(point);
        let mut spot = point.offset(-STEP);
        for &position in &self.near {
            if spot.offset(-GAP).less_than(position, span)
                && (!spot.less_than(position, span) || !point.less_than(position, span))
            {
                spot = position.offset(GAP);
            }
        }
        Motion::still(high).less_than(spot, span)
    }

    /// Whether a splitter's head at 0 stays there: no output has room, or it waits for the one with the priority
    fn splitter_refuses(&self, belt: &OutputBelt, input: usize, splitter: usize, lane: usize, span: &mut i64) -> bool {
        let splitter = &belt.splitters[splitter];
        let priority = splitter.inputs[splitter.input_priority][lane] == input;
        let natural = SPLITTER_LANE_LENGTH - belt.lines[input].length - STEP;
        for side in [splitter.output_priority, 1 - splitter.output_priority] {
            let output = splitter.outputs[side][lane];
            let back = belt.lines[output].length - 1;
            let Some(last) = self.last_on_path(belt, output) else {
                if natural <= back || (priority && 0 < back) {
                    return side != splitter.output_priority && self.splitter_waits(belt, input, splitter, lane, span);
                }
                continue;
            };
            // Priority can take the last position even when the ordinary gap will not fit.
            if (priority || natural <= back) && last.less_than(Motion::still(if priority { back } else { back - GAP + 1 }), span) {
                return side != splitter.output_priority && self.splitter_waits(belt, input, splitter, lane, span);
            }
        }
        true
    }

    /// Whether a head that the output with the priority has no room for waits (output_belt_splitter.rs)
    #[inline(never)]
    fn splitter_waits(&self, belt: &OutputBelt, input: usize, splitter: &JoinSplitter, lane: usize, span: &mut i64) -> bool {
        let with_priority = splitter.inputs[splitter.input_priority][lane];
        let full = splitter.outputs[splitter.output_priority][lane];
        let [last, ahead] = self.last_two(belt, full);
        let last = last.expect("a full output has a stack");
        let (open, other) = if with_priority == input {
            (false, splitter.inputs[1 - splitter.input_priority][lane])
        } else {
            (ahead.is_none_or(|ahead| ahead.offset(GAP).less_than(last, span)), with_priority)
        };
        belt.waits_through(input, full, other, last.at(1), open, span)
    }

    /// The last two stacks on an output and the lines after it, the last one first, in the output's positions
    fn last_two(&self, belt: &OutputBelt, output: usize) -> [Option<Motion>; 2] {
        let mut offset = 0;
        let mut on_path = std::iter::successors(Some(output), |&l| belt.lines[l].feeds).flat_map(|l| {
            offset -= if l == output { 0 } else { belt.lines[l].length };
            let offset = offset;
            self.lines[l].iter().rev().map(move |motion| motion.offset(offset))
        });
        [on_path.next(), on_path.next()]
    }

    fn plan(&mut self, belt: &OutputBelt, mut span: i64) -> i64 {
        for line in &mut self.lines {
            line.clear();
        }
        for &l in &belt.order {
            let line = &belt.lines[l];
            let Some(head) = line.stacks.first() else { continue };
            if head.position < 0 {
                // A transfer can land just past a line's front. Resolve that boundary at its tick.
                return 0;
            }
            if line.side.is_some() || line.splitter_input.is_some() {
                if head.position >= STEP {
                    span = span.min(head.position / STEP);
                } else {
                    if head.position != 0 {
                        return 0;
                    }
                    let refuses = if let Some((receiver, point)) = line.side {
                        self.side_refuses(belt, receiver, point, &mut span)
                    } else {
                        let (s, lane) = line.splitter_input.expect("splitter input");
                        self.splitter_refuses(belt, l, s, lane, &mut span)
                    };
                    if !refuses {
                        return 0;
                    }
                }
            }

            let mut limit = match line.feeds {
                Some(next) => self.last_on_path(belt, next).map(|p| p.offset(GAP - belt.lines[next].length)),
                None => Some(Motion::still(0)),
            };
            for (i, stack) in line.stacks.iter().enumerate() {
                let still = Motion::still(stack.position);
                let free = Motion { step: STEP, ..still };
                let motion = match limit {
                    Some(limit) if free.less_than(limit, &mut span) => {
                        if limit.less_than(still, &mut span) {
                            // A partial step belongs to the boundary tick.
                            return 0;
                        }
                        if belt.first_hold(stack.id) {
                            // The blocker is traced with the receiving lane as it stood on that tick.
                            span = 1;
                        }
                        still
                    }
                    _ => free,
                };
                if i == 0 {
                    let boundary = if line.end == End::Loader { Some(LOADER_TAKE_POSITION) } else { line.feeds.map(|_| 0) };
                    if let Some(boundary) = boundary {
                        if motion.less_than(Motion::still(boundary), &mut span) {
                            return 0;
                        }
                    }
                }
                self.lines[l].push(motion);
                limit = Some(motion.offset(GAP));
            }
        }
        span
    }
}

impl OutputBelt {
    pub(crate) fn advance_to(&mut self, tick: i64) {
        assert!(tick >= self.done, "The output belt cannot move backwards in time");
        self.look_at_all_lanes_once();
        let mut shift = None;
        while self.done < tick {
            #[cfg(test)]
            ADVANCE_BATCHES.set(ADVANCE_BATCHES.get() + 1);
            let has_inputs = !self.put.is_empty() || !self.ends.pending.is_empty() || !self.ends.cuts.is_empty();
            if self.resting && !has_inputs {
                self.done = tick;
                if let Some(e) = self.hands.evidence.as_mut() {
                    e.now = tick;
                }
                return;
            }
            // Planning allocates a motion for each stack. Walk short gaps directly.
            // A loader taking its head within two steps also leaves at most one
            // step to batch, so check that before constructing any motions.
            if !has_inputs && tick - self.done >= 4 && !self.order.iter().any(|&l| {
                let line = &self.lines[l];
                line.end == End::Opening
                    || (line.end == End::Loader && line.stacks.first().is_some_and(|s| s.position < LOADER_TAKE_POSITION + 2 * STEP))
            }) && !self.walks_by_tick() {
                let shift = shift.get_or_insert_with(|| Shift::new(self.lines.len()));
                let span = shift.plan(self, tick - self.done);
                if span > 1 {
                    self.apply_shift(shift, span);
                    continue;
                }
            }
            self.move_at_event();
        }
    }

    fn first_hold(&self, id: i64) -> bool {
        self.hands.evidence.as_ref().is_some_and(|e| {
            e.stack_of.get(&id).is_some_and(|&(r, k)| e.records[r].held.is_none() && e.records[r].stacks[k].merged.is_none())
        })
    }

    fn apply_shift(&mut self, shift: &Shift, span: i64) {
        self.begin_movement(span);
        self.resting = true;
        for k in 0..self.order.len() {
            let l = self.order[k];
            let mut stacks = std::mem::take(&mut self.lines[l].stacks).into_vec();
            for (stack, motion) in stacks.iter_mut().zip(&shift.lines[l]) {
                stack.position = motion.at(span);
                let id = stack.id;
                if motion.step == 0 {
                    self.note_hold(l, id);
                } else {
                    self.resting = false;
                }
            }
            self.lines[l].stacks = stacks.into();
        }
        self.end_settling();
        self.trace_new_holds();
        self.done += span;
    }
}
