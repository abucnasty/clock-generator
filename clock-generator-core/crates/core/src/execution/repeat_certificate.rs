//! A finite repeat certificate for a short clock. Loss jumps use their own exact comparison.

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn values_on_either_side_of_an_old_bucket_edge_can_match() {
        let edge = 1.5e-9;
        let drift = 2f64.powi(-49);
        let phases = [edge - drift, edge, edge + drift, edge + 2.0 * drift];
        let states = phases.map(|phase| vec![phase]);
        let proof = measure(states.each_ref().map(Vec::as_slice), 0.25).unwrap();
        assert_eq!(proof.drift_per_repeat, drift);
        assert!(proof.covers(528));
    }

    #[test]
    fn three_identical_changes_are_required_for_the_drift() {
        let states: [&[f64]; 4] = [&[0.25], &[0.25 + 1e-12], &[0.25 + 2e-12], &[0.25 + 4e-12]];
        assert!(measure(states, 0.25).is_none());
    }

    #[test]
    fn a_near_threshold_discards_the_drift_certificate() {
        let drift = 2f64.powi(-49);
        let values = [0.25, 0.25 + drift, 0.25 + 2.0 * drift, 0.25 + 3.0 * drift];
        let states = values.map(|value| vec![value]);
        let proof = measure(states.each_ref().map(Vec::as_slice), REPEAT_EPSILON + drift).unwrap();
        assert_eq!(proof.safe_repeats, Some(1.0));
        assert!(!proof.covers(3960));
    }

    #[test]
    fn identical_boundaries_have_no_drift_limit() {
        let proof = measure([&[0.5]; 4], 0.0).unwrap();
        assert_eq!(proof.safe_repeats, None);
        assert!(proof.covers(528));
    }

    #[test]
    fn the_ten_hour_floor_is_inclusive() {
        let proof = RepeatCertificate {
            epsilon: REPEAT_EPSILON, drift_per_repeat: 1e-12, margin: 0.001, safe_repeats: Some(3600.0),
        };
        assert!(proof.covers(600));
        assert!(!proof.covers(599));
    }
}
use std::cell::Cell;
use std::collections::HashMap;

use crate::keys::StateKey;

/// The simulator resolves payout thresholds at 1e-9. Matching may use at most that radius, and the
/// margin calculation reserves all of it before spending any margin on observed drift.
use crate::world::PROGRESS_EPSILON as REPEAT_EPSILON;
pub(crate) const SAFE_TICKS: f64 = 2_160_000.0;

#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize)]
pub struct RepeatCertificate {
    pub epsilon: f64,
    pub drift_per_repeat: f64,
    pub margin: f64,
    /// None means no finite limit from the measured drift.
    pub safe_repeats: Option<f64>,
}

impl RepeatCertificate {
    pub fn covers(self, repeat_ticks: i64) -> bool {
        repeat_ticks > 0 && self.safe_repeats.is_none_or(|n| n * (repeat_ticks as f64) >= SAFE_TICKS)
    }
}

fn measure(states: [&[f64]; 4], margin: f64) -> Option<RepeatCertificate> {
    let mut drift = 0.0_f64;
    let [a, b, c, d] = states;
    if [b, c, d].iter().any(|values| values.len() != a.len()) {
        return None;
    }
    for (((a, b), c), d) in a.iter().zip(b).zip(c).zip(d) {
        let delta = b - a;
        if !delta.is_finite() || delta.abs() > REPEAT_EPSILON || c - b != delta || d - c != delta {
            return None;
        }
        drift = drift.max(delta.abs());
    }
    Some(RepeatCertificate {
        epsilon: REPEAT_EPSILON,
        drift_per_repeat: drift,
        margin,
        safe_repeats: (drift > 0.0).then(|| ((margin - REPEAT_EPSILON) / drift).max(0.0)),
    })
}

thread_local! {
    static MARGIN: Cell<Option<f64>> = const { Cell::new(None) };
}

/// Distance from the comparison surface, in the numeric coordinates used in the repeat key.
pub(crate) fn note_margin(distance: f64) {
    MARGIN.with(|slot| {
        if let Some(current) = slot.get() {
            slot.set(Some(current.min(if distance.is_finite() { distance.abs() } else { 0.0 })));
        }
    });
}

pub(super) struct MarginTracking(Option<f64>);

impl MarginTracking {
    pub fn start() -> Self {
        Self(MARGIN.with(|slot| slot.replace(Some(f64::INFINITY))))
    }

    pub fn take(&self) -> f64 {
        MARGIN.with(|slot| slot.replace(Some(f64::INFINITY)).unwrap_or(f64::INFINITY))
    }
}

impl Drop for MarginTracking {
    fn drop(&mut self) {
        MARGIN.with(|slot| slot.set(self.0));
    }
}

#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize)]
pub struct RepeatEvidence {
    pub first_bin: i64,
    pub closing_bin: i64,
    pub repeat_ticks: i64,
    pub observed_repeats: u8,
    #[serde(flatten)]
    pub certificate: RepeatCertificate,
}

#[derive(Default)]
pub(super) struct RepeatObservations {
    boundaries: HashMap<StateKey, Vec<(i64, Vec<f64>)>>,
    margins: Vec<f64>,
    pub best: Option<RepeatEvidence>,
    pub first_match: Option<RepeatEvidence>,
}

impl RepeatObservations {
    pub fn observe(&mut self, key: StateKey, values: Vec<f64>, boundary: i64, bin_ticks: i64, margin: f64) -> Option<RepeatEvidence> {
        self.margins.push(margin);
        let same_structure = self.boundaries.entry(key).or_default();
        let sample = |at: i64| {
            same_structure.binary_search_by_key(&at, |(bin, _)| *bin).ok().map(|index| same_structure[index].1.as_slice())
        };
        let margin_since = |start: i64| {
            let margin = self.margins[(start + 1) as usize..=boundary as usize].iter().copied().fold(f64::INFINITY, f64::min);
            if margin.is_finite() { margin } else { 0.0 }
        };
        if self.first_match.is_none() {
            for (earlier, previous) in same_structure.iter().rev() {
                let mut drift = 0.0_f64;
                let close = values.len() == previous.len() && values.iter().zip(previous).all(|(current, previous)| {
                    let delta = (current - previous).abs();
                    drift = drift.max(delta);
                    delta <= REPEAT_EPSILON
                });
                if close {
                    self.first_match = Some(RepeatEvidence {
                        first_bin: *earlier, closing_bin: boundary, repeat_ticks: (boundary - earlier) * bin_ticks,
                        observed_repeats: 1,
                        certificate: RepeatCertificate {
                            epsilon: REPEAT_EPSILON, drift_per_repeat: drift, margin: margin_since(*earlier), safe_repeats: None,
                        },
                    });
                    break;
                }
            }
        }
        for (last, c) in same_structure.iter().rev() {
            let period = boundary - last;
            let first = boundary - 3 * period;
            if first < 0 {
                break;
            }
            let (Some(a), Some(b)) = (sample(first), sample(first + period)) else {
                continue;
            };
            let Some(certificate) = measure([a, b, c, &values], margin_since(first)) else {
                continue;
            };
            let evidence = RepeatEvidence { first_bin: first, closing_bin: boundary, repeat_ticks: period * bin_ticks, observed_repeats: 3, certificate };
            if certificate.covers(evidence.repeat_ticks) {
                return Some(evidence);
            }
            if self.best.is_none_or(|best| {
                certificate.safe_repeats.unwrap_or(0.0) * evidence.repeat_ticks as f64
                    > best.certificate.safe_repeats.unwrap_or(0.0) * best.repeat_ticks as f64
            }) {
                self.best = Some(evidence);
            }
        }
        same_structure.push((boundary, values));
        None
    }
}
