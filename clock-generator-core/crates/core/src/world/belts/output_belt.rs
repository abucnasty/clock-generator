//! The output belt of a build's run (crafting/shared-lanes/output-belt-run.ts `OutputBeltRun`) and the join model that moves it
//! (entities/belt/join/join-model.ts, the numbers of join-rules.ts). Positions and lengths are whole 1/256 tiles, held as
//! integers here and as doubles in the TypeScript; every value stays a whole number far below 2^53, so both agree.
//! The run is lazy as the TypeScript's: it moves only when a drop asks it (`has_room`, `put_down`), up to that tick.
//! An end change (`shutInfiniteEnd`, `openInfiniteEnd`) comes only from a disturbance trial (execution/loss.rs: an output loss
//! of the item the belt takes away); the exporter refuses one pending, so a described build has none.
#![forbid(unsafe_code)]

/// join-rules.ts: a turbo belt's step a tick, the gap between stacks, where a loader takes, a lane across a splitter
pub const STEP: i64 = 32;
pub const GAP: i64 = 64;
pub const LOADER_TAKE_POSITION: i64 = 32;
pub const SPLITTER_LANE_LENGTH: i64 = 256;

/// A line's end (join-model.ts `EndState`), by the exporter's code: 0 none, 1 loader, 2 shut, 3 a shut loader opening
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum End {
    None,
    Loader,
    Shut,
    Opening,
}

impl End {
    pub fn code(self) -> f64 {
        match self {
            End::None => 0.0,
            End::Loader => 1.0,
            End::Shut => 2.0,
            End::Opening => 3.0,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct JoinStack {
    pub id: i64,
    pub position: i64,
}

#[path = "output_belt_stacks.rs"]
mod stacks;
pub use stacks::LineStacks;

#[path = "output_belt_splitter.rs"]
mod splitter;
pub(crate) use splitter::{cut_before, EntranceEnd, NO_CUT};

#[path = "split_places.rs"]
mod split_places;
pub(crate) use split_places::{drop_splits_entrance, Layout};

#[path = "close_stacks.rs"]
mod close_stacks;

#[path = "output_belt_edge.rs"]
mod edge;

/// A line of the model (join-model.ts `Line`), its links as indices into the lines
#[derive(Debug, Clone)]
pub struct JoinLine {
    pub length: i64,
    pub feeds: Option<usize>,
    pub end: End,
    /// As a sender of a side load that lands: its receiving line and side-load point
    pub side: Option<(usize, i64)>,
    /// As a splitter's input: the splitter and its lane (0, 1)
    pub splitter_input: Option<(usize, usize)>,
    /// As a splitter's input: only stacks nearer to its end than this hold its head back (`cut_before`)
    pub cut: i64,
    pub ups: Vec<usize>,
    pub senders: Vec<usize>,
    /// Front (small position) first
    pub stacks: LineStacks,
    /// Record slots for its stacks
    pub cap: usize,
}

/// A splitter by its lines: `[side][lane]`, side 0 left and 1 right; the priorities as a side
#[derive(Debug, Clone)]
pub struct JoinSplitter {
    pub inputs: [[usize; 2]; 2],
    pub outputs: [[usize; 2]; 2],
    pub input_priority: usize,
    pub output_priority: usize,
}

/// The output belt run with its model
#[derive(Debug, Clone)]
pub struct OutputBelt {
    /// The last tick whose movement the model has made
    pub done: i64,
    /// A movement with unchanged positions and no pending input can be repeated without moving any stacks.
    pub(crate) resting: bool,
    pub next_id: i64,
    /// Stacks put down in tick `done`, after its movement: (line, position)
    pub put: Vec<(usize, i64)>,
    pub put_cap: usize,
    /// The movement order (join-model.ts `movementOrder`, as the TypeScript built it)
    pub order: Vec<usize>,
    pub lines: Vec<JoinLine>,
    pub splitters: Vec<JoinSplitter>,
    /// In a movement, how far each stack goes that closed up behind a splitter's head, by id (output_belt_splitter.rs); empty between ticks
    pub(crate) closing: Vec<(i64, i64)>,
    /// Each drop number's line and spot (output-belt-join.ts `drops`)
    pub drops: Vec<(i64, usize, i64)>,
    /// The infinite end and its changes
    pub ends: Ends,
    /// The output inserters' hands on the belt (world/belts/output_belt_hands.rs)
    pub hands: crate::output_belt_hands::Hands,
}

/// The infinite end of the run (`shutInfiniteEnd`, `openInfiniteEnd`) and the changes not yet acting; none in a described
/// build (its end words are then empty and constant)
#[derive(Debug, Clone, Default)]
pub struct Ends {
    /// The infinite-end lines (output-belt-join.ts `infinite_end_lines`), in the join's order
    pub loaders: Vec<usize>,
    /// `OutputBeltRun.ends`: the cuts made in tick `done`, given with the next model tick (they act from the tick after)
    pub cuts: Vec<(usize, End)>,
    /// `JoinModel.pending`: the end changes the next model tick applies, in order
    pub pending: Vec<(usize, End)>,
    /// The item the belt takes away (`outputBeltOfOneCopy`'s `item`: the setpoint's), where put in from a config
    pub item: Option<usize>,
    /// Original line index to path and half-open interval, for records and keys.
    pub(crate) sections: Vec<(usize, i64, i64)>,
    /// By the index of a lane's last line, the places from its end that cut the lane into pieces (split_places.rs; close_stacks.rs moves
    /// them). None, or no entry: not known, or the lane ends at a splitter
    pub(crate) splits: std::sync::Arc<[Option<Vec<i64>>]>,
    /// The lanes that may have two stacks nearer than GAP; every other lane with known places has none
    pub(crate) near: Vec<close_stacks::Near>,
    /// Whether `near` stands: false until the first tick
    pub(crate) looked: bool,
    /// The numbers of the drops at the edge of an entrance that the game holds apart from its tunnel (output_belt_edge.rs), by number so that
    /// they stay with `drops` on a joined path
    pub(crate) apart: std::sync::Arc<[i64]>,
}

/// join-model.ts `land`'s rule: where a side loader's stack, `head` along its line, lands on the receiving lane among the
/// stacks `near` (ascending): a step before `point` plus `head`, then a gap behind each stack within a gap ahead of the
/// spot that stands at or behind the spot or the point; None past `point + GAP - 1`. One pass in ascending order is the
/// TypeScript's passes until nothing moves: the spot only grows, so a stack passed once is never met again
fn side_load_spot(point: i64, head: i64, near: &[i64]) -> Option<i64> {
    debug_assert!(near.is_sorted(), "the receiving lane's stacks out of order");
    let mut spot = point - STEP + head;
    for &position in near {
        if spot - GAP < position && (position <= spot || position <= point) {
            spot = position + GAP;
        }
    }
    (spot <= point + GAP - 1).then_some(spot)
}

fn insert(line: &mut JoinLine, stack: JoinStack) {
    line.stacks.insert(stack);
}

impl OutputBelt {
    /// An unbranched in-line path moves front to back before any of its side
    /// senders. At a boundary the next stack sees the same gap in either
    /// coordinate system. A line at least a gap long keeps a transfer out of
    /// reach of its far end until the next tick. Keep separate lines where
    /// splitters or the evidence recorder need to name the actual joins.
    pub(crate) fn join_paths(&mut self) {
        if self.hands.evidence.is_some() || !self.splitters.is_empty() || !self.ends.sections.is_empty()
            || !self.put.is_empty() || !self.lines.iter().any(|l| l.feeds.is_some())
            || self.lines.iter().any(|l| l.length < GAP || l.ups.len() > 1 || !l.stacks.is_empty())
        {
            return;
        }
        let mut sections = vec![(0, 0, 0); self.lines.len()];
        for &l in &self.order {
            let line = &self.lines[l];
            let (root, start) = match line.feeds {
                Some(next) => (sections[next].0, sections[next].2),
                None => (l, 0),
            };
            let Some(end) = line.length.checked_add(start) else { return };
            sections[l] = (root, start, end);
        }
        for &l in &self.order {
            let (root, _, end) = sections[l];
            self.lines[root].length = end;
            if self.lines[l].ups.is_empty() {
                // A side load can land just past the back of the last line.
                sections[l].2 = i64::MAX;
            }
            self.lines[l].ups.clear();
            if let Some((receiver, point)) = &mut self.lines[l].side {
                let (path, offset, _) = sections[*receiver];
                *receiver = path;
                *point += offset;
            }
        }
        for (_, line, spot) in &mut self.drops {
            let (root, start, _) = sections[*line];
            *line = root;
            *spot += start;
        }
        self.order.retain(|&l| self.lines[l].feeds.is_none());
        self.ends.sections = sections;
    }

    pub(crate) fn recorded_put(&self, (line, position): (usize, i64)) -> (usize, i64) {
        if self.ends.sections.is_empty() { return (line, position); }
        let (l, &(_, start, _)) = self.ends.sections.iter().enumerate()
            .find(|&(_, &(root, start, end))| root == line && start <= position && position < end)
            .expect("a put on a path is on one of its lines");
        (l, position - start)
    }

    pub(crate) fn recorded_stacks(&self, l: usize) -> impl ExactSizeIterator<Item = JoinStack> + '_ {
        let (root, start, end) = self.ends.sections.get(l).copied().unwrap_or((l, 0, i64::MAX));
        self.lines[root].stacks.section(start, end)
    }

    /// Apply the events of the next movement in the layout's order. A transfer can change the gap that another
    /// line sees in this same tick, so changes of membership are resolved at the event tick.
    fn move_at_event(&mut self) {
        for (line, end) in std::mem::take(&mut self.ends.pending) {
            let l = &mut self.lines[line];
            l.end = if end == End::Loader && l.end == End::Shut { End::Opening } else { end };
            self.note_near(line);
        }
        self.ends.pending = std::mem::take(&mut self.ends.cuts);
        self.begin_movement(1);
        for k in 0..self.put.len() {
            let (line, position) = self.put[k];
            assert!(position >= 0 && position < self.lines[line].length, "a put-on at {position} is not on line {line}");
            let id = self.next_id;
            self.next_id += 1;
            if let Some(e) = self.hands.evidence.as_mut() {
                if let Some(owner) = e.put_owner[k] {
                    e.stack_of.insert(id, owner);
                }
            }
            insert(&mut self.lines[line], JoinStack { id, position });
            self.note_put(line);
        }
        self.put.clear();
        if let Some(e) = self.hands.evidence.as_mut() {
            e.put_owner.clear();
        }
        #[cfg(debug_assertions)]
        self.assert_near_lanes();

        self.resting = true;
        // line by line up to the next lane of the list; one call of `move_event_line`, so that the compiler keeps one copy of it here
        let (mut k, mut near) = (0, self.next_near(0));
        loop {
            while k < near {
                self.move_event_line(self.order[k]);
                k += 1;
            }
            if k == self.order.len() {
                break;
            }
            let after = self.pass_near_lane(k);
            near = self.next_near(after.max(k + 1));
            k = after;
        }
        self.closing.clear();
        self.end_settling();
        self.trace_new_holds();
        // only a loader's line opens
        for k in 0..self.ends.loaders.len() {
            let l = self.ends.loaders[k];
            if self.lines[l].end == End::Opening {
                self.resting = false;
                let taken: Vec<i64> = self.lines[l].stacks.iter().filter(|s| s.position < LOADER_TAKE_POSITION).map(|s| s.id).collect();
                taken.into_iter().for_each(|id| self.forget(id));
                let line = &mut self.lines[l];
                let mut kept = std::mem::take(&mut line.stacks).into_vec();
                kept.retain(|s| s.position >= LOADER_TAKE_POSITION);
                line.stacks = kept.into();
                line.end = End::Loader;
            }
        }
        self.done += 1;
    }

    fn begin_movement(&mut self, ticks: i64) {
        if let Some(e) = self.hands.evidence.as_mut() {
            e.now = self.done + ticks;
            e.held_now.clear();
        }
    }

    /// Moves the lane of the list whose last line stands at `k` of the order, and gives where the next lane starts; `k` where it moves
    /// line by line
    #[inline(never)]
    fn pass_near_lane(&mut self, k: usize) -> usize {
        if !self.move_close_path(self.order[k]) {
            return k;
        }
        // a lane's lines stand one after the other in the order, its last line first; behind them can stand another feeder of its receiver
        k + std::iter::successors(Some(self.order[k]), |&l| self.lines[l].ups.first().copied()).count()
    }

    fn move_event_line(&mut self, l: usize) {
        let line = &self.lines[l];
        let Some(head) = line.stacks.first() else { return };
        if !self.closing.is_empty() {
            return self.move_closing_line(l);
        }
        let free = head.position - STEP;
        let take = line.end == End::Loader && free < LOADER_TAKE_POSITION;
        // A nonnegative head leaves its follower at least GAP - STEP
        // from the front, even on a transfer. That is still on the line
        // and beyond the loader's reach. Resolve side loads and splitters
        // in the ordinary walk, where a transfer may be refused.
        let feeds = line.feeds;
        if head.position >= 0
            && (free >= 0 || ((take || feeds.is_some()) && line.side.is_none() && line.splitter_input.is_none()))
            && self.ahead_on_path(l).is_none_or(|p| free >= p + GAP)
            && self.lines[l].stacks.advance_free(take || free < 0)
        {
            self.resting = false;
            if take {
                self.forget(head.id);
            } else if free < 0 {
                let next = feeds.expect("in-line transfer");
                let position = self.lines[next].length + free;
                insert(&mut self.lines[next], JoinStack { position, ..head });
            }
            return;
        }
        // At the front of a joined path there is no further line to
        // follow and no per-stack hold evidence. A side load either takes
        // this head or leaves the line stopped against its front.
        if !self.ends.sections.is_empty() && head.position >= 0 && free < 0
            && self.lines[l].stacks.spaced() && self.lines[l].side.is_none_or(|(receiver, _)| receiver != l)
        {
            if self.lines[l].side.is_some() && self.land(l, head) {
                self.lines[l].stacks.advance_free(true);
                self.resting = false;
            } else if self.lines[l].stacks.stop_at_front() {
                self.resting = false;
            }
            return;
        }
        self.walk_line::<false>(l);
    }

    /// `move_event_line` where stacks closed up behind a splitter's head in this tick
    #[cold]
    #[inline(never)]
    fn move_closing_line(&mut self, l: usize) {
        self.walk_line::<true>(l);
    }

    #[inline(always)]
    fn walk_line<const CLOSING: bool>(&mut self, l: usize) {
        let mut stacks = std::mem::take(&mut self.lines[l].stacks).into_vec();
        let line = &self.lines[l];
        let (side, splitter, end, feeds) = (line.side.is_some(), line.splitter_input.is_some(), line.end, line.feeds);
        let mut ahead = self.ahead_on_path(l);
        let mut kept = 0;
        for i in 0..stacks.len() {
            let stack = stacks[i];
            let free = stack.position - STEP;
            if kept == 0 && free < 0 && (side || splitter) {
                let gone = if side { self.land(l, stack) } else { self.hand_over(l, stack, &stacks[i + 1..]) };
                if gone {
                    self.resting = false;
                    if !CLOSING && splitter && !self.closing.is_empty() {
                        self.lines[l].stacks = stacks.split_off(i + 1).into();
                        return self.move_closing_line(l);
                    }
                    continue;
                }
                self.note_hold(l, stack.id);
                self.resting &= stack.position == 0;
                stacks[kept] = JoinStack { id: stack.id, position: 0 };
                kept += 1;
                ahead = Some(0);
                continue;
            }
            let mut position = ahead.map_or(free, |p| stack.position.min(free.max(p + GAP)));
            if CLOSING {
                position = self.closing_way(stack.id).map_or(position, |way| stack.position - way);
            }
            if end == End::Loader && position < LOADER_TAKE_POSITION {
                self.forget(stack.id);
                self.resting = false;
                continue;
            }
            if position < 0 {
                if position > free {
                    self.note_slow(stack.id);
                }
                if let Some(next) = feeds {
                    let length = self.lines[next].length;
                    insert(&mut self.lines[next], JoinStack { id: stack.id, position: length + position });
                    self.resting = false;
                    // The next stack sees this transfer on the receiving line in this same tick.
                    ahead = self.ahead_on_path(l);
                    continue;
                }
                position = 0;
            }
            if position > free {
                self.note_hold(l, stack.id);
            }
            self.resting &= position == stack.position;
            stacks[kept] = JoinStack { id: stack.id, position };
            kept += 1;
            ahead = Some(position);
        }
        stacks.truncate(kept);
        self.lines[l].stacks = stacks.into();
    }

    /// join-model.ts `aheadOnPath`: the last stack on the lines `l` feeds in-line, in `l`'s positions
    fn ahead_on_path(&self, l: usize) -> Option<i64> {
        let mut offset = 0;
        let mut next = self.lines[l].feeds;
        while let Some(n) = next {
            offset -= self.lines[n].length;
            if let Some(last) = self.lines[n].stacks.last() {
                return Some(last.position + offset);
            }
            next = self.lines[n].feeds;
        }
        None
    }

    /// join-model.ts `land`
    fn land(&mut self, sender: usize, stack: JoinStack) -> bool {
        let (receiver, point) = self.lines[sender].side.expect("a sender");
        let low = point - STEP + stack.position - GAP;
        let spot = if self.ends.sections.is_empty() {
            side_load_spot(point, stack.position, &self.receiving_lane(receiver, low, point + GAP - 1))
        } else {
            // The last stack through the point pushes the landing furthest.
            // A further push by any stack past the point refuses the load.
            side_load_spot(point, stack.position, &self.lines[receiver].stacks.neighbors(point))
        };
        let Some(mut spot) = spot else { return false };
        let mut line = receiver;
        while spot >= self.lines[line].length && !self.lines[line].ups.is_empty() {
            spot -= self.lines[line].length;
            line = self.lines[line].ups[0];
        }
        insert(&mut self.lines[line], JoinStack { id: stack.id, position: spot });
        self.note_put(line);
        self.note_merge(line, stack.id);
        true
    }

    /// join-model.ts `receivingLane`: the positions from `low` to `high`, ascending
    fn receiving_lane(&self, receiver: usize, low: i64, high: i64) -> Vec<i64> {
        self.receiving_stacks(receiver, low, high).into_iter().map(|(position, _)| position).collect()
    }

    /// `receiving_lane` with each stack's id
    fn receiving_stacks(&self, receiver: usize, low: i64, high: i64) -> Vec<(i64, i64)> {
        let mut positions = Vec::new();
        self.visit_receiving_lines(receiver, low, high, |line, offset| {
            positions.extend(self.lines[line].stacks.iter().filter_map(|s| {
                let position = s.position + offset;
                (low..=high).contains(&position).then_some((position, s.id))
            }));
        });
        positions.sort();
        positions
    }

    fn visit_receiving_lines(&self, receiver: usize, low: i64, high: i64, mut visit: impl FnMut(usize, i64)) {
        visit(receiver, 0);
        let (mut line, mut offset) = (receiver, 0);
        while !self.lines[line].ups.is_empty() && offset <= high {
            offset += self.lines[line].length;
            line = self.lines[line].ups[0];
            visit(line, offset);
        }
        let (mut line, mut offset) = (receiver, 0);
        while let Some(next) = self.lines[line].feeds {
            if offset <= low {
                break;
            }
            line = next;
            offset -= self.lines[line].length;
            visit(line, offset);
        }
    }

    /// OutputBeltRun.landing: where a stack put down on number `at`'s drop tile in this tick lands, or None
    fn landing(&mut self, at: i64, tick: i64) -> Option<(usize, i64)> {
        self.advance_to(tick);
        let (line, spot) = self.drop_of(at);
        if self.drops_apart(at) {
            return self.landing_at_edge(line, spot, |_| true);
        }
        if !self.ends.sections.is_empty() && spot >= 2 * STEP {
            // As with a side load, only the two neighbors matter. Include
            // puts still waiting for the next movement. Near the front the
            // start-of-way check below can also need an earlier stack.
            let mut near = self.lines[line].stacks.neighbors(spot);
            for &(l, p) in &self.put {
                if l != line { continue; }
                if p <= spot { near[0] = near[0].max(p); } else { near[1] = near[1].min(p); }
            }
            return self.landing_on(line, spot, &near);
        }
        let mut positions: Vec<i64> = self.nearby(line, spot).into_iter().map(|(p, _)| p).collect();
        positions.sort_unstable();
        self.landing_on(line, spot, &positions)
    }

    /// Where a stack put down at `spot` on `line` lands among the stacks at `positions` (ascending, in `line`'s positions): the
    /// line that holds the landing and the position on it, or None where the put is refused. The one decision of a put and of
    /// its free cadence (`refused_at_free_cadence`), but for a drop of `Ends::apart` (`landing_at_edge`).
    /// - `landing_among`.
    /// - The start of the way on: a landing within a step of the start of the last line of the way on, where that line can
    ///   hold its stacks (`start_of_way`), stands there after its next step (a landing past it stands there now). Every other stack is then behind
    ///   the spot (a stack at or before the spot puts the landing a gap behind it). One within a gap of the start refuses the
    ///   put, since the two would stand closer than a gap at rest. Only before a side load it can land all the same (`waits_near_end`),
    ///   as recorded on the inner lane of a turn, whose drop spot is that near its end. The way is walked only for a landing less
    ///   than a step into its line: the start of the way is never after the line's own.
    /// - A landing past the line's ends goes onto the line that holds it, so that no put leaves its line; where no line holds
    ///   it, the put is refused.
    fn landing_on(&self, line: usize, spot: i64, positions: &[i64]) -> Option<(usize, i64)> {
        let mut landing = Self::landing_among(spot, positions)?;
        if landing < STEP {
            let (floor, holds) = self.start_of_way(line);
            if landing < floor || (holds && landing - STEP < floor) {
                if positions.iter().any(|&position| position < floor + GAP) {
                    if landing < floor || self.waits_near_end(self.last_line(line)) {
                        return None;
                    }
                } else {
                    landing = landing.max(floor);
                }
            }
        }
        let mut l = line;
        while landing >= self.lines[l].length {
            let &up = self.lines[l].ups.first()?;
            landing -= self.lines[l].length;
            l = up;
        }
        while landing < 0 {
            l = self.lines[l].feeds.expect("a landing at or after the start of the way on");
            landing += self.lines[l].length;
        }
        Some((l, landing))
    }

    /// The start of the last line on `line`'s way on along its feeds, in `line`'s positions (0 where it feeds none), and
    /// whether that line can hold its stacks at its start: a dead end, a side-load sender or a splitter input (the merge can
    /// refuse its head, which is not known at the put). A loader's line does not, shut or not: its end is the loader's.
    fn start_of_way(&self, line: usize) -> (i64, bool) {
        let (mut l, mut offset) = (line, 0);
        for _ in 0..self.lines.len() {
            let Some(next) = self.lines[l].feeds else { break };
            offset -= self.lines[next].length;
            l = next;
        }
        let last = &self.lines[l];
        (offset, matches!(last.end, End::None | End::Shut) && !self.ends.loaders.contains(&l))
    }

    /// The line and spot of number `at`'s drop
    fn drop_of(&self, at: i64) -> (usize, i64) {
        let &(_, line, spot) = self.drops.iter().find(|d| d.0 == at).unwrap_or_else(|| panic!("Number {at} drops on no point of the output belt"));
        (line, spot)
    }

    /// The stacks a put at `spot` on `line` can meet, in that line's positions, with their ids (None: a put of this tick):
    /// every stack of the line, and those of the lines it joins in-line within the collision range, a step and a gap
    /// either side of the landing's reach
    fn nearby(&self, line: usize, spot: i64) -> Vec<(i64, Option<i64>)> {
        let of = |l: usize, offset: i64| {
            self.lines[l].stacks.iter().map(move |s| (s.position + offset, Some(s.id))).chain(self.put.iter().filter(move |p| p.0 == l).map(move |p| (p.1 + offset, None)))
        };
        let mut found: Vec<(i64, Option<i64>)> = of(line, 0).collect();
        let (low, high) = (spot - STEP - GAP, spot + GAP + STEP);
        let (mut l, mut offset) = (line, 0);
        while low < offset {
            let Some(next) = self.lines[l].feeds else { break };
            offset -= self.lines[next].length;
            l = next;
            found.extend(of(l, offset).filter(|p| p.0 >= low && p.0 <= high));
        }
        let (mut l, mut offset) = (line, self.lines[line].length);
        while offset <= high {
            let Some(&up) = self.lines[l].ups.first() else { break };
            found.extend(of(up, offset).filter(|p| p.0 >= low && p.0 <= high));
            offset += self.lines[up].length;
            l = up;
        }
        found
    }

    /// A refused put of number `at` of record `r` at free cadence: without the hand's own stacks that moved a full step every
    /// tick since their put (or settled at the edge, `Evidence::settling`), the put would land
    fn refused_at_free_cadence(&self, at: i64, r: usize) -> bool {
        let Some(e) = self.hands.evidence.as_ref() else { return false };
        let (line, spot) = self.drop_of(at);
        let is_own_free = |id: i64| e.stack_of.get(&id).is_some_and(|o| o.0 == r) && !e.slowed.contains(&id);
        if self.drops_apart(at) {
            return self.landing_at_edge(line, spot, |id| !is_own_free(id)).is_some();
        }
        let near = self.nearby(line, spot);
        let own_free = |id: Option<i64>| id.is_some_and(is_own_free);
        if !near.iter().any(|p| own_free(p.1)) {
            return false;
        }
        let mut others: Vec<i64> = near.into_iter().filter(|p| !own_free(p.1)).map(|p| p.0).collect();
        others.sort_unstable();
        self.landing_on(line, spot, &others).is_some()
    }

    /// Where a stack put down at `spot` lands among the stacks at `positions` (ascending), by the rule of `Traffic::landing_at`
    /// on this belt's axis: a step before the spot, or a gap behind the next stack at or before the spot. None where a stack
    /// stands from the spot up to there, both included.
    fn landing_among(spot: i64, positions: &[i64]) -> Option<i64> {
        let behind = positions.partition_point(|&position| position <= spot);
        let ahead = positions[..behind].last().copied().unwrap_or(i64::MIN);
        let landing = (spot - STEP).max(ahead.saturating_add(GAP));
        let in_the_way = ahead == spot || positions.get(behind).is_some_and(|&position| position <= landing);
        (!in_the_way).then_some(landing)
    }

    /// `OutputBeltRun.key` as words: the run brought up to the tick, then the stacks not yet
    /// given to the model as a sorted multiset, then each line with stacks, in the layout's order, with its positions
    /// ascending. Equal words where the TypeScript's text is equal: each part is a fixed function of the same state.
    pub fn key_into(&mut self, tick: i64, out: &mut Vec<u64>) {
        self.advance_to(tick);
        self.key_into_advanced(out);
    }

    pub(crate) fn key_into_advanced(&self, out: &mut Vec<u64>) {
        // the end words: each infinite-end line's `endKey` (its end, then its pending changes), then the cuts'
        // ends (the text names no line of a cut)
        for &line in &self.ends.loaders {
            out.push(self.lines[line].end.code() as u64);
            let pending: Vec<u64> = self.ends.pending.iter().filter(|p| p.0 == line).map(|p| p.1.code() as u64).collect();
            out.push(pending.len() as u64);
            out.extend(pending);
        }
        out.push(self.ends.cuts.len() as u64);
        out.extend(self.ends.cuts.iter().map(|c| c.1.code() as u64));
        let mut put: Vec<_> = self.put.iter().map(|&p| self.recorded_put(p)).collect();
        put.sort_unstable();
        out.push(put.len() as u64);
        for (line, position) in put {
            out.push(line as u64);
            out.push(position as u64);
        }
        for k in 0..self.lines.len() {
            let stacks = self.recorded_stacks(k);
            if stacks.len() == 0 {
                continue;
            }
            let mut positions: Vec<i64> = stacks.map(|s| s.position).collect();
            positions.sort_unstable();
            out.push(k as u64);
            out.push(positions.len() as u64);
            out.extend(positions.into_iter().map(|p| p as u64));
        }
        out.push(u64::MAX);
    }

    pub fn has_room(&mut self, at: i64, tick: i64) -> bool {
        self.landing(at, tick).is_some()
    }

    /// OutputBeltRun.shutInfiniteEnd: a shut per infinite-end line among the cuts of this tick, acting from the tick after
    /// the next
    pub fn shut_infinite_end(&mut self, tick: i64) {
        self.advance_to(tick);
        let loaders = self.ends.loaders.clone();
        self.ends.cuts.extend(loaders.into_iter().map(|line| (line, End::Shut)));
    }

    /// OutputBeltRun.openInfiniteEnd: the cuts of this tick dropped (they never act), and a loader change per infinite-end
    /// line pending (`changeEnd`), acting from the next tick
    pub fn open_infinite_end(&mut self, tick: i64) {
        self.advance_to(tick);
        self.ends.cuts.clear();
        let loaders = self.ends.loaders.clone();
        self.ends.pending.extend(loaders.into_iter().map(|line| (line, End::Loader)));
    }

    /// Records each hand of the named drops (`(traffic, inserter, number)`) from here: what it met on its way
    pub fn record_evidence(&mut self, named: &[(usize, u64, i64)]) {
        let n = self.lines.len();
        let mut merge_ahead = vec![false; n];
        let mut terminal_of = vec![None; n];
        for start in 0..n {
            let mut l = start;
            for _ in 0..=n {
                let line = &self.lines[l];
                if line.side.is_some() || line.splitter_input.is_some() {
                    merge_ahead[start] = true;
                }
                if line.splitter_input.is_some() {
                    break;
                }
                match (line.feeds, line.side) {
                    (Some(next), _) => l = next,
                    (None, Some((receiver, _))) => l = receiver,
                    (None, None) => {
                        terminal_of[start] = Some(l);
                        break;
                    }
                }
            }
        }
        self.resting = false;
        self.hands.evidence = Some(Box::new(crate::output_belt_hands::Evidence {
            named: named.iter().map(|&(traffic, inserter, at)| (traffic, inserter, at, None)).collect(),
            merge_ahead,
            terminal_of,
            ..Default::default()
        }));
    }

    /// A stack moved less than a step in this tick, or stood held at a merge: a hold of its hand where it has a merge to make. One that
    /// settles is no hold
    fn note_hold(&mut self, line: usize, id: i64) {
        let Some(e) = self.hands.evidence.as_mut() else { return };
        if e.settles(id) {
            return;
        }
        e.held_now.insert(id);
        e.slowed.insert(id);
        if let Some(&(r, k)) = e.stack_of.get(&id) {
            if e.records[r].held.is_none() && e.records[r].stacks[k].merged.is_none() {
                e.records[r].held = Some(e.now);
                e.new_holds.push((r, line));
            }
        }
    }

    /// A stack moved less than a step in this tick, with no hold of its hand
    fn note_slow(&mut self, id: i64) {
        if let Some(e) = self.hands.evidence.as_mut().filter(|e| !e.settles(id)) {
            e.held_now.insert(id);
            e.slowed.insert(id);
        }
    }

    /// A stack left the lines (a loader took it): the evidence keeps no more of it
    fn forget(&mut self, id: i64) {
        if let Some(e) = self.hands.evidence.as_mut() {
            e.stack_of.remove(&id);
            e.slowed.remove(&id);
        }
    }

    /// A stack landed or went onto a splitter's output on `line`: where no merge lies ahead of it, it made its merges
    fn note_merge(&mut self, line: usize, id: i64) {
        let Some(e) = self.hands.evidence.as_mut() else { return };
        if e.merge_ahead[line] {
            return;
        }
        if let Some(&(r, k)) = e.stack_of.get(&id) {
            let now = e.now;
            e.made_merges(r, k, now, line);
        }
    }

    /// The join of each hold first seen in this tick, traced once the tick's movement is done
    fn trace_new_holds(&mut self) {
        let Some(holds) = self.hands.evidence.as_mut().map(|e| std::mem::take(&mut e.new_holds)) else { return };
        for (r, line) in holds {
            let join = self.blocker(line);
            let record = &mut self.hands.evidence.as_mut().expect("recorded").records[r];
            record.join.get_or_insert(join);
        }
    }

    /// The join at the head of the queue a stack on `l` stands in: downstream along the feeds; at a side load, on into the
    /// receiving lane where the stacks of it that refuse the sender's head stood held in the tick (moved less than a step),
    /// else that side load; at a splitter, on into the output of the first side (the output priority's first) whose stack
    /// the input's head meets stood held, the other side only where it has no room for the head, else that splitter; at the last, the end of the line
    pub fn blocker(&self, mut l: usize) -> crate::output_belt_hands::Blocker {
        use crate::output_belt_hands::Blocker;
        let held = |id: i64| self.hands.evidence.as_ref().is_some_and(|e| e.held_now.contains(&id));
        for _ in 0..=self.lines.len() {
            let line = &self.lines[l];
            if let Some((receiver, point)) = line.side {
                // the landing of the sender's head (where a refused head stands, at 0) among the receiving lane's held stacks alone
                let head = line.stacks.first().map_or(0, |s| s.position);
                let near: Vec<i64> = self.receiving_stacks(receiver, point - STEP + head - GAP, point + GAP - 1).into_iter().filter(|s| held(s.1)).map(|s| s.0).collect();
                if side_load_spot(point, head, &near).is_none() {
                    l = receiver;
                    continue;
                }
                return Blocker::SideLoad { sender: l, receiver };
            }
            if let Some((s, lane)) = line.splitter_input {
                let splitter = &self.splitters[s];
                let sides = if self.other_has_room(l) { &[splitter.output_priority][..] } else { &[splitter.output_priority, 1 - splitter.output_priority] };
                match sides.iter().map(|&side| splitter.outputs[side][lane]).find(|&o| self.last_on_path(o).is_some_and(held)) {
                    Some(output) => {
                        l = output;
                        continue;
                    }
                    None => return Blocker::Splitter { input: l, output: splitter.outputs[splitter.output_priority][lane] },
                }
            }
            match line.feeds {
                Some(next) => l = next,
                None => return Blocker::End { line: l },
            }
        }
        Blocker::End { line: l }
    }

    /// The id of the stack a hand-over onto `output` meets (`hand_over`'s `last`): the last on it, else the last on its way on
    fn last_on_path(&self, output: usize) -> Option<i64> {
        if let Some(last) = self.lines[output].stacks.last() {
            return Some(last.id);
        }
        let mut next = self.lines[output].feeds;
        while let Some(n) = next {
            if let Some(last) = self.lines[n].stacks.last() {
                return Some(last.id);
            }
            next = self.lines[n].feeds;
        }
        None
    }

    /// OutputBeltDrop.tryPlace with the hand's bookkeeping (world/belts/output_belt_hands.rs): traffic `traffic` of the drop of
    /// number `at` puts a stack down in this tick; `held` the hand's quantity before the stack leaves it, `stack` the lane's
    /// stack size
    pub fn try_place_held(&mut self, traffic: usize, at: i64, tick: i64, held: f64, stack: f64) -> bool {
        let apart = self.drops_apart(at);
        if self.hands.evidence.is_none() {
            self.hands.arrive(traffic, tick);
            if !self.put_down(at, tick) {
                return false;
            }
            self.hands.placed(traffic, tick, held, stack, apart);
            return true;
        }
        let new_hand = !self.hands.drops.iter().any(|d| d.traffic == traffic && d.in_hand);
        self.hands.arrive(traffic, tick);
        let copy = self.hands.drops.iter().find(|d| d.traffic == traffic).map_or(0, |d| d.copy);
        let line = self.drop_of(at).0;
        let e = self.hands.evidence.as_mut().expect("recorded");
        let Some(k) = e.named.iter().position(|n| n.0 == traffic) else {
            // a drop of a component that is not recorded
            if !self.put_down(at, tick) {
                return false;
            }
            self.hands.placed(traffic, tick, held, stack, apart);
            return true;
        };
        if new_hand || e.named[k].3.is_none() {
            let inserter = e.named[k].1;
            e.records.push(crate::output_belt_hands::HandRecord {
                traffic, inserter, copy, line, arrival: tick, stacks: vec![], last: None, blocked: None, free_cadence: false, queued: None, held: None,
                join: None, crossed: None,
            });
            e.named[k].3 = Some(e.records.len() - 1);
        }
        let r = e.named[k].3.expect("a record");
        let Some(landing) = self.landing(at, tick) else {
            let free = self.refused_at_free_cadence(at, r);
            let join = (!free).then(|| self.blocker(line));
            let record = &mut self.hands.evidence.as_mut().expect("recorded").records[r];
            if record.blocked.is_none() {
                record.blocked = Some(tick);
                record.free_cadence = free;
            }
            if let Some(join) = join {
                record.queued.get_or_insert(tick);
                record.join.get_or_insert(join);
            }
            return false;
        };
        self.note_settling(at, landing);
        self.put.push(landing);
        self.hands.placed(traffic, tick, held, stack, apart);
        let done = !self.hands.drops.iter().any(|d| d.traffic == traffic && d.in_hand);
        let e = self.hands.evidence.as_mut().expect("recorded");
        let s = e.records[r].stacks.len();
        e.records[r].stacks.push(crate::output_belt_hands::StackRecord { put: tick, merged: None, terminal: None });
        e.put_owner.push(Some((r, s)));
        if !e.merge_ahead[landing.0] {
            e.made_merges(r, s, tick, landing.0);
        }
        if done {
            e.records[r].last = Some(tick);
            e.named[k].3 = None;
            e.crossed_if_done(r);
        }
        true
    }

    /// The records of the hands, the model brought up to the tick
    pub fn hand_records(&mut self, tick: i64) -> Vec<crate::output_belt_hands::HandRecord> {
        self.advance_to(tick);
        self.hands.evidence.as_ref().map_or_else(Vec::new, |e| e.records.clone())
    }

    /// OutputBeltRun.putDown
    pub fn put_down(&mut self, at: i64, tick: i64) -> bool {
        match self.landing(at, tick) {
            None => false,
            Some(landing) => {
                self.note_settling(at, landing);
                self.put.push(landing);
                if let Some(e) = self.hands.evidence.as_mut() {
                    e.put_owner.push(None);
                }
                true
            }
        }
    }
}

#[path = "output_belt_advance.rs"]
mod advance;

#[cfg(test)]
#[path = "output_belt_tick_oracle.rs"]
mod tick_oracle;

#[cfg(test)]
#[path = "output_belt_differential_tests.rs"]
mod differential_tests;

#[cfg(test)]
#[path = "output_belt_join_replay.rs"]
mod join_replay;

#[cfg(test)]
#[path = "output_belt_splitter_replay.rs"]
mod splitter_replay;

#[cfg(test)]
#[path = "output_belt_evidence_tests.rs"]
mod evidence_tests;

#[cfg(test)]
mod tests {
    use super::*;

    fn line(length: i64, feeds: Option<usize>, end: End) -> JoinLine {
        JoinLine { length, feeds, end, side: None, splitter_input: None, cut: NO_CUT, ups: vec![], senders: vec![], stacks: Default::default(), cap: 8 }
    }

    /// One straight tile into a loader: a stack put down at the middle moves a step a tick, crosses onto the loader's
    /// line and is taken below LOADER_TAKE_POSITION (join-model.ts `move`)
    #[test]
    fn a_stack_moves_a_step_a_tick_onto_the_loader_and_is_taken() {
        let mut belt = OutputBelt {
            closing: vec![], done: 0, resting: false, next_id: 1, put: vec![], put_cap: 1, order: vec![1, 0],
            lines: vec![line(256, Some(1), End::None), line(128, None, End::Loader)],
            splitters: vec![], drops: vec![(1, 0, 128)], ends: Ends::default(), hands: Default::default(),
        };
        belt.lines[1].ups = vec![0];
        assert!(belt.put_down(1, 0));
        assert_eq!(belt.put, vec![(0, 96)]);
        // a second stack the same tick lands GAP behind the first
        assert!(belt.put_down(1, 0));
        assert_eq!(belt.put[1], (0, 160));
        assert!(!belt.has_room(1, 0));
        belt.advance_to(1);
        assert_eq!(belt.lines[0].stacks.iter().collect::<Vec<_>>(), vec![JoinStack { id: 1, position: 64 }, JoinStack { id: 2, position: 128 }]);
        belt.advance_to(3);
        assert_eq!(belt.lines[0].stacks.iter().collect::<Vec<_>>(), vec![JoinStack { id: 1, position: 0 }, JoinStack { id: 2, position: 64 }]);
        // 0 - 32: onto the loader at 128 - 32 = 96; the second stays GAP behind it across the lines' join
        belt.advance_to(4);
        assert_eq!(belt.lines[1].stacks.iter().collect::<Vec<_>>(), vec![JoinStack { id: 1, position: 96 }]);
        assert_eq!(belt.lines[0].stacks.iter().collect::<Vec<_>>(), vec![JoinStack { id: 2, position: 32 }]);
        belt.advance_to(6);
        assert_eq!(belt.lines[1].stacks.iter().collect::<Vec<_>>(), vec![JoinStack { id: 1, position: 32 }, JoinStack { id: 2, position: 96 }]);
        // 32 - 32 is below LOADER_TAKE_POSITION: taken
        belt.advance_to(7);
        assert_eq!(belt.lines[1].stacks.iter().collect::<Vec<_>>(), vec![JoinStack { id: 2, position: 64 }]);
    }

    /// A shut end holds its stacks GAP apart from position 0
    #[test]
    fn a_shut_end_holds_the_stacks_a_gap_apart() {
        let mut belt = OutputBelt {
            closing: vec![], done: 0, resting: false, next_id: 1, put: vec![], put_cap: 1, order: vec![0],
            lines: vec![line(256, None, End::Shut)], splitters: vec![], drops: vec![(1, 0, 128)], ends: Ends::default(), hands: Default::default(),
        };
        for tick in 0..12 {
            belt.put_down(1, tick);
        }
        belt.advance_to(40);
        let positions: Vec<i64> = belt.lines[0].stacks.iter().map(|s| s.position).collect();
        assert_eq!(positions, vec![0, 64, 128]);
        assert!(!belt.has_room(1, 40));
    }

    /// output-belt-run.test.ts `JOIN`: one copy's side belt (551) side-loads onto an underground exit (128, its downstream
    /// point 67) that runs into the infinite end's loader (128)
    fn join() -> OutputBelt {
        let mut lines = vec![line(551, None, End::None), line(128, Some(2), End::None), line(128, None, End::Loader)];
        lines[0].side = Some((1, 67));
        lines[1].senders = vec![0];
        lines[2].ups = vec![1];
        let ends = Ends { loaders: vec![2], ..Ends::default() };
        OutputBelt { closing: vec![], done: 0, resting: false, next_id: 1, put: vec![], put_cap: 1, order: vec![2, 1, 0], lines, splitters: vec![], drops: vec![(1, 0, 551 - 128)], ends, hands: Default::default() }
    }

    #[test]
    fn a_long_shift_keeps_a_blocked_side_load_held_while_another_line_moves() {
        let mut belt = join();
        belt.lines[0].side = Some((1, 60));
        belt.lines[2].end = End::Shut;
        for (l, positions) in [(2, &[0, 64][..]), (1, &[0, 64]), (0, &[0, 64, 128])] {
            for &position in positions {
                belt.lines[l].stacks.push(JoinStack { id: belt.next_id, position });
                belt.next_id += 1;
            }
        }
        let tick = 10_000;
        let start = STEP * tick + 17;
        let mut free = line(start + 256, None, End::Shut);
        free.stacks.push(JoinStack { id: belt.next_id, position: start });
        belt.order.push(belt.lines.len());
        belt.lines.push(free);
        belt.record_evidence(&[]);

        let before = advance::ADVANCE_BATCHES.get();
        belt.advance_to(tick);
        assert_eq!(advance::ADVANCE_BATCHES.get() - before, 1, "one shift across the full interval");
        assert_eq!(belt.lines[3].stacks.first().unwrap().position, 17);
        assert_eq!(belt.lines[0].stacks.iter().map(|s| s.position).collect::<Vec<_>>(), [0, 64, 128]);
        let evidence = belt.hands.evidence.as_ref().expect("recorded");
        assert_eq!(evidence.now, tick);
        assert_eq!(evidence.held_now.len(), 7);
        assert_eq!(evidence.held_now, evidence.slowed);

        belt.advance_to(tick + 2);
        assert_eq!(advance::ADVANCE_BATCHES.get() - before, 3, "the partial step and the first stationary tick");
        assert_eq!(belt.lines[3].stacks.first().unwrap().position, 0);
        assert_eq!(belt.hands.evidence.as_ref().expect("recorded").held_now.len(), 8);
    }

    fn put_downs(belt: &mut OutputBelt, ticks: i64) -> Vec<i64> {
        (1..=ticks).filter(|&tick| belt.put_down(1, tick)).collect()
    }

    /// output-belt-run.test.ts: "takes a hand's four stacks 0, 1, 2 and 4 ticks after it comes, on a free side belt"
    #[test]
    fn a_free_side_belt_takes_four_stacks_in_ticks_1_2_3_5() {
        let mut belt = join();
        assert_eq!(put_downs(&mut belt, 5), vec![1, 2, 3, 5]);
        belt.advance_to(6);
        assert_eq!(belt.lines[0].stacks.iter().map(|stack| stack.position).collect::<Vec<_>>(), [231, 295, 359, 423]);
    }

    /// output-belt-run.test.ts: "holds a stack only when the side belt is full: 8 stacks, with the infinite end shut"
    #[test]
    fn a_shut_end_holds_eight_stacks_on_the_side_belt() {
        let mut belt = join();
        belt.shut_infinite_end(0);
        let down = put_downs(&mut belt, 400);
        belt.advance_to(400);
        assert_eq!(belt.lines[0].stacks.len(), 8);
        assert!(down.len() > 8);
        assert!(!belt.has_room(1, 401));
    }

    /// output-belt-run.test.ts: "drains again when the infinite end opens"
    #[test]
    fn an_opened_end_drains_again() {
        let mut belt = join();
        belt.shut_infinite_end(0);
        put_downs(&mut belt, 400);
        belt.open_infinite_end(400);
        assert!(!belt.has_room(1, 401));
        belt.advance_to(600);
        assert!(belt.lines.iter().all(|l| l.stacks.is_empty()));
        assert!(belt.has_room(1, 600));
    }

    #[test]
    fn a_stack_on_the_output_line_and_its_position_distinguish_repeat_keys() {
        let mut one = join();
        let mut empty = join();
        one.put_down(1, 3);
        one.advance_to(10);
        let mut same = one.clone();
        let key = |belt: &mut OutputBelt| {
            let mut words = vec![];
            belt.key_into(10, &mut words);
            words
        };
        assert_ne!(key(&mut one), key(&mut empty));
        assert_eq!(key(&mut one), key(&mut same));
        same.lines[0].stacks.edit(|v| v[0].position += 1);
        assert_ne!(key(&mut one), key(&mut same));
    }

    /// output-belt-run.test.ts: "keys the infinite end shut and the end change not yet acting"
    #[test]
    fn the_key_holds_the_shut_end_and_its_pending_change() {
        let (mut open, mut shut) = (join(), join());
        let key = |belt: &mut OutputBelt, tick: i64| {
            let mut out = vec![];
            belt.key_into(tick, &mut out);
            out
        };
        shut.shut_infinite_end(5);
        assert_ne!(key(&mut shut, 5), key(&mut open, 5));
        shut.open_infinite_end(6);
        assert_eq!(key(&mut shut, 8), key(&mut open, 8));
    }

    /// The end's steps one by one: a shut made in tick 0 is given with tick 1 and acts in tick 2; an open made in tick 2
    /// makes it opening in tick 3 and a loader by that tick's end; a cut opened in its own tick never acts
    #[test]
    fn the_end_acts_on_the_ticks_the_typescript_gives() {
        let mut belt = join();
        belt.shut_infinite_end(0);
        assert_eq!(belt.ends.cuts.len(), 1);
        belt.advance_to(1);
        assert_eq!((belt.lines[2].end, belt.ends.pending.len(), belt.ends.cuts.len()), (End::Loader, 1, 0));
        belt.advance_to(2);
        assert_eq!((belt.lines[2].end, belt.ends.pending.len()), (End::Shut, 0));
        belt.open_infinite_end(2);
        assert_eq!(belt.ends.pending, vec![(2, End::Loader)]);
        belt.advance_to(3);
        assert_eq!((belt.lines[2].end, belt.ends.pending.len()), (End::Loader, 0));
        let mut never = join();
        never.shut_infinite_end(4);
        never.open_infinite_end(4);
        never.advance_to(10);
        assert_eq!((never.lines[2].end, never.ends.pending.len(), never.ends.cuts.len()), (End::Loader, 0, 0));
    }

    /// A side-loaded stack lands a step before the point, plus its head; a receiving stack within a gap ahead of the spot,
    /// standing at or behind the spot or the point, puts it a gap behind that stack; past point + GAP - 1 it is refused
    #[test]
    fn a_side_loaded_stack_lands_a_gap_behind_each_receiving_stack_it_meets() {
        let cases: &[(i64, i64, &[i64], Option<i64>)] = &[
            (256, 95, &[], Some(319)),
            (256, 96, &[], None),
            (256, 0, &[224], Some(288)),
            (256, 0, &[160], Some(224)),
            (256, 0, &[300], Some(224)),
            (256, 0, &[255], Some(319)),
            (256, 0, &[256], None),
            (256, 0, &[224, 224], Some(288)),
            (256, 0, &[170, 234], Some(298)),
            (256, 0, &[200, 264, 300], None),
        ];
        for &(point, head, near, landing) in cases {
            assert_eq!(side_load_spot(point, head, near), landing, "point {point}, head {head}, near {near:?}");
        }
    }
}
