//! A splitter with priorities (join-model.ts `handOver`, `leftForOther`, `cutBefore`; recorded in
//! clock-generator/tests/game/mechanics/splitter): which output a head goes onto, when it waits at 0 although the other
//! output has room, and which stacks behind it count for that.

use super::*;

/// `JoinLine::cut` where every stack before the splitter counts
pub(crate) const NO_CUT: i64 = i64::MAX;

const BELT: i64 = 256;
const TURN_INNER: i64 = 106;
const TURN_OUTER: i64 = 295;
/// An underground end, half a tile
const END: i64 = 128;
/// join-rules.ts `SIDE_LOAD_POINT`: only a side load onto an underground entrance has this point
const ENTRANCE_POINT: i64 = 60;

#[derive(Clone, Copy, PartialEq)]
enum Touch {
    SideLoad,
    Drop,
}

/// join-model.ts `tilesToCut`: how many tiles nearer to a splitter than the touched one the game cuts a lane, `behind` the lengths
/// of the lines after it, the nearest last: one after a side load, two after a drop. The other numbers are for the forms in which a
/// recording shows another place (clock-generator/tests/game/mechanics/splitter/cut-places.json); a form that no recording shows
/// has the one or two tiles. On an underground entrance: 0, the end of the entrance, before its tunnel.
fn tiles_to_cut(by: Touch, entrance: bool, touched: i64, behind: &[i64]) -> usize {
    if entrance {
        // where a config states the tunnel's half of the tile by itself, the line after it goes on to the next place it names: the
        // tunnel is known only where that is short
        let tunnel = match *behind {
            [] | [END] => None,
            [.., long, END] if long > 2 * BELT => None,
            [.., tunnel, END] | [.., tunnel] => Some(tunnel),
        };
        match (by, tunnel) {
            (Touch::SideLoad, Some(BELT)) => return 2,
            (Touch::Drop, Some(tunnel)) if tunnel <= 2 * BELT => return 3,
            // tunnels of 5 and of 10 free tiles are not recorded
            (_, Some(tunnel)) if tunnel == 6 * BELT || tunnel == 11 * BELT => {}
            _ => return 0,
        }
    }
    match (by, behind) {
        (Touch::SideLoad, [.., TURN_OUTER, TURN_INNER]) => 1,
        (Touch::SideLoad, [.., TURN_INNER] | [.., BELT, TURN_INNER, BELT]) => 2,
        (Touch::SideLoad, _) => 1,
        (Touch::Drop, [.., tunnel, END]) if *tunnel == 4 * BELT => 1,
        (Touch::Drop, [.., tunnel, END]) if *tunnel == 2 * BELT => 3,
        (Touch::Drop, [.., BELT, TURN_INNER, BELT] | [.., END, TURN_OUTER, TURN_INNER] | [.., END, TURN_INNER, TURN_OUTER]) => 3,
        (Touch::Drop, [.., BELT, BELT, TURN_INNER]) if touched == TURN_OUTER => 3,
        (Touch::Drop, _) => 2,
    }
}

/// join-model.ts `cutBefore`: where the stacks before a splitter's input line stop to count for its head, in that line's
/// positions. Each side load and each inserter's drop cuts the lane `tiles_to_cut` tiles nearer to the splitter; the nearest cut
/// holds. From the lane's start on, a drop that lies before the cut of an earlier touch makes no cut of its own, nor does a side
/// load that lies before the cut of an earlier drop; on one tile the side load comes first. The game makes a cut some time after
/// the first stack comes onto the tile, the model has it from the start. `entrances`: the lines that end with the whole tile of an
/// underground entrance that takes a drop.
pub(crate) fn cut_before(lines: &[JoinLine], drops: &[(i64, usize, i64)], entrances: &[usize], input: usize) -> i64 {
    // the downstream edges of the tiles from the input line back, and the lengths of the lines
    let (mut edges, mut behind): (Vec<i64>, Vec<i64>) = (vec![], vec![]);
    let mut touches: Vec<(Touch, i64, i64)> = vec![];
    let mut offset = lines[input].length;
    let pass = |edges: &mut Vec<i64>, behind: &mut Vec<i64>, offset: &mut i64, length: i64| {
        let tiles = if length > TURN_OUTER { (length + BELT - 1) / BELT } else { 1 };
        edges.extend((0..tiles).map(|tile| *offset + tile * BELT));
        behind.push(length);
        *offset += length;
    };
    let mut next = input;
    while let Some(&l) = lines[next].ups.first() {
        let line = &lines[l];
        // the last half of an entrance's tile is the tunnel's, as the build has it for a side load
        let half = if entrances.contains(&l) { END } else { 0 };
        if half > 0 {
            pass(&mut edges, &mut behind, &mut offset, half);
        }
        let length = line.length - half;
        let mut touch = |by: Touch, entrance: bool, tile: i64| {
            let cut = match tiles_to_cut(by, entrance, length, &behind) {
                0 => tile,
                tiles => edges.iter().rev().filter(|&&edge| edge < tile).nth(tiles - 1).copied().unwrap_or(NO_CUT),
            };
            touches.push((by, tile, cut));
        };
        for &(_, _, spot) in drops.iter().filter(|d| d.1 == l) {
            // a line that ends with an entrance's whole tile has it on its last tile; on an entrance's own line, half a tile, the spot shows it
            let entrance = if half > 0 { spot < BELT } else { length == END && spot < END / 2 };
            touch(Touch::Drop, entrance, offset + (spot - half).div_euclid(BELT) * BELT);
        }
        if !line.senders.is_empty() {
            touch(Touch::SideLoad, line.senders.iter().any(|&s| lines[s].side.is_some_and(|(_, point)| point == ENTRANCE_POINT)), offset);
        }
        pass(&mut edges, &mut behind, &mut offset, length);
        next = l;
    }
    let (mut cut, mut cut_by) = (NO_CUT, Touch::SideLoad);
    for (by, tile, at) in touches.into_iter().rev() {
        if at < cut && !(tile >= cut && (by == Touch::Drop || cut_by == Touch::Drop)) {
            (cut, cut_by) = (at, by);
        }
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

    /// The cut before a splitter input with these lines before it, the nearest first, a side load onto each line of `side_loads` and a drop onto each of `drops`
    fn cut(lengths: &[i64], side_loads: &[usize], drops: &[usize]) -> i64 {
        let mut lines = lines_of(lengths);
        for &l in side_loads {
            lines[1 + l].senders.push(0);
        }
        cut_before(&lines, &drops.iter().map(|&l| (1, 1 + l, 128)).collect::<Vec<_>>(), &[], 0)
    }

    /// A splitter input of 179 and the lines before it, the nearest first
    fn lines_of(lengths: &[i64]) -> Vec<JoinLine> {
        std::iter::once(&179).chain(lengths).enumerate()
            .map(|(l, &length)| JoinLine {
                length, feeds: l.checked_sub(1), end: End::None, side: None, splitter_input: None, cut: NO_CUT,
                ups: if l < lengths.len() { vec![l + 1] } else { vec![] }, senders: vec![], stacks: Default::default(), cap: 1,
            })
            .collect()
    }

    /// Recorded in clock-generator/tests/game/mechanics/splitter (README.md, "The cut"), by the belts between the tile and the
    /// splitter's input line; a drop with 0 belts between is not recorded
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

    /// As in clock-generator/tests/game/mechanics/splitter/cut-places.test.ts. No layout has this lane, since a tunnel needs an exit
    #[test]
    fn a_drop_on_an_entrance_right_before_the_splitter_cuts_the_lane_at_the_end_of_the_entrance() {
        assert_eq!([256, 512].map(|length| cut_before(&lines_of(&[length]), &[(1, 1, 128)], &[1], 0)), [179 + 128; 2]);
    }

    #[derive(serde::Deserialize)]
    #[serde(deny_unknown_fields)]
    struct RecordedLane {
        name: String,
        /// The lengths, the most upstream one first
        lane: Vec<i64>,
        /// The index of the line and the spot on it
        drops: Vec<(usize, i64)>,
        side_loads: Vec<usize>,
        entrances: Vec<usize>,
        /// From the end of the last line, null without a cut
        cut: Option<i64>,
    }

    /// The lanes and the game's places of clock-generator/tests/game/mechanics/splitter/cut-places.test.ts, which writes the file from
    /// the recordings
    #[test]
    fn every_recorded_lane_is_cut_where_the_game_cuts_it() {
        const FILE: &str = include_str!(concat!(env!("CARGO_MANIFEST_DIR"), "/../../../clock-generator/tests/game/mechanics/splitter/cut-places.json"));
        let recorded: Vec<RecordedLane> = serde_json::from_str(FILE).expect("the lanes");
        assert!(recorded.len() > 100, "{} lanes", recorded.len());
        for RecordedLane { name, lane, drops, side_loads, entrances, cut } in recorded {
            let line = |index: usize| lane.len() - index;
            let mut lines = lines_of(&lane.iter().rev().copied().collect::<Vec<_>>());
            for index in side_loads {
                let sender = lines.len();
                let point = if entrances.contains(&index) { ENTRANCE_POINT } else { 67 };
                lines.push(JoinLine { side: Some((line(index), point)), ups: vec![], ..lines[0].clone() });
                lines[line(index)].senders.push(sender);
            }
            let drops: Vec<_> = drops.iter().map(|&(index, spot)| (1, line(index), spot)).collect();
            assert_eq!(cut_before(&lines, &drops, &[], 0), cut.map_or(NO_CUT, |cut| 179 + cut), "{name}");
        }
    }
}
