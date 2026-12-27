//! How a lane moves that has two stacks nearer than GAP, as close-stacks.ts: the near gaps widen back to GAP, the front one first, by
//! at most a step a tick for all of them together, even where a stack goes back for that. Recorded in
//! clock-generator/tests/game/mechanics/belt-drop-timing (README.md, "Stacks closer than a stack's room"). The game holds a lane as
//! several pieces where it takes drops or side loads (split_places.rs); each piece moves on its own, its front stack up to GAP behind the
//! last one ahead. A lane without places in `Ends::splits` moves line by line, where no stack goes back: one whose places are not
//! known, and one that ends at a splitter, since no recording shows near stacks behind a head that waits there.
//! The lanes that may have a near gap stand in a list (`Ends::near`), so that every other lane costs nothing in a tick.

use super::*;

/// Moves the stacks of one piece of a lane by a tick, as `movedPiece` of close-stacks.ts. The front goes `step`, but not past `least`.
///
/// The piece falls into groups with a gap above GAP between them. While the front of a group moves, near gaps widen by at most its way:
/// the stacks behind them fall back, up to the next such gap. Once it stands, they widen for the rest of the step, by no more than the
/// gaps above GAP further back can still close: the stacks between go back. Without such a gap near stacks stay as they are.
pub(super) fn move_piece(stacks: &mut [JoinStack], step: i64, least: Option<i64>) {
    // what the near gaps of the whole piece may still widen in this tick, the front one first
    let mut widening = step;
    // what the gaps above GAP behind the group can close
    let mut spare: i64 = stacks.windows(2).map(|w| (w[1].position - w[0].position - GAP).max(0)).sum();
    // the gap before the group, as it was
    let (mut front, mut gap_ahead) = (0, 0);
    while front < stacks.len() {
        let mut next = front + 1;
        while next < stacks.len() && stacks[next].position - stacks[next - 1].position <= GAP {
            next += 1;
        }
        let gap_behind = if next < stacks.len() { stacks[next].position - stacks[next - 1].position } else { 0 };
        let place = stacks[front].position;
        let to = if front == 0 {
            least.map_or(place - step, |least| (place - step).max(least).min(place))
        } else {
            spare -= gap_ahead - GAP;
            (place - step).max(stacks[front - 1].position + GAP)
        };
        // a group behind one that goes back can be pushed back too
        let (way, back) = ((place - to).max(0), (to - place).max(0));
        let while_moving = widening.min(way);
        let once_standing = (widening - while_moving).min(step - way).min((spare - while_moving - back).max(0));
        let mut left = while_moving + once_standing;
        let mut before = place;
        stacks[front].position = to;
        for i in front + 1..next {
            let gap = stacks[i].position - before;
            let wider = left.min(GAP - gap);
            left -= wider;
            widening -= wider;
            before = stacks[i].position;
            stacks[i].position = stacks[i - 1].position + gap + wider;
        }
        (front, gap_ahead) = (next, gap_behind);
    }
}

/// What the front of a lane does in a tick
#[derive(Clone, Copy, PartialEq)]
enum Front {
    /// Nothing stops it before a loader
    Free,
    /// It leaves by the side load
    Leaves,
    /// It goes at most up to the lane's end
    Stops,
}

/// Whether no two of these stacks stand nearer than GAP
fn spaced(stacks: &[JoinStack]) -> bool {
    stacks.windows(2).all(|w| w[1].position - w[0].position >= GAP)
}

/// Moves a lane's stacks by a tick, one that leaves still the first; `places` cut the lane into pieces. The stacks stand at their
/// position less `travel`, and after the tick less `travel + STEP`: a piece that goes a whole step is not written. True where one moved
fn step_lane(stacks: &mut [JoinStack], travel: i64, front: Front, places: &[i64], notes: &mut Notes) -> bool {
    notes.slow.clear();
    let end = (front != Front::Free).then_some(0);
    let (mut ahead, mut at, mut moved) = (None, 0, false);
    if front == Front::Leaves {
        // up to the end the piece moves as one, then the rest of the step without the front
        at = stacks.partition_point(|s| places.first().is_none_or(|&place| s.position - travel < place));
        moved |= step_piece(&mut stacks[..at], 0, travel, notes, |own| {
            let way = own[0].position;
            move_piece(own, way, end);
            move_piece(&mut own[1..], STEP - way, end);
        });
        ahead = stacks[1..at].last().map(|s| s.position - travel - STEP);
    }
    for &next in places.iter().chain([&i64::MAX]) {
        let rest = &mut stacks[at..];
        let piece = rest.partition_point(|s| s.position - travel < next);
        let piece = &mut rest[..piece];
        let Some(first) = piece.first() else { continue };
        let least = ahead.map(|ahead| ahead + GAP).or(end);
        if least.is_none_or(|least| first.position - travel - STEP >= least) && spaced(piece) {
            moved = true;
        } else {
            moved |= step_piece(piece, at, travel, notes, |piece| move_piece(piece, STEP, least));
        }
        ahead = piece.last().map(|s| s.position - travel - STEP);
        at += piece.len();
    }
    moved
}

/// Moves one piece, whose first stack is the lane's stack `at`, by `step`, which sees where the stacks stand
fn step_piece(piece: &mut [JoinStack], at: usize, travel: i64, notes: &mut Notes, step: impl FnOnce(&mut [JoinStack])) -> bool {
    notes.before.clear();
    for s in piece.iter_mut() {
        s.position -= travel;
        notes.before.push(s.position);
    }
    step(piece);
    let mut moved = false;
    for (i, (s, &before)) in piece.iter_mut().zip(&notes.before).enumerate() {
        moved |= s.position != before;
        if s.position > before - STEP {
            notes.slow.push(at + i);
        }
        s.position += travel + STEP;
    }
    moved
}

/// What `step_lane` keeps for the caller and for itself
#[derive(Default)]
struct Notes {
    /// The stacks that went less than a step, by their place in the lane, the front one first
    slow: Vec<usize>,
    before: Vec<i64>,
}

/// The lists for one lane's move, kept for the next one
#[derive(Default)]
struct Scratch {
    /// The stacks of a lane of several lines, and the line each one comes from
    stacks: Vec<JoinStack>,
    from: Vec<usize>,
    notes: Notes,
}

std::thread_local! { static SCRATCH: std::cell::RefCell<Scratch> = std::cell::RefCell::new(Scratch::default()); }

/// A lane that may have two stacks nearer than GAP
#[derive(Debug, Clone, Copy)]
pub(crate) struct Near {
    /// Its last line, and where that stands in the order
    last: usize,
    at: usize,
    /// The front stack with which the lane was seen to stand with no way to move but the front's; None after a put on it
    stands: Option<i64>,
}

impl OutputBelt {
    /// The last line of the lane of `line`
    pub(super) fn last_line(&self, mut line: usize) -> usize {
        while let Some(next) = self.lines[line].feeds {
            line = next;
        }
        line
    }

    /// The front stack of the lane that ends with line `last`, at its way to the lane's end
    fn front_on_path(&self, last: usize) -> Option<JoinStack> {
        self.lines[last].stacks.first().or_else(|| self.stacks_before(last).next())
    }

    /// The places that cut the lane that ends with line `last` into pieces; None where they are not known
    fn places_of(&self, last: usize) -> Option<&[i64]> {
        self.ends.splits.get(last)?.as_deref()
    }

    /// A stack came onto `line` from outside its lane: when it stands nearer than GAP to another one, the lane goes onto the list
    #[inline(always)]
    pub(super) fn note_put(&mut self, line: usize) {
        if self.near_put(line) {
            self.note_near(line);
        } else if !self.ends.near.is_empty() {
            let last = self.last_line(line);
            if let Some(near) = self.near_lane(last) {
                near.stands = None;
            }
        }
    }

    /// Whether `line`, that a stack came onto, has a gap below GAP in it or to the next stack of its lane. A splitter can put a stack up
    /// to a step past the end of its output line, where it stands until that line moves
    #[inline(always)]
    fn near_put(&self, line: usize) -> bool {
        let l = &self.lines[line];
        let (Some(first), Some(last)) = (l.stacks.first(), l.stacks.last()) else { return false };
        !l.stacks.spaced()
            || (l.feeds.is_some() && first.position < GAP && self.ahead_on_path(line).is_some_and(|ahead| first.position - ahead < GAP))
            || (!l.ups.is_empty() && last.position > l.length - GAP - STEP && self.stacks_before(line).next().is_some_and(|behind| behind.position - last.position < GAP))
    }

    fn near_lane(&mut self, last: usize) -> Option<&mut Near> {
        self.ends.near.iter_mut().find(|near| near.last == last)
    }

    /// Where in the order the next lane of the list stands, from `from` on
    #[inline]
    pub(super) fn next_near(&self, from: usize) -> usize {
        self.ends.near.iter().map(|near| near.at).filter(|&at| at >= from).min().unwrap_or(self.order.len())
    }

    /// The lane of `line` may have a near gap from now on
    #[cold]
    #[inline(never)]
    pub(super) fn note_near(&mut self, line: usize) {
        let last = self.last_line(line);
        if let Some(near) = self.near_lane(last) {
            near.stands = None;
        } else if self.places_of(last).is_some() {
            let at = self.order.iter().position(|&l| l == last).expect("a line of the order");
            self.ends.near.push(Near { last, at, stands: None });
        }
    }

    /// Before the first tick every lane is looked at once: a belt can be given with stacks on it
    #[inline]
    pub(super) fn look_at_all_lanes_once(&mut self) {
        if !self.ends.looked {
            self.ends.looked = true;
            for l in 0..self.lines.len() {
                if !self.lines[l].stacks.is_empty() {
                    self.note_near(l);
                }
            }
        }
    }

    /// The list holds every lane with a near gap
    #[cfg(debug_assertions)]
    pub(super) fn assert_near_lanes(&self) {
        for &l in self.order.iter().filter(|&&l| self.lines[l].feeds.is_none()) {
            let Some(places) = self.places_of(l) else { continue };
            assert!(self.ends.near.iter().any(|near| near.last == l) || self.near_on_path(l, places) == NearGap::None, "lane {l} has a near gap and is not on the list");
        }
    }

    /// The near gaps of the lane that ends with line `last`
    fn near_on_path(&self, last: usize, places: &[i64]) -> NearGap {
        let (mut line, mut before, mut offset, mut near) = (last, None, 0, NearGap::None);
        loop {
            let l = &self.lines[line];
            // a lane with a second line in-line before it moves line by line
            if l.ups.len() > 1 {
                return NearGap::None;
            }
            if let (Some(first), Some(end)) = (l.stacks.first(), l.stacks.last()) {
                let mut look = |ahead: Option<i64>, position: i64| {
                    match ahead {
                        // the lane's first stack: one past a loader's end goes back to the end when that shuts, so the next one can come near without a put
                        None if position < 0 => near = NearGap::BetweenPieces,
                        Some(ahead) if position - ahead < GAP => {
                            if !places.iter().any(|&place| ahead < place && place <= position) {
                                return true;
                            }
                            near = NearGap::BetweenPieces;
                        }
                        _ => {}
                    }
                    false
                };
                if look(before, first.position + offset) {
                    return NearGap::InPiece;
                }
                if !l.stacks.spaced() {
                    let mut ahead = first.position + offset;
                    for stack in l.stacks.iter().skip(1) {
                        let position = stack.position + offset;
                        if look(Some(ahead), position) {
                            return NearGap::InPiece;
                        }
                        ahead = position;
                    }
                }
                before = Some(end.position + offset);
            }
            offset += l.length;
            let Some(&up) = l.ups.first() else { return near };
            line = up;
        }
    }

    /// Whether a lane has to be walked tick by tick: a near gap that this or a later tick can widen. Where the front stands at a stop
    /// and no gap is above GAP, nothing on the lane moves
    pub(super) fn walks_by_tick(&self) -> bool {
        self.ends.near.iter().any(|near| {
            let l = near.last;
            self.near_on_path(l, self.places_of(l).expect("a lane of the list")) != NearGap::None && !(self.lines[l].end != End::Loader && self.packed_from_front(l))
        })
    }

    fn packed_from_front(&self, last: usize) -> bool {
        let (mut line, mut limit, mut offset) = (last, 0, 0);
        loop {
            let l = &self.lines[line];
            for stack in l.stacks.iter() {
                if stack.position + offset > limit {
                    return false;
                }
                limit = stack.position + offset + GAP;
            }
            offset += l.length;
            let Some(&up) = l.ups.first() else { return true };
            line = up;
        }
    }

    /// Moves the lane that ends with line `last`, of the list, where a piece of it has a near gap; else false, and it moves line by line.
    /// A lane without a near gap leaves the list: no movement makes one, only a put (`note_put`) or another end.
    #[inline(never)]
    pub(super) fn move_close_path(&mut self, last: usize) -> bool {
        let front = self.lines[last].stacks.first().filter(|front| front.position == 0).map(|front| front.id);
        match self.near_lane(last) {
            None => return false,
            Some(near) if front.is_some() && front == near.stands => return false,
            _ => {}
        }
        // no recording shows a near stack behind one that a loader takes: from where it can be taken in this tick, also by a loader that opens,
        // the lane moves line by line
        if matches!(self.lines[last].end, End::Loader | End::Opening) && self.front_on_path(last).is_some_and(|front| front.position < LOADER_TAKE_POSITION + STEP) {
            return false;
        }
        let splits = std::sync::Arc::clone(&self.ends.splits);
        let places = splits[last].as_deref().expect("a lane of the list");
        if !self.unlike_line_by_line(last, places) {
            return false;
        }
        match self.near_on_path(last, places) {
            NearGap::InPiece => {}
            NearGap::BetweenPieces => return false,
            NearGap::None => {
                self.ends.near.retain(|near| near.last != last);
                return false;
            }
        }
        // a full lane whose front cannot leave stands either way
        let line = &self.lines[last];
        if line.side.is_none() && line.end != End::Loader && self.packed_from_front(last) {
            self.note_stands(last, front);
            return false;
        }
        SCRATCH.with_borrow_mut(|scratch| self.move_path(last, places, scratch))
    }

    fn note_stands(&mut self, last: usize, front: Option<i64>) {
        if let Some(near) = self.near_lane(last) {
            near.stands = front;
        }
    }

    /// Whether this tick can move the lane otherwise than line by line, found in one pass and without a try of the side load.
    /// Behind a front that goes a whole step both give a stack what the one ahead goes, less what the near gap between them lacks, unless
    /// near gaps before a wide one have used up the step for the near gaps behind it. A front at a side load goes or stays: without a
    /// wide gap nothing behind it moves when it stays, and the rest goes a whole step when it goes.
    fn unlike_line_by_line(&mut self, last: usize, places: &[i64]) -> bool {
        let line = &self.lines[last];
        let Some(front) = line.stacks.first() else { return true };
        let free = front.position >= STEP;
        let waits = !free && front.position == 0 && line.side.is_some();
        if !(free || waits) {
            return true;
        }
        let (mut lacks, mut behind_wide) = (0, false);
        let (mut at, mut offset, mut before) = (last, 0, front.position - GAP);
        loop {
            let l = &self.lines[at];
            for stack in l.stacks.iter() {
                let position = stack.position + offset;
                let gap = position - before;
                before = position;
                if gap > GAP {
                    if waits || !places.is_empty() {
                        return true;
                    }
                    behind_wide = lacks > 0;
                } else if gap < GAP {
                    lacks += GAP - gap;
                    if behind_wide && lacks > STEP {
                        return true;
                    }
                }
                // it would come to the end in the same tick, as the front did
                if waits && stack.id != front.id && position < STEP {
                    return true;
                }
            }
            offset += l.length;
            if l.ups.len() > 1 {
                return true;
            }
            let Some(&up) = l.ups.first() else { break };
            at = up;
        }
        if lacks == 0 {
            self.ends.near.retain(|near| near.last != last);
        }
        if waits {
            self.note_stands(last, Some(front.id));
        }
        #[cfg(debug_assertions)]
        self.assert_like_line_by_line(last, places, usize::from(waits));
        false
    }

    #[cfg(debug_assertions)]
    fn assert_like_line_by_line(&self, last: usize, places: &[i64], gone: usize) {
        let mut stacks: Vec<_> = self.lines[last].stacks.iter().chain(self.stacks_before(last)).collect();
        let before: Vec<i64> = stacks.iter().map(|s| s.position).collect();
        let line_by_line = line_by_line(&before[gone..], None);
        step_lane(&mut stacks, 0, if gone > 0 { Front::Leaves } else { Front::Free }, places, &mut Notes::default());
        assert!(stacks[gone..].iter().map(|s| s.position - STEP).eq(line_by_line.iter().copied()), "{before:?}, places {places:?}: {stacks:?} is not {line_by_line:?}");
        assert!(gone == 0 || line_by_line_stands(&before), "{before:?} does not stand");
    }

    fn move_path(&mut self, last: usize, places: &[i64], Scratch { stacks: list, from, notes }: &mut Scratch) -> bool {
        let receiver = self.lines[last].side.map(|(receiver, _)| receiver);
        // a lane that leads back onto itself moves line by line
        let mut at = Some(last);
        while let Some(line) = at {
            if receiver == Some(line) {
                return false;
            }
            at = self.lines[line].ups.first().copied();
        }
        let head = self.front_on_path(last).expect("a near gap has two stacks");
        if head.position < 0 {
            return false;
        }
        let front = if self.lines[last].end == End::Loader {
            Front::Free
        } else if receiver.is_some() && head.position < STEP && self.land(last, head) {
            Front::Leaves
        } else if self.packed_from_front(last) {
            // every stack stands; the movement line by line also notes the holds
            return false;
        } else {
            Front::Stops
        };
        // a lane of one line moves where it stands, one of several in a list
        let one_line = self.lines[last].ups.is_empty();
        let (mut stacks, travel) = if one_line {
            self.lines[last].stacks.take_stored()
        } else {
            self.list_path(last, list, from);
            (std::mem::take(list), 0)
        };
        let moved = step_lane(&mut stacks, travel, front, places, notes);
        let travel = travel + STEP;
        let gone = usize::from(front == Front::Leaves);
        self.resting &= gone == 0 && !moved;
        let slow = notes.slow.iter().copied().skip_while(|&i| i < gone);
        if one_line {
            slow.for_each(|i| self.note_hold(last, stacks[i].id));
            stacks.drain(..gone);
            self.lines[last].stacks.put_stored(stacks, travel);
        } else {
            self.write_path(last, &stacks, gone, slow, from);
            *list = stacks;
        }
        // seen here, a lane whose near gaps are gone is not looked at in the next tick
        if self.near_on_path(last, places) == NearGap::None {
            self.ends.near.retain(|near| near.last != last);
        }
        true
    }

    /// The stacks of the lane that ends with line `last`, at their way to its end, and the line of each
    fn list_path(&self, last: usize, stacks: &mut Vec<JoinStack>, from: &mut Vec<usize>) {
        stacks.clear();
        from.clear();
        let (mut at, mut offset) = (Some(last), 0);
        while let Some(line) = at {
            let l = &self.lines[line];
            stacks.extend(l.stacks.iter().map(|s| JoinStack { position: s.position + offset, ..s }));
            from.resize(stacks.len(), line);
            offset += l.length;
            at = l.ups.first().copied();
        }
    }

    /// Puts the list of `list_path` back after `step_lane`, without the first `gone`; `slow` are those that went less than a step
    fn write_path(&mut self, last: usize, stacks: &[JoinStack], gone: usize, slow: impl Iterator<Item = usize>, from: &[usize]) {
        let mut slow = slow.peekable();
        let (mut line, mut start, mut i) = (last, STEP, gone);
        loop {
            let up = self.lines[line].ups.first().copied();
            let end = if up.is_some() { start + self.lines[line].length } else { i64::MAX };
            let first = i;
            i += stacks[i..].partition_point(|s| s.position < end);
            while let Some(k) = slow.next_if(|&k| k < i) {
                if from[k] == line { self.note_hold(line, stacks[k].id) } else { self.note_slow(stacks[k].id) }
            }
            self.lines[line].stacks.write_over(stacks[first..i].iter().map(|s| JoinStack { position: s.position - start, ..*s }));
            start = end;
            let Some(up) = up else { break };
            line = up;
        }
    }

    /// Whether a drop waits for a stack that stands within GAP of the end of its way on, line `last`: at a dead end and a splitter always;
    /// at a side load only while the receiving lane is empty, on a lane that widens near gaps. Recorded beside a receiving lane that had
    /// never held a stack; what one does that has run empty again is not recorded.
    pub(super) fn waits_near_end(&self, last: usize) -> bool {
        let Some((receiver, _)) = self.lines[last].side else { return true };
        if self.places_of(last).is_none() {
            return true;
        }
        // from the receiver on, not back from its last line: another line can feed the same one
        !std::iter::successors(self.lines[receiver].feeds, |&l| self.lines[l].feeds).any(|l| self.holds_a_stack(l)) && !self.holds_a_stack_up_to(receiver)
    }

    /// Whether a stack stands on `line` or was put on it in this tick
    fn holds_a_stack(&self, line: usize) -> bool {
        !self.lines[line].stacks.is_empty() || self.put.iter().any(|p| p.0 == line)
    }

    /// The same for `line` and every line that leads to it in-line
    fn holds_a_stack_up_to(&self, line: usize) -> bool {
        self.holds_a_stack(line) || self.lines[line].ups.iter().any(|&up| self.holds_a_stack_up_to(up))
    }
}

/// Where a lane has a gap below GAP
#[derive(Debug, Clone, Copy, PartialEq)]
enum NearGap {
    None,
    /// Only between two pieces, or one can come without a put
    BetweenPieces,
    InPiece,
}

/// Every stack goes a step, or up to GAP behind the one ahead, never back
#[cfg(debug_assertions)]
fn line_by_line(places: &[i64], mut limit: Option<i64>) -> Vec<i64> {
    places.iter().map(|&place| {
        let to = limit.map_or(place - STEP, |limit| place.min((place - STEP).max(limit)));
        limit = Some(to + GAP);
        to
    }).collect()
}

#[cfg(debug_assertions)]
fn line_by_line_stands(places: &[i64]) -> bool {
    line_by_line(places, Some(0)) == places
}

#[cfg(test)]
mod tests {
    use super::*;

    fn after(places: &[i64], front: Front, cuts: &[i64]) -> Vec<i64> {
        let [near, far] = [0, 1000].map(|travel| {
            let mut stacks: Vec<_> = places.iter().enumerate().map(|(i, &position)| JoinStack { id: i as i64, position: position + travel }).collect();
            let mut notes = Notes::default();
            let moved = step_lane(&mut stacks, travel, front, cuts, &mut notes);
            let to: Vec<_> = stacks.iter().map(|s| s.position - travel - STEP).collect();
            assert_eq!(moved, to != places);
            assert!(notes.slow.iter().copied().eq((0..to.len()).filter(|&i| to[i] > places[i] - STEP)));
            to[usize::from(front == Front::Leaves)..].to_vec()
        });
        assert_eq!(near, far);
        near
    }

    /// The rule of clock-generator/tests/game/mechanics/belt-drop-timing/lane.ts (`movedAtEnd`), which its tests hold against the recordings
    #[test]
    fn near_stacks_widen_behind_a_front_that_leaves_or_stops() {
        assert_eq!(after(&[21, 53], Front::Leaves, &[]), [42]);
        assert_eq!(after(&[21, 53], Front::Stops, &[]), [0, 53]);
        assert_eq!(after(&[0, 53, 200], Front::Stops, &[]), [0, 64, 168]);
        // no gap is above GAP, so nothing moves
        assert_eq!(after(&[0, 53, 100], Front::Stops, &[]), [0, 53, 100]);
        assert_eq!(after(&[100, 140, 300], Front::Free, &[]), [68, 132, 268]);
    }

    /// Recorded on turbo belts that the game held as one line: more than one gap above GAP closes for the near one before them
    #[test]
    fn every_wide_gap_further_back_can_pay_for_a_near_one() {
        assert_eq!(after(&[0, 64, 113, 178, 564], Front::Stops, &[]), [0, 64, 128, 192, 532]);
        assert_eq!(after(&[0, 64, 128, 192, 230, 305, 682, 754], Front::Stops, &[]), [0, 64, 128, 192, 256, 320, 650, 722]);
        assert_eq!(after(&[0, 64, 128, 192, 201, 287, 522], Front::Stops, &[]), [0, 64, 128, 192, 233, 297, 490]);
    }

    /// No more than the gaps further back close
    #[test]
    fn a_near_gap_widens_by_what_closes() {
        assert_eq!(after(&[0, 66, 107], Front::Stops, &[]), [0, 64, 107]);
        assert_eq!(after(&[0, 40, 120], Front::Stops, &[]), [0, 56, 120]);
    }

    #[test]
    fn near_stacks_widen_only_within_a_piece() {
        assert_eq!(after(&[0, 53, 200], Front::Stops, &[40]), [0, 53, 168]);
        assert_eq!(after(&[200, 240, 400], Front::Stops, &[220]), [168, 232, 368]);
    }

    /// No stack before the first place: the next piece goes as the front one
    #[test]
    fn a_lane_whose_first_piece_is_empty_moves() {
        for front in [Front::Free, Front::Stops] {
            assert_eq!(after(&[], front, &[128]), [0; 0]);
            assert_eq!(after(&[200, 240], front, &[128]), [168, 232]);
        }
    }
}
