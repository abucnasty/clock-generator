//! Borrowed full and run-length stock views, periodic encoding and their expanders.
use super::{inserter_status_name, machine_status_name};
use crate::serialization::json_numbers::{codec_number, Number};
use crate::recording::series::{Runs, SameValue};
use crate::states;
use crate::ItemRef;
use serde::ser::SerializeSeq;
use serde::{Serialize, Serializer};
use serde_json::Value;
use std::collections::BTreeMap;

enum Samples<'a> {
    Numbers(&'a Runs<f64>),
    Names(&'a Runs<u8>, fn(u8) -> &'static str),
    Items(&'a Runs<Option<usize>>, &'a [ItemRef]),
    Flags(&'a Runs<bool>),
}

struct Series<'a, const RUNS: bool>(Samples<'a>);

impl<const RUNS: bool> Serialize for Series<'_, RUNS> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        fn write<S: Serializer, T: SameValue, V: Serialize>(
            serializer: S,
            values: &Runs<T>,
            runs: bool,
            encode: impl Fn(T) -> V,
        ) -> Result<S::Ok, S::Error> {
            if !runs {
                return serializer.collect_seq(values.ticks().map(encode));
            }
            let mut list = serializer.serialize_seq(None)?;
            for (value, count) in values.iter() {
                list.serialize_element(&encode(value))?;
                list.serialize_element(&count)?;
            }
            list.end()
        }
        match self.0 {
            Samples::Numbers(v) => write(serializer, v, RUNS, Number::from),
            Samples::Names(v, name) => write(serializer, v, RUNS, name),
            Samples::Items(v, items) => write(serializer, v, RUNS, |i| i.map(|k| &items[k])),
            Samples::Flags(v) => write(serializer, v, RUNS, |flag| flag),
        }
    }
}

#[derive(Serialize)]
struct ItemSeries<'a, T> {
    item: &'a ItemRef,
    series: T,
}

#[derive(Serialize)]
struct Machine<'a, const RUNS: bool> {
    machine_id: &'a str,
    recipe: &'a str,
    inputs: Vec<ItemSeries<'a, Series<'a, RUNS>>>,
    outputs: Vec<ItemSeries<'a, Series<'a, RUNS>>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    fuel: Option<Option<Series<'a, RUNS>>>,
    status: Series<'a, RUNS>,
    #[serde(skip_serializing_if = "Option::is_none")]
    products_finished: Option<Series<'a, RUNS>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    crafts_started: Option<Series<'a, RUNS>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    fluid_produced: Option<Series<'a, RUNS>>,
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
    #[serde(skip_serializing_if = "Option::is_none")]
    drill_drops: Option<Series<'a, RUNS>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    sink_drill_drops: Option<Series<'a, RUNS>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    waits_for_room: Option<Series<'a, RUNS>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    decider_build_order: Option<Number>,
    #[serde(skip_serializing_if = "Option::is_none")]
    scheduler_place: Option<Number>,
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

impl<'a, const RUNS: bool> From<&'a crate::stock::Stock> for Stock<'a, RUNS> {
    fn from(st: &'a crate::stock::Stock) -> Self {
        let numbers = |values: &'a Runs<f64>| Series(Samples::Numbers(values));
        let machines = st
            .machines
            .iter()
            .zip(&st.machine_names)
            .map(|(m, (id, recipe))| Machine {
                machine_id: id,
                recipe,
                inputs: inventory_series(m.inputs.iter().map(|(i, _, v)| (*i, numbers(v))), &st.items),
                outputs: inventory_series(m.outputs.iter().map(|(i, v)| (*i, numbers(v))), &st.items),
                fuel: m
                    .fuel_items
                    .as_ref()
                    .map(|(_, v)| Some(numbers(v)))
                    .or_else(|| st.full().then_some(None)),
                status: Series(Samples::Names(&m.status, machine_status_name)),
                products_finished: (st.detail != "hand-inputs").then(|| numbers(&m.products_finished)),
                crafts_started: (st.detail != "hand-inputs").then(|| numbers(&m.crafts_started)),
                fluid_produced: m.fluid_produced.as_ref().map(numbers),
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
                status: Series(Samples::Names(&a.status, inserter_status_name)),
                factorio_state: Series(Samples::Names(&a.factorio_state, |x| states::FACTORIO_STATE_NAMES[x as usize])),
                at_pickup: Series(Samples::Flags(&a.at_pickup)),
                drop_room: a.drop_room.as_ref().map(|v| Series(Samples::Flags(v))),
                drill_drops: a.drill_drops.as_ref().map(|(_, v)| numbers(v)),
                sink_drill_drops: a.sink_drill_drops.as_ref().map(|(_, v)| numbers(v)),
                waits_for_room: a.waits_for_room.as_ref().map(|v| Series(Samples::Flags(v))),
                decider_build_order: a.decider_build_order.map(Number::from),
                scheduler_place: a.scheduler_place.map(Number::from),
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

/// Inventory series in item order. For a repeated item, the last series is the one the inventory reader uses.
fn inventory_series<'a, T>(series: impl Iterator<Item = (crate::world::Item, T)>, items: &'a [ItemRef]) -> Vec<ItemSeries<'a, T>> {
    series.map(|(item, series)| (&items[item], series)).collect::<BTreeMap<_, _>>().into_iter()
        .map(|(item, series)| ItemSeries { item, series }).collect()
}

fn expand_inventory(member: &mut Value, expand: impl Fn(&Value) -> Result<Value, String>) -> Result<(), String> {
    for row in member.as_array_mut().ok_or("stock: inventory is not a list")? {
        let series = row.get_mut("series").ok_or("stock: inventory entry has no series")?;
        *series = expand(series)?;
    }
    Ok(())
}

/// A stock recording as TypeScript's `StockRecording`, its members in their order (machine-stock.ts 145-189, 267): the
/// series a detail does not record empty, the optional ones absent; `detail` absent in "full"
pub fn stock_as_value(s: &crate::stock::Stock) -> Value {
    serde_json::to_value(Stock::<false>::from(s)).expect("stock serializes")
}

/// Expands the stock written by `Stock::<true>` into the object returned by `stock_as_value`.
/// Drops `form` and repeats each sample by its count in the machine and inserter series.
pub fn stock_runs_expanded(runs: &Value) -> Result<Value, String> {
    fn expand(r: &Value) -> Result<Value, String> {
        let r = r.as_array().ok_or("a run list that is not an array")?;
        let mut out = Vec::new();
        for pair in r.chunks(2) {
            let [v, n] = pair else { return Err("a run list of odd length".into()) };
            let n = n.as_u64().filter(|&n| n >= 1).ok_or(format!("a run count {n}"))?;
            out.extend(std::iter::repeat_n(v.clone(), n as usize));
        }
        Ok(Value::Array(out))
    }
    let mut out = runs.as_object().ok_or("stock runs: not an object")?.clone();
    if out.remove("form").as_ref().and_then(Value::as_str) != Some("runs") {
        return Err("stock runs: no form runs".into());
    }
    for list in ["machines", "inserters"] {
        for entity in out.get_mut(list).and_then(Value::as_array_mut).ok_or(format!("stock runs: no {list}"))? {
            for (key, member) in entity.as_object_mut().ok_or("stock runs: an entity that is not an object")? {
                if matches!(key.as_str(), "inputs" | "outputs") {
                    expand_inventory(member, expand)?;
                } else if member.is_array() {
                    *member = expand(member)?;
                }
            }
        }
    }
    Ok(Value::Object(out))
}

/// A value of a series in the periodic form: a double, a code into the answer's `names`, a boolean
#[derive(Debug, Clone, Copy)]
enum Val {
    Num(f64),
    Code(u32),
    Bool(bool),
}

impl Val {
    /// Equal values have equal bits (numbers by their double's bits; a series holds one kind)
    fn bits(self) -> u64 {
        match self {
            Val::Num(x) => x.to_bits(),
            Val::Code(c) => c as u64,
            Val::Bool(b) => b as u64,
        }
    }

    /// Copy `j` of a period's value: as it is where the step is 0, else `v + j * step`
    fn copy(self, j: usize, step: f64) -> Val {
        match self {
            Val::Num(x) if step != 0.0 => Val::Num(x + (j as f64) * step),
            v => v,
        }
    }
}

impl Serialize for Val {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match *self {
            // Compact whole doubles within 2^53, keeping the codec's marker for negative zero.
            Val::Num(x) if x.fract() == 0.0 && x.abs() <= 9_007_199_254_740_992.0 && !(x == 0.0 && x.is_sign_negative()) =>
                serializer.serialize_i64(x as i64),
            Val::Num(x) => Number::from(x).serialize(serializer),
            Val::Code(c) => serializer.serialize_u32(c),
            Val::Bool(b) => serializer.serialize_bool(b),
        }
    }
}

/// Write runs straight into the answer, without constructing two JSON values per run.
struct Segment<'a>(&'a [(Val, u64)]);

impl Serialize for Segment<'_> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut list = serializer.serialize_seq(Some(self.0.len() * 2))?;
        for (v, count) in self.0 {
            list.serialize_element(v)?;
            list.serialize_element(count)?;
        }
        list.end()
    }
}

/// A series as (value, ticks in a row) pairs, equal neighbours joined
fn pairs_of<T: SameValue>(values: &Runs<T>, of: impl Fn(T) -> Val) -> Vec<(Val, u64)> {
    values.iter().map(|(v, n)| (of(v), n as u64)).collect()
}

/// The cheapest `(cost, s, p, r)` in pairs (prelude + period + tail) where `keys[s..e]` repeats a period of p at least
/// twice, for e = m and e = m - 1: the prefix function of the reversed keys gives each suffix its smallest period, in
/// time linear in m. `(m, 0, 0, 0)` where nothing is cheaper than no period.
fn best_period<K: PartialEq>(keys: &[K]) -> (usize, usize, usize, usize) {
    let m = keys.len();
    let mut best = (m, 0, 0, 0);
    let mut pi = vec![0usize; m];
    for e in [m, m.saturating_sub(1)] {
        if e < 2 {
            continue;
        }
        let rev = |j: usize| &keys[e - 1 - j];
        pi[0] = 0;
        for j in 1..e {
            let mut k = pi[j - 1];
            while k > 0 && rev(j) != rev(k) {
                k = pi[k - 1];
            }
            if rev(j) == rev(k) {
                k += 1;
            }
            pi[j] = k;
            let len = j + 1;
            let p = len - k;
            if len < 2 * p {
                continue;
            }
            let (s, r) = (e - len, len / p);
            let cost = s + p + (m - s - r * p);
            if cost < best.0 {
                best = (cost, s, p, r);
            }
        }
    }
    best
}

/// Whether copies 0..r of the period `pairs[s..s+p]` are the pairs from s on, by bits, as the decoder makes them (copy
/// 0 too: with a step, `-0 + 0 * step` is +0)
fn copies_hold(pairs: &[(Val, u64)], s: usize, p: usize, r: usize, step: f64) -> bool {
    (0..r).all(|j| (0..p).all(|k| {
        let (v, n) = pairs[s + k];
        let (w, c) = pairs[s + j * p + k];
        n == c && v.copy(j, step).bits() == w.bits()
    }))
}

/// A series in the periodic form: `[]` where empty, else `[prelude, period,
/// repeat, step, tail]`, the cheapest of a plain period, a stepped one (a number series) and none that expands back to
/// the pairs by bits
fn write_period<S: Serializer>(pairs: &[(Val, u64)], serializer: S) -> Result<S::Ok, S::Error> {
    let m = pairs.len();
    if m == 0 {
        return Segment(&[]).serialize(serializer);
    }
    // A strictly increasing counter cannot repeat a plain period. Only
    // finite, nondecreasing counters are eligible for a stepped one.
    let number = |i: usize| match pairs[i].0 {
        Val::Num(x) => x,
        _ => f64::NAN,
    };
    let mut increasing = true;
    let counter = m >= 3 && (0..m).all(|i| {
        let x = number(i);
        if !x.is_finite() { return false; }
        if i == 0 { return true; }
        let prev = number(i - 1);
        increasing &= x > prev;
        x >= prev
    });
    let plain = if m == 1 || (counter && increasing) {
        (m, 0, 0, 0)
    } else {
        best_period(&pairs.iter().map(|&(v, n)| (v.bits(), n)).collect::<Vec<_>>())
    };
    let mut best = plain;
    let mut step = 0.0;
    if counter {
        // All runs have positive lengths, so zero makes the first pair unique.
        let mut diffs = Vec::with_capacity(m);
        diffs.push((0, 0));
        diffs.extend((1..m).map(|i| ((number(i) - number(i - 1)).to_bits(), pairs[i].1)));
        let candidate @ (cost, s, p, r) = best_period(&diffs);
        // A tie goes to the plain period. Its keys already establish bit
        // equality, but stepping has to be checked with the decoder's arithmetic.
        if cost < plain.0 {
            let delta = number(s + p) - number(s);
            if delta.is_finite() && copies_hold(pairs, s, p, r, delta) {
                best = candidate;
                if delta != 0.0 {
                    step = delta;
                }
            }
        }
    }
    let (cost, s, p, r) = best;
    if cost < m {
        (Segment(&pairs[..s]), Segment(&pairs[s..s + p]), r, Val::Num(step), Segment(&pairs[s + r * p..])).serialize(serializer)
    } else {
        (Segment(pairs), Segment(&[]), 0, 0, Segment(&[])).serialize(serializer)
    }
}

/// The answer's name table: each text once, in the order first met
#[derive(Default)]
struct Names(Vec<String>);

impl Names {
    fn code(&mut self, name: &str) -> Val {
        let k = self.0.iter().position(|n| n == name).unwrap_or_else(|| {
            self.0.push(name.to_string());
            self.0.len() - 1
        });
        Val::Code(k as u32)
    }
}

/// Keep the run lists borrowed. Only the series currently being written needs
/// pairs and period-search scratch space.
enum Periodic<'a> {
    Numbers(&'a Runs<f64>),
    Codes(&'a Runs<u8>, Vec<Val>),
    Items(&'a Runs<Option<usize>>),
    Flags(&'a Runs<bool>),
}

impl Serialize for Periodic<'_> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let pairs = match self {
            Self::Numbers(v) => pairs_of(v, Val::Num),
            Self::Codes(v, codes) => pairs_of(v, |x| codes[x as usize]),
            Self::Items(v) => pairs_of(v, |i| Val::Code(i.map_or(0, |i| i as u32 + 1))),
            Self::Flags(v) => pairs_of(v, Val::Bool),
        };
        write_period(&pairs, serializer)
    }
}

impl Names {
    /// Assign names in recording order even though the wire fields are sorted.
    fn series<'a>(&mut self, runs: &'a Runs<u8>, name: fn(u8) -> &'static str) -> Periodic<'a> {
        let mut codes = vec![];
        for (x, _) in runs.iter() {
            let i = x as usize;
            if i >= codes.len() {
                codes.resize(i + 1, Val::Code(u32::MAX));
            }
            if matches!(codes[i], Val::Code(u32::MAX)) {
                codes[i] = self.code(name(x));
            }
        }
        Periodic::Codes(runs, codes)
    }
}

#[derive(Serialize)]
#[serde(untagged)]
enum Field<'a> {
    Text(&'a str),
    Inventory(Vec<ItemSeries<'a, Periodic<'a>>>),
    Series(Periodic<'a>),
    Number(Number),
    Null,
}

#[derive(Serialize)]
pub(super) struct Periods<'a> {
    #[serde(skip_serializing_if = "Option::is_none")]
    detail: Option<&'static str>,
    form: &'static str,
    inserters: Vec<BTreeMap<&'static str, Field<'a>>>,
    items: Vec<Option<&'a ItemRef>>,
    machines: Vec<BTreeMap<&'static str, Field<'a>>>,
    names: Vec<String>,
    ticks: u64,
}

impl<'a> From<&'a crate::stock::Stock> for Periods<'a> {
    fn from(s: &'a crate::stock::Stock) -> Self {
        use Field::{Inventory, Series, Text};
        use Periodic::{Flags, Items, Numbers};
        let mut names = Names::default();
        let mut machines = Vec::with_capacity(s.machines.len());
        for (m, (id, recipe)) in s.machines.iter().zip(&s.machine_names) {
            let mut o = BTreeMap::new();
            o.insert("machine_id", Text(id));
            o.insert("recipe", Text(recipe));
            o.insert("inputs", Inventory(inventory_series(m.inputs.iter().map(|(item, _, v)| (*item, Numbers(v))), &s.items)));
            o.insert("outputs", Inventory(inventory_series(m.outputs.iter().map(|(item, v)| (*item, Numbers(v))), &s.items)));
            if let Some((_, v)) = &m.fuel_items {
                o.insert("fuel", Series(Numbers(v)));
            } else if s.full() {
                o.insert("fuel", Field::Null);
            }
            o.insert("status", Series(names.series(&m.status, machine_status_name)));
            if s.detail != "hand-inputs" {
                o.insert("products_finished", Series(Numbers(&m.products_finished)));
                o.insert("crafts_started", Series(Numbers(&m.crafts_started)));
            }
            if let Some(v) = &m.fluid_produced {
                o.insert("fluid_produced", Series(Numbers(v)));
            }
            if let Some(v) = &m.results_placed {
                o.insert("results_placed", Series(Numbers(v)));
            }
            if let Some((taken, put_in)) = &m.fuel {
                o.insert("fuel_taken", Series(Numbers(taken)));
                o.insert("fuel_put_in", Series(Numbers(put_in)));
            }
            o.insert("crafting_progress", Series(Numbers(&m.crafting_progress)));
            o.insert("bonus_progress", Series(Numbers(&m.bonus_progress)));
            machines.push(o);
        }
        let mut inserters = Vec::with_capacity(s.inserters.len());
        for (k, a) in s.inserters.iter().enumerate() {
            let mut o = BTreeMap::new();
            o.insert("inserter_id", Text(&s.inserter_ids[k]));
            o.insert("held", Series(Numbers(&a.held)));
            o.insert("held_item", Series(Items(&a.held_item)));
            o.insert("status", Series(names.series(&a.status, inserter_status_name)));
            o.insert("factorio_state", Series(names.series(&a.factorio_state, |x| states::FACTORIO_STATE_NAMES[x as usize])));
            o.insert("at_pickup", Series(Flags(&a.at_pickup)));
            if let Some(v) = &a.drop_room {
                o.insert("drop_room", Series(Flags(v)));
            }
            if let Some((_, v)) = &a.drill_drops {
                o.insert("drill_drops", Series(Numbers(v)));
            }
            if let Some((_, v)) = &a.sink_drill_drops {
                o.insert("sink_drill_drops", Series(Numbers(v)));
            }
            if let Some(v) = &a.waits_for_room {
                o.insert("waits_for_room", Series(Flags(v)));
            }
            if let Some(place) = a.decider_build_order {
                o.insert("decider_build_order", Field::Number(place.into()));
            }
            if let Some(place) = a.scheduler_place {
                o.insert("scheduler_place", Field::Number(place.into()));
            }
            inserters.push(o);
        }
        Self {
            detail: (!s.full()).then_some(s.detail),
            form: "periods",
            inserters,
            items: std::iter::once(None).chain(s.items.iter().map(Some)).collect(),
            machines,
            names: names.0,
            ticks: s.ticks,
        }
    }
}

/// The stock recording in its periodic form (asked as the member `stock_periods`).
/// The hand codes index `items`, with null at 0. Status and game-state codes index `names`.
pub fn stock_as_periods(s: &crate::stock::Stock) -> Value {
    serde_json::to_value(Periods::from(s)).expect("stock serializes")
}

/// The reference expander of `stock_as_periods`: the same object `stock_as_value` gives (numbers in the codec's form,
/// names as texts, items as references), with the form and its code tables dropped
pub fn stock_periods_expanded(periods: &Value) -> Result<Value, String> {
    // a value of the wire as the codec's value: a number (a stepped one computed as the decoder does) or a name
    fn decoded(v: &Value, j: usize, step: f64, names: Option<&[Value]>) -> Result<Value, String> {
        if let Some(names) = names {
            let k = v.as_u64().ok_or(format!("a code {v}"))? as usize;
            return names.get(k).cloned().ok_or(format!("a code {k} past the names"));
        }
        if v.is_boolean() {
            return Ok(v.clone());
        }
        let x = match v {
            Value::Number(n) => n.as_f64().ok_or("a number")?,
            Value::Object(o) => match o.get("~").and_then(Value::as_str) {
                Some("-0") => -0.0,
                Some("NaN") => f64::NAN,
                Some("+Inf") => f64::INFINITY,
                Some("-Inf") => f64::NEG_INFINITY,
                _ => return Err(format!("a value {v}")),
            },
            _ => return Err(format!("a value {v}")),
        };
        Ok(codec_number(if step != 0.0 { x + (j as f64) * step } else { x }))
    }
    fn expand_runs(r: &Value, j: usize, step: f64, names: Option<&[Value]>, out: &mut Vec<Value>) -> Result<(), String> {
        let r = r.as_array().ok_or("a run list that is not an array")?;
        for pair in r.chunks(2) {
            let [v, n] = pair else { return Err("a run list of odd length".into()) };
            let n = n.as_u64().filter(|&n| n >= 1).ok_or(format!("a run count {n}"))?;
            out.extend(std::iter::repeat_n(decoded(v, j, step, names)?, n as usize));
        }
        Ok(())
    }
    fn expand(series: &Value, names: Option<&[Value]>) -> Result<Value, String> {
        let s = series.as_array().ok_or("a series that is not an array")?;
        let mut out = Vec::new();
        if s.is_empty() {
            return Ok(Value::Array(out));
        }
        let [prelude, period, repeat, step, tail] = s.as_slice() else { return Err(format!("a series of {} members", s.len())) };
        let repeat = repeat.as_u64().ok_or("a repeat count")? as usize;
        let step = step.as_f64().ok_or("a step")?;
        expand_runs(prelude, 0, 0.0, names, &mut out)?;
        for j in 0..repeat {
            expand_runs(period, j, step, names, &mut out)?;
        }
        expand_runs(tail, 0, 0.0, names, &mut out)?;
        Ok(Value::Array(out))
    }
    let mut out = periods.as_object().ok_or("stock periods: not an object")?.clone();
    if out.remove("form").as_ref().and_then(Value::as_str) != Some("periods") {
        return Err("stock periods: no form periods".into());
    }
    let names = out.remove("names").and_then(|n| n.as_array().cloned()).ok_or("stock periods: no names")?;
    let items = out.remove("items").and_then(|n| n.as_array().cloned()).ok_or("stock periods: no items")?;
    for list in ["machines", "inserters"] {
        for entity in out.get_mut(list).and_then(Value::as_array_mut).ok_or(format!("stock periods: no {list}"))? {
            for (key, member) in entity.as_object_mut().ok_or("stock periods: an entity that is not an object")? {
                let coded = match key.as_str() {
                    "status" | "factorio_state" => Some(names.as_slice()),
                    "held_item" => Some(items.as_slice()),
                    _ => None,
                };
                if matches!(key.as_str(), "inputs" | "outputs") {
                    expand_inventory(member, |series| expand(series, None))?;
                } else if member.is_array() {
                    *member = expand(member, coded)?;
                }
            }
        }
    }
    Ok(Value::Object(out))
}

#[cfg(test)]
mod tests {
    use serde_json::json;
    use super::*;
    use super::super::same;

    #[test]
    fn qualified_inventory_items_keep_their_identity_in_both_wire_forms() {
        use crate::stock::{MachineSeries, Stock};
        let stock = Stock {
            ticks: 2,
            detail: "full",
            machines: vec![MachineSeries {
                machine: 0,
                inputs: vec![(0, false, vec![4.0, 4.0].into())],
                outputs: vec![],
                fuel_items: None,
                status: vec![].into(),
                products_finished: vec![].into(),
                crafts_started: vec![].into(),
                fluid_produced: None,
                results_placed: None,
                fuel: None,
                crafting_progress: vec![].into(),
                bonus_progress: vec![].into(),
            }],
            inserters: vec![],
            machine_names: vec![("machine:1".into(), "iron-gear-wheel".into())],
            inserter_ids: vec![], room_seen: vec![],
            items: vec![ItemRef { name: "iron-plate".into(), quality: crate::Quality::Uncommon }],
        };
        let item = json!({"name": "iron-plate", "quality": "uncommon"});
        let runs = serde_json::to_value(super::Stock::<true>::from(&stock)).unwrap();
        let periods = stock_as_periods(&stock);
        assert_eq!(runs["machines"][0]["inputs"][0]["item"], item);
        assert_eq!(periods["machines"][0]["inputs"][0]["item"], item);
        assert!(same(&stock_runs_expanded(&runs).unwrap(), &stock_periods_expanded(&periods).unwrap()));
    }

    #[test]
    fn a_run_list_splits_zero_from_minus_zero_and_expands_back() {
        use crate::stock::{InserterSeries, MachineSeries, Stock};
        let s = Stock {
            ticks: 6,
            detail: "hands",
            machines: vec![MachineSeries {
                machine: 0,
                inputs: vec![],
                outputs: vec![(1, vec![0.0, 0.0, -0.0, 3.0, 3.0, 3.0].into())],
                fuel_items: None,
                status: vec![].into(),
                products_finished: vec![].into(),
                crafts_started: vec![1.5; 6].into(),
                fluid_produced: None,
                results_placed: None,
                fuel: None,
                crafting_progress: vec![].into(),
                bonus_progress: vec![].into(),
            }],
            inserters: vec![InserterSeries {
                held: vec![0.0; 6].into(),
                held_item: vec![None, None, Some(0), Some(0), None, None].into(),
                status: vec![].into(),
                factorio_state: vec![0; 6].into(),
                at_pickup: vec![false, false, false, false, true, true].into(),
                drop_room: None,
                drill_drops: None,
                sink_drill_drops: None,
                waits_for_room: None,
                decider_build_order: None,
                scheduler_place: None,
            }],
            machine_names: vec![("machine:1".into(), "gear".into())],
            inserter_ids: vec!["inserter:1".into()], room_seen: vec![],
            items: ["iron-plate", "gear"].map(ItemRef::normal).to_vec(),
        };
        // the run lists as the answer writes them
        let runs = serde_json::to_value(super::Stock::<true>::from(&s)).unwrap();
        assert_eq!(runs["machines"][0]["outputs"][0]["series"], json!([0.0, 2, {"~": "-0"}, 1, 3.0, 3]));
        assert_eq!(runs["machines"][0]["products_finished"], json!([]));
        assert_eq!(runs["inserters"][0]["held_item"], json!([null, 2, ItemRef::normal("iron-plate"), 2, null, 2]));
        assert_eq!(runs["inserters"][0]["at_pickup"], json!([false, 4, true, 2]));
        assert!(same(&stock_runs_expanded(&runs).unwrap(), &stock_as_value(&s)));
    }

    fn numbers(xs: &[f64]) -> Value {
        serde_json::to_value(Periodic::Numbers(&xs.iter().copied().collect())).unwrap()
    }

    /// The form's definition: a plain period and, in a counter, a stepped one, the cheaper that holds first
    fn defined(pairs: &[(Val, u64)]) -> Value {
        let m = pairs.len();
        if m == 0 {
            return json!([]);
        }
        let runs = |ps: &[(Val, u64)]| Value::Array(ps.iter().flat_map(|(v, n)| [serde_json::to_value(v).unwrap(), json!(n)]).collect());
        let mut choices = Vec::new();
        let (cost, s, p, r) = best_period(&pairs.iter().map(|&(v, n)| (v.bits(), n)).collect::<Vec<_>>());
        if cost < m {
            choices.push((cost, s, p, r, 0.0));
        }
        let numbers: Option<Vec<f64>> = pairs.iter().map(|&(v, _)| if let Val::Num(x) = v { x.is_finite().then_some(x) } else { None }).collect();
        if let Some(xs) = numbers.filter(|xs| xs.windows(2).all(|w| w[1] >= w[0])) {
            let diffs: Vec<Option<(u64, u64)>> = (0..m).map(|i| (i > 0).then(|| ((xs[i] - xs[i - 1]).to_bits(), pairs[i].1))).collect();
            let (cost, s, p, r) = best_period(&diffs);
            if cost < m && (xs[s + p] - xs[s]).is_finite() {
                let step = xs[s + p] - xs[s];
                choices.push((cost, s, p, r, if step == 0.0 { 0.0 } else { step }));
            }
        }
        choices.sort_by_key(|c| c.0);
        for (_, s, p, r, step) in choices {
            if copies_hold(pairs, s, p, r, step) {
                return json!([runs(&pairs[..s]), runs(&pairs[s..s + p]), r, Val::Num(step), runs(&pairs[s + r * p..])]);
            }
        }
        json!([runs(pairs), [], 0, 0, []])
    }

    #[test]
    fn every_short_series_is_written_as_the_form_defines_it() {
        let mut stepped = 0;
        // every series of up to seven ticks over the values, some as they are and some summed into a counter
        for values in [[0.0, -0.0, 1.0], [0.0, 0.1, 1.0], [0.0, 1.0, f64::MAX], [0.0, 2.0, f64::NAN]] {
            for len in 0..=7u32 {
                for code in 0..3usize.pow(len) {
                    let plain: Vec<f64> = (0..len).map(|i| values[code / 3usize.pow(i) % 3]).collect();
                    let summed: Vec<f64> = plain.iter().scan(0.0, |sum, x| { *sum += x; Some(*sum) }).collect();
                    for xs in [plain, summed] {
                        let written = numbers(&xs);
                        let pairs = pairs_of(&xs.iter().copied().collect(), Val::Num);
                        assert_eq!(written.to_string(), defined(&pairs).to_string(), "{xs:?}");
                        stepped += usize::from(written.get(3).is_some_and(|step| step.as_f64().is_some_and(|step| step > 0.0)));
                    }
                }
            }
        }
        assert!(stepped > 100, "{stepped} stepped periods");
    }

    #[test]
    fn the_periodic_form_of_edge_series() {
        // empty; no period; a constant (one pair, a period of one tick)
        assert_eq!(numbers(&[]), json!([]));
        assert_eq!(numbers(&[1.0, 2.0, 2.0, 7.5]), json!([[1, 1, 2, 2, 7.5, 1], [], 0, 0, []]));
        assert_eq!(numbers(&[3.0; 5]), json!([[3, 5], [], 0, 0, []]));
        // a period of one pair: the search on keys that repeat one key, and a counter rising by one each tick
        assert_eq!(best_period(&[7u64; 6]), (1, 0, 1, 6));
        assert_eq!(numbers(&[0.0, 1.0, 2.0, 3.0, 4.0]), json!([[0, 1], [1, 1], 4, 1, []]));
        // a plain period of two pairs with a cut-off last copy; zero apart from minus zero
        let z = [0.0, 0.0, -0.0, -0.0, 0.0, 0.0, -0.0, -0.0, 0.0];
        assert_eq!(numbers(&z), json!([[], [0, 2, {"~": "-0"}, 2], 2, 0, [0, 1]]));
        // a stepped value cannot hold minus zero: copy 0 of -0 with a step is +0
        assert_eq!(Val::Num(-0.0).copy(0, 2.0).bits(), 0.0f64.to_bits());
        let pairs = [(Val::Num(-0.0), 1), (Val::Num(5.0), 1), (Val::Num(2.0), 1), (Val::Num(7.0), 1)];
        assert!(!copies_hold(&pairs, 0, 2, 2, 2.0));
        // a counter that rises by 2 each 3 ticks over a prelude
        let c = [-5.0, 0.0, 0.0, 0.0, 2.0, 2.0, 2.0, 4.0, 4.0, 4.0, 6.0, 6.0];
        assert_eq!(numbers(&c), json!([[-5, 1, 0, 3], [2, 3], 2, 2, [6, 2]]));
    }

    #[test]
    fn the_periodic_stock_expands_to_the_old_object() {
        use crate::stock::{InserterSeries, MachineSeries, Stock};
        let held: Vec<f64> = (0..40).map(|t| if t % 5 < 2 { 4.0 } else { 0.0 }).collect();
        let s = Stock {
            ticks: 40,
            detail: "wake-ups",
            machines: vec![MachineSeries {
                machine: 0,
                inputs: vec![],
                outputs: vec![(1, (0..40).map(|t| (t % 4) as f64).collect())],
                fuel_items: None,
                status: vec![].into(),
                products_finished: (0..40).map(|t| (t / 4) as f64).collect(),
                crafts_started: vec![-0.0; 40].into(),
                fluid_produced: None,
                results_placed: None,
                fuel: Some(((0..40).map(|t| 0.5 * t as f64).collect(), vec![f64::NAN; 40].into())),
                crafting_progress: vec![].into(),
                bonus_progress: vec![].into(),
            }],
            inserters: vec![InserterSeries {
                held_item: held.iter().map(|&h| (h > 0.0).then_some(0)).collect(),
                status: vec![].into(),
                factorio_state: (0..40).map(|t| (t % 3) as u8).collect(),
                at_pickup: (0..40).map(|t| t % 5 == 0).collect(),
                drop_room: Some(vec![true; 40].into()),
                drill_drops: Some((vec![0], (0..40).map(|t| (t / 7) as f64).collect())),
                sink_drill_drops: Some((vec![0], (0..40).map(|t| (t / 5) as f64).collect())),
                waits_for_room: Some((0..40).map(|t| t % 9 > 4).collect()),
                decider_build_order: Some(3.0),
                scheduler_place: Some(2.0),
                held: held.into(),
            }],
            machine_names: vec![("machine:1".into(), "gear".into())],
            inserter_ids: vec!["inserter:1".into()], room_seen: vec![],
            items: ["iron-plate", "gear"].map(ItemRef::normal).to_vec(),
        };
        let periods = stock_as_periods(&s);
        let states = crate::states::FACTORIO_STATE_NAMES;
        assert_eq!(periods["names"], json!([states[0], states[1], states[2]]));
        let back = stock_periods_expanded(&serde_json::from_str(&periods.to_string()).unwrap()).unwrap();
        assert!(same(&back, &stock_as_value(&s)));
        // the control: one repeat count less is not the old object
        let mut cut = periods.clone();
        cut["inserters"][0]["held"][2] = json!(cut["inserters"][0]["held"][2].as_u64().unwrap() - 1);
        assert!(!same(&stock_periods_expanded(&cut).unwrap(), &stock_as_value(&s)));
        assert!(crate::request::Request::read(r#"{"config":"{}","options":"{}","members":{"stock":true,"stock_runs":true,"stock_periods":true}}"#).is_err());
    }

    #[test]
    fn the_full_stock_in_its_three_forms() {
        use crate::stock::{bar_of, InserterSeries, MachineSeries, Stock};
        // a burner of two ingredients (the second kept apart from its output), its status and bars; an inserter's phases
        let s = Stock {
            ticks: 4,
            detail: "full",
            machines: vec![MachineSeries {
                machine: 0,
                inputs: vec![(0, false, vec![2.0, 2.0, 1.0, 1.0].into()), (2, true, vec![0.0, -0.0, 0.0, 0.0].into())],
                outputs: vec![(1, vec![0.0, 0.0, 1.0, 1.0].into())],
                fuel_items: Some((3, vec![5.0, 5.0, 4.0, 4.0].into())),
                status: vec![1, 0, 0, 2].into(),
                products_finished: vec![0.0, 0.0, 1.0, 1.0].into(),
                crafts_started: vec![1.0; 4].into(),
                fluid_produced: None,
                results_placed: None,
                fuel: Some((vec![0.0; 4].into(), vec![0.0; 4].into())),
                crafting_progress: vec![0.0, 0.5, 0.0, 0.0].into(),
                bonus_progress: vec![0.0, 0.0, 0.1, 0.1].into(),
            }],
            inserters: vec![InserterSeries {
                held: vec![0.0, 1.0, 1.0, 0.0].into(),
                held_item: vec![None, Some(0), Some(0), None].into(),
                status: vec![0, 1, 2, 6].into(),
                factorio_state: vec![1, 0, 0, 4].into(),
                at_pickup: vec![false, true, false, false].into(),
                drop_room: None,
                drill_drops: None,
                sink_drill_drops: None,
                waits_for_room: None,
                decider_build_order: None,
                scheduler_place: None,
            }],
            machine_names: vec![("machine:1".into(), "gear".into())],
            inserter_ids: vec!["inserter:1".into()], room_seen: vec![],
            items: ["iron-plate", "gear", "copper-plate", "coal"].map(ItemRef::normal).to_vec(),
        };
        let value = stock_as_value(&s);
        // TypeScript's full recording: no `detail`; the fuel slot after the outputs; the statuses by name
        assert!(value.get("detail").is_none());
        let keys = value["machines"][0].as_object().unwrap().keys().map(String::as_str).collect::<std::collections::BTreeSet<_>>();
        assert_eq!(keys, ["machine_id", "recipe", "inputs", "outputs", "fuel", "status", "products_finished", "crafts_started", "fuel_taken", "fuel_put_in", "crafting_progress", "bonus_progress"].into_iter().collect());
        assert_eq!(value["machines"][0]["status"], json!(["INGREDIENT_SHORTAGE", "WORKING", "WORKING", "OUTPUT_FULL"]));
        assert_eq!(value["inserters"][0]["status"], json!(["IDLE", "PICKUP", "SWING", "DISABLED"]));
        let copper = value["machines"][0]["inputs"].as_array().unwrap().iter()
            .find(|row| row["item"] == json!(ItemRef::normal("copper-plate"))).unwrap();
        assert_eq!(copper["series"][1], json!({"~": "-0"}));
        let runs = serde_json::to_value(super::Stock::<true>::from(&s)).unwrap();
        assert!(runs.get("detail").is_none());
        assert_eq!(runs["machines"][0]["status"], json!(["INGREDIENT_SHORTAGE", 1, "WORKING", 2, "OUTPUT_FULL", 1]));
        assert!(same(&stock_runs_expanded(&runs).unwrap(), &value));
        let periods = stock_as_periods(&s);
        assert!(periods.get("detail").is_none());
        let back = stock_periods_expanded(&serde_json::from_str(&periods.to_string()).unwrap()).unwrap();
        assert!(same(&back, &value));
        // a machine with no fuel slot: its `fuel` member null in every form (TypeScript's is there, undefined)
        let mut electric = s.clone();
        electric.machines[0].fuel_items = None;
        assert_eq!(stock_as_value(&electric)["machines"][0]["fuel"], Value::Null);
        let runs = serde_json::to_value(super::Stock::<true>::from(&electric)).unwrap();
        assert_eq!(runs["machines"][0]["fuel"], Value::Null);
        assert!(same(&stock_runs_expanded(&runs).unwrap(), &stock_as_value(&electric)));
        assert_eq!(stock_as_periods(&electric)["machines"][0]["fuel"], Value::Null);
        // `barOf`: four decimals, half up, within 0 to 1
        assert_eq!(bar_of(0.12346), 0.1235);
        assert_eq!(bar_of(1.00004), 1.0);
        assert_eq!(bar_of(-0.2), 0.0);
    }
}
