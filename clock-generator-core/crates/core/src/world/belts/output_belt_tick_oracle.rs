//! The original one-tick movement model, kept for differential tests.

use super::*;

impl OutputBelt {
    /// `advance_tick_oracle` for the tests of the build
    pub(crate) fn advance_by_tick(&mut self, tick: i64) {
        self.advance_tick_oracle(tick);
    }

    pub(super) fn advance_tick_oracle(&mut self, tick: i64) {
        assert!(tick >= self.done, "The output belt cannot move backwards in time");
        while self.done < tick {
            self.oracle_tick();
            self.done += 1;
        }
    }

    /// JoinModel.tick with the stacks put down in tick `done`, given as put on before the next movement, and the cuts of
    /// tick `done` as its end changes: the pending changes act first (a loader change on a shut end opens it), the cuts
    /// are then the pending ones
    fn oracle_tick(&mut self) {
        for (line, end) in std::mem::take(&mut self.ends.pending) {
            let l = &mut self.lines[line];
            l.end = if end == End::Loader && l.end == End::Shut { End::Opening } else { end };
        }
        self.ends.pending = std::mem::take(&mut self.ends.cuts);
        let put = std::mem::take(&mut self.put);
        for &(line, position) in &put {
            assert!(position >= 0 && position < self.lines[line].length, "a put-on at {position} is not on line {line}");
        }
        let owners = self.hands.evidence.as_mut().map(|e| {
            e.now = self.done + 1;
            e.held_now.clear();
            std::mem::take(&mut e.put_owner)
        });
        for (k, (line, position)) in put.into_iter().enumerate() {
            let id = self.next_id;
            self.next_id += 1;
            if let Some(Some(owner)) = owners.as_ref().map(|o| o[k]) {
                self.hands.evidence.as_mut().expect("recorded").stack_of.insert(id, owner);
            }
            insert(&mut self.lines[line], JoinStack { id, position });
        }
        let mut moved = vec![];
        for k in 0..self.order.len() {
            let line = self.order[k];
            if self.lines[line].feeds.is_none() {
                moved.extend(self.oracle_move_pieces(line));
            }
            if !moved.contains(&line) {
                self.oracle_move_line(line);
            }
        }
        self.closing.clear();
        self.end_settling();
        self.trace_new_holds();
        for l in 0..self.lines.len() {
            if self.lines[l].end == End::Opening {
                let taken: Vec<i64> = self.lines[l].stacks.iter().filter(|s| s.position < LOADER_TAKE_POSITION).map(|s| s.id).collect();
                taken.into_iter().for_each(|id| self.forget(id));
                let line = &mut self.lines[l];
                line.stacks.edit(|v| v.retain(|s| s.position >= LOADER_TAKE_POSITION));
                line.end = End::Loader;
            }
        }
    }

    /// The whole lane that ends with line `last` by its pieces, where a piece has a near gap; else it moves line by line. Gives the lines it moved.
    /// It asks no list of lanes and leaves out no piece, so that it holds the movement of close_stacks.rs to the rule
    fn oracle_move_pieces(&mut self, last: usize) -> Vec<usize> {
        let Some(Some(places)) = self.ends.splits.get(last).cloned() else { return vec![] };
        let receiver = self.lines[last].side.map(|(receiver, _)| receiver);
        // every stack with its line, at its way to the lane's end
        let mut stacks: Vec<(usize, JoinStack)> = vec![];
        let (mut path, mut offset) = (vec![last], 0);
        loop {
            let line = path[path.len() - 1];
            if receiver == Some(line) || self.lines[line].ups.len() > 1 {
                return vec![];
            }
            stacks.extend(self.lines[line].stacks.iter().map(|s| (line, JoinStack { position: s.position + offset, ..s })));
            offset += self.lines[line].length;
            let Some(&up) = self.lines[line].ups.first() else { break };
            path.push(up);
        }
        let piece_of = |position: i64| places.iter().filter(|&&place| place <= position).count();
        let near = |w: &[(usize, JoinStack)]| w[1].1.position - w[0].1.position < GAP && piece_of(w[0].1.position) == piece_of(w[1].1.position);
        if !stacks.windows(2).any(near) || stacks[0].1.position < 0 {
            return vec![];
        }
        let head = stacks[0].1;
        let loader = self.lines[last].end == End::Loader;
        // a near stack behind one that the loader may take in this tick is not recorded
        if (loader || self.lines[last].end == End::Opening) && head.position < LOADER_TAKE_POSITION + STEP {
            return vec![];
        }
        let leaves = !loader && receiver.is_some() && head.position < STEP && self.land(last, head);
        if !loader && !leaves && stacks.iter().enumerate().all(|(i, s)| s.1.position <= if i == 0 { 0 } else { stacks[i - 1].1.position + GAP }) {
            return vec![];
        }
        let end = (!loader).then_some(0);
        let mut moved: Vec<JoinStack> = vec![];
        for piece in 0..=places.len() {
            let mut own: Vec<JoinStack> = stacks.iter().map(|s| s.1).filter(|s| piece_of(s.position) == piece).collect();
            if leaves && moved.is_empty() {
                close_stacks::move_piece(&mut own, head.position, end);
                close_stacks::move_piece(&mut own[1..], STEP - head.position, end);
            } else {
                let ahead = moved[usize::from(leaves)..].last().map(|s| s.position + GAP);
                close_stacks::move_piece(&mut own, STEP, ahead.or(end));
            }
            moved.extend(own);
        }
        for &line in &path {
            self.lines[line].stacks = Default::default();
        }
        for (i, (&(from, before), &to)) in stacks.iter().zip(&moved).enumerate() {
            if leaves && i == 0 {
                continue;
            }
            let (mut at, mut start) = (0, 0);
            while at + 1 < path.len() && to.position - start >= self.lines[path[at]].length {
                start += self.lines[path[at]].length;
                at += 1;
            }
            if to.position > before.position - STEP {
                if from == path[at] { self.note_hold(from, to.id) } else { self.note_slow(to.id) }
            }
            self.lines[path[at]].stacks.push(JoinStack { position: to.position - start, ..to });
        }
        path
    }

    /// join-model.ts `move`
    fn oracle_move_line(&mut self, l: usize) {
        let stacks = std::mem::take(&mut self.lines[l].stacks).into_vec();
        let (side, splitter_input, end, feeds) = {
            let line = &self.lines[l];
            (line.side, line.splitter_input, line.end, line.feeds)
        };
        let mut keep: Vec<JoinStack> = Vec::with_capacity(stacks.len());
        for (i, &stack) in stacks.iter().enumerate() {
            if keep.is_empty() && stack.position - STEP < 0 && (side.is_some() || splitter_input.is_some()) {
                // a side head lands or a splitter's head goes onto an output; else it stands at its line's end
                let gone = if side.is_some() { self.land(l, stack) } else { self.hand_over(l, stack, &stacks[i + 1..]) };
                if !gone {
                    self.note_hold(l, stack.id);
                    keep.push(JoinStack { id: stack.id, position: 0 });
                }
                continue;
            }
            let ahead = match keep.last() {
                Some(last) => Some(last.position),
                None => self.ahead_on_path(l),
            };
            let mut position = stack.position - STEP;
            if let Some(ahead) = ahead {
                position = stack.position.min(position.max(ahead + GAP));
            }
            if let Some(way) = self.closing_way(stack.id) {
                position = stack.position - way;
            }
            if end == End::Loader && position < LOADER_TAKE_POSITION {
                self.forget(stack.id);
                continue;
            }
            if position < 0 {
                if position > stack.position - STEP {
                    self.note_slow(stack.id);
                }
                if let Some(next) = feeds {
                    let length = self.lines[next].length;
                    insert(&mut self.lines[next], JoinStack { id: stack.id, position: length + position });
                    continue;
                }
                position = 0;
            }
            if position > stack.position - STEP {
                self.note_hold(l, stack.id);
            }
            keep.push(JoinStack { id: stack.id, position });
        }
        self.lines[l].stacks = keep.into();
    }
}
