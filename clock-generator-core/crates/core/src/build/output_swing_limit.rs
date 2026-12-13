//! Output buffer geometry and a lower bound from optimistic join service.
use crate::output_belt::GAP;
use std::ops::Range;

pub(super) struct Buffer {
    /// Length of the lines downstream of the drop line, through the sender.
    pub route_after_drop: i64,
    pub spot: i64,
    pub step: i64,
    pub join_point: i64,
}

impl Buffer {
    pub fn room(&self) -> usize {
        // A refused head stands at zero. The queue closes up across line
        // boundaries (OutputBelt::ahead_on_path). A put at spot + GAP is refused
        // (OutputBelt::landing_among).
        let refusal = self.route_after_drop + self.spot + GAP;
        ((refusal + GAP - 1) / GAP) as usize
    }

    /// Last tick and position on the sender, then first tick and position on
    /// the receiver. The head crosses only when its next position is negative.
    pub fn free_join(&self) -> ((i64, i64), (i64, i64)) {
        let first_put = self.route_after_drop + self.spot - self.step;
        let (last_tick, sender) = (first_put / self.step, first_put % self.step);
        (
            (last_tick, sender),
            (last_tick + 1, self.join_point - self.step + sender),
        )
    }
}

/// A burst starts with empty storage, and the earliest possible service is
/// independently known. If capacity is exhausted before then, the next put
/// must have been refused by its scheduled tick. A judge must see some of
/// that wait, even if it cuts the observation short.
pub(super) fn blocked_burst_wait(
    room: usize,
    free_puts: &[i64],
    first_service: Option<i64>,
    judged: &[Range<i64>],
) -> Option<i64> {
    let Some(&refusal) = free_puts.get(room) else {
        return Some(0);
    };
    let first_service = first_service?;
    if refusal >= first_service {
        return Some(0);
    }
    judged
        .iter()
        .map(|span| {
            let end = span.end.min(first_service);
            (end > refusal && end > span.start).then_some(end - refusal)
        })
        .collect::<Option<Vec<_>>>()?
        .into_iter()
        .min()
}

#[cfg(test)]
#[path = "output_swing_limit_check_set.rs"]
mod check_set;
#[cfg(test)]
pub(super) use check_set::replay_check_set;
