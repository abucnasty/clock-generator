//! One lane of a belt with every taker of every copy on it (state/shared-lane.ts `SharedLane`), and a taker's reach on
//! it as a pickup stock (`SharedLaneReach`, the `Stock::Reach` variant in world/belts/mod.rs). Lazy: the lane stands at its own
//! tick and runs each missed tick when a reach asks (`advance_to`). Positions in 1/256 tile, whole numbers in doubles;
//! every double operation in the TypeScript's order.
#![forbid(unsafe_code)]


/// The gap a stack keeps to the stack ahead of it: four stacks a tile
const STACK_SPACING: f64 = 64.0;

/// An exact rate: items a tick are `numerator / (60 denominator)`
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Ratio {
    pub numerator: f64,
    pub denominator: f64,
}

/// A feeder as it runs (FeederState)
#[derive(Debug, Clone, PartialEq)]
pub struct Feeder {
    pub spot: f64,
    pub hand_items: f64,
    pub rotation_ticks: f64,
    pub away_ticks: f64,
    pub hand: f64,
    pub away: f64,
}

/// A feeder as the config gives it (SharedLaneFeeder)
#[derive(Debug, Clone, Copy)]
pub struct FeederArgs {
    pub spot_tiles: f64,
    pub hand_items: f64,
    pub rotation_ticks: f64,
    pub pickup_ticks: f64,
}

/// What a lane is made of (SharedLaneArgs), with the speed already in units a tick and the infinite end's rate given
pub struct SharedLaneArgs {
    pub speed: f64,
    pub stack_size: f64,
    pub supply: Ratio,
    /// The lane's capacity where its end is infinite; None at a dead end
    pub infinite_end: Option<Ratio>,
    pub length_tiles: f64,
    pub feeders: Vec<FeederArgs>,
    pub cuts_tiles: Option<Vec<f64>>,
}

/// The settled head (shared-lane.ts `settled`): stacks `0..n` each stand at or past the limit
/// `move_stacks` gives it (the end for the head, a spacing behind the stack ahead for the others), so the walk leaves
/// them where they are while no stack ahead of them changes. A cache of what the walk would find, not state: two lanes
/// equal in every other field are equal whatever their settled heads.
#[derive(Debug, Clone, Copy, Default)]
pub struct SettledHead(pub usize);

impl PartialEq for SettledHead {
    fn eq(&self, _: &SettledHead) -> bool {
        true
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct SharedLane {
    pub speed: f64,
    pub end: f64,
    pub stack_size: f64,
    pub supply: Ratio,
    pub infinite_end: Option<Ratio>,
    /// The stacks from the head (furthest downstream) to the tail: (x, count)
    pub stacks: Vec<(f64, f64)>,
    /// Where `move_stacks` starts its walk; lowered by a take or a splice ahead of it, reset by the infinite end's shift
    /// and by the lines' step
    pub settled: SettledHead,
    pub supply_bank: f64,
    pub infinite_end_bank: f64,
    pub tick: i64,
    pub entry_closed: bool,
    pub feeders: Vec<Feeder>,
    pub initial: f64,
    pub supplied: f64,
    pub drained: f64,
    pub cuts: Option<Vec<f64>>,
    pub active: Vec<usize>,
    pub taken_at: Vec<f64>,
    pub put_on_at: Vec<f64>,
}

/// Where a stack put down at `spot` lands on a lane whose stacks moved this tick (dropLanding); None for no room
pub fn drop_landing(spot: f64, speed: f64, stacks: &[(f64, f64)]) -> Option<f64> {
    let mut landing = spot + speed;
    let mut first = stacks.len();
    while first > 0 && stacks[first - 1].0 < landing + STACK_SPACING {
        first -= 1;
    }
    for stack in &stacks[first..] {
        let x = stack.0;
        if x <= landing - speed {
            break;
        }
        landing = libm::fminimum(landing, x - STACK_SPACING);
    }
    if landing <= spot - STACK_SPACING {
        None
    } else {
        Some(landing)
    }
}

impl SharedLane {
    /// A finite run with a producer that places its own stacks.
    pub(crate) fn empty_from_producer(speed: f64, stack_size: f64, end_tiles: f64) -> Self {
        let mut lane = Self::new(SharedLaneArgs {
            speed, stack_size, length_tiles: end_tiles, supply: Ratio { numerator: 0.0, denominator: 1.0 },
            infinite_end: None, feeders: vec![], cuts_tiles: None,
        });
        lane.entry_closed = true;
        lane.stacks.clear();
        lane.initial = 0.0;
        lane
    }

    /// Offers one new stack after the lane moves for this update.
    pub(crate) fn place_produced_stack(&mut self, tick: i64, spot: f64, count: f64) -> bool {
        self.advance_to(tick);
        let Some(landing) = drop_landing(spot, self.speed, &self.stacks) else { return false };
        let at = self.stacks.partition_point(|stack| stack.0 > landing);
        self.stacks.insert(at, (landing, count));
        self.lower_settled(at);
        self.supplied += count;
        true
    }

    pub(crate) fn clear_produced_stock(&mut self, tick: i64) {
        self.advance_to(tick);
        self.drained += self.items();
        self.stacks.clear();
        self.settled = SettledHead(0);
    }

    /// The constructor: a lane full from end to entry, or filled by its feeders (the Rust tests' route; a build reads
    /// the lane as the TypeScript made it)
    pub fn new(args: SharedLaneArgs) -> SharedLane {
        Self::try_new(args).unwrap_or_else(|why| panic!("{why}"))
    }

    /// The constructor, with a lane its feeders never fill as an `Err` (the copies refuse it
    /// before the run)
    pub fn try_new(args: SharedLaneArgs) -> Result<SharedLane, String> {
        let stack_size = args.stack_size;
        let end = (args.length_tiles * 256.0).round();
        let supply_bank = stack_size * 60.0 * args.supply.denominator;
        let infinite_end_bank = args.infinite_end.map(|r| stack_size * 60.0 * r.denominator).unwrap_or(0.0);
        let feeders: Vec<Feeder> = args
            .feeders
            .iter()
            .map(|f| {
                assert!(f.hand_items > 0.0 && f.rotation_ticks >= 0.0 && f.pickup_ticks >= 0.0, "A feeder carries a hand and turns forwards");
                Feeder {
                    spot: (f.spot_tiles * 256.0).round(),
                    hand_items: f.hand_items,
                    rotation_ticks: f.rotation_ticks,
                    away_ticks: 2.0 * f.rotation_ticks + f.pickup_ticks,
                    hand: f.hand_items,
                    away: 0.0,
                }
            })
            .collect();
        let mut lane = SharedLane {
            speed: args.speed,
            end,
            stack_size,
            supply: args.supply,
            infinite_end: args.infinite_end,
            stacks: vec![],
            settled: SettledHead(0),
            supply_bank,
            infinite_end_bank,
            tick: 0,
            entry_closed: false,
            feeders,
            initial: 0.0,
            supplied: 0.0,
            drained: 0.0,
            cuts: None,
            active: vec![],
            taken_at: vec![],
            put_on_at: vec![],
        };
        if !lane.feeders.is_empty() && lane.infinite_end.is_none() {
            if !lane.fill_from_feeders() {
                return Err("The feeders never filled the lane".into());
            }
            lane.supplied = 0.0;
        } else {
            let mut x = lane.end;
            while x >= 0.0 {
                lane.stacks.push((x, stack_size));
                x -= STACK_SPACING;
            }
        }
        lane.initial = lane.items();
        if let Some(cuts_tiles) = args.cuts_tiles {
            assert!(lane.infinite_end.is_none(), "A lane in lines runs to a dead end only");
            let cuts: Vec<f64> = cuts_tiles.iter().map(|t| (t * 256.0).round()).collect();
            assert!(
                cuts.iter().enumerate().all(|(at, &cut)| cut > 0.0 && cut < lane.end && (at == 0 || cut > cuts[at - 1])),
                "The line ends of a lane of {} tiles go up inside it",
                lane.end / 256.0
            );
            lane.active = (0..=cuts.len()).map(|at| cuts.len() - at).collect();
            lane.cuts = Some(cuts);
        }
        Ok(lane)
    }

    fn line_of(&self, x: f64) -> usize {
        let cuts = self.cuts.as_ref().unwrap();
        let mut line = 0;
        while line < cuts.len() && cuts[line] < x {
            line += 1;
        }
        line
    }

    fn put_on(&mut self, line: Option<usize>) {
        if let Some(line) = line {
            if !self.active.contains(&line) {
                self.active.push(line);
            }
        }
    }

    /// One tick of a lane in lines: the lines on the list move, then the entry puts its stacks on
    fn step_lines(&mut self) {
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
            self.update_line(line, lines, &mut line_of, &mut updated, &mut got, &mut moved_this_tick);
            at = 0;
        }
        if !self.entry_closed {
            self.enter();
        }
    }

    /// stepLines's `update`: a line first moves the line it feeds where that one is on the list and not yet updated
    fn update_line(&mut self, line: usize, lines: usize, line_of: &mut [usize], updated: &mut [bool], got: &mut [bool], moved_this_tick: &mut [bool]) {
        updated[line] = true;
        if line + 1 < lines && !updated[line + 1] && self.active.contains(&(line + 1)) {
            self.update_line(line + 1, lines, line_of, updated, got, moved_this_tick);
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

    /// The feeders fill the empty lane until no stack moves, no feeder puts a stack down and none is away
    fn fill_from_feeders(&mut self) -> bool {
        let away = self.feeders.iter().map(|f| f.away_ticks).fold(f64::NEG_INFINITY, libm::fmaximum);
        let bound = (self.end / STACK_SPACING + 2.0) * (away + self.end / self.speed + 2.0);
        let mut tick = 0.0;
        while tick < bound {
            let moved = self.move_stacks();
            let fed = self.feed();
            if !moved && !fed && self.feeders.iter().all(|f| f.away == 0.0) {
                return true;
            }
            tick += 1.0;
        }
        false
    }

    /// The lane in `tick`: every tick from the last one it stood in run in turn
    pub fn advance_to(&mut self, tick: i64) {
        assert!(tick >= self.tick, "A shared lane cannot move backwards in time");
        while self.tick < tick {
            self.tick += 1;
            self.step();
        }
    }

    /// Closes the entry from the next tick the lane runs, after bringing it up to `tick`
    pub fn close_entry(&mut self, tick: i64) {
        self.advance_to(tick);
        self.entry_closed = true;
    }

    pub fn open_entry(&mut self, tick: i64) {
        self.advance_to(tick);
        self.entry_closed = false;
    }

    fn step(&mut self) {
        if self.cuts.is_some() {
            self.step_lines();
            return;
        }
        if let Some(infinite_end) = self.infinite_end {
            let unit = 60.0 * infinite_end.denominator;
            self.infinite_end_bank = libm::fminimum(self.infinite_end_bank + infinite_end.numerator, self.stack_size * unit);
            while !self.stacks.is_empty() && self.stacks[0].0 >= self.end && self.infinite_end_bank > 0.0 {
                self.infinite_end_bank -= self.stacks[0].1 * unit;
                self.drained += self.stacks[0].1;
                self.stacks.remove(0);
                // every stack has a new one ahead of it, the new head the end
                self.settled = SettledHead(0);
            }
        }
        self.move_stacks();
        if !self.entry_closed {
            self.enter();
        }
    }

    fn enter(&mut self) {
        if !self.feeders.is_empty() {
            self.feed();
            return;
        }
        let unit = 60.0 * self.supply.denominator;
        let full = self.stack_size * unit;
        self.supply_bank = libm::fminimum(self.supply_bank + self.supply.numerator, full);
        let tail = self.stacks.last().copied();
        if self.supply_bank >= full && tail.is_none_or(|t| t.0 >= STACK_SPACING) {
            let x = match tail {
                None => 0.0,
                Some(t) => libm::fminimum(t.0 - STACK_SPACING, self.speed),
            };
            self.stacks.push((x, self.stack_size));
            self.supply_bank -= full;
            self.supplied += self.stack_size;
            if self.cuts.is_some() {
                self.put_on_at.push(x);
            }
        }
    }

    /// Every stack not in the settled head moves up to its limit, head first, each limit read after the stack ahead moved
    /// this tick; the settled head grows while the walked stacks end at their limit without a gap.
    ///
    /// A run of stacks that each move their whole step (`x` the bits of `old + speed`) is walked in an inner loop whose
    /// limit is the stack ahead's `old + speed - STACK_SPACING`: the same bits as the `x - STACK_SPACING` the walk reads
    /// (the stack ahead's x is that sum, bit for bit), worked out from the stack ahead's old x, not from its new one. So no
    /// stack waits for the one ahead of it to finish its min and max; the first stack that does not move its whole step
    /// ends the run and gives the next limit from its x, as before.
    #[inline(never)]
    fn move_stacks(&mut self) -> bool {
        #[cfg(test)]
        if tests::FULL_WALK.with(|f| f.get()) {
            return self.move_stacks_reference();
        }
        let mut moved = false;
        let mut settled = self.settled.0;
        let n = self.stacks.len();
        if settled < n {
            let speed = self.speed;
            let stacks = &mut self.stacks[..];
            // the limit of the first walked stack; then each stack's limit is the x it gives the stack behind it, carried
            // here instead of read back from the lane (the value the reference reads, the same subtraction)
            let mut limit = if settled == 0 { self.end } else { stacks[settled - 1].0 - STACK_SPACING };
            let mut index = settled;
            while index < n {
                let old = stacks[index].0;
                let full = old + speed;
                let x = libm::fmaximum(old, libm::fminimum(full, limit));
                if x != old {
                    moved = true;
                }
                stacks[index].0 = x;
                if index == settled && x >= limit {
                    settled += 1;
                }
                index += 1;
                if x.to_bits() != full.to_bits() {
                    limit = x - STACK_SPACING;
                    continue;
                }
                // a run of whole steps: the stack ahead's x is `ahead`, bit for bit
                let mut ahead = full;
                while index < n {
                    let old = stacks[index].0;
                    let full = old + speed;
                    let limit_here = ahead - STACK_SPACING;
                    let x = libm::fmaximum(old, libm::fminimum(full, limit_here));
                    if x != old {
                        moved = true;
                    }
                    stacks[index].0 = x;
                    if index == settled && x >= limit_here {
                        settled += 1;
                    }
                    index += 1;
                    if x.to_bits() != full.to_bits() {
                        limit = x - STACK_SPACING;
                        break;
                    }
                    ahead = full;
                }
            }
        }
        self.settled = SettledHead(settled);
        moved
    }

    /// The walk before the settled head, kept verbatim for the tests: the lane walking every stack from the head (FULL_WALK)
    /// runs this, so the settled lane is compared against the earlier code as well as the earlier walk
    #[cfg(test)]
    fn move_stacks_reference(&mut self) -> bool {
        let mut moved = false;
        // the walk of every stack (`walk_start` was 0 under FULL_WALK)
        let mut settled = 0;
        for index in settled..self.stacks.len() {
            let stack = self.stacks[index];
            let limit = if index == 0 { self.end } else { self.stacks[index - 1].0 - STACK_SPACING };
            let x = libm::fmaximum(stack.0, libm::fminimum(stack.0 + self.speed, limit));
            if x != stack.0 {
                moved = true;
            }
            self.stacks[index].0 = x;
            if index == settled && x >= limit {
                settled += 1;
            }
        }
        self.settled = SettledHead(settled);
        moved
    }

    /// A stack put in or taken out at `index`: the stacks behind it have a new stack ahead of them
    fn lower_settled(&mut self, index: usize) {
        if index < self.settled.0 {
            self.settled = SettledHead(index);
        }
    }

    fn feed(&mut self) -> bool {
        let mut fed = false;
        for f in 0..self.feeders.len() {
            let feeder = &mut self.feeders[f];
            if feeder.away > 0.0 {
                feeder.away -= 1.0;
                if feeder.away == feeder.rotation_ticks {
                    feeder.hand = feeder.hand_items;
                }
                continue;
            }
            let Some(landing) = drop_landing(feeder.spot, self.speed, &self.stacks) else { continue };
            let mut index = self.stacks.len();
            while index > 0 && self.stacks[index - 1].0 < landing {
                index -= 1;
            }
            let count = libm::fminimum(self.stack_size, self.feeders[f].hand);
            self.stacks.insert(index, (landing, count));
            self.lower_settled(index);
            let feeder = &mut self.feeders[f];
            if self.cuts.is_some() {
                self.put_on_at.push(landing);
            }
            self.supplied += count;
            fed = true;
            feeder.hand -= count;
            if feeder.hand > 0.0 {
                continue;
            }
            feeder.away = feeder.away_ticks;
            if feeder.away == feeder.rotation_ticks {
                feeder.hand = feeder.hand_items;
            }
        }
        fed
    }

    /// The most upstream stack in a reach: its index. The stacks stand in x not rising from index 0, so the scan's answer
    /// is the last stack with `x > edge - length`, none where that one stands past the edge (the stacks the scan read
    /// before it are at or under `edge - length`, under the edge for a reach of positive length); found by halving.
    /// wakecheck runs the scan beside it and panics on a difference.
    pub fn reachable(&self, edge: f64, length: f64) -> Option<usize> {
        let low = edge - length;
        let found = match self.stacks.partition_point(|s| s.0 > low) {
            0 => None,
            k if self.stacks[k - 1].0 > edge => None,
            k => Some(k - 1),
        };
        #[cfg(feature = "wakecheck")]
        assert_eq!(found, self.reachable_by_scan(edge, length), "the reach found by halving differs from the scan");
        found
    }

    /// The reach scan from the tail (the reference of `reachable`)
    pub fn reachable_by_scan(&self, edge: f64, length: f64) -> Option<usize> {
        let low = edge - length;
        for index in (0..self.stacks.len()).rev() {
            let x = self.stacks[index].0;
            if x > edge {
                return None;
            }
            if x > low {
                return Some(index);
            }
        }
        None
    }

    /// Takes up to `capacity` of the stack at `index`; a stack taken whole leaves the lane
    pub fn take_at(&mut self, index: usize, capacity: f64) -> f64 {
        let stack = self.stacks[index];
        let taken = libm::fminimum(stack.1, capacity);
        if self.cuts.is_some() && taken > 0.0 {
            self.taken_at.push(stack.0);
        }
        self.stacks[index].1 -= taken;
        if self.stacks[index].1 == 0.0 {
            self.stacks.remove(index);
            self.lower_settled(index);
        }
        taken
    }

    pub fn items(&self) -> f64 {
        self.stacks.iter().fold(0.0, |sum, s| sum + s.1)
    }

    /// `SharedLane.key()` (shared-lane.ts 447-453) as words, the lane brought up to `tick` first (`stateKeyWithLanes`):
    /// the closed entry, the feeders' hands and away ticks, both banks, the stacks, and a lane in lines its lists
    pub fn key_into(&mut self, tick: i64, out: &mut Vec<u64>) {
        self.key_into_with(tick, out, crate::keys::word);
    }

    pub(crate) fn key_into_with(&mut self, tick: i64, out: &mut Vec<u64>, word: fn(f64) -> u64) {
        self.advance_to(tick);
        out.push(self.entry_closed as u64);
        out.push(self.feeders.len() as u64);
        out.extend(self.feeders.iter().flat_map(|f| [word(f.hand), word(f.away)]));
        out.extend([word(self.supply_bank), word(self.infinite_end_bank), self.stacks.len() as u64]);
        out.extend(self.stacks.iter().flat_map(|s| [word(s.0), word(s.1)]));
        match self.cuts {
            None => out.push(0),
            Some(_) => {
                out.extend([1, self.active.len() as u64]);
                out.extend(self.active.iter().map(|&a| a as u64));
                let mut taken = self.taken_at.clone();
                sort_descending(&mut taken);
                out.push(taken.len() as u64);
                out.extend(taken.into_iter().map(word));
                out.push(self.put_on_at.len() as u64);
                out.extend(self.put_on_at.iter().map(|&x| word(x)));
            }
        }
    }

    pub(crate) fn key_items(words: &[u64]) -> Option<(f64, usize)> {
        let mut at = 0usize;
        let take_one = |at: &mut usize| -> Option<u64> {
            let &w = words.get(*at)?;
            *at += 1;
            Some(w)
        };
        let take_len = |at: &mut usize| -> Option<usize> { usize::try_from(take_one(at)?).ok() };
        let skip = |at: &mut usize, count: usize| -> Option<()> {
            let end = at.checked_add(count)?;
            if end > words.len() {
                return None;
            }
            *at = end;
            Some(())
        };
        let entry_closed = take_one(&mut at)?;
        if entry_closed > 1 {
            return None;
        }
        let feeders = take_len(&mut at)?;
        skip(&mut at, feeders.checked_mul(2)?)?;
        skip(&mut at, 2)?; // supply_bank, infinite_end_bank
        let stacks = take_len(&mut at)?;
        let stacks_end = at.checked_add(stacks.checked_mul(2)?)?;
        if stacks_end > words.len() {
            return None;
        }
        let mut total = 0.0_f64;
        for pair in words[at..stacks_end].chunks_exact(2) {
            total += f64::from_bits(pair[1]);
        }
        at = stacks_end;
        match take_one(&mut at)? {
            0 => {}
            1 => {
                let active = take_len(&mut at)?;
                skip(&mut at, active)?;
                let taken = take_len(&mut at)?;
                skip(&mut at, taken)?;
                let put_on = take_len(&mut at)?;
                skip(&mut at, put_on)?;
            }
            _ => return None,
        }
        Some((total, at))
    }
}

fn sort_descending(values: &mut [f64]) {
    values.sort_by(|a, b| b.partial_cmp(a).expect("a lane position is NaN"));
}

/// SharedLaneReach.peek: (position from the reach's downstream edge, count) of the stack it would take
pub fn reach_peek(lane: &mut SharedLane, edge: f64, length: f64, tick: i64) -> Option<(f64, f64)> {
    lane.advance_to(tick);
    lane.reachable(edge, length).map(|index| (edge - lane.stacks[index].0, lane.stacks[index].1))
}

/// SharedLaneReach.take
pub fn reach_take(lane: &mut SharedLane, edge: f64, length: f64, last_take_tick: &mut f64, tick: i64, capacity: f64) -> f64 {
    lane.advance_to(tick);
    if *last_take_tick == tick as f64 || capacity <= 0.0 {
        return 0.0;
    }
    let Some(index) = lane.reachable(edge, length) else { return 0.0 };
    *last_take_tick = tick as f64;
    lane.take_at(index, capacity)
}

#[cfg(test)]
mod tests {
    //! Cases mirrored from src/state/shared-lane.test.ts. A turbo lane: 32 units a tick; stacks of 4.
    use super::*;
    use crate::belts::Stock;

    fn ratio(numerator: f64) -> Ratio {
        Ratio { numerator, denominator: 1.0 }
    }

    fn args(supply: f64, infinite: bool, length_tiles: f64) -> SharedLaneArgs {
        SharedLaneArgs { speed: 32.0, stack_size: 4.0, supply: ratio(supply), infinite_end: infinite.then(|| ratio(120.0)), length_tiles, feeders: vec![], cuts_tiles: None }
    }

    /// A taker's reach, as the build makes one: lane 0 of the slice
    struct Reach {
        edge: f64,
        length: f64,
        last: f64,
    }

    fn reach(edge_tiles: f64, length_tiles: f64) -> Reach {
        Reach { edge: (edge_tiles * 256.0).round(), length: (length_tiles * 256.0).round(), last: f64::NEG_INFINITY }
    }

    impl Reach {
        fn take(&mut self, lane: &mut SharedLane, tick: i64, capacity: f64) -> f64 {
            reach_take(lane, self.edge, self.length, &mut self.last, tick, capacity)
        }
        /// snapshot: the positions of the stacks in the reach
        fn positions(&self, lane: &mut SharedLane, tick: i64) -> Vec<f64> {
            lane.advance_to(tick);
            let low = self.edge - self.length;
            lane.stacks.iter().filter(|s| s.0 > low && s.0 <= self.edge).map(|s| self.edge - s.0).collect()
        }
    }

    fn bursts(period: i64) -> impl Fn(i64) -> bool {
        move |tick| tick >= 3 && (tick - 3) % period < 6
    }

    #[test]
    fn ts_one_taker_is_the_backpressure_lane_at_a_dead_end() {
        for period in [7, 20, 61] {
            let mut lane = SharedLane::new(args(120.0, false, 6.0));
            let mut r = reach(6.0, 1.0);
            // BackpressurePickupLane(TURBO, 1, 4): ceil(256 / 64) + 1 stacks
            let mut alone = Stock::Backpressure {
                stock: (0..5).map(|i| (i as f64 * 64.0, 4.0)).collect(),
                speed: 32.0, length: 256.0, stack_size: 4.0, head_offset: 0.0, tick: 0, last_take_tick: f64::NEG_INFINITY,
            };
            for tick in 0..400 {
                let (a, b) = if bursts(period)(tick) { (r.take(&mut lane, tick, 4.0), alone.take(tick, 4.0)) } else { (0.0, 0.0) };
                assert_eq!(a, b, "period {period} tick {tick}");
            }
        }
    }

    #[test]
    fn ts_one_taker_is_the_moving_lane_into_an_infinite_end() {
        for period in [7, 20, 61] {
            let mut lane = SharedLane::new(args(120.0, true, 6.0));
            let mut r = reach(6.0, 1.0);
            let mut alone = Stock::Moving { remaining: vec![], speed: 32.0, length: 256.0, stack_size: 4.0, phase: 0.0, last_take_tick: f64::NEG_INFINITY };
            for tick in 0..400 {
                let (a, b) = if bursts(period)(tick) { (r.take(&mut lane, tick, 4.0), alone.take(tick, 4.0)) } else { (0.0, 0.0) };
                assert_eq!(a, b, "period {period} tick {tick}");
            }
        }
    }

    #[test]
    fn ts_refills_a_dead_end_at_the_supply_rate_upstream_taker_first() {
        let mut lane = SharedLane::new(args(30.0, false, 4.0));
        let (mut up, mut down) = (reach(2.0, 1.0), reach(4.0, 1.0));
        let up_taken: f64 = (1..61).map(|t| up.take(&mut lane, t, 4.0)).sum();
        let down_taken = down.take(&mut lane, 61, 4.0);
        assert!(up_taken > down_taken);
        assert!(lane.supplied <= 34.0);
    }

    #[test]
    fn ts_holds_no_more_than_the_lane_and_loses_nothing_at_a_dead_end() {
        let mut lane = SharedLane::new(args(120.0, false, 3.0));
        let mut r = reach(3.0, 1.0);
        let start = lane.items();
        let mut taken = 0.0;
        for tick in 1..=120 {
            if tick % 3 == 0 {
                taken += r.take(&mut lane, tick, 16.0);
            }
        }
        lane.advance_to(120);
        assert_eq!(start + lane.supplied - lane.drained - taken, lane.items());
        assert!(lane.items() <= 52.0);
        assert_eq!(lane.drained, 0.0);
    }

    #[test]
    fn ts_an_infinite_end_takes_the_lanes_capacity() {
        let mut lane = SharedLane::new(args(120.0, true, 3.0));
        lane.advance_to(600);
        assert!((lane.drained - 1200.0).abs() <= 4.0);
    }

    #[test]
    fn ts_one_stack_a_tick_for_each_reach() {
        let mut lane = SharedLane::new(args(120.0, false, 3.0));
        let mut r = reach(3.0, 1.0);
        assert_eq!(r.take(&mut lane, 5, 16.0), 4.0);
        assert_eq!(r.last, 5.0);
        assert_eq!(r.take(&mut lane, 5, 16.0), 0.0);
        assert_eq!(r.take(&mut lane, 6, 2.0), 2.0);
        assert_eq!(reach_peek(&mut lane, r.edge, r.length, 6).map(|p| p.1), Some(2.0));
    }

    #[test]
    fn ts_drop_landing() {
        let (spot, step) = (128.0, 32.0);
        let at = |xs: &[f64]| drop_landing(spot, step, &xs.iter().map(|&x| (x, 4.0)).collect::<Vec<_>>());
        assert_eq!(at(&[]), Some(spot + step));
        assert_eq!(at(&[spot + step + 64.0]), Some(spot + step));
        assert_eq!(at(&[spot + 64.0]), Some(spot));
        assert_eq!(at(&[spot + 32.0]), Some(spot - 32.0));
        assert_eq!(at(&[spot + 32.0, spot - 32.0]), None);
        assert_eq!(at(&[spot + 96.0, spot]), Some(spot + 32.0));
        assert_eq!(at(&[spot + 96.0, spot + 32.0]), Some(spot - 32.0));
    }

    fn feeders() -> Vec<FeederArgs> {
        vec![
            FeederArgs { spot_tiles: 0.0, hand_items: 16.0, rotation_ticks: 3.0, pickup_ticks: 1.0 },
            FeederArgs { spot_tiles: 1.0, hand_items: 16.0, rotation_ticks: 3.0, pickup_ticks: 1.0 },
        ]
    }

    fn fed(length_tiles: f64, cuts: Option<Vec<f64>>) -> SharedLane {
        SharedLane::new(SharedLaneArgs { feeders: feeders(), cuts_tiles: cuts, ..args(120.0, false, length_tiles) })
    }

    #[test]
    fn ts_feeders_fill_the_lane_at_the_start() {
        let lane = fed(11.0, None);
        assert_eq!(lane.stacks[0], (11.0 * 256.0, 4.0));
        assert!(lane.stacks.last().unwrap().0 / 256.0 > -0.25);
        for k in 1..lane.stacks.len() {
            assert_eq!(lane.stacks[k - 1].0 / 256.0 - lane.stacks[k].0 / 256.0, 0.25);
        }
        assert_eq!(lane.supplied, 0.0);
        assert_eq!(lane.initial, lane.items());
    }

    fn fed_run(mut lane: SharedLane) {
        let mut reaches = [reach(6.0, 1.0), reach(11.0, 1.0)];
        let mut taken = 0.0;
        for tick in 1..=600 {
            for r in reaches.iter_mut() {
                if bursts(20)(tick) {
                    taken += r.take(&mut lane, tick, 16.0);
                }
            }
        }
        lane.advance_to(600);
        assert!(taken > 0.0 && lane.supplied > 0.0);
        assert_eq!(lane.initial + lane.supplied - taken, lane.items());
    }

    #[test]
    fn ts_feeders_lose_nothing() {
        fed_run(fed(11.0, None));
    }

    #[test]
    fn ts_feeders_stand_while_the_entry_is_closed() {
        let mut lane = fed(11.0, None);
        let mut r = reach(1.5, 1.0);
        for tick in 1..=40 {
            r.take(&mut lane, tick, 16.0);
        }
        lane.close_entry(40);
        let (feeders, bank, supplied) = (lane.feeders.clone(), lane.supply_bank, lane.supplied);
        for tick in 41..=100 {
            r.take(&mut lane, tick, 16.0);
        }
        assert_eq!((lane.feeders.clone(), lane.supply_bank, lane.supplied), (feeders, bank, supplied));
        lane.open_entry(100);
        lane.advance_to(110);
        assert!(lane.supplied > supplied);
    }

    fn lines_pair() -> (SharedLane, SharedLane) {
        (SharedLane::new(args(120.0, false, 8.0)), SharedLane::new(SharedLaneArgs { cuts_tiles: Some(vec![2.0, 4.0, 6.0]), ..args(120.0, false, 8.0) }))
    }

    #[test]
    #[should_panic(expected = "go up inside it")]
    fn ts_lines_refuse_ends_out_of_order() {
        SharedLane::new(SharedLaneArgs { cuts_tiles: Some(vec![4.0, 2.0]), ..args(120.0, false, 8.0) });
    }

    #[test]
    #[should_panic(expected = "dead end only")]
    fn ts_lines_refuse_an_infinite_end() {
        SharedLane::new(SharedLaneArgs { cuts_tiles: Some(vec![2.0, 4.0, 6.0]), ..args(120.0, true, 8.0) });
    }

    #[test]
    fn ts_lines_keep_a_follower_waiting_one_tick_at_a_lines_end() {
        let (mut one, mut lines) = lines_pair();
        let whole = reach(8.0, 8.0);
        let run = |lane: &mut SharedLane| {
            (0..40)
                .map(|tick| {
                    if tick == 10 {
                        assert_eq!(reach(2.0, 1.0).take(lane, 10, 4.0), 4.0);
                    }
                    if tick == 11 {
                        assert_eq!(reach(8.0, 1.0).take(lane, 11, 4.0), 4.0);
                    }
                    whole.positions(lane, tick)
                })
                .collect::<Vec<_>>()
        };
        let one_line = run(&mut one);
        let in_lines = run(&mut lines);
        assert_eq!(in_lines[..12], one_line[..12]);
        assert!(in_lines[12].contains(&(6.0 * 256.0)));
        assert!(!one_line[12].contains(&(6.0 * 256.0)));
        assert_eq!(in_lines[14..], one_line[14..]);
    }

    #[test]
    fn ts_lines_invent_no_wait_where_takes_are_downstream() {
        let (mut one, mut lines) = lines_pair();
        let taken: Vec<Vec<Vec<f64>>> = [&mut one, &mut lines]
            .into_iter()
            .map(|lane| {
                let mut reaches = [reach(8.0, 1.0), reach(5.0, 1.0), reach(3.0, 1.0)];
                (0..600)
                    .map(|tick| {
                        reaches.iter_mut().enumerate().map(|(at, r)| if tick % (11 + 4 * at as i64) == at as i64 { r.take(lane, tick, 4.0) } else { 0.0 }).collect()
                    })
                    .collect()
            })
            .collect();
        assert_eq!(taken[1], taken[0]);
        let whole = reach(8.0, 8.0);
        for tick in 600..620 {
            assert_eq!(whole.positions(&mut lines, tick), whole.positions(&mut one, tick));
        }
    }

    #[test]
    fn ts_lines_fed_by_feeders_lose_nothing() {
        fed_run(fed(11.0, Some(vec![3.0, 7.0])));
    }

    // The settled head against the walk of every stack (mirrored from shared-lane-settled.test.ts, with
    // the reference built by the full walk too, so the feeders' fill is compared as well)

    thread_local! {
        /// While set, `move_stacks` runs `move_stacks_reference`, walking from the head: the lane as it moved before the
        /// settled head, by the walk's earlier code
        pub(super) static FULL_WALK: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    }

    fn full_walk<T>(run: impl FnOnce() -> T) -> T {
        FULL_WALK.with(|f| f.set(true));
        let result = run();
        FULL_WALK.with(|f| f.set(false));
        result
    }

    /// The test's seeded generator (the TypeScript's: a linear congruence on 32 bits)
    fn random(seed: u32) -> impl FnMut() -> f64 {
        let mut state = seed;
        move || {
            state = state.wrapping_mul(1664525).wrapping_add(1013904223);
            state as f64 / 4294967296.0
        }
    }

    fn pick<T: Copy>(next: &mut impl FnMut() -> f64, list: &[T]) -> T {
        list[(next() * list.len() as f64) as usize]
    }

    /// A random lane: belt speed, stack size, rate, end, length, and feeders or lines on some
    fn random_args(next: &mut impl FnMut() -> f64) -> SharedLaneArgs {
        let length_tiles = 3.0 + (next() * 10.0).floor();
        let infinite = next() < 0.3;
        let stack_size = pick(next, &[1.0, 2.0, 3.0, 4.0]);
        let supply = Ratio { numerator: pick(next, &[5.0, 15.0, 30.0, 45.0, 60.0, 90.0, 120.0, 240.0]), denominator: pick(next, &[1.0, 1.0, 3.0]) };
        let infinite_end = infinite.then(|| Ratio { numerator: pick(next, &[60.0, 120.0, 240.0, 480.0]), denominator: 1.0 });
        let speed = pick(next, &[8.0, 16.0, 24.0, 32.0]);
        let mut args = SharedLaneArgs { speed, stack_size, supply, infinite_end, length_tiles, feeders: vec![], cuts_tiles: None };
        let shape = next();
        if shape < 0.3 {
            let count = 1 + (next() * 3.0) as usize;
            args.feeders = (0..count)
                .map(|at| FeederArgs {
                    spot_tiles: at as f64 * (0.5 + (next() * 4.0).floor() / 4.0),
                    hand_items: pick(next, &[1.0, 4.0, 12.0, 16.0]),
                    rotation_ticks: pick(next, &[0.0, 3.0, 7.0, 13.0]),
                    pickup_ticks: pick(next, &[0.0, 1.0, 2.0]),
                })
                .collect();
        } else if shape < 0.5 && !infinite && length_tiles > 4.0 {
            args.cuts_tiles = Some(if length_tiles > 6.0 { vec![2.0, 5.0] } else { vec![2.0] });
        }
        args
    }

    /// Runs the settled lane and the walking lane on the same takes, closes and opens: the first tick whose lanes
    /// differ, and how many stacks the settled walk skipped over the run
    fn first_difference(seed: u32, ticks: i64, sparse: bool) -> (Option<String>, usize) {
        let mut next = random(seed);
        let args = random_args(&mut next);
        let rebuilt = || SharedLaneArgs { feeders: args.feeders.clone(), cuts_tiles: args.cuts_tiles.clone(), ..args };
        let mut settled = SharedLane::new(rebuilt());
        let mut walking = full_walk(|| SharedLane::new(rebuilt()));
        let shapes: Vec<(f64, f64, f64, f64)> = (0..1 + (next() * 4.0) as usize)
            .map(|_| {
                let edge = 1.0 + (next() * args.length_tiles).floor();
                let length = edge.min(1.0 + (next() * 2.0).floor());
                ((edge * 256.0).round(), (length * 256.0).round(), 0.05 + next() * 0.9, 1.0 + (next() * 16.0).floor())
            })
            .collect();
        let mut last = [vec![f64::NEG_INFINITY; shapes.len()], vec![f64::NEG_INFINITY; shapes.len()]];
        let mut closed = false;
        let mut skipped = 0;
        for tick in 1..=ticks {
            let draws: Vec<bool> = shapes.iter().map(|s| next() < s.2).collect();
            let toggle = next() < 0.01;
            for (at, lane) in [&mut settled, &mut walking].into_iter().enumerate() {
                let mut turn = || {
                    for (index, &(edge, length, _, capacity)) in shapes.iter().enumerate() {
                        if draws[index] {
                            reach_take(lane, edge, length, &mut last[at][index], tick, capacity);
                        } else if !sparse {
                            reach_peek(lane, edge, length, tick);
                        }
                    }
                    if toggle {
                        if closed { lane.open_entry(tick) } else { lane.close_entry(tick) }
                    }
                };
                if at == 1 { full_walk(turn) } else { turn() }
            }
            if toggle {
                closed = !closed;
            }
            if !sparse || tick % 37 == 0 {
                settled.advance_to(tick);
                full_walk(|| walking.advance_to(tick));
                skipped += settled.settled.0;
                if settled != walking || last[0] != last[1] {
                    return (Some(format!("seed {seed}, tick {tick}: {settled:?} against {walking:?}")), skipped);
                }
            }
        }
        (None, skipped)
    }

    fn settled_against_walking(seeds: std::ops::Range<u32>, sparse: bool) {
        let mut skipped = 0;
        let differences: Vec<String> = seeds
            .filter_map(|seed| {
                let (difference, s) = first_difference(seed, 1500, sparse);
                skipped += s;
                difference
            })
            .collect();
        assert!(differences.is_empty(), "{} lanes differ; the first: {}", differences.len(), differences[0]);
        // the comparison is not empty: the settled walk did skip stacks
        assert!(skipped > 0);
    }

    #[test]
    fn settled_head_moves_every_stack_as_the_walk_of_every_stack_does() {
        settled_against_walking(1..301, false);
    }

    #[test]
    fn settled_head_holds_where_the_lane_catches_up_over_several_ticks() {
        settled_against_walking(1001..1151, true);
    }

    /// The walk by single stacks (the limit carried from each stack's new x), kept for the test below
    fn move_stacks_carried(lane: &mut SharedLane) -> bool {
        let mut moved = false;
        let mut settled = lane.settled.0;
        if settled < lane.stacks.len() {
            let speed = lane.speed;
            let mut limit = if settled == 0 { lane.end } else { lane.stacks[settled - 1].0 - STACK_SPACING };
            for (index, stack) in lane.stacks.iter_mut().enumerate().skip(settled) {
                let old = stack.0;
                let x = libm::fmaximum(old, libm::fminimum(old + speed, limit));
                if x != old {
                    moved = true;
                }
                stack.0 = x;
                if index == settled && x >= limit {
                    settled += 1;
                }
                limit = x - STACK_SPACING;
            }
        }
        lane.settled = SettledHead(settled);
        moved
    }

    /// The walk by runs of whole steps against the walk by single stacks, bit for bit (every x, the settled head, `moved`), on
    /// 40,000 random lanes: whole and part speeds, ends and positions, gaps at, over and under the spacing, stacks past
    /// the end, zeros of both signs, from a random settled head; and from the head against the reference walk
    #[test]
    fn the_walk_by_runs_is_the_carried_walk_bit_for_bit() {
        let mut next = random(20261204);
        let mut runs_seen = 0;
        for case in 0..40_000 {
            let mut lane = SharedLane::new(args(60.0, false, 4.0));
            let whole = case % 2 == 0;
            let value = |next: &mut dyn FnMut() -> f64, scale: f64| if whole { (next() * scale).floor() } else { next() * scale };
            lane.speed = if case % 7 == 0 { 0.0 } else { value(&mut next, 40.0) };
            lane.end = value(&mut next, 4000.0);
            let n = (next() * 80.0) as usize;
            let mut x = lane.end + value(&mut next, 200.0) - 100.0;
            lane.stacks = (0..n)
                .map(|_| {
                    let stack = (x, 1.0);
                    let shape = next();
                    x -= if shape < 0.5 { STACK_SPACING } else if shape < 0.8 { STACK_SPACING + value(&mut next, 300.0) } else { value(&mut next, 64.0) };
                    if next() < 0.02 {
                        x = if next() < 0.5 { 0.0 } else { -0.0 };
                    }
                    stack
                })
                .collect();
            lane.settled = SettledHead((next() * (n as f64 + 1.0)) as usize);
            let mut by_runs = lane.clone();
            let mut carried = lane.clone();
            let moved = by_runs.move_stacks();
            let moved_carried = move_stacks_carried(&mut carried);
            let bits = |l: &SharedLane| l.stacks.iter().map(|s| (s.0.to_bits(), s.1.to_bits())).collect::<Vec<_>>();
            assert_eq!((bits(&by_runs), by_runs.settled.0, moved), (bits(&carried), carried.settled.0, moved_carried), "case {case}");
            runs_seen += by_runs.stacks.iter().zip(&lane.stacks).filter(|(a, b)| a.0.to_bits() == (b.0 + lane.speed).to_bits()).count();
            // from the head: the reference walk of every stack
            lane.settled = SettledHead(0);
            let mut from_head = lane.clone();
            let mut reference = lane.clone();
            let moved = from_head.move_stacks();
            let moved_reference = reference.move_stacks_reference();
            assert_eq!((bits(&from_head), from_head.settled.0, moved), (bits(&reference), reference.settled.0, moved_reference), "case {case} from the head");
        }
        // the runs were walked: many stacks moved their whole step
        assert!(runs_seen > 100_000, "{runs_seen}");
    }

    /// The reach found by halving is the scan's on 450 random lanes taken from for 1,500 ticks: at every tick, for each
    /// reach of the lane and for a random edge and length (part tiles, past the lane's end, of no length), before the takes
    #[test]
    fn the_reach_by_halving_is_the_scans() {
        let mut asked = 0;
        for seed in 1..451 {
            let mut next = random(seed);
            let args = random_args(&mut next);
            let mut lane = SharedLane::new(SharedLaneArgs { feeders: args.feeders.clone(), cuts_tiles: args.cuts_tiles.clone(), ..args });
            let shapes: Vec<(f64, f64, f64)> = (0..1 + (next() * 4.0) as usize)
                .map(|_| {
                    let edge = 1.0 + (next() * args.length_tiles).floor();
                    let length = edge.min(1.0 + (next() * 2.0).floor());
                    ((edge * 256.0).round(), (length * 256.0).round(), 0.05 + next() * 0.9)
                })
                .collect();
            let mut last = vec![f64::NEG_INFINITY; shapes.len()];
            for tick in 1..=1500 {
                lane.advance_to(tick);
                let free = ((next() * (args.length_tiles + 2.0)) * 256.0, (next() * 3.0 - 0.5).floor() * 128.0);
                for &(edge, length) in shapes.iter().map(|s| (s.0, s.1)).collect::<Vec<_>>().iter().chain([free].iter()) {
                    assert_eq!(lane.reachable(edge, length), lane.reachable_by_scan(edge, length), "seed {seed}, tick {tick}, edge {edge}, length {length}");
                    asked += lane.stacks.len();
                }
                for (index, &(edge, length, p)) in shapes.iter().enumerate() {
                    if next() < p {
                        reach_take(&mut lane, edge, length, &mut last[index], tick, 4.0);
                    }
                }
            }
        }
        assert!(asked > 100_000);
    }
}
