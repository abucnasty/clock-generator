//! Decoded return witnesses from exact repeat-certificate keys.
#![forbid(unsafe_code)]

use serde::Serialize;

use crate::build::copies::{twin_of, COPY_NUMBER_STRIDE};
use crate::config::Labels;
use crate::execution::loss::SharedEntry;
use crate::execution::repeat_certificate::RepeatEvidence;
use crate::world::{Item, World};
use crate::world::repeat_key::{witness_state, StateKey};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum WitnessKind {
    Machines,
    Hands,
    Lanes,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct WitnessBins {
    pub from: i64,
    pub to: i64,
    pub bin_ticks: i64,
    pub period_ticks: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct WitnessItemCount {
    pub item: crate::ItemRef,
    pub count: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct WitnessMachine {
    pub entity_id: String,
    pub copy: u64,
    pub inputs: Vec<WitnessItemCount>,
    pub outputs: Vec<WitnessItemCount>,
    pub crafting_progress: f64,
    pub productivity_progress: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct WitnessHand {
    pub inserter_id: String,
    pub copy: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub item: Option<crate::ItemRef>,
    pub count: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct WitnessLane {
    pub belt_id: u64,
    pub lane: u8,
    pub items: Vec<WitnessItemCount>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ReturnWitness {
    pub bins: WitnessBins,
    pub machines: Vec<WitnessMachine>,
    pub hands: Vec<WitnessHand>,
    pub lanes: Vec<WitnessLane>,
    pub covered: Vec<WitnessKind>,
}

pub(crate) struct WitnessMachineMeta {
    pub entity_id: String,
    pub copy: u64,
    pub recipe_seconds: f64,
    pub inputs: Vec<(Item, bool)>,
    pub outputs: Vec<Item>,
}

pub(crate) struct WitnessHandMeta {
    pub inserter_id: String,
    pub copy: u64,
}

pub(crate) struct WitnessLaneMeta {
    pub belt_id: u64,
    pub lane: u8,
    pub item: crate::ItemRef,
}

pub(crate) struct WitnessMeta {
    pub items: Vec<crate::ItemRef>,
    pub casting: bool,
    pub machines: Vec<WitnessMachineMeta>,
    pub hands: Vec<WitnessHandMeta>,
    pub lanes: Option<Vec<WitnessLaneMeta>>,
}

pub(crate) struct WitnessState {
    pub machines: Vec<WitnessMachine>,
    pub hands: Vec<WitnessHand>,
    pub lanes: Vec<WitnessLane>,
    pub covered: Vec<WitnessKind>,
}

fn split_copy_id(label: &str) -> (String, u64) {
    let copy = label
        .rsplit_once(':')
        .and_then(|(_, n)| n.parse::<u64>().ok())
        .map_or(1, |n| n / COPY_NUMBER_STRIDE + 1);
    (twin_of(label), copy)
}

impl WitnessMeta {
    pub(crate) fn of(world: &World, labels: &Labels, lanes: Option<&[SharedEntry]>) -> Self {
        let machines = world
            .machines
            .iter()
            .zip(&labels.machines)
            .map(|(m, label)| {
                let (entity_id, copy) = split_copy_id(label);
                let inputs: Vec<(Item, bool)> = m.inputs.iter().map(|v| (v.item, v.self_kept)).collect();
                let mut outputs = Vec::new();
                for &(item, _) in &m.results {
                    let shared_non_self = inputs.iter().any(|&(inp, self_kept)| !self_kept && inp == item);
                    if !shared_non_self && !outputs.contains(&item) {
                        outputs.push(item);
                    }
                }
                WitnessMachineMeta {
                    entity_id,
                    copy,
                    recipe_seconds: m.recipe_seconds,
                    inputs,
                    outputs,
                }
            })
            .collect();

        let hands = labels
            .inserters
            .iter()
            .map(|(label, number)| WitnessHandMeta {
                inserter_id: twin_of(label),
                copy: number / COPY_NUMBER_STRIDE + 1,
            })
            .collect();

        let lanes = lanes.map(|entries| {
            entries
                .iter()
                .map(|entry| WitnessLaneMeta {
                    belt_id: entry.belt_id,
                    lane: entry.lane,
                    item: entry.item.clone(),
                })
                .collect()
        });

        Self {
            items: world.items.clone(),
            casting: world.casting.is_some(),
            machines,
            hands,
            lanes,
        }
    }
}

fn vec_cap_bytes<T>(v: &Vec<T>) -> usize {
    v.capacity() * std::mem::size_of::<T>()
}

fn item_counts_bytes(items: &Vec<WitnessItemCount>) -> usize {
    vec_cap_bytes(items) + items.iter().map(|ic| ic.item.name.capacity()).sum::<usize>()
}

impl ReturnWitness {
    pub(crate) fn from_key(
        key: &StateKey,
        bonus: &[f64],
        meta: &WitnessMeta,
        evidence: RepeatEvidence,
        bin_ticks: i64,
    ) -> Option<Self> {
        let state = witness_state(key, bonus, meta)?;
        let from = evidence.closing_bin - evidence.repeat_ticks / bin_ticks;
        Some(Self {
            bins: WitnessBins {
                from,
                to: evidence.closing_bin,
                bin_ticks,
                period_ticks: evidence.repeat_ticks,
            },
            machines: state.machines,
            hands: state.hands,
            lanes: state.lanes,
            covered: state.covered,
        })
    }

    pub(crate) fn clone_bytes(&self) -> usize {
        let machines = vec_cap_bytes(&self.machines)
            + self
                .machines
                .iter()
                .map(|m| m.entity_id.capacity() + item_counts_bytes(&m.inputs) + item_counts_bytes(&m.outputs))
                .sum::<usize>();
        let hands = vec_cap_bytes(&self.hands)
            + self
                .hands
                .iter()
                .map(|h| h.inserter_id.capacity() + h.item.as_ref().map_or(0, |i| i.name.capacity()))
                .sum::<usize>();
        let lanes = vec_cap_bytes(&self.lanes)
            + self
                .lanes
                .iter()
                .map(|l| item_counts_bytes(&l.items))
                .sum::<usize>();
        std::mem::size_of::<Self>() + machines + hands + lanes + vec_cap_bytes(&self.covered)
    }
}

/// Test-only: the live world's state at a decoded witness's closing boundary, read from the simulator and not from the
/// key, so that a test can hold every published loss-trial witness against the world it came from
#[cfg(test)]
pub(crate) mod live_check {
    use std::cell::RefCell;

    use super::*;

    thread_local! {
        /// `Some` while a test records: each loss-trial proof's decoded witness beside the live world's
        pub(crate) static PAIRS: RefCell<Option<Vec<(Option<ReturnWitness>, ReturnWitness)>>> = const { RefCell::new(None) };
    }

    fn id_and_copy(label: &str, number: u64) -> (String, u64) {
        let kind = label.rsplit_once(':').map_or(label, |(kind, _)| kind);
        (format!("{kind}:{}", number % 100_000), number / 100_000 + 1)
    }

    fn label_number(label: &str) -> u64 {
        label.rsplit_once(':').and_then(|(_, n)| n.parse().ok()).expect("a numbered label")
    }

    /// The witness the live world gives: machines, hands and the run's shared lanes as they stand at `world.tick`
    pub(crate) fn live(world: &World, labels: &Labels, lanes: Option<&[SharedEntry]>, bins: WitnessBins) -> ReturnWitness {
        let items = &world.items;
        let machines = world.machines.iter().zip(&labels.machines).map(|(m, label)| {
            let (entity_id, copy) = id_and_copy(label, label_number(label));
            let inputs = m.inputs.iter().map(|v| WitnessItemCount {
                item: items[v.item].clone(),
                count: if v.self_kept { m.self_inventory.get(v.item) } else { m.inventory.get(v.item) },
            }).collect();
            let mut outputs: Vec<WitnessItemCount> = Vec::new();
            for &(item, _) in &m.results {
                let listed = m.inputs.iter().any(|v| !v.self_kept && v.item == item) || outputs.iter().any(|o| o.item == items[item]);
                if !listed {
                    outputs.push(WitnessItemCount { item: items[item].clone(), count: m.inventory.get(item) });
                }
            }
            WitnessMachine {
                entity_id, copy, inputs, outputs,
                crafting_progress: if m.recipe_seconds == 0.0 { 0.0 } else { m.seconds / m.recipe_seconds },
                productivity_progress: m.bonus_progress,
            }
        }).collect();
        let hands = world.inserters.iter().zip(&labels.inserters).map(|(ins, (label, number))| {
            let (inserter_id, copy) = id_and_copy(label, *number);
            match ins.held.filter(|&(_, n)| n != 0.0) {
                Some((item, n)) => WitnessHand { inserter_id, copy, item: Some(items[item].clone()), count: n },
                None => WitnessHand { inserter_id, copy, item: None, count: 0.0 },
            }
        }).collect();
        let mut covered = vec![WitnessKind::Machines, WitnessKind::Hands];
        let lanes: Vec<WitnessLane> = match lanes.filter(|l| !l.is_empty()) {
            None => vec![],
            Some(entries) => {
                assert_eq!(entries.len(), world.belts.shared_lanes.len(), "one shared lane per row");
                covered.push(WitnessKind::Lanes);
                entries.iter().zip(&world.belts.shared_lanes).map(|(entry, lane)| {
                    let mut lane = lane.clone();
                    lane.advance_to(world.tick);
                    WitnessLane { belt_id: entry.belt_id, lane: entry.lane, items: vec![WitnessItemCount { item: entry.item.clone(), count: lane.items() }] }
                }).collect()
            }
        };
        ReturnWitness { bins, machines, hands, lanes, covered }
    }

    /// Records a proof's decoded witness beside the live world's, when a test records
    pub(crate) fn record(world: &World, labels: &Labels, lanes: Option<&[SharedEntry]>, bins: WitnessBins, decoded: Option<&ReturnWitness>) {
        PAIRS.with(|pairs| {
            if let Some(pairs) = pairs.borrow_mut().as_mut() {
                pairs.push((decoded.cloned(), live(world, labels, lanes, bins)));
            }
        });
    }
}

#[cfg(test)]
#[path = "return_witness_tests.rs"]
mod return_witness_tests;
