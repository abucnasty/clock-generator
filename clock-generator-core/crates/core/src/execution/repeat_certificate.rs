//! Drift and threshold evidence for a short clock. Loss jumps use their own exact comparison.

use std::cell::RefCell;
use std::collections::HashMap;

use crate::keys::{ProgressValues, StateKey};
use crate::world::PROGRESS_EPSILON;

/// Leave nine tenths of the gap from a waiting bonus bar at 1 to its payout threshold.
const REPEAT_EPSILON: f64 = PROGRESS_EPSILON / 10.0;
const SAFE_TICKS: f64 = 2_160_000.0;

#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize)]
pub struct RepeatCertificate {
    pub epsilon: f64,
    pub drift_per_repeat: f64,
    /// None means there was no threshold in the direction of drift.
    pub margin: Option<f64>,
    /// None means no finite limit from the measured drift.
    pub safe_repeats: Option<f64>,
}

impl RepeatCertificate {
    pub fn covers(self, repeat_ticks: i64) -> bool {
        repeat_ticks > 0 && self.safe_repeats.is_none_or(|n| n * repeat_ticks as f64 >= SAFE_TICKS)
    }
}

#[derive(Clone, Debug)]
struct ThresholdSides {
    below: f64,
    above: f64,
}

impl Default for ThresholdSides {
    fn default() -> Self {
        Self { below: f64::INFINITY, above: f64::INFINITY }
    }
}

pub(super) struct ThresholdMargins {
    all: f64,
    bonus: Vec<ThresholdSides>,
}

impl Default for ThresholdMargins {
    fn default() -> Self {
        Self { all: f64::INFINITY, bonus: Vec::new() }
    }
}

impl ThresholdMargins {
    fn for_machines(count: usize) -> Self {
        Self { bonus: vec![ThresholdSides::default(); count], ..Self::default() }
    }

    fn note(&mut self, distance: f64) {
        self.all = self.all.min(if distance.is_finite() { distance.abs() } else { 0.0 });
    }

    fn note_bonus(&mut self, machine: usize, distance: f64, above: bool) {
        self.note(distance);
        let sides = &mut self.bonus[machine];
        if !distance.is_finite() {
            *sides = ThresholdSides { below: 0.0, above: 0.0 };
            return;
        }
        let margin = if above { &mut sides.above } else { &mut sides.below };
        *margin = margin.min(distance.abs());
    }
}

thread_local! {
    static MARGINS: RefCell<Option<ThresholdMargins>> = const { RefCell::new(None) };
}

/// Distance from the comparison surface, in the numeric coordinates used in the repeat key.
pub(crate) fn note_margin(distance: f64) {
    MARGINS.with(|slot| {
        if let Some(current) = slot.borrow_mut().as_mut() {
            current.note(distance);
        }
    });
}

pub(crate) fn note_bonus_margin(machine: usize, distance: f64, above: bool) {
    MARGINS.with(|slot| {
        if let Some(current) = slot.borrow_mut().as_mut() {
            current.note_bonus(machine, distance, above);
        }
    });
}

pub(super) struct MarginTracking(Option<ThresholdMargins>);

impl MarginTracking {
    pub fn start(machines: usize) -> Self {
        Self(MARGINS.with(|slot| slot.replace(Some(ThresholdMargins::for_machines(machines)))))
    }

    pub fn take(&self) -> ThresholdMargins {
        MARGINS.with(|slot| {
            let mut slot = slot.borrow_mut();
            let current = slot.as_mut().expect("active repeat threshold tracking");
            let next = ThresholdMargins::for_machines(current.bonus.len());
            std::mem::replace(current, next)
        })
    }
}

impl Drop for MarginTracking {
    fn drop(&mut self) {
        MARGINS.with(|slot| slot.replace(self.0.take()));
    }
}

fn linear_drift([a, b, c, d]: [&[f64]; 4]) -> Option<Vec<f64>> {
    if [b, c, d].iter().any(|values| values.len() != a.len()) {
        return None;
    }
    a.iter().zip(b).zip(c).zip(d).map(|(((a, b), c), d)| {
        let delta = b - a;
        (delta.is_finite() && delta.abs() <= REPEAT_EPSILON && c - b == delta && d - c == delta).then_some(delta)
    }).collect()
}

fn absolute_margin(margins: &[ThresholdMargins]) -> f64 {
    margins.iter().map(|bin| bin.all).fold(f64::INFINITY, f64::min)
}

fn directed_bonus_margin(drift: &[f64], margins: &[ThresholdMargins]) -> f64 {
    let mut margin = f64::INFINITY;
    for bin in margins {
        for (&delta, sides) in drift.iter().zip(&bin.bonus) {
            if delta > 0.0 {
                margin = margin.min(sides.below);
            } else if delta < 0.0 {
                margin = margin.min(sides.above);
            }
        }
    }
    margin
}

fn measure(states: [&ProgressValues; 4], margins: &[ThresholdMargins]) -> Option<RepeatCertificate> {
    let other = linear_drift(states.map(|state| state.other.as_slice()))?;
    let bonus = linear_drift(states.map(|state| state.bonus.as_slice()))?;
    let drift = other.iter().chain(&bonus).map(|d| d.abs()).fold(0.0, f64::max);
    // With equal craft and pool state, bonus increments follow the same craft path, and adding a bonus
    // or deducting a payout does not reverse a drift. Craft and pool drift can mix, so reserve both sides
    // of every threshold if either of those fields drifts.
    let margin = if drift > 0.0 && other.iter().all(|&d| d == 0.0) {
        directed_bonus_margin(&bonus, margins)
    } else {
        absolute_margin(margins)
    };
    let finite_margin = margin.is_finite().then_some(margin);
    Some(RepeatCertificate {
        epsilon: REPEAT_EPSILON,
        drift_per_repeat: drift,
        margin: finite_margin,
        safe_repeats: finite_margin.filter(|_| drift > 0.0).map(|m| ((m - REPEAT_EPSILON) / drift).max(0.0)),
    })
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
    boundaries: HashMap<StateKey, Vec<(i64, ProgressValues)>>,
    margins: Vec<ThresholdMargins>,
    pub best: Option<RepeatEvidence>,
    pub first_match: Option<RepeatEvidence>,
}

impl RepeatObservations {
    pub fn observe(&mut self, key: StateKey, values: ProgressValues, boundary: i64, bin_ticks: i64, margin: ThresholdMargins) -> Option<RepeatEvidence> {
        self.margins.push(margin);
        let same_structure = self.boundaries.entry(key).or_default();
        let sample = |at: i64| {
            same_structure.binary_search_by_key(&at, |(bin, _)| *bin).ok().map(|index| &same_structure[index].1)
        };
        let margins_since = |start: i64| &self.margins[(start + 1) as usize..=boundary as usize];
        if self.first_match.is_none() {
            for (earlier, previous) in same_structure.iter().rev() {
                let mut drift = 0.0_f64;
                let close = values.other.len() == previous.other.len() && values.bonus.len() == previous.bonus.len()
                    && values.other.iter().chain(&values.bonus).zip(previous.other.iter().chain(&previous.bonus)).all(|(current, previous)| {
                        let delta = (current - previous).abs();
                        drift = drift.max(delta);
                        delta <= REPEAT_EPSILON
                    });
                if close {
                    let margin = absolute_margin(margins_since(*earlier));
                    self.first_match = Some(RepeatEvidence {
                        first_bin: *earlier, closing_bin: boundary, repeat_ticks: (boundary - earlier) * bin_ticks,
                        observed_repeats: 1,
                        certificate: RepeatCertificate {
                            epsilon: REPEAT_EPSILON, drift_per_repeat: drift, margin: margin.is_finite().then_some(margin), safe_repeats: None,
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
            let Some(certificate) = measure([a, b, c, &values], margins_since(first)) else {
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn values_on_either_side_of_an_old_bucket_edge_can_match() {
        let edge = 1.5e-9;
        let drift = 2f64.powi(-49);
        let phases = [edge - drift, edge, edge + drift, edge + 2.0 * drift];
        let states = phases.map(|phase| ProgressValues { other: vec![phase], ..Default::default() });
        let mut margins = ThresholdMargins::default();
        margins.note(0.25);
        let proof = measure(states.each_ref(), &[margins]).unwrap();
        assert_eq!(proof.drift_per_repeat, drift);
        assert!(proof.covers(528));
    }

    #[test]
    fn rejects_a_change_in_the_signed_drift() {
        let values = [0.25, 0.25 + 1e-12, 0.25 + 2e-12, 0.25 + 4e-12];
        let states = values.map(|progress| ProgressValues { bonus: vec![progress], ..Default::default() });
        assert!(measure(states.each_ref(), &[]).is_none());
    }

    #[test]
    fn a_bar_moving_away_from_payout_is_still_bounded_by_the_next_payout() {
        let drift = 2f64.powi(-49);
        let values = [1.0, 1.0 + drift, 1.0 + 2.0 * drift, 1.0 + 3.0 * drift];
        let states = values.map(|progress| ProgressValues { other: vec![0.0], bonus: vec![progress, 0.25] });
        let mut margins = ThresholdMargins::for_machines(2);
        margins.note(0.0);
        margins.note_bonus(0, PROGRESS_EPSILON, true);
        margins.note_bonus(1, 0.0, false);
        let proof = measure(states.each_ref(), std::slice::from_ref(&margins)).unwrap();
        assert_eq!(proof.safe_repeats, None);

        margins.note_bonus(0, -0.125, false);
        let proof = measure(states.each_ref(), std::slice::from_ref(&margins)).unwrap();
        assert_eq!(proof.margin, Some(0.125));
        assert!(proof.covers(3960));

        margins.note_bonus(0, 0.0, false);
        let proof = measure(states.each_ref(), &[margins]).unwrap();
        assert_eq!(proof.safe_repeats, Some(0.0));
        assert!(!proof.covers(3960));
    }

    #[test]
    fn identical_boundaries_have_no_drift_limit() {
        let state = ProgressValues { bonus: vec![0.5], ..Default::default() };
        let proof = measure([&state; 4], &[]).unwrap();
        assert_eq!(proof.safe_repeats, None);
        assert!(proof.covers(528));
    }

    #[test]
    fn the_ten_hour_floor_is_inclusive() {
        let proof = RepeatCertificate {
            epsilon: REPEAT_EPSILON, drift_per_repeat: 1e-12, margin: Some(0.001), safe_repeats: Some(3600.0),
        };
        assert!(proof.covers(600));
        assert!(!proof.covers(599));
    }
}
