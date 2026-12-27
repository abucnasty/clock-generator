//! A drop from beside or from upstream onto an underground entrance that the game holds apart from its tunnel (`Ends::apart`): the rule
//! for two lines. Its spot is the edge, where the entrance's own half ends and its tunnel starts. A stack lands exactly there or the hand
//! waits. Compared with every recorded tick of such drops in clock-generator/tests/game/mechanics/belt-drop-timing
//! (two-line-ticks.test.ts). In the game the split comes some time after the first drop, here the entrance is apart from the start.

use super::*;
use crate::world::belts::output_belt_hands::Settling;

/// A stack near an edge: its position on the axis of the drop's line, and its id (one of this tick's puts has the id that it gets when the
/// belt next moves)
type NearStack = (i64, i64);

impl OutputBelt {
    pub(super) fn drops_apart(&self, at: i64) -> bool {
        self.ends.apart.contains(&at)
    }

    /// Where a stack put down at the edge `spot` of `line` lands among the stacks that `counts` names by their ids, or None where the hand
    /// waits: at a stack exactly on the edge, and at one behind it that is no more than GAP from the next one ahead, or from the edge where
    /// none is ahead. The stack ahead can be nearer than GAP: the new one then stands until that gap is GAP.
    pub(super) fn landing_at_edge(&self, line: usize, spot: i64, counts: impl Fn(i64) -> bool) -> Option<(usize, i64)> {
        let [ahead, behind] = self.beside_edge(line, spot, counts).map(|stack| stack.map(|(position, _)| position));
        (ahead != Some(spot) && behind.is_none_or(|behind| behind - ahead.unwrap_or(spot) > GAP)).then_some((line, spot))
    }

    /// The nearest stack at or ahead of the edge on the lane's whole way on, and the nearest one behind it, which counts up to GAP away
    fn beside_edge(&self, line: usize, spot: i64, counts: impl Fn(i64) -> bool) -> [Option<NearStack>; 2] {
        let counts = &counts;
        let on = |l: usize, offset: i64| {
            let put = self.put.iter().zip(self.next_id..).filter(move |(put, _)| put.0 == l).map(|(put, id)| (put.1, id));
            self.lines[l].stacks.iter().map(|s| (s.position, s.id)).chain(put)
                .filter(move |&(_, id)| counts(id)).map(move |(position, id)| (position + offset, id))
        };
        let mut ahead = on(line, 0).filter(|&(position, _)| position <= spot).max();
        let (mut l, mut offset) = (line, 0);
        while ahead.is_none() {
            let Some(next) = self.lines[l].feeds else { break };
            offset -= self.lines[next].length;
            ahead = on(next, offset).max();
            l = next;
        }
        let mut behind = on(line, 0).filter(|&(position, _)| position > spot).min();
        let (mut l, mut offset) = (line, self.lines[line].length);
        while behind.is_none() && offset <= spot + GAP {
            let Some(&up) = self.lines[l].ups.first() else { break };
            behind = on(up, offset).min();
            offset += self.lines[up].length;
            l = up;
        }
        [ahead, behind]
    }

    /// Before a stack of drop `at` is put down at `spot` of `line`: where the evidence is recorded and the stack ahead is nearer than GAP,
    /// the new one settles behind it
    pub(super) fn note_settling(&mut self, at: i64, (line, spot): (usize, i64)) {
        if self.hands.evidence.is_none() || !self.drops_apart(at) {
            return;
        }
        if let [Some((position, ahead)), _] = self.beside_edge(line, spot, |_| true) {
            if spot - position < GAP {
                let stack = self.next_id + self.put.len() as i64;
                self.hands.evidence.as_mut().expect("recorded").settling.push(Settling { stack, ahead, line });
            }
        }
    }

    /// After a movement: a stack has settled once it stands GAP or more behind the one that was ahead, or one of the two has left the lane
    pub(super) fn end_settling(&mut self) {
        let Some(e) = self.hands.evidence.as_mut() else { return };
        if e.settling.is_empty() {
            return;
        }
        let mut settling = std::mem::take(&mut e.settling);
        settling.retain(|s| {
            let position = |id: i64| self.position_from(s.line, id);
            position(s.stack).zip(position(s.ahead)).is_some_and(|(stack, ahead)| stack - ahead < GAP)
        });
        self.hands.evidence.as_mut().expect("recorded").settling = settling;
    }

    /// The position of stack `id` on `line` or on its way on, in that line's positions
    fn position_from(&self, line: usize, id: i64) -> Option<i64> {
        let mut offset = 0;
        std::iter::successors(Some(line), |&l| self.lines[l].feeds).find_map(|l| {
            offset -= if l == line { 0 } else { self.lines[l].length };
            self.lines[l].stacks.iter().find(|s| s.id == id).map(|s| s.position + offset)
        })
    }
}
