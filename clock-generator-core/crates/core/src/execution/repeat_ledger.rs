use crate::hash::FxHashMap;

use serde::Serialize;

use super::repeat_certificate::{RepeatEvidence, RepeatObservations};
use super::return_witness::{ReturnWitness, WitnessMeta};
use crate::world::{repeat_key as keys, World};

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum RepeatProof {
    Proved { evidence: RepeatEvidence },
    Sampled {
        window_cycles: f64,
        #[serde(skip_serializing_if = "Option::is_none")]
        reason: Option<SampleReason>,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SampleReason {
    ExactKeyFailed,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ForkReason {
    Cap,
    ForkFailed,
}

pub(super) fn check_fork_step() -> Result<(), String> {
    #[cfg(test)]
    if FAIL_FORK_STEP.get() {
        return Err("forced fork step failure".to_owned());
    }
    Ok(())
}

#[derive(Default)]
pub(super) struct ExactBoundaries {
    by_bin: FxHashMap<i64, (keys::StateKey, Vec<f64>)>,
    failed: bool,
}

impl ExactBoundaries {
    /// The rounded projection has already advanced the live belts. Read the exact projection
    /// directly from `&World` without cloning `world`.
    #[cfg(test)]
    pub fn capture(&mut self, world: &World, bin: i64, loss: bool) {
        self.capture_from_rounded(world, bin, loss, None);
    }

    pub fn capture_from_rounded(&mut self, world: &World, bin: i64, loss: bool, rounded: Option<&keys::StateKey>) {
        if self.failed {
            return;
        }
        #[cfg(test)]
        if FAIL_EXACT_READS.get() {
            self.failed = true;
            self.by_bin.clear();
            return;
        }
        let mut key = keys::StateKey::default();
        let mut bonus = Vec::new();
        if keys::certificate_key_from_advanced(world, loss, &mut key, &mut bonus, rounded).is_ok() {
            self.by_bin.insert(bin, (key, bonus));
        } else {
            self.failed = true;
            self.by_bin.clear();
        }
    }

    #[cfg(test)]
    fn capture_with(&mut self, world: &World, bin: i64,
        read: impl FnOnce(&mut World, &mut keys::StateKey, &mut Vec<f64>) -> Result<(), String>) {
        if !self.failed {
            let mut key = keys::StateKey::default();
            let mut bonus = Vec::new();
            if read(&mut world.clone(), &mut key, &mut bonus).is_ok() {
                self.by_bin.insert(bin, (key, bonus));
            } else {
                self.failed = true;
                self.by_bin.clear();
            }
        }
    }

    pub fn proof(&self, earlier: Option<i64>, closing: i64, bin_ticks: i64, window_cycles: f64) -> RepeatProof {
        if let Some(evidence) = earlier.and_then(|first| self.exact_match(first, closing, bin_ticks)) {
            return RepeatProof::Proved { evidence };
        }
        RepeatProof::Sampled { window_cycles, reason: self.failed.then_some(SampleReason::ExactKeyFailed) }
    }

    pub fn witness(
        &self,
        closing: i64,
        bin_ticks: i64,
        evidence: RepeatEvidence,
        meta: &WitnessMeta,
    ) -> Option<Box<ReturnWitness>> {
        let (key, bonus) = self.by_bin.get(&closing)?;
        ReturnWitness::from_key(key, bonus, meta, evidence, bin_ticks).map(Box::new)
    }

    fn exact_match(&self, first: i64, closing: i64, bin_ticks: i64) -> Option<RepeatEvidence> {
        let (before, before_bonus) = self.by_bin.get(&first)?;
        let (after, after_bonus) = self.by_bin.get(&closing)?;
        if before != after || before_bonus.len() != after_bonus.len()
            || before_bonus.iter().zip(after_bonus).any(|(a, b)| a.to_bits() != b.to_bits()) {
            return None;
        }
        let mut repeat = RepeatObservations::default();
        repeat.observe(before.clone(), before_bonus.clone(), first, bin_ticks, Default::default());
        repeat.observe(after.clone(), after_bonus.clone(), closing, bin_ticks, Default::default())
            .map(|(evidence, _, _)| evidence)
    }
}

#[cfg(test)]
thread_local! {
    pub(super) static FAIL_EXACT_READS: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    pub(super) static FAIL_FORK_STEP: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    pub(super) static FORK_HANDS_AT_NEXT_BOUNDARY: std::cell::RefCell<Option<Vec<Vec<f64>>>> = const { std::cell::RefCell::new(None) };
}

#[cfg(test)]
mod proof_ledger_tests {
    use super::*;
    use crate::shared_lane::SharedLane;
    use crate::world::tests::belt_machine;

    #[test]
    fn rounded_boundaries_and_live_belts_are_unchanged() {
        let mut original = belt_machine("iron-gear-wheel", 16);
        original.belts.traffics[0].positions.push(0.0);
        original.belts.lanes[0].motion.tracked = true;
        original.belts.lanes[0].motion.moving = true;
        original.belts.lanes[0].motion.gap = 32.0;
        let mut lane = SharedLane::empty_from_producer(32.0, 4.0, 4096.0);
        assert!(lane.place_produced_stack(0, 0.0, 4.0));
        original.belts.shared_lanes.push(lane);
        let mut observed = original.clone();
        let mut exact = ExactBoundaries::default();
        let (mut a, mut b) = (keys::StateKey::default(), keys::StateKey::default());
        for bin in 0..=3 {
            if bin > 0 {
                for _ in 0..120 {
                    original.run_tick().unwrap();
                    observed.run_tick().unwrap();
                }
            }
            keys::loss_key_into(&mut original, &mut a).unwrap();
            keys::loss_key_into(&mut observed, &mut b).unwrap();
            exact.capture(&observed, bin, true);
            assert_eq!(a, b);
            assert_eq!(keys::observed_words(&mut original.clone(), true).unwrap(),
                keys::observed_words(&mut observed.clone(), true).unwrap());
            assert_eq!(format!("{original:?}"), format!("{observed:?}"));
        }
    }

    #[test]
    fn a_rounded_match_with_bonus_drift_is_a_sample() {
        let mut world = belt_machine("iron-gear-wheel", 16);
        let mut exact = ExactBoundaries::default();
        let (mut a, mut b) = (keys::StateKey::default(), keys::StateKey::default());
        world.machines[0].bonus_progress = 0.25;
        keys::key_into(&mut world, false, &mut a).unwrap();
        exact.capture(&world, 0, false);
        exact.capture(&world, 1, false);
        let RepeatProof::Proved { evidence } = exact.proof(Some(0), 1, 120, 1.0) else {
            panic!("bit-equal boundaries must prove");
        };
        let labels = crate::config::Labels {
            machines: (1..=world.machines.len()).map(|i| format!("machine:{i}")).collect(),
            inserters: (1..=world.inserters.len()).map(|i| (format!("inserter:{i}"), i as u64)).collect(),
            ..Default::default()
        };
        let meta = WitnessMeta::of(&world, &labels, None);
        let witness = exact.witness(1, 120, evidence, &meta).expect("exact match decodes a witness");
        assert_eq!(witness.machines[0].productivity_progress, 0.25);
        assert_eq!((evidence.first_bin, evidence.closing_bin, evidence.repeat_ticks, evidence.observed_repeats),
            (0, 1, 120, 1));
        world.machines[0].bonus_progress += 2f64.powi(-49);
        keys::key_into(&mut world, false, &mut b).unwrap();
        assert_eq!(a, b);
        exact.capture(&world, 2, false);
        let sampled = exact.proof(Some(0), 2, 120, 2.0);
        assert_eq!(sampled, RepeatProof::Sampled { window_cycles: 2.0, reason: None });
        assert!(!matches!(sampled, RepeatProof::Proved { .. }));
    }

    #[test]
    fn an_exact_read_failure_keeps_the_live_world_and_records_the_sample() {
        let original = belt_machine("iron-gear-wheel", 16);
        let mut exact = ExactBoundaries::default();
        let mut observed = original.clone();
        keys::loss_key_into(&mut observed, &mut keys::StateKey::default()).unwrap();
        exact.capture(&observed, 0, true);
        let before = format!("{observed:?}");
        exact.capture_with(&observed, 1, |probe, _, _| {
            probe.run_tick()?;
            Err("forced exact read failure".to_owned())
        });
        assert_eq!(before, format!("{observed:?}"));
        assert_eq!(exact.proof(Some(0), 1, 120, 1.0), RepeatProof::Sampled {
            window_cycles: 1.0, reason: Some(SampleReason::ExactKeyFailed),
        });
        let labels = crate::config::Labels {
            machines: (1..=observed.machines.len()).map(|i| format!("machine:{i}")).collect(),
            inserters: (1..=observed.inserters.len()).map(|i| (format!("inserter:{i}"), i as u64)).collect(),
            ..Default::default()
        };
        let meta = WitnessMeta::of(&observed, &labels, None);
        let dummy = RepeatEvidence {
            first_bin: 0, closing_bin: 1, repeat_ticks: 120, observed_repeats: 1,
            certificate: crate::execution::repeat_certificate::RepeatCertificate {
                epsilon: 0.0, margin: None, drift_per_repeat: 0.0, safe_repeats: None,
                margin_below: None, margin_above: None, ulp_per_repeat: 0.0,
                safe_ticks: None, safe_ticks_two_sided: None, safe_ticks_strict: None,
            },
        };
        assert!(exact.witness(1, 120, dummy, &meta).is_none());
    }
}
