//! Where the game splits a lane that does not end at a splitter, or None where that is not known, as split-places.ts, which has the same
//! lists. Recorded in clock-generator/tests/game/mechanics/belt-drop-timing (README.md, "Lines of any pieces: where the game splits a
//! lane"), on turbo belts. No shape is guessed: one touch whose shape is in no list makes the whole lane not known.

use super::splitter::{BELT, END, ENTRANCE_POINT, TURN_INNER, TURN_OUTER};
use super::*;

const LOADER: i64 = 128;
/// The longest pieces that were seen unsplit, in a lane with a touch (`long-stretches`, lane 1) and in one without (`utility-out`, lane 2)
const LONGEST_TOUCHED: i64 = 13_696;
const LONGEST_UNTOUCHED: i64 = 17_664;

/// A piece of a lane along the travel, or the lane's end: the words of split-places.ts
#[derive(Debug, Clone, Copy, PartialEq)]
enum Piece {
    /// A belt
    B,
    /// A turn of which this lane is the inner or the outer one
    In,
    Out,
    /// An entrance's own half and its tunnel, with so many free tiles
    I(i64),
    T(i64),
    /// An exit's half
    O,
    Loader,
    /// Behind the last piece: the lane stops or runs onto another belt from the side
    Stop,
    /// The line does not show its piece
    Unclear,
}
use Piece::*;

/// The pieces behind a touched one, and how many of them the split is behind; None without a split
type Shape = (&'static [Piece], Option<usize>);

/// Behind a belt, a turn or an exit that takes a drop
const DROP: &[Shape] = &[
    (&[B, B, B], Some(2)), (&[In, B, B, B], Some(3)), (&[B, Out, B], Some(2)), (&[B, In, B, B], Some(3)), (&[I(3), T(3)], Some(1)), (&[B, I(3), T(3)], Some(2)),
    (&[In, Out, I(10), T(10)], Some(3)), (&[Out, In, I(10), T(10)], Some(3)), (&[Out, In, I(7), T(7)], Some(3)), (&[I(1), T(1), O], Some(2)),
    (&[B, B, Loader], None), (&[B, Loader], None), (&[Loader], None), (&[B, B, Stop], None), (&[B, Stop], None), (&[Stop], None),
    (&[B, In, Stop], None), (&[B, Out, Stop], None), (&[In, Stop], None), (&[Out, Stop], None), (&[In, Out, Stop], None), (&[Out, In, Stop], None),
];
/// Behind a belt or an exit that takes a side load, and a drop too on a belt
const SIDE_LOAD: &[Shape] = &[
    (&[B, B], Some(1)), (&[In, B, B], Some(2)), (&[Out, B], Some(1)), (&[In, Out], Some(1)), (&[Out, In], Some(1)), (&[B, In, B], Some(2)),
    (&[I(1), T(1)], Some(1)), (&[I(2), T(2)], Some(1)), (&[I(6), T(6)], Some(1)), (&[I(7), T(7)], Some(1)), (&[I(8), T(8)], Some(1)), (&[I(10), T(10)], Some(1)),
    (&[B, Out, Stop], Some(1)),
    (&[B, Loader], None), (&[Loader], None), (&[B, Stop], None), (&[Stop], None), (&[B, In, Stop], None), (&[In, Stop], None),
];
/// Behind an entrance that takes a drop
const ENTRANCE_DROP: &[Shape] = &[
    (&[T(2)], Some(0)), (&[T(3)], Some(0)), (&[T(4)], Some(0)), (&[T(6)], Some(0)), (&[T(8)], Some(0)), (&[T(9)], Some(0)),
    (&[T(1), O, B], Some(2)), (&[T(0), O, B, B], Some(3)),
];
/// Behind an entrance that takes a side load
const ENTRANCE_SIDE_LOAD: &[Shape] = &[
    (&[T(1)], Some(0)), (&[T(2)], Some(0)), (&[T(3)], Some(0)), (&[T(4)], Some(0)), (&[T(7)], Some(0)), (&[T(10)], Some(0)), (&[T(0), O, B], Some(2)),
];

/// Whether an inserter's drop from beside or from upstream makes an entrance with so many free tiles stand apart from its tunnel: from the
/// shortest length on that `ENTRANCE_DROP` has with that split. For 5, 7 and 10 free tiles, and for more than 10, no drop is recorded: that
/// they split too is a conclusion, since every recorded length from the shortest on does. `split_places` does not use it and guesses none.
pub(crate) fn drop_splits_entrance(free_tiles: i64) -> bool {
    let split = |&(shape, split): &Shape| match (shape, split) {
        (&[T(free)], Some(0)) => Some(free),
        _ => None,
    };
    ENTRANCE_DROP.iter().filter_map(split).min().is_some_and(|shortest| free_tiles >= shortest)
}

/// A belt before its first tick, as the build has it
pub(crate) struct Layout<'a> {
    pub(crate) lines: &'a [JoinLine],
    pub(crate) ids: &'a [String],
    pub(crate) drops: &'a [(i64, usize, i64)],
    pub(crate) entrances: &'a [(usize, EntranceEnd)],
}

impl Layout<'_> {
    /// The index in the id that the import writes: `<entity number>/<transport line index>`. None for an id of another form
    fn transport_line(&self, l: usize) -> Option<u64> {
        let (entity, index) = self.ids[l].split_once('/')?;
        let number = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
        (number(entity) && number(index)).then(|| index.parse().ok()).flatten()
    }

    /// The free tiles of an underground whose tunnel line `l` is; the transport lines 3 and 4 are the lanes of a tunnel
    fn free_tiles(&self, l: usize) -> Option<i64> {
        let length = self.lines[l].length;
        (length % BELT == 0 && matches!(self.transport_line(l), Some(3 | 4))).then_some(length / BELT - 1)
    }

    fn marked(&self, l: usize) -> bool {
        self.entrances.iter().any(|e| e.0 == l)
    }

    /// The piece that line `lane[at]` is, `lane` the lines along the travel
    fn piece(&self, lane: &[usize], at: usize) -> Piece {
        let l = lane[at];
        let before = at.checked_sub(1).map(|at| lane[at]);
        let length = self.lines[l].length;
        if self.marked(l) {
            return Unclear;
        }
        if self.lines[l].end == End::Loader {
            return if length == LOADER { Loader } else { Unclear };
        }
        if let Some(free) = self.free_tiles(l) {
            return T(free);
        }
        match length {
            TURN_INNER => In,
            TURN_OUTER => Out,
            // without the import's index, the line behind an underground end can be a tunnel
            BELT if self.transport_line(l).is_none() && before.is_some_and(|b| self.marked(b) || self.lines[b].length == END) => Unclear,
            BELT => B,
            END => match (lane.get(at + 1).and_then(|&next| self.free_tiles(next)), before) {
                (Some(free), _) => I(free),
                (None, Some(before)) if self.free_tiles(before).is_some() => O,
                // a lane can start at an exit whose tunnel brings nothing; the transport lines 5 to 8 are a splitter's outputs
                (None, None) if matches!(self.transport_line(l), Some(1 | 2)) => O,
                _ => Unclear,
            },
            _ => Unclear,
        }
    }

    /// Whether a drop at `spot` of line `l` is at the edge of an entrance that it makes stand apart from its tunnel. A drop from downstream has
    /// its spot further up the entrance's half. Not known, so false, for an entrance that a hand-written section states: `piece` has no tunnel for it
    pub(crate) fn drops_apart(&self, l: usize, spot: i64) -> bool {
        spot == 0 && self.lines[l].feeds.is_some_and(|tunnel| matches!(self.piece(&[l, tunnel], 0), I(free) if drop_splits_entrance(free)))
    }

    fn spots(&self, l: usize) -> impl Iterator<Item = i64> + '_ {
        self.drops.iter().filter(move |d| d.1 == l).map(|d| d.2)
    }

    /// The list for line `l`, a touched `piece`; None where no list has it
    fn shapes(&self, l: usize, piece: Piece) -> Option<&'static [Shape]> {
        let (drop, side_load) = (self.spots(l).next().is_some(), !self.lines[l].senders.is_empty());
        // a half at the lane's start that takes a stack where only an entrance does is no exit
        let as_entrance = || self.spots(l).any(|spot| spot < END / 2)
            || self.lines[l].senders.iter().any(|&s| self.lines[s].side.is_some_and(|(_, point)| point == ENTRANCE_POINT));
        match (piece, drop, side_load) {
            (O, ..) if as_entrance() => None,
            (I(_), true, false) => Some(ENTRANCE_DROP),
            (I(_), false, true) => Some(ENTRANCE_SIDE_LOAD),
            (B, _, true) | (O, false, true) => Some(SIDE_LOAD),
            (B | In | Out | O, true, false) => Some(DROP),
            _ => None,
        }
    }

    /// split-places.ts `splitPlaces`: the places from the lane's end at which the game splits the lane that ends with line `last`, the
    /// nearest first, or None where they are not known. Along the travel, a touch between an earlier touch and that one's split makes none
    /// of its own. The game makes the splits some time after the latest touch, the model has them from the start.
    pub(crate) fn split_places(&self, last: usize) -> Option<Vec<i64>> {
        let (mut lane, mut total) = (vec![last], self.lines[last].length);
        let mut line = last;
        while let Some(&up) = self.lines[line].ups.first() {
            if self.lines[line].ups.len() > 1 {
                return None;
            }
            line = up;
            total += self.lines[line].length;
            lane.push(line);
        }
        lane.reverse();
        let touched = |l: usize| !self.lines[l].senders.is_empty() || self.spots(l).next().is_some();
        if !lane.iter().any(|&l| touched(l)) {
            return (total <= LONGEST_UNTOUCHED).then(Vec::new);
        }
        let mut pieces: Vec<Piece> = (0..lane.len()).map(|at| self.piece(&lane, at)).collect();
        pieces.push(Stop);
        // the place of the last split, and the index of the first line behind it
        let (mut split, mut open, mut places) = (total, 0, vec![]);
        for (at, &l) in lane.iter().enumerate().filter(|&(_, &l)| touched(l)) {
            let shapes = self.shapes(l, pieces[at])?;
            if at < open {
                continue;
            }
            let &(_, bar) = shapes.iter().find(|(shape, _)| pieces[at + 1..].starts_with(shape))?;
            let Some(bar) = bar else { continue };
            open = at + 1 + bar;
            let place = lane[open..].iter().map(|&l| self.lines[l].length).sum();
            if split - place > LONGEST_TOUCHED {
                return None;
            }
            split = place;
            places.push(place);
        }
        places.reverse();
        (split <= LONGEST_TOUCHED).then_some(places)
    }
}

#[cfg(test)]
#[path = "split_places_tests.rs"]
mod tests;
