//! Drift and threshold evidence for a short clock. Loss jumps use their own exact comparison.

use std::cell::RefCell;
use std::collections::HashMap;

use crate::keys::StateKey;
use crate::world::PROGRESS_EPSILON;

/// Leave nine tenths of the gap from a waiting bonus bar at 1 to its payout threshold.
const REPEAT_EPSILON: f64 = PROGRESS_EPSILON / 10.0;
const LINEAR_DRIFT_BAND: f64 = 1.0 / ((1_u64 << 50) as f64);
const SAFE_TICKS: f64 = 2_160_000.0;

#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize)]
pub struct RepeatCertificate {
    pub epsilon: f64,
    pub drift_per_repeat: f64,
    /// None means there was no threshold in the direction of drift.
    pub margin: Option<f64>,
    pub margin_below: Option<f64>,
    pub margin_above: Option<f64>,
    pub ulp_per_repeat: f64,
    /// None means no finite limit from the measured drift.
    pub safe_repeats: Option<f64>,
    pub safe_ticks: Option<f64>,
    pub safe_ticks_two_sided: Option<f64>,
    pub safe_ticks_strict: Option<f64>,
}

impl RepeatCertificate {
    fn covers(self) -> bool {
        self.safe_ticks.is_none_or(|ticks| ticks >= SAFE_TICKS)
    }
}

#[derive(Clone, Debug)]
struct ThresholdSides {
    below: f64,
    above: f64,
    ulp: f64,
}

impl Default for ThresholdSides {
    fn default() -> Self {
        Self { below: f64::INFINITY, above: f64::INFINITY, ulp: 0.0 }
    }
}

#[derive(Default)]
pub(super) struct ThresholdMargins {
    bonus: Vec<ThresholdSides>,
}

impl ThresholdMargins {
    fn for_machines(count: usize) -> Self {
        Self { bonus: vec![ThresholdSides::default(); count] }
    }

    fn note_bonus(&mut self, machine: usize, distance: f64, above: bool) {
        let sides = &mut self.bonus[machine];
        if !distance.is_finite() {
            sides.below = 0.0;
            sides.above = 0.0;
            return;
        }
        let margin = if above { &mut sides.above } else { &mut sides.below };
        *margin = margin.min(distance.abs());
    }
}

thread_local! {
    static MARGINS: RefCell<Option<ThresholdMargins>> = const { RefCell::new(None) };
}

pub(crate) fn note_bonus_add(machine: usize, value: f64) {
    MARGINS.with(|slot| {
        if let Some(current) = slot.borrow_mut().as_mut() {
            let magnitude = value.abs();
            current.bonus[machine].ulp += magnitude.next_up() - magnitude;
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

#[derive(Clone, Copy)]
enum Direction { Rising, Falling, Mixed }

fn linear_drift([a, b, c, d]: [&[f64]; 4]) -> Option<Vec<(f64, Direction)>> {
    if [b, c, d].iter().any(|values| values.len() != a.len()) {
        return None;
    }
    a.iter().zip(b).zip(c).zip(d).map(|(((a, b), c), d)| {
        let steps = [b - a, c - b, d - c];
        let low = steps.into_iter().fold(f64::INFINITY, f64::min);
        let high = steps.into_iter().fold(f64::NEG_INFINITY, f64::max);
        let magnitude = low.abs().max(high.abs());
        let direction = if low >= 0.0 && high > 0.0 {
            Direction::Rising
        } else if high <= 0.0 && low < 0.0 {
            Direction::Falling
        } else {
            Direction::Mixed
        };
        (steps.iter().all(|step| step.is_finite()) && magnitude <= REPEAT_EPSILON && high - low <= LINEAR_DRIFT_BAND)
            .then_some((magnitude, direction))
    }).collect()
}

fn finite(value: f64) -> Option<f64> {
    value.is_finite().then_some(value)
}

fn exact(a: &[f64], b: &[f64]) -> bool {
    a.len() == b.len() && a.iter().zip(b).all(|(a, b)| a.to_bits() == b.to_bits())
}

fn exact_certificate() -> RepeatCertificate {
    RepeatCertificate {
        epsilon: REPEAT_EPSILON, drift_per_repeat: 0.0, margin: None, margin_below: None, margin_above: None,
        ulp_per_repeat: 0.0, safe_repeats: None, safe_ticks: None, safe_ticks_two_sided: None, safe_ticks_strict: None,
    }
}

fn measure(states: [&[f64]; 4], margins: &[ThresholdMargins], period: usize, ticks: i64) -> Option<RepeatCertificate> {
    let changes = linear_drift(states)?;
    let mut drift: f64 = 0.0;
    let mut ulp: f64 = 0.0;
    let mut margin = f64::INFINITY;
    let mut below = f64::INFINITY;
    let mut above = f64::INFINITY;
    for (machine, (magnitude, direction)) in changes.into_iter().enumerate().filter(|(_, (d, _))| *d > 0.0) {
        drift = drift.max(magnitude);
        for repeat in margins.chunks(period) {
            let mut repeat_ulp = 0.0;
            for bin in repeat {
                let sides = &bin.bonus[machine];
                below = below.min(sides.below);
                above = above.min(sides.above);
                margin = margin.min(match direction {
                    Direction::Rising => sides.below,
                    Direction::Falling => sides.above,
                    Direction::Mixed => sides.below.min(sides.above),
                });
                repeat_ulp += sides.ulp;
            }
            ulp = ulp.max(repeat_ulp);
        }
    }
    if drift == 0.0 {
        return None;
    }
    let two_sided = below.min(above);
    let repeats = |distance: f64, reserve: f64, step: f64| finite(distance).map(|m| ((m - reserve) / step).max(0.0));
    let safe_repeats = repeats(margin, REPEAT_EPSILON, drift);
    let safe_ticks = |n: Option<f64>| n.and_then(|n| finite(n * ticks as f64));
    Some(RepeatCertificate {
        epsilon: REPEAT_EPSILON,
        drift_per_repeat: drift,
        margin: finite(margin),
        margin_below: finite(below),
        margin_above: finite(above),
        ulp_per_repeat: ulp,
        safe_repeats,
        safe_ticks: safe_ticks(safe_repeats),
        safe_ticks_two_sided: safe_ticks(repeats(two_sided, REPEAT_EPSILON, drift)),
        safe_ticks_strict: safe_ticks(repeats(two_sided, REPEAT_EPSILON.max(ulp), drift + ulp)),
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
    boundaries: HashMap<StateKey, Vec<(i64, Vec<f64>)>>,
    margins: Vec<ThresholdMargins>,
    pub best: Option<RepeatEvidence>,
    pub first_match: Option<RepeatEvidence>,
}

impl RepeatObservations {
    pub fn observe(&mut self, key: StateKey, values: Vec<f64>, boundary: i64, bin_ticks: i64, margin: ThresholdMargins) -> Option<RepeatEvidence> {
        self.margins.push(margin);
        let same_structure = self.boundaries.entry(key).or_default();
        if let Some((earlier, _)) = same_structure.iter().rev().find(|(_, previous)| exact(previous, &values)) {
            return Some(RepeatEvidence {
                first_bin: *earlier, closing_bin: boundary, repeat_ticks: (boundary - earlier) * bin_ticks,
                observed_repeats: 1, certificate: exact_certificate(),
            });
        }
        let sample = |at: i64| {
            same_structure.binary_search_by_key(&at, |(bin, _)| *bin).ok().map(|index| same_structure[index].1.as_slice())
        };
        let margins_since = |start: i64| &self.margins[(start + 1) as usize..=boundary as usize];
        if self.first_match.is_none() {
            for (earlier, previous) in same_structure.iter().rev() {
                let mut drift = 0.0_f64;
                let close = values.len() == previous.len()
                    && values.iter().zip(previous).all(|(current, previous)| {
                        let delta = (current - previous).abs();
                        drift = drift.max(delta);
                        delta <= REPEAT_EPSILON
                    });
                if close {
                    self.first_match = Some(RepeatEvidence {
                        first_bin: *earlier, closing_bin: boundary, repeat_ticks: (boundary - earlier) * bin_ticks,
                        observed_repeats: 1,
                        certificate: RepeatCertificate {
                            drift_per_repeat: drift, ..exact_certificate()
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
            let repeat_ticks = period * bin_ticks;
            let Some(certificate) = measure([a, b, c, &values], margins_since(first), period as usize, repeat_ticks) else {
                continue;
            };
            let evidence = RepeatEvidence { first_bin: first, closing_bin: boundary, repeat_ticks, observed_repeats: 3, certificate };
            if certificate.covers() {
                return Some(evidence);
            }
            if self.best.is_none_or(|best| {
                certificate.safe_ticks.unwrap_or(0.0) > best.certificate.safe_ticks.unwrap_or(0.0)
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
        let states = phases.map(|phase| [phase]);
        let mut margins = ThresholdMargins::for_machines(1);
        margins.note_bonus(0, -0.25, false);
        let proof = measure(states.each_ref().map(|state| &state[..]), &[margins], 1, 528).unwrap();
        assert_eq!(proof.drift_per_repeat, drift);
        assert!(proof.covers());
    }

    #[test]
    fn uses_an_inclusive_band_of_two_to_the_minus_fiftieth() {
        let ulp = f64::EPSILON / 8.0;
        let base = 0.125;
        for (spread, allowed) in [(31.0, true), (32.0, true), (33.0, false)] {
            let states = [base, base + ulp, base + (2.0 + spread) * ulp, base + (3.0 + spread) * ulp]
                .map(|progress| [progress]);
            assert_eq!(linear_drift(states.each_ref().map(|state| &state[..])).is_some(), allowed);
        }
    }

    #[test]
    fn a_bar_moving_away_from_payout_is_still_bounded_by_the_next_payout() {
        let drift = 2f64.powi(-49);
        let values = [1.0, 1.0 + drift, 1.0 + 2.0 * drift, 1.0 + 3.0 * drift];
        let states = values.map(|progress| [progress, 0.25]);
        let states = states.each_ref().map(|state| &state[..]);
        let mut margins = ThresholdMargins::for_machines(2);
        margins.note_bonus(0, PROGRESS_EPSILON, true);
        margins.note_bonus(1, 0.0, false);
        let proof = measure(states, std::slice::from_ref(&margins), 1, 3960).unwrap();
        assert_eq!(proof.safe_ticks, None);
        assert!(proof.safe_ticks_two_sided.is_some());

        margins.note_bonus(0, -0.125, false);
        margins.bonus[0].ulp = 1e-10;
        let proof = measure(states, std::slice::from_ref(&margins), 1, 3960).unwrap();
        assert_eq!(proof.margin, Some(0.125));
        assert!(proof.covers());
        assert!(proof.safe_ticks_strict.unwrap() < proof.safe_ticks_two_sided.unwrap());

        margins.note_bonus(0, 0.0, false);
        let proof = measure(states, &[margins], 1, 3960).unwrap();
        assert_eq!(proof.safe_repeats, Some(0.0));
        assert!(!proof.covers());
    }

    #[test]
    fn identical_boundaries_certify_on_the_first_match() {
        let mut readings = RepeatObservations::default();
        assert!(readings.observe(StateKey::default(), vec![0.5], 0, 528, Default::default()).is_none());
        let proof = readings.observe(StateKey::default(), vec![0.5], 1, 528, Default::default()).unwrap();
        assert_eq!(proof.observed_repeats, 1);
        assert_eq!(proof.certificate.safe_ticks, None);
        assert!(proof.certificate.covers());
    }

    #[test]
    fn jitter_with_no_steady_sign_uses_both_sides() {
        let ulp = f64::EPSILON;
        let values = [1.0, 1.0 + 2.0 * ulp, 1.0 + ulp, 1.0 + 3.0 * ulp];
        let states = values.map(|progress| [progress]);
        let mut margins = ThresholdMargins::for_machines(1);
        margins.note_bonus(0, -0.01, false);
        margins.note_bonus(0, PROGRESS_EPSILON, true);
        let proof = measure(states.each_ref().map(|state| &state[..]), &[margins], 1, 528).unwrap();
        assert_eq!(proof.margin, Some(PROGRESS_EPSILON));
        assert_eq!(proof.safe_ticks, proof.safe_ticks_two_sided);
    }

    #[test]
    fn a_zero_between_same_sign_readings_keeps_the_drift_direction() {
        let step = f64::EPSILON;
        let mut margins = ThresholdMargins::for_machines(1);
        margins.note_bonus(0, -0.01, false);
        margins.note_bonus(0, PROGRESS_EPSILON, true);
        let margins = [margins];
        for (sign, expected) in [(1.0, 0.01), (-1.0, PROGRESS_EPSILON)] {
            let states = [1.0, 1.0 + sign * step, 1.0 + sign * step, 1.0 + sign * 2.0 * step]
                .map(|progress| [progress]);
            let proof = measure(states.each_ref().map(|state| &state[..]), &margins, 1, 528).unwrap();
            assert_eq!(proof.margin, Some(expected));
        }
    }

    #[test]
    fn a_drifting_repeat_needs_four_boundaries() {
        let drift = 2f64.powi(-49);
        let mut readings = RepeatObservations::default();
        let mut observe = |boundary| {
            let mut margins = ThresholdMargins::for_machines(1);
            margins.note_bonus(0, -0.25, false);
            readings.observe(StateKey::default(), vec![0.5 + boundary as f64 * drift], boundary, 528, margins)
        };
        for boundary in 0..3 {
            assert!(observe(boundary).is_none());
        }
        assert_eq!(observe(3).unwrap().observed_repeats, 3);
    }

    #[test]
    fn the_ten_hour_floor_is_inclusive() {
        assert!(RepeatCertificate { safe_ticks: Some(SAFE_TICKS), ..exact_certificate() }.covers());
        assert!(!RepeatCertificate { safe_ticks: Some(SAFE_TICKS - 1.0), ..exact_certificate() }.covers());
    }
}
