//! The hands of the output inserters on the output belt (crafting/shared-lanes/output-belt-run.ts `OutputBeltDrop.tryPlace`,
//! `OutputBeltRun.handDone`, `hands`): what the shared-lane check reads of a run of the copies
//! (`copies.output_belt`). Each drop traffic (one a lane of each named inserter's belt) keeps its own hand; a hand done goes to its copy's
//! list. Read by no key, record or visit.
#![forbid(unsafe_code)]

use crate::serialization::written::list;
use serde::Serialize;

/// One drop traffic's hand (`OutputBeltDrop`'s private fields)
#[derive(Debug, Clone)]
#[cfg_attr(test, derive(PartialEq))]
pub struct DropHand {
    pub traffic: usize,
    /// The copy the inserter is of (from 1)
    pub copy: i64,
    pub in_hand: bool,
    pub arrival: i64,
    pub stacks: i64,
    pub last: i64,
}

/// `OutputHand`: the tick of a hand's first try, of its last stack, and its stacks
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct OutputHand {
    pub arrival: i64,
    /// Only of a drop at the edge of an entrance apart from its tunnel (`Ends::apart`): the ticks from the first try to the last stack where
    /// nothing is in the hand's way. Every other hand has the span of one line, which its stacks give (output-belt-run.ts `freeSpanOf`)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub free_span: Option<i64>,
    pub last: i64,
    pub stacks: i64,
}

/// `OutputHand::free_span` of a hand of `stacks`: the first two in a row, then one every two ticks, from the third a tick later than on one line
fn free_span_apart(stacks: i64) -> i64 {
    if stacks < 3 { stacks - 1 } else { 2 * stacks - 3 }
}

#[derive(Debug, Clone, Default)]
pub struct Hands {
    pub drops: Vec<DropHand>,
    /// `OutputBeltRun.hands`: by copy, in the order copies were first done (the Map's)
    pub done: Vec<(i64, Vec<OutputHand>)>,
    /// What each hand met on the way to its end, where the run records it (an installed `output_lines` section)
    pub evidence: Option<Box<Evidence>>,
}

/// The join that holds a hand: a side load (its sender and receiver lines), a splitter (its input and the output it
/// gives onto), or the end of a line; lines by their index in the model
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Blocker {
    SideLoad { sender: usize, receiver: usize },
    Splitter { input: usize, output: usize },
    End { line: usize },
}

/// One stack of a hand: the tick it was put down, the tick it made the last merge of its way (where its way has none,
/// its put) and the line with an end that merge took it to
#[derive(Debug, Clone, PartialEq)]
pub struct StackRecord {
    pub put: i64,
    pub merged: Option<i64>,
    pub terminal: Option<usize>,
}

/// One hand of a named drop, from its first placement attempt. Every event carries its tick, so the record as it stood
/// at an earlier tick is `at` that tick
#[derive(Debug, Clone, PartialEq)]
pub struct HandRecord {
    pub traffic: usize,
    /// The effective inserter id and the copy (from 1)
    pub inserter: u64,
    pub copy: i64,
    /// The line it drops on
    pub line: usize,
    /// Its first placement attempt
    pub arrival: i64,
    /// Its stacks put down, in order
    pub stacks: Vec<StackRecord>,
    /// The tick its last stack went down, once the hand is done
    pub last: Option<i64>,
    /// The first put of one of its stacks that the belt refused (raw)
    pub blocked: Option<i64>,
    /// That first refusal was at free cadence: only the hand's own stacks, each moving a full step every tick since its
    /// put, stood in the way
    pub free_cadence: bool,
    /// The first refused put that was not at free cadence: the start of a queue delay
    pub queued: Option<i64>,
    /// The first tick a stack of it, put down, stood in a queue before its last merge
    pub held: Option<i64>,
    /// The join at the head of the queue at the first of `queued` and `held`
    pub join: Option<Blocker>,
    /// The tick its every stack had made the merges of its way (where its way has none, its placement), once done
    pub crossed: Option<i64>,
}

impl HandRecord {
    /// The record as it stood before tick `to`: every event at or after it left out
    pub fn at(&self, to: i64) -> HandRecord {
        let by = |t: Option<i64>| t.filter(|&t| t < to);
        let stacks = self
            .stacks
            .iter()
            .filter(|s| s.put < to)
            .map(|s| {
                let merged = by(s.merged);
                StackRecord { put: s.put, merged, terminal: s.terminal.filter(|_| merged.is_some()) }
            })
            .collect();
        let (blocked, queued, held) = (by(self.blocked), by(self.queued), by(self.held));
        HandRecord {
            stacks,
            last: by(self.last),
            blocked,
            free_cadence: self.free_cadence && blocked.is_some(),
            queued,
            held,
            join: self.join.filter(|_| queued.is_some() || held.is_some()),
            crossed: by(self.crossed),
            ..self.clone()
        }
    }
}

/// The hands' records, and what the model keeps to make them
#[derive(Debug, Clone, Default)]
#[cfg_attr(test, derive(PartialEq))]
pub struct Evidence {
    pub records: Vec<HandRecord>,
    /// The named drops: traffic, effective inserter id, the drop's number, and the record of its hand in hand
    pub(crate) named: Vec<(usize, u64, i64, Option<usize>)>,
    /// By line: whether a merge (a side load or a splitter) lies on its way on, and the line with an end it reaches
    /// where its way on has no splitter
    pub(crate) merge_ahead: Vec<bool>,
    pub(crate) terminal_of: Vec<Option<usize>>,
    /// The record and stack of each stack in `put` not yet given to the model (None: a stack of no recorded hand)
    pub(crate) put_owner: Vec<Option<(usize, usize)>>,
    /// The record and stack of each recorded stack on the lines, by its id (a stack taken off the lines leaves it)
    pub(crate) stack_of: std::collections::HashMap<i64, (usize, usize)>,
    /// The stacks on the lines that moved less than a step in some tick, by id
    pub(crate) slowed: std::collections::HashSet<i64>,
    /// The tick the model is moving, and the stacks that moved less than a step in that tick, by id
    pub(crate) now: i64,
    pub(crate) held_now: std::collections::HashSet<i64>,
    /// The records first held in this tick, with the line the stack stood on
    pub(crate) new_holds: Vec<(usize, usize)>,
    /// The stacks of drops of `Ends::apart` that still stand nearer than GAP behind the one ahead
    pub(crate) settling: Vec<Settling>,
}

/// A stack put down at an entrance's edge less than GAP behind the one ahead: it waits there until that gap is GAP. Both by id, with the drop's
/// line. No other stack comes between them, and edges stand further apart than GAP, so the one ahead does not settle too
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct Settling {
    pub stack: i64,
    pub ahead: i64,
    pub line: usize,
}

impl Evidence {
    /// Whether a stack that moves less than a step in this tick only settles: the one ahead, which moved before it, went a full step. Where
    /// that one moved less it is a hold
    pub(crate) fn settles(&self, id: i64) -> bool {
        self.settling.iter().any(|s| s.stack == id && !self.held_now.contains(&s.ahead))
    }

    pub(crate) fn continuation_clone_bytes(&self, stacks_placed: usize) -> usize {
        use crate::world::clone_bytes::slice_bytes;
        let buckets = super::super::clone_bytes::hash_buckets(stacks_placed);
        let maps = if buckets == 0 { 0 } else {
            buckets * (std::mem::size_of::<(i64, (usize, usize))>() + 2 * std::mem::size_of::<i64>() + 3) + 3 * 32
        };
        std::mem::size_of::<Self>() + slice_bytes(&self.records)
            + self.records.iter().map(|record| slice_bytes(&record.stacks)).sum::<usize>()
            + slice_bytes(&self.named) + slice_bytes(&self.merge_ahead) + slice_bytes(&self.terminal_of)
            + slice_bytes(&self.put_owner) + slice_bytes(&self.new_holds) + slice_bytes(&self.settling) + maps
    }

    /// Stack `k` of record `r` made its last merge (or, with none on its way, was put down) in tick `tick` onto `line`
    pub(crate) fn made_merges(&mut self, r: usize, k: usize, tick: i64, line: usize) {
        let stack = &mut self.records[r].stacks[k];
        if stack.merged.is_none() {
            stack.merged = Some(tick);
            stack.terminal = self.terminal_of[line];
        }
        self.crossed_if_done(r);
    }

    /// The hand crosses once it is done and its every stack has made its merges
    pub(crate) fn crossed_if_done(&mut self, r: usize) {
        let record = &mut self.records[r];
        if let (Some(last), None) = (record.last, record.crossed) {
            if record.stacks.iter().all(|s| s.merged.is_some()) {
                record.crossed = Some(record.stacks.iter().filter_map(|s| s.merged).fold(last, i64::max));
            }
        }
    }
}

impl Hands {
    /// A drop traffic of the copy's output inserter, put in by `putOutputBelt`
    pub fn add_drop(&mut self, traffic: usize, copy: i64) {
        self.drops.push(DropHand { traffic, copy, in_hand: false, arrival: 0, stacks: 0, last: 0 });
    }

    fn drop_of(&mut self, traffic: usize) -> &mut DropHand {
        self.drops.iter_mut().find(|d| d.traffic == traffic).expect("an output belt drop without its hand")
    }

    /// `tryPlace` before the put: a hand not in hand starts at this tick
    pub fn arrive(&mut self, traffic: usize, tick: i64) {
        let d = self.drop_of(traffic);
        if !d.in_hand {
            d.in_hand = true;
            d.arrival = tick;
            d.stacks = 0;
        }
    }

    /// `tryPlace` after a stack is down: `held` the hand's quantity before the stack leaves it, `stack` the lane's stack
    /// size; where it is no more than that, the hand is done. `apart`: of a drop of `Ends::apart`
    pub fn placed(&mut self, traffic: usize, tick: i64, held: f64, stack: f64, apart: bool) {
        let d = self.drop_of(traffic);
        d.stacks += 1;
        d.last = tick;
        if held <= stack {
            d.in_hand = false;
            let (copy, hand) = (d.copy, OutputHand { arrival: d.arrival, free_span: apart.then(|| free_span_apart(d.stacks)), last: d.last, stacks: d.stacks });
            match self.done.iter_mut().find(|(c, _)| *c == copy) {
                Some((_, hands)) => hands.push(hand),
                None => self.done.push((copy, vec![hand])),
            }
        }
    }

    /// The copies member's `output_belt`: `{hands: [[copy, [{arrival, free_span?, last, stacks}, ...]], ...]}`
    pub(crate) fn member(&self) -> impl Serialize + '_ {
        #[derive(Serialize)]
        struct Member<H> {
            hands: H,
        }
        Member { hands: list(self.done.iter().map(|(copy, hands)| (copy, hands))) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A hand of 16 on a lane of stacks of 4: four tries put down, done at the last (held 4); a refused try in between
    /// keeps its arrival
    #[test]
    fn a_hand_is_done_when_its_last_stack_leaves() {
        let mut h = Hands::default();
        h.add_drop(3, 2);
        for (tick, held) in [(10, 16.0), (11, 12.0), (12, 8.0)] {
            h.arrive(3, tick);
            h.placed(3, tick, held, 4.0, false);
        }
        h.arrive(3, 13);
        assert!(h.done.is_empty());
        h.arrive(3, 14);
        h.placed(3, 14, 4.0, 4.0, false);
        assert_eq!(h.done, vec![(2, vec![OutputHand { arrival: 10, free_span: None, last: 14, stacks: 4 }])]);
        h.arrive(3, 30);
        h.placed(3, 30, 3.0, 4.0, false);
        assert_eq!(h.done[0].1[1], OutputHand { arrival: 30, free_span: None, last: 30, stacks: 1 });
    }
}
