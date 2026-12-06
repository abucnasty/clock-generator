//! A run's answer as text, written straight from the outcome, without a `Value` tree of every series. The members that
//! hold series (the final history, the state transitions, the stock as run lists) are written by `Serialize` views (a
//! double as a JSON number, or -0, NaN and the infinities as the codec's markers); every other member is made as a
//! `Value` (codec.rs) and written as it. The reader is the adapter (JSON.parse, then the codec's markers revived): two
//! answers are the same where their values are (clock-generator-core/scripts/answers_equal.py).
#![forbid(unsafe_code)]

use crate::codec;
use crate::history::FinalHistory;
use crate::run::{Loops, Members, RunOutcome};
use serde::ser::{Serialize, SerializeMap, SerializeSeq, Serializer};
use serde_json::{json, Value};

/// `codec_number`: -0, NaN and the infinities as the codec's markers, any other double as a JSON number
struct Num(f64);

impl Serialize for Num {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        let x = self.0;
        let marker = if x.is_nan() {
            "NaN"
        } else if x == f64::INFINITY {
            "+Inf"
        } else if x == f64::NEG_INFINITY {
            "-Inf"
        } else if x == 0.0 && x.is_sign_negative() {
            "-0"
        } else {
            return s.serialize_f64(x);
        };
        let mut m = s.serialize_map(Some(1))?;
        m.serialize_entry("~", marker)?;
        m.end()
    }
}

/// `final_history` in the comparison's form (`final`): `[[id, [[item, start, end, amount, before_run or null], ...]], ...]`;
/// a window with no `pickup_tick_before_run` key (the trim's and the run-free windows) is `[item, start, end, amount]`
struct FinalView<'a>(&'a FinalHistory);

impl Serialize for FinalView<'_> {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        let mut seq = s.serialize_seq(Some(self.0.len()))?;
        for (id, windows) in self.0 {
            seq.serialize_element(&(id, Windows(windows)))?;
        }
        seq.end()
    }
}

struct Windows<'a>(&'a [crate::history::Window]);

impl Serialize for Windows<'_> {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        let mut seq = s.serialize_seq(Some(self.0.len()))?;
        for w in self.0 {
            match w.before_run {
                None => seq.serialize_element(&(&w.item, Num(w.start), Num(w.end), Num(w.amount)))?,
                // `before.map(codec_number)`: null where the key holds no tick
                Some(before) => seq.serialize_element(&(&w.item, Num(w.start), Num(w.end), Num(w.amount), before.map(Num)))?,
            }
        }
        seq.end()
    }
}

/// The sealed state transitions (`state_transition_history` in the portable form, the head's label, source, sink and
/// items left to the caller, who has the config): `{total_duration_ticks, reasons: [{code, template, args}], entities:
/// [{entity_id, entity_type, initial_status, initial_factorio_state, tick, from, to, reason, state_tick, state}]}`. A
/// reason's text is its template with each `{}` replaced by its argument in order; a number argument is a double in the
/// codec's form, to be printed as JavaScript prints it.
struct TransitionsView<'a>(&'a crate::states::Sealed);

struct Reasons<'a>(&'a [crate::states::Named]);
struct Args<'a>(&'a [crate::states::Arg]);
struct Entities<'a>(&'a [(String, &'static str, crate::states::Columns)]);

impl Serialize for Args<'_> {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        use crate::states::Arg;
        let mut seq = s.serialize_seq(Some(self.0.len()))?;
        for a in self.0 {
            match a {
                Arg::Text(t) => seq.serialize_element(t)?,
                Arg::Number(x) => seq.serialize_element(&Num(*x))?,
            }
        }
        seq.end()
    }
}

impl Serialize for Reasons<'_> {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        let mut seq = s.serialize_seq(Some(self.0.len()))?;
        for r in self.0 {
            seq.serialize_element(&Reason(r))?;
        }
        seq.end()
    }
}

struct Reason<'a>(&'a crate::states::Named);

impl Serialize for Reason<'_> {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        let mut m = s.serialize_map(Some(3))?;
        m.serialize_entry("code", self.0.code)?;
        m.serialize_entry("template", self.0.template)?;
        m.serialize_entry("args", &Args(&self.0.args))?;
        m.end()
    }
}

impl Serialize for Entities<'_> {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        use crate::states::{FACTORIO_STATE_NAMES, STATUS_NAMES};
        let mut seq = s.serialize_seq(Some(self.0.len()))?;
        for (id, kind, c) in self.0 {
            seq.serialize_element(&Entity { id, kind, c, status: c.from.first().map_or("UNKNOWN", |&x| STATUS_NAMES[x as usize]), state: c.state.first().map_or("unknown", |&x| FACTORIO_STATE_NAMES[x as usize]) })?;
        }
        seq.end()
    }
}

struct Entity<'a> {
    id: &'a String,
    kind: &'a str,
    c: &'a crate::states::Columns,
    status: &'a str,
    state: &'a str,
}

impl Serialize for Entity<'_> {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        let c = self.c;
        let mut m = s.serialize_map(Some(10))?;
        m.serialize_entry("entity_id", self.id)?;
        m.serialize_entry("entity_type", self.kind)?;
        m.serialize_entry("initial_status", self.status)?;
        m.serialize_entry("initial_factorio_state", self.state)?;
        m.serialize_entry("tick", &c.tick)?;
        m.serialize_entry("from", &c.from)?;
        m.serialize_entry("to", &c.to)?;
        m.serialize_entry("reason", &c.reason)?;
        m.serialize_entry("state_tick", &c.state_tick)?;
        m.serialize_entry("state", &c.state)?;
        m.end()
    }
}

impl Serialize for TransitionsView<'_> {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        let mut m = s.serialize_map(Some(3))?;
        m.serialize_entry("total_duration_ticks", &Num(self.0.total_duration_ticks))?;
        m.serialize_entry("reasons", &Reasons(&self.0.reasons))?;
        m.serialize_entry("entities", &Entities(&self.0.entities))?;
        m.end()
    }
}

/// A series as a run list: `[v0, n0, v1, n1, ...]`, each value with the count of ticks it holds in a row (a count >= 1;
/// numbers equal by bits); an empty series is `[]`
struct RunsOf<'a, T: Copy, V: Serialize, F: Fn(T, T) -> bool, G: Fn(T) -> V> {
    v: &'a [T],
    same: F,
    value: G,
}

impl<T: Copy, V: Serialize, F: Fn(T, T) -> bool, G: Fn(T) -> V> Serialize for RunsOf<'_, T, V, F, G> {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        let v = self.v;
        let mut seq = s.serialize_seq(None)?;
        let mut k = 0;
        while k < v.len() {
            let mut n = 1;
            while k + n < v.len() && (self.same)(v[k], v[k + n]) {
                n += 1;
            }
            seq.serialize_element(&(self.value)(v[k]))?;
            seq.serialize_element(&(n as u64))?;
            k += n;
        }
        seq.end()
    }
}

fn numbers(v: &[f64]) -> RunsOf<'_, f64, Num, impl Fn(f64, f64) -> bool, impl Fn(f64) -> Num> {
    RunsOf { v, same: |a: f64, b: f64| a.to_bits() == b.to_bits(), value: Num }
}

/// The stock recording as run lists (asked as the member `stock_runs`): the object `codec::stock_as_value` gives, with
/// `"form": "runs"`, and every series of a machine or an inserter (an array member, or an item's array in `outputs`) as
/// a run list (`RunsOf`). Values keep the codec's form (numbers by `Num`, the item "" for an empty hand, the game state's
/// name, booleans). `codec::stock_runs_expanded` turns it back into the old object.
pub(crate) struct StockRunsView<'a>(pub(crate) &'a crate::stock::Stock);

struct Outputs<'a> {
    outputs: &'a [(crate::world::Item, Vec<f64>)],
    items: &'a [String],
}

impl Serialize for Outputs<'_> {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        // one member an item name: of two pairs of the same name, the later one's series (as `codec::stock_as_value` keeps it)
        let mut kept: Vec<(&String, &Vec<f64>)> = Vec::new();
        for (item, v) in self.outputs {
            let name = &self.items[*item];
            match kept.iter_mut().find(|(n, _)| *n == name) {
                Some(e) => e.1 = v,
                None => kept.push((name, v)),
            }
        }
        let mut m = s.serialize_map(Some(kept.len()))?;
        for (name, v) in kept {
            m.serialize_entry(name, &numbers(v))?;
        }
        m.end()
    }
}

struct MachineRuns<'a> {
    m: &'a crate::stock::MachineSeries,
    id: &'a String,
    recipe: &'a String,
    items: &'a [String],
    /// The full detail: a machine with no fuel slot has its `fuel` member, null
    full: bool,
}

/// A machine's ingredients (full detail): one member a name, as `Outputs`
struct Inputs<'a> {
    inputs: &'a [(crate::world::Item, bool, Vec<f64>)],
    items: &'a [String],
}

impl Serialize for Inputs<'_> {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        let kept = codec::named_series(self.inputs.iter().map(|(item, _, v)| (*item, v)), self.items);
        let mut m = s.serialize_map(Some(kept.len()))?;
        for (name, v) in kept {
            m.serialize_entry(name, &numbers(v))?;
        }
        m.end()
    }
}

impl Serialize for MachineRuns<'_> {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        let m = self.m;
        let mut o = s.serialize_map(None)?;
        o.serialize_entry("machine_id", self.id)?;
        o.serialize_entry("recipe", self.recipe)?;
        o.serialize_entry("inputs", &Inputs { inputs: &m.inputs, items: self.items })?;
        o.serialize_entry("outputs", &Outputs { outputs: &m.outputs, items: self.items })?;
        match &m.fuel_items {
            Some((_, v)) => o.serialize_entry("fuel", &numbers(v))?,
            // "full": TypeScript's member is there and undefined for a machine with no fuel slot, written null
            None if self.full => o.serialize_entry("fuel", &Value::Null)?,
            None => {}
        }
        o.serialize_entry("status", &RunsOf { v: &m.status, same: |x: u8, y: u8| x == y, value: codec::machine_status_name })?;
        o.serialize_entry("products_finished", &numbers(&m.products_finished))?;
        o.serialize_entry("crafts_started", &numbers(&m.crafts_started))?;
        if let Some(v) = &m.results_placed {
            o.serialize_entry("results_placed", &numbers(v))?;
        }
        if let Some((taken, put_in)) = &m.fuel {
            o.serialize_entry("fuel_taken", &numbers(taken))?;
            o.serialize_entry("fuel_put_in", &numbers(put_in))?;
        }
        o.serialize_entry("crafting_progress", &numbers(&m.crafting_progress))?;
        o.serialize_entry("bonus_progress", &numbers(&m.bonus_progress))?;
        o.end()
    }
}

struct InserterRuns<'a> {
    a: &'a crate::stock::InserterSeries,
    id: &'a String,
    items: &'a [String],
}

impl Serialize for InserterRuns<'_> {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        use crate::states::FACTORIO_STATE_NAMES;
        let a = self.a;
        let items = self.items;
        let mut o = s.serialize_map(None)?;
        o.serialize_entry("inserter_id", self.id)?;
        o.serialize_entry("held", &numbers(&a.held))?;
        o.serialize_entry("held_item", &RunsOf { v: &a.held_item, same: |x: Option<usize>, y: Option<usize>| x == y, value: |i: Option<usize>| i.map_or("", |i| items[i].as_str()) })?;
        o.serialize_entry("status", &RunsOf { v: &a.status, same: |x: u8, y: u8| x == y, value: codec::inserter_status_name })?;
        o.serialize_entry("factorio_state", &RunsOf { v: &a.factorio_state, same: |x: u8, y: u8| x == y, value: |x: u8| FACTORIO_STATE_NAMES[x as usize] })?;
        o.serialize_entry("at_pickup", &RunsOf { v: &a.at_pickup, same: |x: bool, y: bool| x == y, value: |x: bool| x })?;
        if let Some(v) = &a.drop_room {
            o.serialize_entry("drop_room", &RunsOf { v, same: |x: bool, y: bool| x == y, value: |x: bool| x })?;
        }
        o.end()
    }
}

struct MachinesRuns<'a>(&'a crate::stock::Stock);
struct InsertersRuns<'a>(&'a crate::stock::Stock);

impl Serialize for MachinesRuns<'_> {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        let st = self.0;
        // `zip` with the names: as many as both have
        let n = st.machines.len().min(st.machine_names.len());
        let mut seq = s.serialize_seq(Some(n))?;
        for (m, (id, recipe)) in st.machines.iter().zip(&st.machine_names) {
            seq.serialize_element(&MachineRuns { m, id, recipe, items: &st.items, full: st.full() })?;
        }
        seq.end()
    }
}

impl Serialize for InsertersRuns<'_> {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        let st = self.0;
        let mut seq = s.serialize_seq(Some(st.inserters.len()))?;
        for (k, a) in st.inserters.iter().enumerate() {
            seq.serialize_element(&InserterRuns { a, id: &st.inserter_ids[k], items: &st.items })?;
        }
        seq.end()
    }
}

impl Serialize for StockRunsView<'_> {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        let st = self.0;
        let mut m = s.serialize_map(None)?;
        m.serialize_entry("ticks", &st.ticks)?;
        // "full" records no `detail` (machine-stock.ts `recording`)
        if !st.full() {
            m.serialize_entry("detail", st.detail)?;
        }
        m.serialize_entry("form", "runs")?;
        m.serialize_entry("machines", &MachinesRuns(st))?;
        m.serialize_entry("inserters", &InsertersRuns(st))?;
        m.end()
    }
}

/// The answer: `ok`, the twelve fields (`codec::fields_as_codec`), each loop's ticks, the ticks, the loop count and the fill
/// reports; then the members asked for, each where the outcome holds it (one the core refuses as `{"refused": <reason>}`):
/// the stock in the form the members ask (the periodic form where `stock_periods`, run lists where `stock_runs`);
/// `fuel_levels` each burner machine's fuel over the span (`codec::fuel_levels_as_value`); `timeline_recording` each
/// entity's signals and events over the span (timeline.rs `Timeline::value`); `wake_activations` the span's Activations of
/// the update list with their causes (run.rs `RunOutcome::wake_activations`); `copies`
/// what the lanes verdict reads of a run of the copies (copies_record.rs); `output_cycle_plan` and `plan_marks` the plan
/// as a caller reads it (plan_member.rs); `drops` what the lane check's run of one copy alone reads (drops_record.rs);
/// `copies_at_ends` what the copies made at each end of a run asked at ends (`go_on_at`)
struct Answer<'a> {
    outcome: &'a RunOutcome,
    members: Members,
}

impl Serialize for Answer<'_> {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        let outcome = self.outcome;
        let mut fields = serde_json::Map::new();
        for (name, value) in codec::fields_as_codec(&outcome.fields) {
            fields.insert(name.to_string(), value);
        }
        let l: &Loops = &outcome.loops;
        let mut m = s.serialize_map(None)?;
        m.serialize_entry("ok", &true)?;
        m.serialize_entry("fields", &Value::Object(fields))?;
        m.serialize_entry(
            "loops",
            &json!({"prepare": l.prepare, "backpressure_prepare": l.backpressure_prepare, "fill": l.fill, "warm_up": l.warm_up,
                "span": l.span, "extra_span": l.extra_span, "loss": l.loss}),
        )?;
        m.serialize_entry("ticks", &json!(l.ticks()))?;
        m.serialize_entry("loop_count", &json!(l.count()))?;
        m.serialize_entry("fills", &Value::Array(outcome.fill.iter().map(codec::fill_as_report).collect()))?;
        if let Some(t) = &outcome.transfers {
            m.serialize_entry("transfers", &codec::transfers_as_value(t))?;
        }
        match &outcome.final_history {
            Some(Ok(h)) => m.serialize_entry("final_history", &FinalView(h))?,
            Some(Err(why)) => m.serialize_entry("final_history", &json!({"refused": why}))?,
            None => {}
        }
        match &outcome.transitions {
            Some(Ok(t)) => m.serialize_entry("transitions", &TransitionsView(t))?,
            Some(Err(why)) => m.serialize_entry("transitions", &json!({"refused": why}))?,
            None => {}
        }
        match &outcome.stock {
            Some(Ok(st)) => {
                if self.members.stock_periods {
                    m.serialize_entry("stock", &codec::stock_as_periods(st))?
                } else if self.members.stock_runs {
                    m.serialize_entry("stock", &StockRunsView(st))?
                } else {
                    m.serialize_entry("stock", &codec::stock_as_value(st))?
                }
            }
            Some(Err(why)) => m.serialize_entry("stock", &json!({"refused": why}))?,
            None => {}
        }
        if let Some(f) = &outcome.fuel_levels {
            m.serialize_entry("fuel_levels", &codec::fuel_levels_as_value(f))?;
        }
        if let Some(t) = &outcome.timeline_recording {
            m.serialize_entry("timeline_recording", t)?;
        }
        if let Some(w) = &outcome.wake_activations {
            m.serialize_entry("wake_activations", w)?;
        }
        if let Some(sh) = &outcome.shadow {
            m.serialize_entry("shadow", &codec::shadow_as_value(sh))?;
        }
        if let Some(t) = &outcome.transfer_plan {
            m.serialize_entry("transfer_plan", &codec::transfer_plan_as_value(t))?;
        }
        if let Some(c) = &outcome.copies {
            m.serialize_entry("copies", c)?;
        }
        match &outcome.output_cycle_plan {
            Some(Ok(p)) => m.serialize_entry("output_cycle_plan", &p.as_value())?,
            Some(Err(why)) => m.serialize_entry("output_cycle_plan", &json!({"refused": why}))?,
            None => {}
        }
        if let Some(p) = &outcome.plan_marks {
            m.serialize_entry("plan_marks", &p.as_value())?;
        }
        if let Some(drops) = outcome.final_hand_drops { m.serialize_entry("final_hand_drops", &drops)?; }
        if let Some(key) = &outcome.planning_key_counts { m.serialize_entry("planning_key_counts", key)?; }
        if let Some(records) = &outcome.timetable { m.serialize_entry("timetable", records)?; }
        if let Some(rows) = &outcome.phase_crossings {
            m.serialize_entry("phase_crossings", rows)?;
        }
        if let Some((count, last)) = outcome.reader_ticks {
            m.serialize_entry("reader_ticks", &json!({"count":count, "last":last}))?;
        }
        if let Some(rows) = &outcome.output_block_rows {
            m.serialize_entry("output_block_rows", rows)?;
        }
        if let Some(d) = &outcome.drops {
            m.serialize_entry("drops", d)?;
        }
        if let Some(ends) = &outcome.copies_at_ends {
            m.serialize_entry("copies_at_ends", &Value::Array(ends.clone()))?;
        }
        m.end()
    }
}

/// The answer text of a run (`Answer`)
pub fn outcome_text(outcome: &RunOutcome, members: Members) -> String {
    serde_json::to_string(&Answer { outcome, members }).expect("an answer serializes")
}
