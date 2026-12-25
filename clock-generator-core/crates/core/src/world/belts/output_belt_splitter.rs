//! A splitter with priorities (join-model.ts `handOver`, `leftForOther`, `cutBefore`; recorded in
//! clock-generator/tests/game/mechanics/splitter): which output a head goes onto, when it waits at 0 although the other
//! output has room, and which stacks behind it count for that.

use super::*;

/// `JoinLine::cut` where every stack before the splitter counts
pub(crate) const NO_CUT: i64 = i64::MAX;

/// join-model.ts `cutBefore`: where the stacks before a splitter's input line stop to count for its head, in that line's
/// positions. One line nearer than the tile of a side load (two beside the inner lane of a turn), two lines nearer than the
/// tile of an inserter's drop; the nearest one holds. The game makes a cut some time after the first stack comes onto the
/// tile, the model has it from the start. The recordings here show no drop with 0 or with 2 lines between.
/// In three forms the game cuts at another line than this: a drop on the outer lane of a turn right before the inner lane of the
/// next turn, and a drop on the tile of a side load or on the next one
/// (clock-generator/tests/game/mechanics/splitter/cut-places.test.ts).
pub(crate) fn cut_before(lines: &[JoinLine], drops: &[(i64, usize, i64)], input: usize) -> i64 {
    const TILE: i64 = 256;
    const TURN_INNER: i64 = 106;
    const TURN_OUTER: i64 = 295;
    // the downstream edges of the tiles from the input line back
    let mut edges: Vec<i64> = vec![];
    let nearer = |edges: &[i64], tile: i64, lines: usize| edges.iter().rev().filter(|&&edge| edge < tile).nth(lines - 1).copied().unwrap_or(NO_CUT);
    let (mut cut, mut offset, mut next) = (NO_CUT, lines[input].length, input);
    while let Some(&l) = lines[next].ups.first() {
        let line = &lines[l];
        let tiles = if line.length > TURN_OUTER { (line.length + TILE - 1) / TILE } else { 1 };
        edges.extend((0..tiles).map(|tile| offset + tile * TILE));
        if !line.senders.is_empty() {
            cut = cut.min(nearer(&edges, offset, if lines[next].length == TURN_INNER { 2 } else { 1 }));
        }
        for &(_, _, spot) in drops.iter().filter(|d| d.1 == l) {
            cut = cut.min(nearer(&edges, offset + spot.div_euclid(TILE) * TILE, 2));
        }
        offset += line.length;
        next = l;
    }
    cut
}

impl OutputBelt {
    /// join-model.ts `handOver`, `behind` the stacks behind the head on its line
    #[inline(never)]
    pub(super) fn hand_over(&mut self, input: usize, head: JoinStack, behind: &[JoinStack]) -> bool {
        let (s, lane) = self.lines[input].splitter_input.expect("a splitter's input");
        let splitter = &self.splitters[s];
        let priority = splitter.inputs[splitter.input_priority][lane] == input;
        let [first, second] = [splitter.output_priority, 1 - splitter.output_priority].map(|side| splitter.outputs[side][lane]);
        let whole = STEP - head.position;
        let (output, spot, left) = match self.spot_on(first, input, whole, priority) {
            Some(spot) => (first, spot, whole),
            None => {
                let Some(left) = self.left_for_other(input, head.position, behind) else { return false };
                let Some(spot) = self.spot_on(second, input, left, priority) else { return false };
                (second, spot, left)
            }
        };
        if left < whole {
            self.close_up(input, head.position, behind, left);
        }
        insert(&mut self.lines[output], JoinStack { id: head.id, position: spot });
        self.note_merge(output, head.id);
        true
    }

    /// Where an output takes a head that has `left` of its step at 0 of its input line; None without room
    fn spot_on(&self, output: usize, input: usize, left: i64, priority: bool) -> Option<i64> {
        let natural = SPLITTER_LANE_LENGTH - self.lines[input].length - left;
        let back = self.lines[output].length - 1;
        let last = match self.lines[output].stacks.last() {
            Some(l) => Some(l.position),
            None => self.ahead_on_path(output),
        };
        let spot = last.map_or(natural, |last| natural.max(last + GAP));
        if spot <= back {
            return Some(spot);
        }
        // `last! < back` in JavaScript: a null last compares as 0
        (priority && last.unwrap_or(0) < back).then_some(back)
    }

    /// Whether the output without the priority has room for a head of `input` at 0, so that a head there waits by the rule
    pub(super) fn other_has_room(&self, input: usize) -> bool {
        let (s, lane) = self.lines[input].splitter_input.expect("a splitter's input");
        let splitter = &self.splitters[s];
        self.spot_on(splitter.outputs[1 - splitter.output_priority][lane], input, STEP, splitter.inputs[splitter.input_priority][lane] == input).is_some()
    }

    /// join-model.ts `leftForOther`: what is left of the step for a head that the output with the priority has no room for,
    /// None where it waits
    fn left_for_other(&self, input: usize, from: i64, behind: &[JoinStack]) -> Option<i64> {
        let (s, lane) = self.lines[input].splitter_input.expect("a splitter's input");
        let splitter = &self.splitters[s];
        let full = splitter.outputs[splitter.output_priority][lane];
        let last = self.last_two(full);
        let with_priority = splitter.inputs[splitter.input_priority][lane];
        if with_priority != input && !closed_up(last) {
            return None;
        }
        let other = if with_priority == input { splitter.inputs[1 - splitter.input_priority][lane] } else { with_priority };
        if self.front_of(other).is_some_and(|front| front + self.lines[full].length - last[0].expect("a full output has a stack") <= STEP + GAP) {
            return Some(STEP - from);
        }
        self.left_behind(input, from, behind.iter().copied())
    }

    /// `left_for_other` by the stacks behind the head alone, `behind` those on its own line
    fn left_behind(&self, input: usize, from: i64, behind: impl Iterator<Item = JoinStack>) -> Option<i64> {
        let cut = self.lines[input].cut;
        let mut stacks = behind.chain(self.stacks_before(input)).map(|s| s.position).peekable();
        match stacks.peek() {
            None => return (cut == NO_CUT).then_some(STEP - from),
            Some(&next) if next - from <= GAP => return Some(STEP - from),
            Some(&next) if next >= cut => return None,
            Some(_) => {}
        }
        let (mut left, mut ahead) = (STEP - from, from);
        for position in stacks.take_while(|&position| position < cut) {
            left -= (position - ahead - GAP).max(0);
            ahead = position;
            if left <= 0 {
                return None;
            }
        }
        Some(left)
    }

    /// The stacks that closed up behind a head go on with it by the `left` of its step: how far each goes in this tick
    #[cold]
    fn close_up(&mut self, input: usize, from: i64, behind: &[JoinStack], left: i64) {
        let mut closing = std::mem::take(&mut self.closing);
        let (mut place, mut ahead) = (0, from);
        for s in behind.iter().copied().chain(self.stacks_before(input)).take_while(|s| s.position < self.lines[input].cut) {
            // a stack nearer than GAP keeps its distance
            place += (s.position - ahead).min(GAP);
            ahead = s.position;
            closing.push((s.id, s.position - place + left));
        }
        self.closing = closing;
    }

    /// How far a stack goes in this tick where it closed up behind a splitter's head that went over
    #[cold]
    pub(super) fn closing_way(&self, id: i64) -> Option<i64> {
        self.closing.iter().find(|c| c.0 == id).map(|c| c.1)
    }

    /// The stacks on the lines before a line, front first, in its positions
    fn stacks_before(&self, line: usize) -> impl Iterator<Item = JoinStack> + '_ {
        let up = move |l: usize, offset: i64| self.lines[l].ups.first().map(|&up| (up, offset + self.lines[l].length));
        std::iter::successors(up(line, 0), move |&(l, offset)| up(l, offset))
            .flat_map(move |(l, offset)| self.lines[l].stacks.iter().map(move |s| JoinStack { id: s.id, position: s.position + offset }))
    }

    /// The front stack of an input and of the lines before it, in the input line's positions
    fn front_of(&self, input: usize) -> Option<i64> {
        self.lines[input].stacks.first().or_else(|| self.stacks_before(input).next()).map(|s| s.position)
    }

    /// The last two stacks on an output and the lines after it, the last one first, in the output's positions
    fn last_two(&self, output: usize) -> [Option<i64>; 2] {
        let mut last = [None; 2];
        let (mut found, mut offset, mut at) = (0, 0, Some(output));
        while let Some(l) = at {
            for i in (0..self.lines[l].stacks.len()).rev().take(2 - found) {
                last[found] = self.lines[l].stacks.get(i).map(|s| s.position + offset);
                found += 1;
            }
            if found == 2 {
                break;
            }
            at = self.lines[l].feeds;
            offset -= at.map_or(0, |next| self.lines[next].length);
        }
        last
    }

    /// Whether a head at 0 waits, though the output without the priority has room, where the one with the priority, `full`,
    /// has none in the ticks of `span`; `last` where its last stack is after the first of them, `open` whether that stack is
    /// more than GAP behind the next one. The other input's front stack comes nearer by at most a step a tick, which bounds
    /// the span. The stacks behind need no bound: they let the head go only in a tick in which the next one stands or has
    /// less than a step to go, and no span goes on into such a tick (`Shift::plan`).
    pub(super) fn waits_through(&self, input: usize, full: usize, other: usize, last: i64, open: bool, span: &mut i64) -> bool {
        if open {
            return true;
        }
        if let Some(front) = self.front_of(other) {
            let ticks = (front + self.lines[full].length - last - STEP - GAP - 1).div_euclid(STEP);
            if ticks < 1 {
                return false;
            }
            *span = (*span).min(ticks);
        }
        self.left_behind(input, 0, self.lines[input].stacks.iter().skip(1)).is_none()
    }
}

fn closed_up(last: [Option<i64>; 2]) -> bool {
    matches!(last, [Some(last), Some(ahead)] if last - ahead <= GAP)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A splitter input of 179 and the lines before it, the nearest first, with a side load onto each line of `side_loads`
    fn cut(lengths: &[i64], side_loads: &[usize], drops: &[usize]) -> i64 {
        let mut lines: Vec<JoinLine> = std::iter::once(&179).chain(lengths).enumerate()
            .map(|(l, &length)| JoinLine {
                length, feeds: l.checked_sub(1), end: End::None, side: None, splitter_input: None, cut: NO_CUT,
                ups: if l < lengths.len() { vec![l + 1] } else { vec![] }, senders: vec![], stacks: Default::default(), cap: 1,
            })
            .collect();
        for &l in side_loads {
            lines[1 + l].senders.push(0);
        }
        cut_before(&lines, &drops.iter().map(|&l| (1, 1 + l, 128)).collect::<Vec<_>>(), 0)
    }

    /// Recorded in clock-generator/tests/game/mechanics/splitter (README.md, "The cut"), by the belts between the tile and the
    /// splitter's input line; the recordings here show no drop with 0 or with 2 belts between
    #[test]
    fn a_side_load_or_a_drop_cuts_the_lane_before_a_splitter_where_belts_lie_between() {
        const BELTS: [i64; 6] = [256; 6];
        assert_eq!(cut(&BELTS, &[], &[]), NO_CUT);
        assert_eq!([0, 1, 2, 3, 5].map(|between| cut(&BELTS, &[between], &[])), [NO_CUT, 179, 435, 691, 1203]);
        assert_eq!([0, 1, 2, 3, 4].map(|between| cut(&BELTS, &[], &[between])), [NO_CUT, NO_CUT, 179, 435, 691]);
        // beside a turn's inner lane one belt further, beside its outer lane not
        assert_eq!([106, 295].map(|turn| cut(&[256, turn, 256], &[2], &[])), [179, 435]);
        assert_eq!(cut(&BELTS, &[2, 5], &[4]), 435);
    }

    /// The game cuts these three lanes at another line, 256, 768 and 768 before the input line's start; the model as join-model.ts
    /// (clock-generator/tests/game/mechanics/splitter/cut-places.test.ts)
    #[test]
    fn three_lanes_are_cut_where_the_join_model_cuts_them_and_not_where_the_game_does() {
        assert_eq!(cut(&[256, 256, 256, 106, 295, 256, 256, 256], &[], &[4]), 179 + 512);
        assert_eq!(cut(&[256; 8], &[4], &[3]), 179 + 256);
        assert_eq!(cut(&[256; 8], &[4], &[4]), 179 + 512);
    }
}
