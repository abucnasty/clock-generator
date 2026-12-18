//! Drift and threshold evidence for clock repeats. Loss jumps use their own exact comparison.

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

#[derive(Default, Clone)]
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
        Self::resume(ThresholdMargins::for_machines(machines))
    }

    pub fn resume(margins: ThresholdMargins) -> Self {
        Self(MARGINS.with(|slot| slot.replace(Some(margins))))
    }

    pub fn take(&self) -> ThresholdMargins {
        MARGINS.with(|slot| {
            let mut slot = slot.borrow_mut();
            let current = slot.as_mut().expect("active repeat threshold tracking");
            let next = ThresholdMargins::for_machines(current.bonus.len());
            std::mem::replace(current, next)
        })
    }

    pub fn index_machines(world: &mut crate::world::World) -> Vec<Option<usize>> {
        world.machines.iter_mut().enumerate()
            .map(|(index, machine)| machine.bonus_margin_index.replace(index)).collect()
    }

    pub fn restore_indices(world: &mut crate::world::World, earlier: Vec<Option<usize>>) {
        for (machine, index) in world.machines.iter_mut().zip(earlier) {
            machine.bonus_margin_index = index;
        }
    }

    /// The indices are an observation detail. Restore them before returning to an ordinary recorder.
    pub fn indexed<T>(world: &mut crate::world::World, work: impl FnOnce(&mut crate::world::World) -> T) -> T {
        let earlier = Self::index_machines(world);
        let result = work(world);
        Self::restore_indices(world, earlier);
        result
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
    pair_drift([(a, b), (b, c), (c, d)])
}

fn pair_drift(pairs: [(&[f64], &[f64]); 3]) -> Option<Vec<(f64, Direction)>> {
    let count = pairs[0].0.len();
    if pairs.iter().any(|(before, after)| before.len() != count || after.len() != count) {
        return None;
    }
    (0..count).map(|index| {
        let steps = pairs.map(|(before, after)| after[index] - before[index]);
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
    measure_drift(linear_drift(states)?, margins, period, ticks, false)
}

fn measure_drift(changes: Vec<(f64, Direction)>, margins: &[ThresholdMargins], period: usize, ticks: i64, overlapping: bool)
    -> Option<RepeatCertificate>
{
    let mut drift: f64 = 0.0;
    let mut ulp: f64 = 0.0;
    let mut margin = f64::INFINITY;
    let mut below = f64::INFINITY;
    let mut above = f64::INFINITY;
    for (machine, (magnitude, direction)) in changes.into_iter().enumerate().filter(|(_, (d, _))| *d > 0.0) {
        drift = drift.max(magnitude);
        for bin in margins {
            let sides = &bin.bonus[machine];
            below = below.min(sides.below);
            above = above.min(sides.above);
            margin = margin.min(match direction {
                Direction::Rising => sides.below,
                Direction::Falling => sides.above,
                Direction::Mixed => sides.below.min(sides.above),
            });
        }
        let mut count_ulp = |repeat: &[ThresholdMargins]| {
            let sum = repeat.iter().map(|bin| bin.bonus[machine].ulp).sum::<f64>();
            ulp = ulp.max(sum);
        };
        if overlapping {
            margins.windows(period).for_each(&mut count_ulp);
        } else {
            margins.chunks(period).for_each(&mut count_ulp);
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

/// Pairs at three consecutive stride boundaries. An entry's number is in stride units;
/// margins and evidence use the caller's base bins, including bins between key reads.
pub(super) struct PairObservations {
    stride: usize,
    bin_ticks: i64,
    margins: Vec<ThresholdMargins>,
    keys: HashMap<StateKey, usize>,
    groups: Vec<Vec<usize>>,
    boundaries: Vec<(usize, Vec<f64>)>,
}

impl PairObservations {
    pub(super) fn clone_bytes(&self) -> usize {
        use crate::world::clone_bytes::{hash_buckets, nested_bytes, slice_bytes};
        let buckets = hash_buckets(self.keys.len());
        // The table holds each key and group inline, one control byte per bucket,
        // and one trailing SIMD control group. continuation_clone reserves by len.
        let table_bytes = if buckets == 0 { 0 } else {
            buckets * (std::mem::size_of::<(StateKey, usize)>() + 1) + 32
        };
        table_bytes + self.keys.keys().map(StateKey::continuation_clone_bytes).sum::<usize>()
            + nested_bytes(&self.groups) + slice_bytes(&self.margins)
            + self.margins.iter().map(|margin| slice_bytes(&margin.bonus)).sum::<usize>()
            + slice_bytes(&self.boundaries) + self.boundaries.iter().map(|(_, values)| slice_bytes(values)).sum::<usize>()
    }

    pub(super) fn continuation_clone(&self) -> Self {
        let mut keys = HashMap::with_capacity(self.keys.len());
        keys.extend(self.keys.iter().map(|(key, group)| (key.clone(), *group)));
        Self { stride: self.stride, bin_ticks: self.bin_ticks, margins: self.margins.clone(), keys,
            groups: self.groups.clone(), boundaries: self.boundaries.clone() }
    }

    pub fn new(stride: usize, bin_ticks: i64) -> Self {
        Self { stride, bin_ticks, margins: vec![], keys: HashMap::new(), groups: vec![], boundaries: vec![] }
    }

    pub fn push_margin(&mut self, margin: ThresholdMargins) {
        self.margins.push(margin);
    }

    pub fn capture(&mut self, world: &crate::world::World, loss: bool) -> Result<Option<(RepeatEvidence, StateKey, Vec<f64>)>, String> {
        let mut key = StateKey::default();
        let mut values = Vec::new();
        let read = if loss { crate::world::repeat_key::loss_certificate_key_into } else { crate::keys::certificate_key_into };
        read(&mut world.clone(), &mut key, &mut values)?;
        Ok(self.observe(key, values))
    }

    pub fn at_boundary(&self) -> bool {
        self.margins.len() % self.stride == 0
    }

    fn observe(&mut self, key: StateKey, values: Vec<f64>) -> Option<(RepeatEvidence, StateKey, Vec<f64>)> {
        let closing = self.boundaries.len();
        debug_assert_eq!(closing * self.stride, self.margins.len());
        let Some(&group) = self.keys.get(&key) else {
            let group = self.groups.len();
            self.keys.insert(key, group);
            self.groups.push(vec![closing]);
            self.boundaries.push((group, values));
            return None;
        };
        let same_structure = &mut self.groups[group];
        let evidence = |earlier, observed_repeats, certificate| RepeatEvidence {
            first_bin: (earlier * self.stride) as i64,
            closing_bin: (closing * self.stride) as i64,
            repeat_ticks: ((closing - earlier) * self.stride) as i64 * self.bin_ticks,
            observed_repeats,
            certificate,
        };
        for &earlier in same_structure.iter().rev() {
            if exact(&self.boundaries[earlier].1, &values) {
                return Some((evidence(earlier, 1, exact_certificate()), key, values));
            }
        }
        for &earlier in same_structure.iter().rev().take_while(|&&earlier| earlier >= 2) {
            let [a, b] = [2, 1].map(|offset| {
                let (before_key, before) = &self.boundaries[earlier - offset];
                let (after_key, after) = &self.boundaries[closing - offset];
                (before_key == after_key).then_some((before.as_slice(), after.as_slice()))
            });
            let (Some(a), Some(b)) = (a, b) else { continue };
            let Some(changes) = pair_drift([a, b, (&self.boundaries[earlier].1, &values)]) else { continue };
            let period = (closing - earlier) * self.stride;
            let ticks = period as i64 * self.bin_ticks;
            let margins = &self.margins[(earlier - 2) * self.stride..];
            if let Some(certificate) = measure_drift(changes, margins, period, ticks, true).filter(|proof| proof.covers()) {
                return Some((
                    RepeatEvidence {
                        first_bin: ((earlier - 2) * self.stride) as i64,
                        ..evidence(earlier, 3, certificate)
                    },
                    key,
                    values,
                ));
            }
        }
        same_structure.push(closing);
        self.boundaries.push((group, values));
        None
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
    margins: Vec<ThresholdMargins>,
    pub best: Option<RepeatEvidence>,
    pub first_match: Option<RepeatEvidence>,
}

impl RepeatObservations {
    pub fn observe(
        &mut self,
        key: StateKey,
        values: Vec<f64>,
        boundary: i64,
        bin_ticks: i64,
        margin: ThresholdMargins,
    ) -> Option<(RepeatEvidence, StateKey, Vec<f64>)> {
        self.margins.push(margin);
        let Some(same_structure) = self.boundaries.get_mut(&key) else {
            self.boundaries.insert(key, vec![(boundary, values)]);
            return None;
        };
        if let Some((earlier, _)) = same_structure.iter().rev().find(|(_, previous)| exact(previous, &values)) {
            return Some((
                RepeatEvidence {
                    first_bin: *earlier, closing_bin: boundary, repeat_ticks: (boundary - earlier) * bin_ticks,
                    observed_repeats: 1, certificate: exact_certificate(),
                },
                key,
                values,
            ));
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
                return Some((evidence, key, values));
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
    fn pairs_certify_two_stride_boundaries_after_the_first_match() {
        let mut world = crate::world::tests::belt_machine("iron-gear-wheel", 16);
        let drift = 2f64.powi(-49);
        let mut readings = PairObservations::new(1, 120);
        for boundary in 0..=35 {
            let mut key = StateKey::default();
            world.machines[0].seconds = (boundary % 33) as f64 / 1000.0;
            crate::keys::certificate_key_into(&mut world, &mut key, &mut Vec::new()).unwrap();
            if boundary > 0 {
                let mut margin = ThresholdMargins::for_machines(1);
                margin.note_bonus(0, -0.01, false);
                readings.push_margin(margin);
            }
            let proof = readings.observe(key, vec![0.5 + (boundary / 33) as f64 * drift]);
            if boundary == 35 {
                let (proof, witness_key, witness_bonus) = proof.unwrap();
                assert_eq!((proof.first_bin, proof.closing_bin, proof.repeat_ticks), (0, 35, 3960));
                assert_eq!(proof.certificate.drift_per_repeat, drift);
                let labels = crate::config::Labels {
                    machines: (1..=world.machines.len()).map(|i| format!("machine:{i}")).collect(),
                    inserters: (1..=world.inserters.len()).map(|i| (format!("inserter:{i}"), i as u64)).collect(),
                    ..Default::default()
                };
                let meta = crate::execution::return_witness::WitnessMeta::of(&world, &labels, None);
                let witness = crate::execution::return_witness::ReturnWitness::from_key(
                    &witness_key, &witness_bonus, &meta, proof, 120,
                ).expect("drifting proof witness decodes");
                assert_eq!(witness.machines[0].productivity_progress.to_bits(), (0.5 + drift).to_bits());
                assert_eq!(witness.bins.from, 2);
                assert_eq!(witness.bins.to, 35);
                assert_eq!(witness.bins.period_ticks, 3960);
            } else {
                assert!(proof.is_none());
            }
        }
    }

    #[test]
    fn pair_drift_shares_the_band_and_sign_rule() {
        let ulp = f64::EPSILON;
        let start = &[1.0];
        let positive = &[1.0 + ulp];
        let negative = &[1.0 - ulp];
        assert!(pair_drift([(start, positive), (start, &[1.0 + 8.0 * ulp]), (start, positive)]).is_none());
        let mut margin = ThresholdMargins::for_machines(1);
        margin.note_bonus(0, -0.01, false);
        margin.note_bonus(0, PROGRESS_EPSILON, true);
        let proof = |pairs| measure_drift(pair_drift(pairs).unwrap(), std::slice::from_ref(&margin), 1, 3960, true).unwrap();
        assert_eq!(proof([(start, positive), (start, negative), (start, start)]).margin, Some(PROGRESS_EPSILON));
        assert_eq!(proof([(start, positive), (start, start), (start, positive)]).margin, Some(0.01));
    }

    #[test]
    fn pair_margins_include_overlapping_repeats_and_an_exact_pair_needs_no_extra_stride() {
        let mut readings = PairObservations::new(2, 60);
        assert!(readings.observe(StateKey::default(), vec![0.5]).is_none());
        readings.push_margin(Default::default());
        readings.push_margin(Default::default());
        let (exact, _, _) = readings.observe(StateKey::default(), vec![0.5]).unwrap();
        assert_eq!((exact.closing_bin, exact.repeat_ticks, exact.observed_repeats), (2, 120, 1));
        assert_eq!(exact.certificate.safe_ticks, None);

        let margins = [1.0, 10.0, 10.0, 1.0].map(|ulp| {
            let mut margins = ThresholdMargins::for_machines(1);
            margins.bonus[0].ulp = ulp;
            margins
        });
        let proof = measure_drift(vec![(f64::EPSILON, Direction::Rising)], &margins, 2, 120, true).unwrap();
        assert_eq!(proof.ulp_per_repeat, 20.0);
    }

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
        let (proof, _, _) = readings.observe(StateKey::default(), vec![0.5], 1, 528, Default::default()).unwrap();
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
        assert_eq!(observe(3).unwrap().0.observed_repeats, 3);
    }

    #[test]
    fn the_ten_hour_floor_is_inclusive() {
        assert!(RepeatCertificate { safe_ticks: Some(SAFE_TICKS), ..exact_certificate() }.covers());
        assert!(!RepeatCertificate { safe_ticks: Some(SAFE_TICKS - 1.0), ..exact_certificate() }.covers());
    }
}
