//! The run answer sent to both hosts. Large tick series borrow their recording.
#![forbid(unsafe_code)]

pub(crate) mod plan;
pub(crate) mod stock;

pub(crate) use self::stock::held_series;
use self::stock::{Periods, SeriesForm, Stock};
use self::plan::transfer_plan_as_value;
use crate::{history, run, states};
use crate::run::{Fields, FillReport, TransferHistory};
use crate::serialization::json_numbers::{codec_number, number, Number};
use crate::serialization::{undefined, written::list};
use serde::{Serialize, Serializer};
use serde_json::{json, value::RawValue, Value};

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

#[derive(Serialize)]
#[serde(untagged)]
enum StockEncoding<'a> {
    Plain(Stock<'a, false>),
    Runs(Stock<'a, true>),
    Periods(Periods<'a>),
}

#[derive(Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
enum PricedSpanAnswer<'a> {
    Proved {
        repeat: Value,
        stock: StockEncoding<'a>,
        ticks_added: i64,
        #[serde(skip_serializing_if = "Option::is_none")]
        return_witness: Option<&'a crate::execution::return_witness::ReturnWitness>,
    },
    Sampled { reason: Value, ticks_added: i64 },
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
struct Answer<'a> {
    ok: bool,
    fields: Value,
    loops: &'a run::Loops,
    ticks: u64,
    loop_count: u64,
    fills: Vec<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    transfers: Option<Transfers<'a>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    final_history: Option<Member<'a, &'a history::FinalHistory>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    transitions: Option<Member<'a, Transitions<'a>>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    stock: Option<Member<'a, StockEncoding<'a>>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    priced_span: Option<PricedSpanAnswer<'a>>,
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
    copies: Option<&'a RawValue>,
    #[serde(skip_serializing_if = "Option::is_none")]
    output_cycle_plan: Option<Member<'a, Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    plan_marks: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    final_hand_drops: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    timetable: Option<crate::timetable::Recording<'a>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    first_cycle_stability: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    output_block_rows: Option<&'a [Vec<[f64; 2]>]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    drops: Option<&'a RawValue>,
    #[serde(skip_serializing_if = "Option::is_none")]
    copies_at_ends: Option<&'a [Box<RawValue>]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    output_lines: Option<&'a RawValue>,
    #[serde(skip_serializing_if = "Option::is_none")]
    loss_feeds: Option<&'a Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    wake_count: Option<&'a RawValue>,
    // Keep this last so a cached answer can replace just the small ledger.
    loop_ledger: &'a crate::execution::outcome::LoopLedger,
}

/// One complete run answer. Optional members are written only when the recording produced them.
pub fn outcome_text(o: &run::RunOutcome, members: run::Members) -> String {
    outcome_text_with(o, members, Beside::default())
}

/// What the session reads beside a run, or of it, for the answer
#[derive(Default)]
pub(crate) struct Beside<'a> {
    /// session/loss_feeds.rs
    pub loss_feeds: Option<&'a Value>,
    /// recording/wake_count.rs
    pub wake_count: Option<&'a RawValue>,
    /// Told the bytes that writing the series as texts adds
    pub text_bytes: Option<&'a std::cell::Cell<usize>>,
    /// What the session will keep the stock as, and the names its series need (`SeriesForm::Held`)
    pub held: Option<(u64, &'a std::cell::RefCell<Vec<String>>)>,
}

/// `outcome_text` with the members of `beside`
pub(crate) fn outcome_text_with(o: &run::RunOutcome, members: run::Members, beside: Beside) -> String {
    let no_bytes = std::cell::Cell::new(0);
    let answer = Answer {
        ok: true,
        fields: fields_as_codec(&o.fields),
        loops: &o.loops,
        ticks: o.loops.ticks(),
        loop_count: o.loops.count(),
        fills: o.fill.iter().map(fill_as_report).collect(),
        transfers: o.transfers.as_ref().map(Transfers),
        final_history: selected(&o.final_history, |h| h),
        transitions: selected(&o.transitions, Transitions::from),
        stock: selected(&o.stock, |s| {
            if members.stock_periods {
                StockEncoding::Periods(Periods::of(s, match beside.held {
                    Some((id, names)) if members.stock_held => SeriesForm::Held(id, names),
                    _ if members.stock_texts || members.stock_held => SeriesForm::Text(beside.text_bytes.unwrap_or(&no_bytes)),
                    _ => SeriesForm::Json,
                }))
            } else if members.stock_runs {
                StockEncoding::Runs(Stock::from(s))
            } else {
                StockEncoding::Plain(Stock::from(s))
            }
        }),
        priced_span: o.priced_span.as_ref().map(|span| {
            use crate::execution::outcome::PricedSpan;
            match span {
                PricedSpan::Proved { repeat, stock, ticks_added, return_witness } => PricedSpanAnswer::Proved {
                    repeat: repeat_as_codec(repeat),
                    stock: StockEncoding::Runs(Stock::from(stock.as_ref())),
                    ticks_added: *ticks_added,
                    return_witness: return_witness.as_deref(),
                },
                PricedSpan::Sampled { reason, ticks_added } => PricedSpanAnswer::Sampled {
                    reason: json!(reason), ticks_added: *ticks_added,
                },
            }
        }),
        fuel_levels: o.fuel_levels.as_deref(),
        timeline_recording: o.timeline_recording.as_ref(),
        wake_activations: o.wake_activations.as_deref(),
        shadow: o.shadow.as_ref().map(shadow_as_value),
        transfer_plan: o.transfer_plan.as_ref().map(transfer_plan_as_value),
        copies: o.copies.as_deref(),
        output_cycle_plan: selected(&o.output_cycle_plan, |p| p.as_value()),
        plan_marks: o.plan_marks.as_ref().map(|p| p.as_value()),
        final_hand_drops: o.final_hand_drops,
        timetable: o.timetable.as_deref().map(|records| crate::timetable::Recording(records, members.timetable_runs)),
        first_cycle_stability: o.first_cycle_stability.as_ref().map(stability_as_codec),
        output_block_rows: o.output_block_rows.as_deref(),
        drops: o.drops.as_deref(),
        copies_at_ends: o.copies_at_ends.as_deref(),
        output_lines: o.output_lines.as_deref(),
        loss_feeds: beside.loss_feeds,
        wake_count: beside.wake_count,
        loop_ledger: &o.loop_ledger,
    };
    serde_json::to_string(&answer).expect("an answer serializes")
}

/// A cached answer has no work of its own. Replace the trailing ledger without parsing its histories.
pub(crate) fn reused_outcome_text(text: &str) -> String {
    let Some((answer, work)) = text.rsplit_once(",\"loop_ledger\":") else { return text.to_string() };
    let mut work: crate::execution::outcome::LoopLedger =
        serde_json::from_str(work.strip_suffix('}').expect("run answer")).expect("run ledger");
    work.reuse();
    format!("{answer},\"loop_ledger\":{}}}", serde_json::to_string(&work).expect("run ledger serializes"))
}

/// The core's fill report as `observeFills` gives it (backpressure-fill-step.ts 159-168)
pub(crate) fn fill_value(fill: &crate::run::BackpressureFill) -> Value {
    use crate::run::BackpressureFill::*;
    match fill {
        Repeat { ticks, period, phase_ticks } => json!({"ticks": ticks, "end":"repeat", "period":period, "phase_ticks":phase_ticks}),
        Cap { ticks, changing } => json!({"ticks":ticks, "end":"cap", "period":Value::Null, "phase_ticks":0, "changing":changing}),
    }
}

pub fn fill_as_report(f: &FillReport) -> Value {
    let mut report = json!({"window_cycle_ticks": number(f.window_cycle_ticks), "held_off": f.held_off});
    match &f.fill {
        Some(fill) => report["fill"] = fill_value(fill),
        None => report["kept_cold"] = json!(f.kept_cold),
    }
    report
}

fn stability_as_codec(s: &run::Stability) -> Value {
    let opt = |x: Option<f64>| x.map(number).unwrap_or_else(undefined);
    let mut stability = json!({"holds": s.holds, "actual_output_items": number(s.actual_output_items), "expected_output_items": number(s.expected_output_items),
        "used_lcm": number(s.used_lcm), "repeat_window_cycles": opt(s.repeat_window_cycles), "repeat_output_items": opt(s.repeat_output_items)});
    if let Some(balance) = &s.fluid_balance {
        stability["fluid_balance"] = balance.clone();
    }
    if !s.full_output_stocks.is_empty() {
        stability["full_output_chests"] = s.full_output_stocks.iter().map(|row| json!({
            "chest": row.chest, "item": row.item, "held": number(row.held), "inserters": row.inserters,
        })).collect();
    }
    // `...(export_shortfalls.length > 0 && { export_shortfalls })`: its last member
    if !s.export_shortfalls.is_empty() {
        stability["export_shortfalls"] = json!(s.export_shortfalls);
    }
    stability
}

fn repeat_as_codec(r: &run::StateRepeat) -> Value {
    let mut repeat = json!({"bin_ticks": number(r.bin_ticks), "window_cycles_per_bin": number(r.window_cycles_per_bin),
        "from_bin": number(r.from_bin), "cycle_bins": number(r.cycle_bins)});
    if let Some(certificate) = r.certification {
        repeat["certification"] = json!(certificate);
    }
    repeat
}

/// The twelve fields as the corpus codec has them (serializeInserterClocks for the clocks), in `CORPUS_FIELDS`' order
pub fn fields_as_codec(f: &Fields) -> Value {
    let mut clocks = serde_json::Map::new();
    for c in &f.inserter_clocks {
        clocks.insert(
            c.inserter.clone(),
            json!({"kind": c.kind, "modulus": number(c.modulus), "own_clock": c.own_clock, "window": {"start": number(c.start), "end": number(c.end)}}),
        );
    }
    let mut value = json!({
        "stability_check": stability_as_codec(&f.stability_check),
        "state_repeat": f.state_repeat.as_ref().map_or_else(undefined, repeat_as_codec),
        "disturbance_trial": f.disturbance_trial.as_ref().map_or_else(undefined, |loss| json!(loss)),
        "ticks_simulated": number(f.ticks_simulated),
        "recorded_duration.ticks": number(f.recorded_ticks),
        "clock_tick_at_start": number(f.clock_tick_at_start),
        "every_clock_runs_through": f.every_clock_runs_through,
        "total_expected_output": number(f.total_expected_output),
        "used_terminal_swing_count": number(f.used_terminal_swing_count),
        "pickups_from_the_take": number(f.pickups_from_the_take),
        "inserter_clocks": if clocks.is_empty() { undefined() } else { Value::Object(clocks) },
        "output_dropped_at_first_tick": f.output_dropped_at_first_tick.map_or_else(undefined, number),
    });
    if let Some(proof) = f.repeat_proof {
        value["repeat_proof"] = json!(proof);
    }
    if let Some(witness) = &f.return_witness {
        value["return_witness"] = json!(witness);
    }
    value
}

/// Two decoded values equal: numbers by the bit pattern of their double, arrays by position, objects by key in any order
/// (the codec's markers as the objects they are: two answers of the core write -0, NaN and the infinities only as markers)
pub fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => x.as_f64().map(f64::to_bits) == y.as_f64().map(f64::to_bits),
        (Value::Array(x), Value::Array(y)) => x.len() == y.len() && x.iter().zip(y).all(|(p, q)| same(p, q)),
        (Value::Object(x), Value::Object(y)) => x.len() == y.len() && x.iter().all(|(k, p)| y.get(k).is_some_and(|q| same(p, q))),
        _ => a == b,
    }
}

/// Two answer texts of the core are the same value (`same`); a text that is not JSON is the same as nothing
pub fn same_answer(a: &str, b: &str) -> bool {
    match (serde_json::from_str::<Value>(a), serde_json::from_str::<Value>(b)) {
        (Ok(x), Ok(y)) => same(&x, &y),
        _ => false,
    }
}

/// The transfer history as the trackers recorded it, in the form the comparison reads (the trackers' `raw` without
/// `recording`): `{ticks_before_run, entities: [[id, [[item, start, end, amount, pickup_tick_before_run or null], ...]], ...]}`;
/// a record with no `pickup_tick_before_run` key (a drill's) is `[item, start, end, amount]`
struct Transfers<'a>(&'a TransferHistory);

impl Serialize for Transfers<'_> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        #[derive(Serialize)]
        struct Member<E> {
            entities: E,
            ticks_before_run: i64,
        }
        #[derive(Serialize)]
        #[serde(untagged)]
        enum Row<'a> {
            Drill(&'a crate::ItemRef, i64, i64, Number),
            Hand(&'a crate::ItemRef, i64, i64, Number, Option<i64>),
        }
        let TransferHistory { ticks_before_run, entities, items } = self.0;
        Member {
            entities: list(entities.iter().map(|(id, records)| (id, list(records.iter().map(|r| {
                let (item, amount) = (&items[r.item], Number::from(r.amount));
                match r.before_run {
                    None => Row::Drill(item, r.start, r.end, amount),
                    Some(before) => Row::Hand(item, r.start, r.end, amount, before),
                }
            }))))),
            ticks_before_run: *ticks_before_run,
        }.serialize(serializer)
    }
}

/// The name of a machine's crafting status as the stock records it (`MachineStatus`)
pub fn machine_status_name(status: u8) -> &'static str {
    crate::states::STATUS_NAMES[crate::states::machine_status_code(status) as usize]
}

/// The name of an inserter's phase as the stock records it (`InserterStatus`)
pub fn inserter_status_name(phase: u8) -> &'static str {
    crate::states::STATUS_NAMES[crate::states::inserter_status_code(phase) as usize]
}

/// The warm-up's shadow: `{window_cycle_ticks, asked, warm_up: [totals at the start, after each whole window cycle],
/// judged: the judged cycle's outputs or null, row: {outcome, cycle, stays, ran, asked}}`, numbers in the codec's form
pub fn shadow_as_value(s: &crate::shadow::Shadow) -> Value {
    let numbers = |v: &[f64]| Value::Array(v.iter().map(|&x| codec_number(x)).collect());
    let row = s.row();
    json!({
        "window_cycle_ticks": codec_number(s.window_cycle_ticks),
        "asked": codec_number(s.asked),
        "warm_up": s.warm_up.iter().map(|t| numbers(t)).collect::<Vec<Value>>(),
        "judged": s.judged.as_ref().map(|j| numbers(j)),
        "row": {"outcome": row.outcome, "cycle": row.cycle, "stays": row.stays, "ran": row.ran, "asked": codec_number(row.asked)},
    })
}

/// Additional answer kinds carried by the same native and WASM contract.
#[derive(serde::Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(crate) enum KindAnswer {
    PrepareOnly {
        ticks: Option<u64>,
        crafts: Option<Vec<(String, i64)>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        plan: Option<Value>,
    },
    Part { build: Value, answers: Vec<Value> },
}

impl KindAnswer {
    pub(crate) fn text(self) -> String {
        #[derive(serde::Serialize)]
        struct Success {
            ok: bool,
            #[serde(flatten)]
            body: KindAnswer,
        }
        serde_json::to_string(&Success { ok: true, body: self }).expect("a response serializes")
    }
}

#[derive(Serialize)]
struct Refusal {
    ok: bool,
    refused: String,
    panic: bool,
}

pub fn refused(reason: impl Into<String>, panic: bool) -> String {
    serde_json::to_string(&Refusal {
        ok: false,
        refused: reason.into(),
        panic,
    })
    .expect("a refusal serializes")
}

/// `jobSizes`' answer in every binding: a job's configs parsed and worlds prepared (`Session::sizes`), or the refusal a
/// request gets for a handle with no open job
pub fn job_sizes(sizes: Option<(usize, usize)>, handle: u32) -> String {
    match sizes {
        Some((configs, prepared)) => json!({"configs": configs, "prepared": prepared}).to_string(),
        None => refused(crate::contracts::request::no_job(handle), false),
    }
}

pub(crate) fn phase_crossings_text(rows: Value) -> String {
    serde_json::json!({"ok": true, "phase_crossings": rows}).to_string()
}
