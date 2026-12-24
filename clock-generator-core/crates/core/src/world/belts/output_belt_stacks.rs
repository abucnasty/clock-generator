//! A line's stacks in front-to-back order. Positions exposed to the model are
//! relative to the front. Stored positions include the distance travelled since
//! the last explicit walk, so a free step changes only that distance.

use super::{JoinStack, GAP, STEP};

#[derive(Debug, Clone, Default)]
pub struct LineStacks {
    entries: Vec<JoinStack>,
    travel: i64,
    crowded: bool,
}

impl LineStacks {
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub fn iter(&self) -> impl Iterator<Item = JoinStack> + '_ {
        self.entries.iter().map(|s| self.absolute(s))
    }

    pub(super) fn section(&self, start: i64, end: i64) -> impl ExactSizeIterator<Item = JoinStack> + '_ {
        let before = |at| self.entries.partition_point(|s| s.position - self.travel < at);
        let first = if start == 0 { 0 } else { before(start) };
        let last = if end == i64::MAX { self.len() } else { before(end) };
        self.entries[first..last].iter().map(move |s| JoinStack { position: s.position - self.travel - start, ..*s })
    }

    fn absolute(&self, stack: &JoinStack) -> JoinStack {
        JoinStack { position: stack.position - self.travel, ..*stack }
    }

    pub fn get(&self, i: usize) -> Option<JoinStack> {
        self.entries.get(i).map(|s| self.absolute(s))
    }

    pub fn first(&self) -> Option<JoinStack> {
        self.get(0)
    }

    pub fn last(&self) -> Option<JoinStack> {
        self.entries.last().map(|s| self.absolute(s))
    }

    /// Equal positions are ordered by id. Only the two new gaps can
    /// invalidate the guarantee that every stack can follow the head.
    pub(super) fn insert(&mut self, mut stack: JoinStack) {
        stack.position += self.travel;
        let mut i = self.len();
        while i > 0 {
            let prev = self.entries[i - 1];
            if (prev.position, prev.id) <= (stack.position, stack.id) {
                break;
            }
            i -= 1;
        }
        self.crowded |= (i > 0 && stack.position - self.entries[i - 1].position < GAP)
            || (i < self.len() && self.entries[i].position - stack.position < GAP);
        self.entries.insert(i, stack);
    }

    /// The caller has checked the head's path. With no short gaps, the
    /// remaining stacks all move a full step, without any hold to record.
    pub(super) fn advance_free(&mut self, take_head: bool) -> bool {
        if self.crowded {
            return false;
        }
        if take_head {
            self.entries.remove(0);
        }
        self.travel = if self.is_empty() { 0 } else { self.travel + STEP };
        true
    }

    pub(super) fn into_vec(mut self) -> Vec<JoinStack> {
        if self.travel != 0 {
            for stack in &mut self.entries {
                stack.position -= self.travel;
            }
        }
        self.entries
    }
}

impl From<Vec<JoinStack>> for LineStacks {
    fn from(entries: Vec<JoinStack>) -> Self {
        let crowded = entries.windows(2).any(|w| w[1].position - w[0].position < GAP);
        Self { entries, travel: 0, crowded }
    }
}

#[cfg(test)]
impl PartialEq for LineStacks {
    fn eq(&self, other: &Self) -> bool {
        self.iter().eq(other.iter())
    }
}

#[cfg(test)]
impl FromIterator<JoinStack> for LineStacks {
    fn from_iter<T: IntoIterator<Item = JoinStack>>(items: T) -> Self {
        Vec::from_iter(items).into()
    }
}

#[cfg(test)]
impl LineStacks {
    pub(super) fn push(&mut self, stack: JoinStack) {
        self.edit(|v| v.push(stack));
    }

    pub(super) fn edit(&mut self, edit: impl FnOnce(&mut Vec<JoinStack>)) {
        let mut entries = std::mem::take(self).into_vec();
        edit(&mut entries);
        *self = entries.into();
    }
}
