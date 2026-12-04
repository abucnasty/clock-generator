//! The hands of the output inserters on the output belt (crafting/output-belt-run.ts `OutputBeltDrop.tryPlace`,
//! `OutputBeltRun.handDone`, `hands`): what the shared-lane check reads of a run of the copies
//! (`copies.output_belt`). Each drop traffic (one a lane of each named inserter's belt) keeps its own hand; a hand done goes to its copy's
//! list. Read by no key, record or visit.
#![forbid(unsafe_code)]

use serde_json::{json, Value};

/// One drop traffic's hand (`OutputBeltDrop`'s private fields)
#[derive(Debug, Clone)]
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
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct OutputHand {
    pub arrival: i64,
    pub last: i64,
    pub stacks: i64,
}

#[derive(Debug, Clone, Default)]
pub struct Hands {
    pub drops: Vec<DropHand>,
    /// `OutputBeltRun.hands`: by copy, in the order copies were first done (the Map's)
    pub done: Vec<(i64, Vec<OutputHand>)>,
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
    /// size; where it is no more than that, the hand is done
    pub fn placed(&mut self, traffic: usize, tick: i64, held: f64, stack: f64) {
        let d = self.drop_of(traffic);
        d.stacks += 1;
        d.last = tick;
        if held <= stack {
            d.in_hand = false;
            let (copy, hand) = (d.copy, OutputHand { arrival: d.arrival, last: d.last, stacks: d.stacks });
            match self.done.iter_mut().find(|(c, _)| *c == copy) {
                Some((_, hands)) => hands.push(hand),
                None => self.done.push((copy, vec![hand])),
            }
        }
    }

    /// The copies member's `output_belt`: `{hands: [[copy, [{arrival, last, stacks}, ...]], ...]}`
    pub fn value(&self) -> Value {
        let hands: Vec<Value> = self
            .done
            .iter()
            .map(|(copy, hands)| json!([copy, hands.iter().map(|h| json!({"arrival": h.arrival, "last": h.last, "stacks": h.stacks})).collect::<Vec<_>>()]))
            .collect();
        json!({ "hands": hands })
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
            h.placed(3, tick, held, 4.0);
        }
        h.arrive(3, 13);
        assert!(h.done.is_empty());
        h.arrive(3, 14);
        h.placed(3, 14, 4.0, 4.0);
        assert_eq!(h.done, vec![(2, vec![OutputHand { arrival: 10, last: 14, stacks: 4 }])]);
        h.arrive(3, 30);
        h.placed(3, 30, 3.0, 4.0);
        assert_eq!(h.done[0].1[1], OutputHand { arrival: 30, last: 30, stacks: 1 });
    }
}
