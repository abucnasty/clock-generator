//! The run answer sent to both hosts. Large tick series borrow their recording.
#![forbid(unsafe_code)]

use crate::{codec, history, run, states, stock};
use serde::ser::SerializeSeq;
use serde::{Serialize, Serializer};
use serde_json::Value;
use std::collections::BTreeMap;

#[derive(Serialize)]
#[serde(untagged)]
pub(crate) enum Number {
    Finite(f64),
    Marker {
        #[serde(rename = "~")]
        value: &'static str,
    },
}

impl From<f64> for Number {
    fn from(x: f64) -> Self {
        let value = if x.is_nan() {
            "NaN"
        } else if x == f64::INFINITY {
            "+Inf"
        } else if x == f64::NEG_INFINITY {
            "-Inf"
        } else if x == 0.0 && x.is_sign_negative() {
            "-0"
        } else {
            return Self::Finite(x);
        };
        Self::Marker { value }
    }
}

pub(crate) fn serialize_number<S: Serializer>(x: &f64, serializer: S) -> Result<S::Ok, S::Error> {
    Number::from(*x).serialize(serializer)
}

pub(crate) fn serialize_optional_number<S: Serializer>(x: &Option<f64>, serializer: S) -> Result<S::Ok, S::Error> {
    x.map(Number::from).serialize(serializer)
}

pub(crate) fn serialize_numbers<S: Serializer>(xs: &[f64], serializer: S) -> Result<S::Ok, S::Error> {
    serializer.collect_seq(xs.iter().copied().map(Number::from))
}

pub(crate) fn serialize_optional_numbers<S: Serializer>(xs: &Option<Vec<f64>>, serializer: S) -> Result<S::Ok, S::Error> {
    match xs {
        Some(xs) => serialize_numbers(xs, serializer),
        None => serializer.serialize_none(),
    }
}

// A missing before-run member shortens the tuple. An explicit missing tick occupies the fifth slot.
impl Serialize for history::Window {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let (start, end, amount) = (Number::from(self.start), Number::from(self.end), Number::from(self.amount));
        match self.before_run {
            None => (&self.item, start, end, amount).serialize(serializer),
            Some(tick) => (&self.item, start, end, amount, tick.map(Number::from)).serialize(serializer),
        }
    }
}

#[derive(Serialize)]
struct Entity<'a> {
    entity_id: &'a str,
    entity_type: &'a str,
    initial_status: &'static str,
    initial_factorio_state: &'static str,
    #[serde(flatten)]
    columns: &'a states::Columns,
}

#[derive(Serialize)]
struct Transitions<'a> {
    total_duration_ticks: Number,
    reasons: &'a [states::Named],
    entities: Vec<Entity<'a>>,
}

impl<'a> From<&'a states::Sealed> for Transitions<'a> {
    fn from(sealed: &'a states::Sealed) -> Self {
        let entities = sealed
            .entities
            .iter()
            .map(|(id, kind, columns)| Entity {
                entity_id: id,
                entity_type: kind,
                columns,
                initial_status: columns.from.first().map_or("UNKNOWN", |&x| states::STATUS_NAMES[x as usize]),
                initial_factorio_state: columns
                    .state
                    .first()
                    .map_or("unknown", |&x| states::FACTORIO_STATE_NAMES[x as usize]),
            })
            .collect();
        Self {
            total_duration_ticks: Number::from(sealed.total_duration_ticks),
            reasons: &sealed.reasons,
            entities,
        }
    }
}

enum Samples<'a> {
    Numbers(&'a [f64]),
    Names(&'a [u8], fn(u8) -> &'static str),
    Items(&'a [Option<usize>], &'a [String]),
    Flags(&'a [bool]),
}

struct Series<'a, const RUNS: bool>(Samples<'a>);

impl<const RUNS: bool> Serialize for Series<'_, RUNS> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        fn write<S: Serializer, T: Copy, V: Serialize>(
            serializer: S,
            values: &[T],
            runs: bool,
            equal: impl Fn(T, T) -> bool,
            encode: impl Fn(T) -> V,
        ) -> Result<S::Ok, S::Error> {
            if !runs {
                return serializer.collect_seq(values.iter().copied().map(encode));
            }
            let mut list = serializer.serialize_seq(None)?;
            let mut remaining = values;
            while let Some((&first, tail)) = remaining.split_first() {
                let count = 1 + tail.iter().take_while(|&&v| equal(first, v)).count();
                list.serialize_element(&encode(first))?;
                list.serialize_element(&count)?;
                remaining = &remaining[count..];
            }
            list.end()
        }
        match self.0 {
            Samples::Numbers(v) => write(serializer, v, RUNS, |a, b| a.to_bits() == b.to_bits(), Number::from),
            Samples::Names(v, name) => write(serializer, v, RUNS, |a, b| a == b, name),
            Samples::Items(v, items) => write(serializer, v, RUNS, |a, b| a == b, |i| i.map_or("", |k| &items[k])),
            Samples::Flags(v) => write(serializer, v, RUNS, |a, b| a == b, |flag| flag),
        }
    }
}

#[derive(Serialize)]
struct Machine<'a, const RUNS: bool> {
    machine_id: &'a str,
    recipe: &'a str,
    inputs: BTreeMap<&'a str, Series<'a, RUNS>>,
    outputs: BTreeMap<&'a str, Series<'a, RUNS>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    fuel: Option<Option<Series<'a, RUNS>>>,
    status: Series<'a, RUNS>,
    products_finished: Series<'a, RUNS>,
    crafts_started: Series<'a, RUNS>,
    #[serde(skip_serializing_if = "Option::is_none")]
    results_placed: Option<Series<'a, RUNS>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    fuel_taken: Option<Series<'a, RUNS>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    fuel_put_in: Option<Series<'a, RUNS>>,
    crafting_progress: Series<'a, RUNS>,
    bonus_progress: Series<'a, RUNS>,
}

#[derive(Serialize)]
struct Inserter<'a, const RUNS: bool> {
    inserter_id: &'a str,
    held: Series<'a, RUNS>,
    held_item: Series<'a, RUNS>,
    status: Series<'a, RUNS>,
    factorio_state: Series<'a, RUNS>,
    at_pickup: Series<'a, RUNS>,
    #[serde(skip_serializing_if = "Option::is_none")]
    drop_room: Option<Series<'a, RUNS>>,
}

#[derive(Serialize)]
pub(crate) struct Stock<'a, const RUNS: bool> {
    ticks: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    detail: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    form: Option<&'static str>,
    machines: Vec<Machine<'a, RUNS>>,
    inserters: Vec<Inserter<'a, RUNS>>,
}

impl<'a, const RUNS: bool> From<&'a stock::Stock> for Stock<'a, RUNS> {
    fn from(st: &'a stock::Stock) -> Self {
        let numbers = |values: &'a Vec<f64>| Series(Samples::Numbers(values));
        let machines = st
            .machines
            .iter()
            .zip(&st.machine_names)
            .map(|(m, (id, recipe))| Machine {
                machine_id: id,
                recipe,
                inputs: m.inputs.iter().map(|(i, _, v)| (st.items[*i].as_str(), numbers(v))).collect(),
                outputs: m.outputs.iter().map(|(i, v)| (st.items[*i].as_str(), numbers(v))).collect(),
                fuel: m
                    .fuel_items
                    .as_ref()
                    .map(|(_, v)| Some(numbers(v)))
                    .or_else(|| st.full().then_some(None)),
                status: Series(Samples::Names(&m.status, codec::machine_status_name)),
                products_finished: numbers(&m.products_finished),
                crafts_started: numbers(&m.crafts_started),
                results_placed: m.results_placed.as_ref().map(numbers),
                fuel_taken: m.fuel.as_ref().map(|(taken, _)| numbers(taken)),
                fuel_put_in: m.fuel.as_ref().map(|(_, put)| numbers(put)),
                crafting_progress: numbers(&m.crafting_progress),
                bonus_progress: numbers(&m.bonus_progress),
            })
            .collect();
        let inserters = st
            .inserters
            .iter()
            .enumerate()
            .map(|(i, a)| Inserter {
                inserter_id: &st.inserter_ids[i],
                held: numbers(&a.held),
                held_item: Series(Samples::Items(&a.held_item, &st.items)),
                status: Series(Samples::Names(&a.status, codec::inserter_status_name)),
                factorio_state: Series(Samples::Names(&a.factorio_state, |x| states::FACTORIO_STATE_NAMES[x as usize])),
                at_pickup: Series(Samples::Flags(&a.at_pickup)),
                drop_room: a.drop_room.as_ref().map(|v| Series(Samples::Flags(v))),
            })
            .collect();
        Self {
            ticks: st.ticks,
            detail: (!st.full()).then_some(st.detail),
            form: RUNS.then_some("runs"),
            machines,
            inserters,
        }
    }
}

#[derive(Serialize)]
#[serde(untagged)]
enum StockEncoding<'a> {
    Plain(Stock<'a, false>),
    Runs(Stock<'a, true>),
    Periods(Value),
}

#[derive(Serialize)]
#[serde(untagged)]
enum Member<'a, T> {
    Value(T),
    Refused { refused: &'a str },
}

fn selected<'a, T, V>(result: &'a Option<Result<T, String>>, project: impl FnOnce(&'a T) -> V) -> Option<Member<'a, V>> {
    result.as_ref().map(|r| match r {
        Ok(value) => Member::Value(project(value)),
        Err(refused) => Member::Refused { refused },
    })
}

#[derive(Serialize)]
struct ReaderTicks {
    count: u64,
    last: i64,
}

#[derive(Serialize)]
struct Answer<'a> {
    ok: bool,
    fields: Value,
    loops: &'a run::Loops,
    ticks: u64,
    loop_count: u64,
    fills: Vec<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    transfers: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    final_history: Option<Member<'a, &'a history::FinalHistory>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    transitions: Option<Member<'a, Transitions<'a>>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    stock: Option<Member<'a, StockEncoding<'a>>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    fuel_levels: Option<&'a [crate::fuel::Series]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    timeline_recording: Option<&'a Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    wake_activations: Option<&'a [Value]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    shadow: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    transfer_plan: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    copies: Option<&'a Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    output_cycle_plan: Option<Member<'a, Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    plan_marks: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    final_hand_drops: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    growing_control_key: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    planning_key_counts: Option<&'a Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    timetable: Option<&'a [crate::timetable::Record]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    reader_ticks: Option<ReaderTicks>,
    #[serde(skip_serializing_if = "Option::is_none")]
    output_block_rows: Option<&'a [Vec<[f64; 2]>]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    drops: Option<&'a Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    copies_at_ends: Option<&'a [Value]>,
}

/// One complete run answer. Optional members are written only when the recording produced them.
pub fn outcome_text(o: &run::RunOutcome, members: run::Members) -> String {
    let answer = Answer {
        ok: true,
        fields: codec::fields_as_codec(&o.fields),
        loops: &o.loops,
        ticks: o.loops.ticks(),
        loop_count: o.loops.count(),
        fills: o.fill.iter().map(codec::fill_as_report).collect(),
        transfers: o.transfers.as_ref().map(codec::transfers_as_value),
        final_history: selected(&o.final_history, |h| h),
        transitions: selected(&o.transitions, Transitions::from),
        stock: selected(&o.stock, |s| {
            if members.stock_periods {
                StockEncoding::Periods(codec::stock_as_periods(s))
            } else if members.stock_runs {
                StockEncoding::Runs(Stock::from(s))
            } else {
                StockEncoding::Plain(Stock::from(s))
            }
        }),
        fuel_levels: o.fuel_levels.as_deref(),
        timeline_recording: o.timeline_recording.as_ref(),
        wake_activations: o.wake_activations.as_deref(),
        shadow: o.shadow.as_ref().map(codec::shadow_as_value),
        transfer_plan: o.transfer_plan.as_ref().map(codec::transfer_plan_as_value),
        copies: o.copies.as_ref(),
        output_cycle_plan: selected(&o.output_cycle_plan, |p| p.as_value()),
        plan_marks: o.plan_marks.as_ref().map(|p| p.as_value()),
        final_hand_drops: o.final_hand_drops,
        growing_control_key: o.growing_control_key,
        planning_key_counts: o.planning_key_counts.as_ref(),
        timetable: o.timetable.as_deref(),
        reader_ticks: o.reader_ticks.map(|(count, last)| ReaderTicks { count, last }),
        output_block_rows: o.output_block_rows.as_deref(),
        drops: o.drops.as_ref(),
        copies_at_ends: o.copies_at_ends.as_deref(),
    };
    serde_json::to_string(&answer).expect("an answer serializes")
}
