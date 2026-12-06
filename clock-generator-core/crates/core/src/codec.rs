//! A run's input and result in the run corpus's codec (run-corpus.ts), and the job session a caller holds: shared by
//! the Node add-on and the WebAssembly session, so that both make the same text from the same code.
//! - `world_key`, `prepared_key`: what one prepared planned build is kept for (a session prepares it once)
//! - `fields_as_codec`, `fill_as_report`, `loss_as_codec`: the core's outcome in the codec, as the corpus records TypeScript's
//! - `Session`: one job's game data, radius table, parsed configs and prepared worlds; a run from the config's and the
//!   options' codec texts, its answer as one JSON text (answer_text.rs)
#![forbid(unsafe_code)]

use crate::config::{self, Config, RadiusTable};
use crate::run::{self, Fields, FillReport, Members, Prepared, RunInput, RunOptions, TransferHistory};
use serde_json::{json, Value};
use std::collections::HashMap;

/// The codec's undefined
pub fn undefined() -> Value {
    json!({"~": "u"})
}

/// A finite double as a JSON number (panics on NaN and the infinities, which the twelve fields never hold but in the
/// members `codec_number` writes)
pub fn number(x: f64) -> Value {
    Value::Number(serde_json::Number::from_f64(x).expect("a finite field value"))
}

/// A double as the codec writes it: -0, NaN and the infinities as its markers
pub fn codec_number(x: f64) -> Value {
    if x.is_nan() {
        json!({"~": "NaN"})
    } else if x == f64::INFINITY {
        json!({"~": "+Inf"})
    } else if x == f64::NEG_INFINITY {
        json!({"~": "-Inf"})
    } else if x == 0.0 && x.is_sign_negative() {
        json!({"~": "-0"})
    } else {
        number(x)
    }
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

/// The loss trials' outcome (`LossOutcome`) in the members' order of the TypeScript objects: a member spread in only where
/// it holds (`ended_at_limit`, `ends_in_on_the_clock`, `ran_on_bins`) is absent otherwise
pub fn loss_as_codec(o: &crate::loss::Outcome) -> Value {
    let n = codec_number;
    let null_or = |x: Option<f64>| x.map_or(Value::Null, n);
    let list = |xs: &[f64]| Value::Array(xs.iter().map(|&x| n(x)).collect());
    let trials: Vec<Value> = o
        .trials
        .iter()
        .map(|t| {
            let mut m = serde_json::Map::new();
            m.insert("plan_index".into(), n(t.plan_index));
            m.insert("cut_at".into(), n(t.cut_at));
            m.insert("restore_at".into(), n(t.restore_at));
            m.insert("until_stopped".into(), Value::Bool(t.until_stopped));
            m.insert("loss_ticks".into(), n(t.loss_ticks));
            if t.ended_at_limit {
                m.insert("ended_at_limit".into(), Value::Bool(true));
            }
            m.insert("output_during_loss".into(), n(t.output_during_loss));
            m.insert("stopped_after_ticks".into(), null_or(t.stopped_after_ticks));
            m.insert("output_per_bin".into(), list(&t.output_per_bin));
            m.insert("recovers".into(), Value::Bool(t.judged.recovers));
            m.insert("recovered_after_bins".into(), null_or(t.judged.recovered_after_bins));
            m.insert("proven".into(), Value::Bool(t.judged.proven));
            m.insert("ends_in".into(), list(&t.judged.ends_in));
            if let Some(on) = &t.judged.ends_in_on_the_clock {
                m.insert("ends_in_on_the_clock".into(), list(on));
            }
            // judgedWithExports spreads them after the judged recovery
            if !t.export_shortfalls.is_empty() {
                m.insert("export_shortfalls".into(), t.export_shortfalls.iter().map(crate::export::shortfall_as_codec).collect());
            }
            if let Some(r) = t.ran_on_bins {
                m.insert("ran_on_bins".into(), n(r));
            }
            // a trial of the copies: each judged copy (`CopyAfterLoss`), then the part copies not judged
            if let Some(copies) = &t.copies {
                m.insert("copies".into(), copies.iter().map(|(copy, recovers, ends_in)| json!({"copy": n(*copy), "recovers": recovers, "ends_in": list(ends_in)})).collect());
            }
            if !t.copies_not_judged.is_empty() {
                m.insert("copies_not_judged".into(), list(&t.copies_not_judged));
            }
            Value::Object(m)
        })
        .collect();
    json!({
        "loss": o.loss,
        "bin_ticks": n(o.bin_ticks),
        "window_cycles_per_bin": n(o.window_cycles_per_bin),
        "expected_per_bin": n(o.expected_per_bin),
        "trials": trials,
        "planned_trials": n(o.planned_trials),
        "recovers": o.recovers,
        "recovered_after_bins": null_or(o.recovered_after_bins),
        "stopped_after_ticks": null_or(o.stopped_after_ticks),
        "ticks": n(o.ticks),
    })
}

/// The twelve fields as the corpus codec has them (serializeInserterClocks for the clocks), in `CORPUS_FIELDS`' order
pub fn fields_as_codec(f: &Fields) -> Vec<(&'static str, Value)> {
    let s = &f.stability_check;
    let opt = |x: Option<f64>| x.map(number).unwrap_or_else(undefined);
    let mut clocks = serde_json::Map::new();
    for c in &f.inserter_clocks {
        clocks.insert(
            c.inserter.clone(),
            json!({"kind": c.kind, "modulus": number(c.modulus), "own_clock": c.own_clock, "window": {"start": number(c.start), "end": number(c.end)}}),
        );
    }
    let mut stability = json!({"holds": s.holds, "actual_output_items": number(s.actual_output_items), "expected_output_items": number(s.expected_output_items),
        "used_lcm": number(s.used_lcm), "repeat_window_cycles": opt(s.repeat_window_cycles), "repeat_output_items": opt(s.repeat_output_items)});
    if !s.full_output_stocks.is_empty() {
        stability["full_output_chests"] = s.full_output_stocks.iter().map(|row| json!({
            "chest": row.chest, "item": row.item, "held": number(row.held), "inserters": row.inserters,
        })).collect();
    }
    // `...(export_shortfalls.length > 0 && { export_shortfalls })`: its last member
    if !s.export_shortfalls.is_empty() {
        stability["export_shortfalls"] = s.export_shortfalls.iter().map(crate::export::shortfall_as_codec).collect();
    }
    vec![
        ("stability_check", stability),
        (
            "state_repeat",
            f.state_repeat.as_ref().map_or_else(undefined, |r| {
                json!({"bin_ticks": number(r.bin_ticks), "window_cycles_per_bin": number(r.window_cycles_per_bin),
                    "from_bin": number(r.from_bin), "cycle_bins": number(r.cycle_bins)})
            }),
        ),
        ("disturbance_trial", f.disturbance_trial.as_ref().map_or_else(undefined, loss_as_codec)),
        ("ticks_simulated", number(f.ticks_simulated)),
        ("recorded_duration.ticks", number(f.recorded_ticks)),
        ("clock_tick_at_start", number(f.clock_tick_at_start)),
        ("every_clock_runs_through", Value::Bool(f.every_clock_runs_through)),
        ("total_expected_output", number(f.total_expected_output)),
        ("used_terminal_swing_count", number(f.used_terminal_swing_count)),
        ("pickups_from_the_take", number(f.pickups_from_the_take)),
        ("inserter_clocks", if clocks.is_empty() { undefined() } else { Value::Object(clocks) }),
        ("output_dropped_at_first_tick", f.output_dropped_at_first_tick.map_or_else(undefined, number)),
    ]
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

/// A config without its `enable_control` members (the windows and clocks), as text with sorted keys: its world
pub fn world_key(config: &Value) -> String {
    fn strip(v: &Value) -> Value {
        match v {
            // members sorted, so that the key is the same whatever order a config text has them in (serde_json keeps it)
            Value::Object(o) => {
                let mut members: Vec<_> = o.iter().filter(|(k, _)| *k != "enable_control").collect();
                members.sort_by(|a, b| a.0.cmp(b.0));
                Value::Object(members.into_iter().map(|(k, v)| (k.clone(), strip(v))).collect())
            }
            Value::Array(a) => Value::Array(a.iter().map(strip).collect()),
            other => other.clone(),
        }
    }
    strip(config).to_string()
}

/// What one prepared planned build is kept for: the world and the options that change the plan or the planned build a
/// planning run goes on from (prepared once a session): `pickup_start` decides the planned build's leads
/// (`prepared_with`), so an "entry" run never takes a "take" run's build
pub fn prepared_key(world_key: &str, opts: &RunOptions) -> String {
    format!(
        "{}|fractional_swings={:?}|competing_takers_order={:?}|moving_pickup_phases={:?}|pickup_leads={:?}",
        world_key,
        opts.fractional_swings,
        opts.competing_takers_order,
        opts.moving_pickup_phases,
        opts.pickup_leads().ok()
    )
}

/// The transfer history as the trackers recorded it, in the form the comparison reads (the trackers' `raw` without
/// `recording`): `{ticks_before_run, entities: [[id, [[item, start, end, amount, pickup_tick_before_run or null], ...]], ...]}`;
/// a record with no `pickup_tick_before_run` key (a drill's) is `[item, start, end, amount]`
pub fn transfers_as_value(t: &TransferHistory) -> Value {
    let entities: Vec<Value> = t
        .entities
        .iter()
        .map(|(id, records)| {
            let list: Vec<Value> = records
                .iter()
                .map(|r| match r.before_run {
                    None => json!([t.items[r.item], r.start, r.end, codec_number(r.amount)]),
                    Some(before) => json!([t.items[r.item], r.start, r.end, codec_number(r.amount), before]),
                })
                .collect();
            json!([id, list])
        })
        .collect();
    json!({"ticks_before_run": t.ticks_before_run, "entities": entities})
}

/// The name of a machine's crafting status as the stock records it (`MachineStatus`)
pub fn machine_status_name(status: u8) -> &'static str {
    crate::states::STATUS_NAMES[crate::states::machine_status_code(status) as usize]
}

/// The name of an inserter's phase as the stock records it (`InserterStatus`)
pub fn inserter_status_name(phase: u8) -> &'static str {
    crate::states::STATUS_NAMES[crate::states::inserter_status_code(phase) as usize]
}

/// Per ingredient, its name and series: one member a name, of two of the same name the later one's series (as
/// `Object.fromEntries` keeps it)
pub(crate) fn named_series<'a, T>(series: impl Iterator<Item = (crate::world::Item, &'a T)>, items: &'a [String]) -> Vec<(&'a String, &'a T)> {
    let mut kept: Vec<(&String, &T)> = Vec::new();
    for (item, v) in series {
        let name = &items[item];
        match kept.iter_mut().find(|(n, _)| *n == name) {
            Some(e) => e.1 = v,
            None => kept.push((name, v)),
        }
    }
    kept
}

/// A stock recording as TypeScript's `StockRecording`, its members in their order (machine-stock.ts 145-189, 267): the
/// series a detail does not record empty, the optional ones absent; `detail` absent in "full"
pub fn stock_as_value(s: &crate::stock::Stock) -> Value {
    use crate::states::FACTORIO_STATE_NAMES;
    use serde_json::Map;
    let items = &s.items;
    let numbers = |v: &[f64]| Value::Array(v.iter().map(|&x| codec_number(x)).collect());
    let machines: Vec<Value> = s
        .machines
        .iter()
        .zip(&s.machine_names)
        .map(|(m, (id, recipe))| {
            let mut o = Map::new();
            o.insert("machine_id".into(), json!(id));
            o.insert("recipe".into(), json!(recipe));
            let inputs = named_series(m.inputs.iter().map(|(item, _, v)| (*item, v)), items);
            o.insert("inputs".into(), Value::Object(inputs.into_iter().map(|(name, v)| (name.clone(), numbers(v))).collect()));
            o.insert("outputs".into(), Value::Object(m.outputs.iter().map(|(item, v)| (items[*item].clone(), numbers(v))).collect()));
            match &m.fuel_items {
                Some((_, v)) => {
                    o.insert("fuel".into(), numbers(v));
                }
                // "full": TypeScript's member is there and undefined for a machine with no fuel slot, written null
                None if s.full() => {
                    o.insert("fuel".into(), Value::Null);
                }
                None => {}
            }
            o.insert("status".into(), Value::Array(m.status.iter().map(|&x| json!(machine_status_name(x))).collect()));
            o.insert("products_finished".into(), numbers(&m.products_finished));
            o.insert("crafts_started".into(), numbers(&m.crafts_started));
            if let Some(v) = &m.results_placed {
                o.insert("results_placed".into(), numbers(v));
            }
            if let Some((taken, put_in)) = &m.fuel {
                o.insert("fuel_taken".into(), numbers(taken));
                o.insert("fuel_put_in".into(), numbers(put_in));
            }
            o.insert("crafting_progress".into(), numbers(&m.crafting_progress));
            o.insert("bonus_progress".into(), numbers(&m.bonus_progress));
            Value::Object(o)
        })
        .collect();
    let inserters: Vec<Value> = s
        .inserters
        .iter()
        .enumerate()
        .map(|(k, a)| {
            let mut o = Map::new();
            o.insert("inserter_id".into(), json!(s.inserter_ids[k]));
            o.insert("held".into(), numbers(&a.held));
            o.insert("held_item".into(), Value::Array(a.held_item.iter().map(|i| json!(i.map_or("", |i| items[i].as_str()))).collect()));
            o.insert("status".into(), Value::Array(a.status.iter().map(|&x| json!(inserter_status_name(x))).collect()));
            o.insert("factorio_state".into(), Value::Array(a.factorio_state.iter().map(|&x| json!(FACTORIO_STATE_NAMES[x as usize])).collect()));
            o.insert("at_pickup".into(), json!(a.at_pickup));
            if let Some(v) = &a.drop_room {
                o.insert("drop_room".into(), json!(v));
            }
            Value::Object(o)
        })
        .collect();
    if s.full() {
        return json!({"ticks": s.ticks, "machines": machines, "inserters": inserters});
    }
    json!({"ticks": s.ticks, "detail": s.detail, "machines": machines, "inserters": inserters})
}

/// The reference expander of the stock as run lists (the member `stock_runs`, written by answer_text.rs's
/// `StockRunsView`): the same object `stock_as_value` gives (what the adapter's decoder must make): `form` dropped, each run list in `machines[*]` and `inserters[*]` (an array member, or an item's in an object
/// member) expanded, each value repeated its count of times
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
    if out.shift_remove("form").as_ref().and_then(Value::as_str) != Some("runs") {
        return Err("stock runs: no form runs".into());
    }
    for list in ["machines", "inserters"] {
        for entity in out.get_mut(list).and_then(Value::as_array_mut).ok_or(format!("stock runs: no {list}"))? {
            for (_, member) in entity.as_object_mut().ok_or("stock runs: an entity that is not an object")? {
                match member {
                    Value::Array(_) => *member = expand(member)?,
                    Value::Object(items) => {
                        for (_, series) in items {
                            *series = expand(series)?;
                        }
                    }
                    _ => {}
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

    fn value(self) -> Value {
        match self {
            Val::Num(x) => compact_number(x),
            Val::Code(c) => json!(c),
            Val::Bool(b) => json!(b),
        }
    }
}

/// A number of the periodic form: a JSON integer where the double is whole, at most 2^53 in magnitude and not minus
/// zero; else as the codec writes it
fn compact_number(x: f64) -> Value {
    if x.fract() == 0.0 && x.abs() <= 9_007_199_254_740_992.0 && !(x == 0.0 && x.is_sign_negative()) {
        json!(x as i64)
    } else {
        codec_number(x)
    }
}

/// A series as (value, ticks in a row) pairs, equal neighbours joined
fn pairs_of(values: impl Iterator<Item = Val>) -> Vec<(Val, u64)> {
    let mut out: Vec<(Val, u64)> = Vec::new();
    for v in values {
        match out.last_mut() {
            Some((last, n)) if last.bits() == v.bits() => *n += 1,
            _ => out.push((v, 1)),
        }
    }
    out
}

/// Recorded values as (value, ticks in a row) pairs, equal neighbours joined
fn runs_by<T: Copy + PartialEq>(values: &[T]) -> Vec<(T, u64)> {
    let mut out: Vec<(T, u64)> = Vec::new();
    for &v in values {
        match out.last_mut() {
            Some((last, n)) if *last == v => *n += 1,
            _ => out.push((v, 1)),
        }
    }
    out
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
        }
        for len in 2..=e {
            let p = len - pi[len - 1];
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
fn periodic_series(pairs: &[(Val, u64)]) -> Value {
    let m = pairs.len();
    if m == 0 {
        return json!([]);
    }
    let runs = |ps: &[(Val, u64)]| Value::Array(ps.iter().flat_map(|&(v, n)| [v.value(), json!(n)]).collect());
    let mut choices: Vec<(usize, usize, usize, usize, f64)> = Vec::new();
    let (cost, s, p, r) = best_period(&pairs.iter().map(|&(v, n)| (v.bits(), n)).collect::<Vec<_>>());
    if cost < m {
        choices.push((cost, s, p, r, 0.0));
    }
    let numbers: Option<Vec<f64>> = pairs.iter().map(|&(v, _)| if let Val::Num(x) = v { x.is_finite().then_some(x) } else { None }).collect();
    // a stepped period is searched for in a series that never falls (a counter): elsewhere the census found almost none
    if let Some(xs) = numbers.filter(|xs| xs.windows(2).all(|w| w[1] >= w[0])) {
        // the differences to the previous value with the counts; the first pair equals nothing
        let diffs: Vec<Option<(u64, u64)>> = (0..m).map(|i| (i > 0).then(|| ((xs[i] - xs[i - 1]).to_bits(), pairs[i].1))).collect();
        let (cost, s, p, r) = best_period(&diffs);
        if cost < m {
            let step = xs[s + p] - xs[s];
            if step.is_finite() {
                choices.push((cost, s, p, r, if step == 0.0 { 0.0 } else { step }));
            }
        }
    }
    choices.sort_by_key(|c| c.0);
    for (_, s, p, r, step) in choices {
        if copies_hold(pairs, s, p, r, step) {
            return json!([runs(&pairs[..s]), runs(&pairs[s..s + p]), r, compact_number(step), runs(&pairs[s + r * p..])]);
        }
    }
    json!([runs(pairs), [], 0, 0, []])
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

/// The stock recording in its periodic form (asked as the member `stock_periods`):
/// the object `stock_as_value` gives with `"form": "periods"` and `"names"` after `detail` (after `ticks` in "full"),
/// every series as `periodic_series` makes it, the item, the game state's name and the status's name as codes into `names`
pub fn stock_as_periods(s: &crate::stock::Stock) -> Value {
    use crate::states::FACTORIO_STATE_NAMES;
    use serde_json::Map;
    let items = &s.items;
    let mut names = Names::default();
    let numbers = |v: &[f64]| periodic_series(&pairs_of(v.iter().map(|&x| Val::Num(x))));
    let mut machines: Vec<Value> = Vec::with_capacity(s.machines.len());
    for (m, (id, recipe)) in s.machines.iter().zip(&s.machine_names) {
        let mut o = Map::new();
        o.insert("machine_id".into(), json!(id));
        o.insert("recipe".into(), json!(recipe));
        let inputs = named_series(m.inputs.iter().map(|(item, _, v)| (*item, v)), items);
        o.insert("inputs".into(), Value::Object(inputs.into_iter().map(|(name, v)| (name.clone(), numbers(v))).collect()));
        o.insert("outputs".into(), Value::Object(m.outputs.iter().map(|(item, v)| (items[*item].clone(), numbers(v))).collect()));
        match &m.fuel_items {
            Some((_, v)) => {
                o.insert("fuel".into(), numbers(v));
            }
            None if s.full() => {
                o.insert("fuel".into(), Value::Null);
            }
            None => {}
        }
        // runs of the recorded values first, then a name's code a run (not a tick)
        let status: Vec<(Val, u64)> = runs_by(&m.status).into_iter().map(|(x, n)| (names.code(machine_status_name(x)), n)).collect();
        o.insert("status".into(), periodic_series(&status));
        o.insert("products_finished".into(), numbers(&m.products_finished));
        o.insert("crafts_started".into(), numbers(&m.crafts_started));
        if let Some(v) = &m.results_placed {
            o.insert("results_placed".into(), numbers(v));
        }
        if let Some((taken, put_in)) = &m.fuel {
            o.insert("fuel_taken".into(), numbers(taken));
            o.insert("fuel_put_in".into(), numbers(put_in));
        }
        o.insert("crafting_progress".into(), numbers(&m.crafting_progress));
        o.insert("bonus_progress".into(), numbers(&m.bonus_progress));
        machines.push(Value::Object(o));
    }
    let mut inserters: Vec<Value> = Vec::with_capacity(s.inserters.len());
    for (k, a) in s.inserters.iter().enumerate() {
        let mut o = Map::new();
        o.insert("inserter_id".into(), json!(s.inserter_ids[k]));
        o.insert("held".into(), numbers(&a.held));
        let held_item: Vec<(Val, u64)> = runs_by(&a.held_item).into_iter().map(|(i, n)| (names.code(i.map_or("", |i| items[i].as_str())), n)).collect();
        o.insert("held_item".into(), periodic_series(&held_item));
        let status: Vec<(Val, u64)> = runs_by(&a.status).into_iter().map(|(x, n)| (names.code(inserter_status_name(x)), n)).collect();
        o.insert("status".into(), periodic_series(&status));
        let state: Vec<(Val, u64)> = runs_by(&a.factorio_state).into_iter().map(|(x, n)| (names.code(FACTORIO_STATE_NAMES[x as usize]), n)).collect();
        o.insert("factorio_state".into(), periodic_series(&state));
        o.insert("at_pickup".into(), periodic_series(&pairs_of(a.at_pickup.iter().map(|&b| Val::Bool(b)))));
        if let Some(v) = &a.drop_room {
            o.insert("drop_room".into(), periodic_series(&pairs_of(v.iter().map(|&b| Val::Bool(b)))));
        }
        inserters.push(Value::Object(o));
    }
    if s.full() {
        return json!({"ticks": s.ticks, "form": "periods", "names": names.0, "machines": machines, "inserters": inserters});
    }
    json!({"ticks": s.ticks, "detail": s.detail, "form": "periods", "names": names.0, "machines": machines, "inserters": inserters})
}

/// The reference expander of `stock_as_periods`: the same object `stock_as_value` gives (numbers in the codec's form,
/// names as texts), `form` and `names` dropped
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
    if out.shift_remove("form").as_ref().and_then(Value::as_str) != Some("periods") {
        return Err("stock periods: no form periods".into());
    }
    let names = out.shift_remove("names").and_then(|n| n.as_array().cloned()).ok_or("stock periods: no names")?;
    for list in ["machines", "inserters"] {
        for entity in out.get_mut(list).and_then(Value::as_array_mut).ok_or(format!("stock periods: no {list}"))? {
            for (key, member) in entity.as_object_mut().ok_or("stock periods: an entity that is not an object")? {
                let coded = (key == "status" || (list == "inserters" && (key == "held_item" || key == "factorio_state"))).then_some(names.as_slice());
                match member {
                    Value::Array(_) => *member = expand(member, coded)?,
                    Value::Object(items) => {
                        for (_, series) in items {
                            *series = expand(series, None)?;
                        }
                    }
                    _ => {}
                }
            }
        }
    }
    Ok(Value::Object(out))
}

/// The fuel levels as TypeScript's `FuelLevelSeries[]` (fuel-view.ts 162-188), each object's members in their order,
/// numbers in the codec's form, `first_empty_tick` and `limit_lasts_ticks` null where they hold none
pub fn fuel_levels_as_value(series: &[crate::fuel::Series]) -> Value {
    let numbers = |v: &[f64]| Value::Array(v.iter().map(|&x| codec_number(x)).collect());
    let null_or = |x: Option<f64>| x.map_or(Value::Null, codec_number);
    series
        .iter()
        .map(|s| {
            json!({
                "machine_id": s.machine_id,
                "machine_number": codec_number(s.machine_number),
                "ticks_per_sample": codec_number(s.ticks_per_sample),
                "min": numbers(&s.min),
                "max": numbers(&s.max),
                "start_level": codec_number(s.start_level),
                "end_level": codec_number(s.end_level),
                "min_level": codec_number(s.min_level),
                "max_level": codec_number(s.max_level),
                "inserted": codec_number(s.inserted),
                "burned": codec_number(s.burned),
                "empty_ticks": codec_number(s.empty_ticks),
                "first_empty_tick": null_or(s.first_empty_tick),
                "limit_lasts_ticks": null_or(s.limit_lasts_ticks),
            })
        })
        .collect()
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

/// The plan's transfers as `SerializableTransferPlan` (swing-counts.ts 203-226), with `recipe_lcm` and `computed_lcm`:
/// `{recipe_lcm, computed_lcm, serializable_transfer_plan: {entities: [...], computed_lcm}}`
pub fn transfer_plan_as_value(t: &crate::run::TransferPlan) -> Value {
    let entities: Vec<Value> = t
        .entities
        .iter()
        .map(|(id, items, stack)| {
            let (kind, number) = id.split_once(':').unwrap_or((id.as_str(), ""));
            let number: f64 = number.parse().unwrap_or(f64::NAN);
            json!({
                "entity_id": id,
                "entity_type": kind,
                "entity_number": codec_number(number),
                "item_transfers": items.iter().map(|(name, n, d)| json!({"item_name": name, "numerator": codec_number(*n), "denominator": codec_number(*d)})).collect::<Vec<Value>>(),
                "stack_size": codec_number(*stack),
            })
        })
        .collect();
    let mut out = json!({
        "recipe_lcm": codec_number(t.recipe_lcm),
        "computed_lcm": codec_number(t.computed_lcm),
        "serializable_transfer_plan": {"entities": entities, "computed_lcm": codec_number(t.computed_lcm)},
        // the Map as its entries and the Set as its ids, sorted, as the comparison writes them; a refusal by its name
        "crafting_shares": match &t.crafting_shares {
            Ok(shares) => Value::Array(shares.iter().map(|(id, share)| json!([id, codec_number(*share)])).collect()),
            Err(why) => json!({"refused": why}),
        },
        "late_output_hands": t.late_output_hands,
    });
    // only in a run with `fill_late_output_hands` (a trailing key): `{repeat_window_cycles, output_items, expected_items,
    // holds}`, each count unset where it was not made
    if let Some(c) = &t.late_output_hands_check {
        let count = |x: Option<f64>| x.map_or_else(undefined, codec_number);
        out["late_output_hands_check"] = json!({
            "repeat_window_cycles": count(c.repeat_window_cycles), "output_items": count(c.output_items),
            "expected_items": count(c.expected_items), "holds": c.holds,
        });
    }
    out
}

/// The members a request asks for: `{"transfers", "final_history", "transitions", "stock", "stock_runs",
/// "stock_periods", "fuel_levels", "timeline_recording", "shadow", "transfer_plan", "copies", "output_cycle_plan", "plan_marks", "drops",
/// "wake_activations"}`, each a boolean, absent as false; an unknown member is refused
/// by name, as are `stock_runs` and `stock_periods` together
pub fn members_of(asked: Option<&Value>) -> Result<Members, String> {
    let mut m = Members::default();
    let Some(asked) = asked else { return Ok(m) };
    let o = asked.as_object().ok_or_else(|| format!("members {asked}: not an object"))?;
    for (k, v) in o {
        let on = v.as_bool().ok_or_else(|| format!("members.{k}: not a boolean"))?;
        match k.as_str() {
            "transfers" => m.transfers = on,
            "final_history" => m.final_history = on,
            "transitions" => m.transitions = on,
            "stock" => m.stock = on,
            "stock_runs" => m.stock_runs = on,
            "stock_periods" => m.stock_periods = on,
            "fuel_levels" => m.fuel_levels = on,
            "timeline_recording" => m.timeline_recording = on,
            "shadow" => m.shadow = on,
            "transfer_plan" => m.transfer_plan = on,
            "copies" => m.copies = on,
            "output_cycle_plan" => m.output_cycle_plan = on,
            "plan_marks" => m.plan_marks = on,
            "drops" => m.drops = on,
            "wake_activations" => m.wake_activations = on,
            other => return Err(format!("members.{other}: not a member the core returns")),
        }
    }
    if m.stock_runs && m.stock_periods {
        return Err("members.stock_periods: with stock_runs (one stock form at a time)".into());
    }
    Ok(m)
}

/// What a request asks for: a run (no `kind`: `Session::run`), the prepare step alone (`"kind": "prepare_only"`:
/// `Session::prepare_only`), or steps of one part of the build (`"kind": "part"`: `Session::part`, part.rs)
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RequestKind {
    Run,
    PrepareOnly,
    Part,
}

/// The kind of a parsed request (`{"kind": ..., "config", "options", ...}`); an unknown kind is refused by name, as is a
/// prepare-only or part request with `members` or `copies` (it has neither) and a part request with no list of `steps`
pub fn request_kind(request: &Value) -> Result<RequestKind, String> {
    match request.get("kind") {
        None => Ok(RequestKind::Run),
        Some(Value::String(kind)) if kind == "prepare_only" => {
            if request.get("members").is_some() || request.get("copies").is_some() {
                return Err("request: a prepare_only request with members or copies".into());
            }
            Ok(RequestKind::PrepareOnly)
        }
        Some(Value::String(kind)) if kind == "part" => {
            if request.get("members").is_some() || request.get("copies").is_some() {
                return Err("request: a part request with members or copies".into());
            }
            if !request.get("steps").is_some_and(Value::is_array) {
                return Err("request: a part request with no list of steps".into());
            }
            Ok(RequestKind::Part)
        }
        Some(other) => Err(format!("request: kind {other}: not a kind the core answers")),
    }
}

/// The options of a prepare-only request (`Session::prepare_only`), as its codec text gives them; a member not named here
/// is refused by its name
#[derive(serde::Deserialize, Default, Debug)]
#[serde(deny_unknown_fields)]
pub struct PrepareOptions {
    /// The config with every lane without a consumption a dead end (`withEveryLaneEnd(config, "dead_end")`)
    pub every_lane_dead_end: Option<bool>,
    /// Read with `plan` only: the plan's swings a cycle are the fraction the machines make
    pub fractional_swings: Option<bool>,
    /// The core's own plan on the prepare's crafts, as `validateConfig` returns it (`plan_facts`)
    pub plan: Option<bool>,
}

impl PrepareOptions {
    /// The options' codec text: the undefined marker is an absent member
    pub fn parse(text: &str) -> Result<PrepareOptions, String> {
        let mut value: Value = serde_json::from_str(text).map_err(|e| format!("options text: {e}"))?;
        if let Value::Object(members) = &mut value {
            members.retain(|_, v| !(v.as_object().is_some_and(|o| o.len() == 1 && o.get("~") == Some(&Value::String("u".into())))));
        }
        serde_json::from_value(value).map_err(|e| format!("prepare_only option: {}", e.to_string().split(", expected").next().unwrap_or_default()))
    }
}

/// Crafts by machine id as the answer writes them: `[[id, crafts], ...]`
fn crafts_as_value(crafts: &[(String, i64)]) -> Value {
    Value::Array(crafts.iter().map(|(id, n)| json!([id, n])).collect())
}

/// What `validateConfig` (validate-config.ts) returns of a plan, from the core's own: the prepare's ticks and crafts (none
/// for a target that counts an item destroyed: no prepare, as TypeScript makes none) and `{transfer_plan, used_lcm,
/// output_swings_per_cycle, cycle_ticks, window_cycle_ticks}` (its `counts` is the config's), or `{"refused": <text>}`
/// where the plan refuses. A refusal of the prepare is the request's.
#[allow(clippy::type_complexity)]
pub fn plan_facts(cfg: &Config, data: &Value, radius: &RadiusTable, fractional_swings: bool) -> Result<(Option<(u64, Vec<(String, i64)>)>, Value), String> {
    let (setpoint, overrides) = crate::plan::targets_of(&cfg.setpoint, cfg.overrides.as_ref())?;
    let build = config::build_of(cfg, data)?;
    let b = build.plan_build();
    let (prepared, plan) = if setpoint.destroyed {
        // the planned build is made (its checks run) and not prepared
        config::world_of_in(&build, data, radius, false, config::TakerOrder::of(None)?, &[])?;
        (None, crate::plan::destroyed_plan_of(&b, &setpoint, &overrides))
    } else {
        let (ticks, crafts) = run::prepare_only(cfg, data, radius, false)?;
        let counts: Vec<i64> = crafts.iter().map(|(_, n)| *n).collect();
        let mut backpressure = || run::crafts_with_backpressure(cfg, data, radius);
        let plan = crate::plan::plan_of(&b, &setpoint, &overrides, &counts, fractional_swings, &mut backpressure);
        (Some((ticks, crafts)), plan)
    };
    let facts = plan.and_then(|plan| {
        let transfer_plan = transfer_plan_as_value(&run::TransferPlan::of(&plan, Ok(vec![]), vec![]));
        Ok(json!({
            "transfer_plan": transfer_plan["serializable_transfer_plan"],
            "used_lcm": codec_number(plan.recipe_lcm),
            "output_swings_per_cycle": codec_number(plan.output_swings_per_cycle(&b)),
            "cycle_ticks": codec_number(plan.total_duration_ticks.to_decimal()),
            "window_cycle_ticks": codec_number(plan.window_cycle_ticks()?),
        }))
    });
    Ok((prepared, facts.unwrap_or_else(|why| json!({"refused": why}))))
}

/// One job's core: the game data and the radius table, every config text parsed once (with its world key), and the planned
/// build prepared once a world and the options that change it (`prepared_key`), kept for the job's later runs
/// A run `Session::admit` took in: what `Session::run_admitted` ticks
pub struct Admitted {
    config_text: String,
    options: RunOptions,
    key: String,
    members: Members,
    copies: Option<crate::copies::Copies>,
}

pub struct Session {
    data: Value,
    radius: RadiusTable,
    configs: HashMap<String, Result<(Config, String), String>>,
    prepared: HashMap<String, Prepared>,
    answers: Answers,
}

/// The bytes of keys and texts a session keeps at most, and the largest text it keeps
const ANSWERS_KEPT_BYTES: usize = 32 << 20;
const ANSWER_KEPT_MAX: usize = 4 << 20;

/// What a run's text is a function of within a session: its config's, options' and layout's exact texts, and the
/// members asked
#[derive(Clone, PartialEq, Eq, Hash)]
struct AnswerKey {
    config: String,
    options: String,
    copies: Option<String>,
    members: Members,
}

impl AnswerKey {
    fn bytes(&self) -> usize {
        self.config.len() + self.options.len() + self.copies.as_ref().map_or(0, String::len)
    }
}

/// Answer texts kept by their key, the least recently asked dropped first past `ANSWERS_KEPT_BYTES`
#[derive(Default)]
struct Answers {
    kept: HashMap<AnswerKey, (String, u64)>,
    bytes: usize,
    clock: u64,
    /// Requests answered from a kept text
    hits: u64,
}

impl Answers {
    fn get(&mut self, key: &AnswerKey) -> Option<String> {
        self.clock += 1;
        let clock = self.clock;
        let text = self.kept.get_mut(key).map(|(text, asked)| {
            *asked = clock;
            text.clone()
        });
        self.hits += u64::from(text.is_some());
        text
    }

    fn keep(&mut self, key: AnswerKey, text: &str) {
        let size = key.bytes() + text.len();
        if size > ANSWER_KEPT_MAX {
            return;
        }
        self.clock += 1;
        self.bytes += size;
        if let Some((old, _)) = self.kept.insert(key.clone(), (text.to_string(), self.clock)) {
            self.bytes -= key.bytes() + old.len();
        }
        while self.bytes > ANSWERS_KEPT_BYTES {
            let oldest = self.kept.iter().min_by_key(|(_, (_, asked))| *asked).map(|(k, _)| k.clone()).expect("a kept answer");
            let (old, _) = self.kept.remove(&oldest).expect("the oldest kept answer");
            self.bytes -= oldest.bytes() + old.len();
        }
    }
}

impl Session {
    pub fn new(data: Value, radius: RadiusTable) -> Session {
        Session { data, radius, configs: HashMap::new(), prepared: HashMap::new(), answers: Answers::default() }
    }

    /// `run_unkept`, answered from the texts kept where the same request was asked before: a run's text is a function of
    /// its key and of the session's game data and radius table, which never change (the other memories do not change a
    /// text). A refusal is not kept. Check mode runs a kept request again and asks for the same value (`same_answer`). A
    /// batch (`admit` and `run_admitted`) neither reads nor keeps texts.
    pub fn run(&mut self, config_text: &str, options_text: &str, copies_text: Option<&str>, members: Members) -> Result<String, String> {
        let key = AnswerKey {
            config: config_text.to_string(),
            options: options_text.to_string(),
            copies: copies_text.map(str::to_string),
            members,
        };
        if let Some(text) = self.answers.get(&key) {
            #[cfg(feature = "wakecheck")]
            {
                let again = self.run_unkept(config_text, options_text, copies_text, members);
                assert!(again.as_deref().is_ok_and(|again| same_answer(again, &text)), "a kept answer differs from its run made again");
            }
            return Ok(text);
        }
        let text = self.run_unkept(config_text, options_text, copies_text, members)?;
        self.answers.keep(key, &text);
        Ok(text)
    }

    /// A run from its config's and options' codec texts (the options as entered at the seam: the start rule applied,
    /// `logger`, `debug` and `debug_steps` left out), for a run of the copies its layout's text (`SharedLaneLayout`:
    /// `{rows, copies: {later}}`, the config expanded here from the run's one-copy config), and the members asked for;
    /// its answer text (answer_text.rs), or the reason it is refused.
    /// The layout may carry the copies record's config as its member `config` (copies.rs `Copies::of`): the install of
    /// the shared lanes and the output belt then reads it, as `installSharedLanes` does
    pub fn run_unkept(&mut self, config_text: &str, options_text: &str, copies_text: Option<&str>, members: Members) -> Result<String, String> {
        let admitted = self.admit(config_text, options_text, copies_text, members)?;
        self.run_admitted(&admitted)
    }

    /// The first half of `run`, the only one that changes the session: the copies made, the config parsed (kept), the
    /// options parsed, and the planned build prepared where none is kept for its world and options (with what the config
    /// and the options refuse before that). A batch admits its runs one after another, then ticks them (`run_admitted`)
    /// against the session shared read-only.
    pub fn admit(&mut self, config_text: &str, options_text: &str, copies_text: Option<&str>, members: Members) -> Result<Admitted, String> {
        // the copies, made for each run as `runOnSharedLanes` makes them inside the run
        let copies = match copies_text {
            None => None,
            Some(layout) => {
                let layout: Value = serde_json::from_str(layout).map_err(|e| format!("copies: {e}"))?;
                Some(crate::copies::Copies::of(&config::config_value(config_text)?, &layout)?)
            }
        };
        let Session { data, radius, configs, prepared, .. } = self;
        let parsed = configs.entry(config_text.to_string()).or_insert_with(|| {
            let cfg = config::parse_config(config_text)?;
            let value: Value = serde_json::from_str(config_text).map_err(|e| format!("config text: {e}"))?;
            Ok((cfg, world_key(&value)))
        });
        let (cfg, world) = parsed.as_ref().map_err(|why| why.clone())?;
        let opts = RunOptions::parse(options_text)?;
        let mut key = prepared_key(world, &opts);
        if run::tracks_prepare_states(&opts, &members) {
            key.push_str("|prepare_game_states");
        }
        if !prepared.contains_key(&key) {
            let input = RunInput { config: cfg, options: &opts, data: &*data, radius: &*radius, prepared: None, loss_series: false, members, copies: copies.as_ref() };
            // what the config and the options refuse, before the preparation ticks
            run::refused_before_the_run(&input, None)?;
            if let Ok(p) = run::prepared(&input) {
                prepared.insert(key.clone(), p);
            }
        }
        Ok(Admitted { config_text: config_text.to_string(), options: opts, key, members, copies })
    }

    /// The second half of `run`: the run's ticks and its answer, reading the session only (so several admitted runs can
    /// tick at once on threads of their own, each run on one thread)
    pub fn run_admitted(&self, admitted: &Admitted) -> Result<String, String> {
        let Some(Ok((cfg, _))) = self.configs.get(&admitted.config_text) else {
            return Err("a run that was not admitted".into());
        };
        let input = RunInput { config: cfg, options: &admitted.options, data: &self.data, radius: &self.radius,
            prepared: self.prepared.get(&admitted.key), loss_series: false, members: admitted.members, copies: admitted.copies.as_ref() };
        Ok(match run::clock_run(&input, None)? {
            run::ClockResult::Run(outcome) => crate::answer_text::outcome_text(&outcome, admitted.members),
            run::ClockResult::PhaseCrossings(rows) => serde_json::json!({"ok": true, "phase_crossings": rows}).to_string(),
        })

    }

    /// A request of the kind "prepare only" (`{"kind": "prepare_only", "config", "options"}`): the prepare step alone, no
    /// run (`run::prepare_only`), its answer `{"ok": true, "kind": "prepare_only", "ticks", "crafts": [[machine id, crafts],
    /// ...]}`; a refusal of the prepare (its config read, its world made, its ticks) is the request's, by the text the
    /// prepare gives. The options (`PrepareOptions`): `every_lane_dead_end` prepares the config with every lane a dead
    /// end (`craftsWithBackpressure`); `plan` adds the member `plan`: what `validateConfig` returns of the core's own plan
    /// on those crafts (`plan_facts`), or `{"refused": <text>}`. Neither reads nor keeps a text of `run`, nor a
    /// prepared world.
    pub fn prepare_only(&mut self, config_text: &str, options_text: &str) -> Result<String, String> {
        let Session { data, radius, configs, .. } = self;
        let parsed = configs.entry(config_text.to_string()).or_insert_with(|| {
            let cfg = config::parse_config(config_text)?;
            let value: Value = serde_json::from_str(config_text).map_err(|e| format!("config text: {e}"))?;
            Ok((cfg, world_key(&value)))
        });
        let (cfg, _) = parsed.as_ref().map_err(|why| why.clone())?;
        let opts = PrepareOptions::parse(options_text)?;
        let dead_end = opts.every_lane_dead_end == Some(true);
        if opts.plan == Some(true) {
            if dead_end {
                return Err("prepare_only: plan with every_lane_dead_end (the plan is of the config as it is)".into());
            }
            return plan_facts(cfg, data, radius, opts.fractional_swings == Some(true)).map(|(prepared, plan)| {
                let (ticks, crafts) = match prepared {
                    Some((ticks, crafts)) => (json!(ticks), crafts_as_value(&crafts)),
                    None => (Value::Null, Value::Null),
                };
                json!({"ok": true, "kind": "prepare_only", "ticks": ticks, "crafts": crafts, "plan": plan}).to_string()
            });
        }
        let (ticks, crafts) = run::prepare_only(cfg, data, radius, dead_end)?;
        Ok(json!({"ok": true, "kind": "prepare_only", "ticks": ticks, "crafts": crafts_as_value(&crafts)}).to_string())
    }

    /// A request of the kind "part" (`{"kind": "part", "config", "options": "{}", "steps": [...]}`): the steps applied to
    /// the parts of the world its config makes (a config of `null`: no world, lone parts only), with no tick of the
    /// world (part.rs); its answer `{"ok": true, "kind": "part", "build", "answers"}`. The config is parsed once and kept
    /// as a run's is; neither reads nor keeps a text of `run`, nor a prepared world.
    pub fn part(&mut self, config_text: &str, options_text: &str, steps: &Value) -> Result<String, String> {
        let Session { data, radius, configs, .. } = self;
        let config_value: Value = serde_json::from_str(config_text).map_err(|e| format!("config text: {e}"))?;
        if config_value.is_null() {
            return crate::part::answer(None, options_text, steps, data, radius);
        }
        let parsed = configs.entry(config_text.to_string()).or_insert_with(|| {
            let cfg = config::parse_config(config_text)?;
            Ok((cfg, world_key(&config_value)))
        });
        let (cfg, _) = parsed.as_ref().map_err(|why| why.clone())?;
        crate::part::answer(Some(cfg), options_text, steps, data, radius)
    }

    /// Forgets every prepared world (after a run that panicked, whose preparation may have been cut short)
    pub fn forget_prepared(&mut self) {
        self.prepared.clear();
    }

    /// Configs parsed and worlds prepared so far
    pub fn sizes(&self) -> (usize, usize) {
        (self.configs.len(), self.prepared.len())
    }

    /// Requests answered from a kept text so far, the texts kept and their bytes with their keys'
    pub fn answers_kept(&self) -> (u64, usize, usize) {
        (self.answers.hits, self.answers.kept.len(), self.answers.bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn world_key_drops_enable_control_and_sorts_members() {
        let a: Value = serde_json::from_str(r#"{"b":1,"a":{"enable_control":{"x":1},"z":2,"y":[{"q":1,"p":2}]}}"#).unwrap();
        let b: Value = serde_json::from_str(r#"{"a":{"y":[{"p":2,"q":1}],"z":2},"b":1}"#).unwrap();
        assert_eq!(world_key(&a), world_key(&b));
        assert_eq!(world_key(&a), r#"{"a":{"y":[{"p":2,"q":1}],"z":2},"b":1}"#);
    }

    #[test]
    fn a_request_kind_and_the_prepare_options_are_read_by_name() {
        assert_eq!(request_kind(&json!({"config": "{}", "options": "{}"})), Ok(RequestKind::Run));
        assert_eq!(request_kind(&json!({"kind": "prepare_only", "config": "{}", "options": "{}"})), Ok(RequestKind::PrepareOnly));
        assert!(request_kind(&json!({"kind": "prepare_only", "members": {}})).is_err_and(|e| e.contains("members or copies")));
        assert!(request_kind(&json!({"kind": "prepare_only", "copies": "{}"})).is_err_and(|e| e.contains("members or copies")));
        assert!(request_kind(&json!({"kind": 1})).is_err_and(|e| e.contains("kind 1")));
        let o = PrepareOptions::parse(r#"{"every_lane_dead_end":true,"fractional_swings":{"~":"u"}}"#).expect("options");
        assert_eq!((o.every_lane_dead_end, o.fractional_swings, o.plan), (Some(true), None, None));
        assert!(PrepareOptions::parse(r#"{"cold_start":true}"#).is_err_and(|e| e.contains("cold_start")));
    }

    #[test]
    fn prepared_key_parts_a_take_world_from_an_entry_world() {
        let of = |start: Option<&str>| prepared_key("w", &RunOptions { pickup_start: start.map(str::to_string), ..Default::default() });
        // "take" and no pickup_start give the planned build the leads; "entry" does not: never the same prepared build
        assert_eq!(of(None), of(Some("take")));
        assert_ne!(of(Some("take")), of(Some("entry")));
    }

    #[test]
    fn same_compares_numbers_by_bits_and_members_by_key() {
        let a: Value = serde_json::from_str(r#"{"x":5,"y":[1.5,{"p":1,"q":2}]}"#).unwrap();
        let b: Value = serde_json::from_str(r#"{"x":5.0,"y":[1.5,{"p":1,"q":2}]}"#).unwrap();
        let c: Value = serde_json::from_str(r#"{"y":[1.5,{"q":2,"p":1}],"x":5}"#).unwrap();
        let d: Value = serde_json::from_str(r#"{"x":5,"y":[{"p":1,"q":2},1.5]}"#).unwrap();
        let e: Value = serde_json::from_str(r#"{"x":5,"y":[1.5,{"p":1}]}"#).unwrap();
        assert!(same(&a, &b));
        assert!(same(&a, &c));
        assert!(!same(&a, &d));
        assert!(!same(&a, &e) && !same(&e, &a));
        assert!(same_answer(r#"{"a":1,"b":[0]}"#, r#"{"b":[0.0],"a":1}"#));
        assert!(!same_answer(r#"{"a":0}"#, r#"{"a":{"~":"-0"}}"#));
        assert!(!same_answer("not json", "not json"));
    }

    #[test]
    fn codec_number_marks_what_json_has_not() {
        assert_eq!(codec_number(-0.0), json!({"~": "-0"}));
        assert_eq!(codec_number(f64::NAN), json!({"~": "NaN"}));
        assert_eq!(codec_number(2.0), number(2.0));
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
                outputs: vec![(1, vec![0.0, 0.0, -0.0, 3.0, 3.0, 3.0])],
                fuel_items: None,
                status: vec![],
                products_finished: vec![],
                crafts_started: vec![1.5; 6],
                results_placed: None,
                fuel: None,
                crafting_progress: vec![],
                bonus_progress: vec![],
            }],
            inserters: vec![InserterSeries {
                held: vec![0.0; 6],
                held_item: vec![None, None, Some(0), Some(0), None, None],
                status: vec![],
                factorio_state: vec![0; 6],
                at_pickup: vec![false, false, false, false, true, true],
                drop_room: None,
            }],
            machine_names: vec![("machine:1".into(), "gear".into())],
            inserter_ids: vec!["inserter:1".into()],
            items: vec!["iron-plate".into(), "gear".into()],
        };
        // the run lists as the answer writes them
        let runs = serde_json::to_value(crate::answer_text::StockRunsView(&s)).unwrap();
        assert_eq!(runs["machines"][0]["outputs"]["gear"], json!([0.0, 2, {"~": "-0"}, 1, 3.0, 3]));
        assert_eq!(runs["machines"][0]["products_finished"], json!([]));
        assert_eq!(runs["inserters"][0]["held_item"], json!(["", 2, "iron-plate", 2, "", 2]));
        assert_eq!(runs["inserters"][0]["at_pickup"], json!([false, 4, true, 2]));
        assert!(same(&stock_runs_expanded(&runs).unwrap(), &stock_as_value(&s)));
    }

    fn numbers(xs: &[f64]) -> Value {
        periodic_series(&pairs_of(xs.iter().map(|&x| Val::Num(x))))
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
                status: vec![],
                products_finished: (0..40).map(|t| (t / 4) as f64).collect(),
                crafts_started: vec![-0.0; 40],
                results_placed: None,
                fuel: Some(((0..40).map(|t| 0.5 * t as f64).collect(), vec![f64::NAN; 40])),
                crafting_progress: vec![],
                bonus_progress: vec![],
            }],
            inserters: vec![InserterSeries {
                held_item: held.iter().map(|&h| (h > 0.0).then_some(0)).collect(),
                status: vec![],
                factorio_state: (0..40).map(|t| (t % 3) as u8).collect(),
                at_pickup: (0..40).map(|t| t % 5 == 0).collect(),
                drop_room: Some(vec![true; 40]),
                held,
            }],
            machine_names: vec![("machine:1".into(), "gear".into())],
            inserter_ids: vec!["inserter:1".into()],
            items: vec!["iron-plate".into(), "gear".into()],
        };
        let periods = stock_as_periods(&s);
        let states = crate::states::FACTORIO_STATE_NAMES;
        assert_eq!(periods["names"], json!(["iron-plate", "", states[0], states[1], states[2]]));
        let back = stock_periods_expanded(&serde_json::from_str(&periods.to_string()).unwrap()).unwrap();
        assert!(same(&back, &stock_as_value(&s)));
        // the control: one repeat count less is not the old object
        let mut cut = periods.clone();
        cut["inserters"][0]["held"][2] = json!(cut["inserters"][0]["held"][2].as_u64().unwrap() - 1);
        assert!(!same(&stock_periods_expanded(&cut).unwrap(), &stock_as_value(&s)));
        assert!(members_of(Some(&json!({"stock": true, "stock_runs": true, "stock_periods": true}))).is_err());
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
                inputs: vec![(0, false, vec![2.0, 2.0, 1.0, 1.0]), (2, true, vec![0.0, -0.0, 0.0, 0.0])],
                outputs: vec![(1, vec![0.0, 0.0, 1.0, 1.0])],
                fuel_items: Some((3, vec![5.0, 5.0, 4.0, 4.0])),
                status: vec![1, 0, 0, 2],
                products_finished: vec![0.0, 0.0, 1.0, 1.0],
                crafts_started: vec![1.0; 4],
                results_placed: None,
                fuel: Some((vec![0.0; 4], vec![0.0; 4])),
                crafting_progress: vec![0.0, 0.5, 0.0, 0.0],
                bonus_progress: vec![0.0, 0.0, 0.1, 0.1],
            }],
            inserters: vec![InserterSeries {
                held: vec![0.0, 1.0, 1.0, 0.0],
                held_item: vec![None, Some(0), Some(0), None],
                status: vec![0, 1, 2, 6],
                factorio_state: vec![1, 0, 0, 4],
                at_pickup: vec![false, true, false, false],
                drop_room: None,
            }],
            machine_names: vec![("machine:1".into(), "gear".into())],
            inserter_ids: vec!["inserter:1".into()],
            items: vec!["iron-plate".into(), "gear".into(), "copper-plate".into(), "coal".into()],
        };
        let value = stock_as_value(&s);
        // TypeScript's full recording: no `detail`; the fuel slot after the outputs; the statuses by name
        assert!(value.get("detail").is_none());
        let keys: Vec<&String> = value["machines"][0].as_object().unwrap().keys().collect();
        assert_eq!(keys, ["machine_id", "recipe", "inputs", "outputs", "fuel", "status", "products_finished", "crafts_started", "fuel_taken", "fuel_put_in", "crafting_progress", "bonus_progress"]);
        assert_eq!(value["machines"][0]["status"], json!(["INGREDIENT_SHORTAGE", "WORKING", "WORKING", "OUTPUT_FULL"]));
        assert_eq!(value["inserters"][0]["status"], json!(["IDLE", "PICKUP", "SWING", "DISABLED"]));
        assert_eq!(value["machines"][0]["inputs"]["copper-plate"][1], json!({"~": "-0"}));
        let runs = serde_json::to_value(crate::answer_text::StockRunsView(&s)).unwrap();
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
        let runs = serde_json::to_value(crate::answer_text::StockRunsView(&electric)).unwrap();
        assert_eq!(runs["machines"][0]["fuel"], Value::Null);
        assert!(same(&stock_runs_expanded(&runs).unwrap(), &stock_as_value(&electric)));
        assert_eq!(stock_as_periods(&electric)["machines"][0]["fuel"], Value::Null);
        // `barOf`: four decimals, half up, within 0 to 1
        assert_eq!(bar_of(0.12346), 0.1235);
        assert_eq!(bar_of(1.00004), 1.0);
        assert_eq!(bar_of(-0.2), 0.0);
    }
}
