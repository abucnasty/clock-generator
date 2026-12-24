//! Bounded per-session cache of finished warm-up worlds.
//!
//! Key construction starts from the complete input texts of the run (`config`, `options`, `copies`)
//! and strips ONLY the options proven from `execution/run.rs`, `execution/prepare.rs`, and
//! `session/mod.rs` to be read strictly after warm-up ends (plus resolved pre-warm-up values for
//! `timeline_recording` and monotonic observer flags `game_states`, `shadow`, and `output_lines`).
#![forbid(unsafe_code)]

use crate::config::Labels;
use crate::contracts::options::RunOptions;
use crate::contracts::request::Members;
use crate::execution::outcome::{BackpressureFill, FillReport};
use crate::serialization::OrderedJsonValue;
use crate::world::clone_bytes::slice_bytes;
use crate::world::World;
use serde_json::Value;
use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::mem::size_of;

/// Options proven from `execution/run.rs`, `execution/prepare.rs`, and `session/mod.rs`
/// to be read ONLY after `warmup_end` (or handled via resolved fields / observer requirements).
pub(crate) const POST_WARMUP_ONLY_OPTIONS: &[&str] = &[
    "log_timetable",
    "first_cycle_stability",
    "final_hand_drops",
    "simulate_window_cycles",
    "observation_ticks",
    "record_histories",
    "machine_stock",
    "stock_detail",
    "fuel_levels",
    "detect_repeat",
    "record_next_repeat",
    "wake_count",
    "observe_repeat_proof",
    "stop_off_output",
    "prove_repeat_cycles",
    "cut_wait_jump",
    "disturbance_trial",
    // Handled explicitly via resolved pre-warm-up key fields (w, warm_up_ticks, settle_ticks==0, drill_warmup):
    "timeline_recording",
    // Handled explicitly via WarmupRequirements.need_game_states (monotonic read-only observer):
    "factorio_states",
];

/// Compile-time exhaustiveness guard: adding a field to `RunOptions` or `Members` forces
/// explicit classification as pre-warm-up (kept in key), resolved/observer-checked, or post-warm-up-only.
#[allow(dead_code)]
fn _assert_all_inputs_classified(options: &RunOptions, members: &Members) {
    let RunOptions {
        // ---- Pre-warm-up / warm-up inputs (KEPT verbatim in WarmupKey.options) ----
        cold_start: _,
        output_block_trace: _,
        phase_crossings: _,
        record_timetable: _,
        timetable_span_only: _,
        fill_start: _,
        output_belt: _,
        window_cycle_ticks: _,
        fractional_swings: _,
        equal_output_shares: _,
        competing_takers_order: _,
        align_fill: _,
        orbit_judging: _,
        counter_runs_through: _,
        moving_pickup_phases: _,
        build_copies: _,
        shared_lanes: _,
        exact_window_cycle: _,
        go_on_at: _,
        pickup_start: _,
        fill_late_output_hands: _,
        keep_output_buffers: _,
        warmup_window_cycles: _,
        warm_up_to_output: _,
        decider_order: _,
        start_stock: _,
        start_hands: _,
        start_containers: _,
        output_swing_wait: _,
        internal_terminal_swing_count: _,
        // ---- Resolved pre-warm-up fields / monotonic observers ----
        timeline_recording: _,
        factorio_states: _,
        // ---- Post-warm-up-only inputs (STRIPPED via POST_WARMUP_ONLY_OPTIONS) ----
        log_timetable: _,
        first_cycle_stability: _,
        final_hand_drops: _,
        simulate_window_cycles: _,
        observation_ticks: _,
        record_histories: _,
        machine_stock: _,
        stock_detail: _,
        fuel_levels: _,
        detect_repeat: _,
        record_next_repeat: _,
        wake_count: _,
        observe_repeat_proof: _,
        stop_off_output: _,
        prove_repeat_cycles: _,
        cut_wait_jump: _,
        disturbance_trial: _,
    } = options;

    let Members {
        // ---- Pre-warm-up members (KEPT in WarmupKey) ----
        copies: _,
        drops: _,
        // ---- Monotonic read-only warm-up observers (checked via WarmupRequirements) ----
        transitions: _,
        shadow: _,
        output_lines: _,
        // ---- Post-warm-up-only members (omitted from WarmupKey) ----
        transfers: _,
        final_history: _,
        stock: _,
        stock_runs: _,
        timetable_runs: _,
        stock_periods: _,
        stock_texts: _,
        stock_held: _,
        line_events: _,
        flat_counts: _,
        flat_takes: _,
        flat_drops: _,
        copies_belt: _,
        fuel_levels: _,
        timeline_recording: _,
        transfer_plan: _,
        output_cycle_plan: _,
        plan_marks: _,
        wake_activations: _,
        loss_feeds: _,
    } = members;
}

/// Complete warm-up input identity within one `Session`, before resolved timing fields.
#[derive(Clone, PartialEq, Eq, Hash, Debug)]
pub(crate) struct WarmupBaseKey {
    pub config: String,
    pub options: String,
    pub copies: Option<String>,
    pub copies_member: bool,
    pub drops: bool,
}

impl WarmupBaseKey {
    pub(crate) fn of(
        config_text: &str,
        options_text: &str,
        copies_text: Option<&str>,
        members: Members,
    ) -> Result<Self, String> {
        let mut value = OrderedJsonValue::options(options_text)?;
        if let OrderedJsonValue::Object(o) = &mut value {
            if o.remove("on_context").is_some_and(|v| !matches!(v, OrderedJsonValue::Scalar(Value::Null))) {
                o.insert("align_fill", OrderedJsonValue::Scalar(Value::Bool(true)));
            }
            o.0.retain(|(k, v)| !v.is_null() && !POST_WARMUP_ONLY_OPTIONS.contains(&k.as_str()));
            o.0.sort_by(|a, b| a.0.cmp(&b.0));
        }
        Ok(Self {
            config: config_text.to_string(),
            options: value.to_string(),
            copies: copies_text.map(str::to_string),
            copies_member: members.copies,
            drops: members.drops,
        })
    }

    pub(crate) fn resolve(
        &self,
        w: f64,
        warm_up_ticks: f64,
        timeline_settle_zero: bool,
        timeline_blocks_drill_warmup: bool,
    ) -> WarmupKey {
        WarmupKey {
            base: self.clone(),
            w_bits: w.to_bits(),
            warm_up_ticks_bits: warm_up_ticks.to_bits(),
            timeline_settle_zero,
            timeline_blocks_drill_warmup,
        }
    }
}

/// Full warm-up cache key including resolved `w`, `warm_up_ticks`, and timeline settle guards.
#[derive(Clone, PartialEq, Eq, Hash, Debug)]
pub(crate) struct WarmupKey {
    pub base: WarmupBaseKey,
    pub w_bits: u64,
    pub warm_up_ticks_bits: u64,
    pub timeline_settle_zero: bool,
    pub timeline_blocks_drill_warmup: bool,
}

impl WarmupKey {
    pub(crate) fn hash64(&self) -> u64 {
        let mut h = DefaultHasher::new();
        self.hash(&mut h);
        h.finish()
    }

    pub(crate) fn bytes(&self) -> usize {
        size_of::<Self>()
            + self.base.config.len()
            + self.base.options.len()
            + self.base.copies.as_ref().map_or(0, String::len)
    }
}

/// Monotonic read-only observer state that a snapshot may carry and a lookup may require.
/// A snapshot with a flag `true` satisfies both `true` and `false` callers (dropping the unused
/// observer on restore); a snapshot with `false` satisfies only `false` callers.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct WarmupObservers {
    pub game_states: bool,
    pub shadow: bool,
    pub output_lines: bool,
}

impl WarmupObservers {
    pub(crate) fn satisfies(self, need: Self) -> bool {
        (!need.game_states || self.game_states)
            && (!need.shadow || self.shadow)
            && (!need.output_lines || self.output_lines)
    }
}

/// Complete state at `warmup_end` (after `skip_repeated_ticks`) needed to resume the span.
#[derive(Clone)]
pub(crate) struct WarmupSnapshot {
    pub observers: WarmupObservers,
    pub world: World,
    pub labels: Labels,
    pub lines_statuses: Option<Vec<crate::output_belt_config::DropStatus>>,
    pub fill_report: Option<FillReport>,
    pub fill_ticks: Option<u64>,
    pub relative_start: i64,
    pub late_output_hands: Vec<String>,
    pub latencies: Vec<i64>,
    pub settled: Option<crate::fluid::pacing::Observed>,
    pub warm_up_ran: u64,
    pub drill_warmup_skipped: u64,
    pub full: i64,
    pub repeat_ticks: Option<i64>,
    pub shadow: Option<crate::shadow::Shadow>,
    pub at_cycle_starts: Vec<f64>,
    pub outputs: Vec<usize>,
    pub fluid_outputs: Vec<usize>,
}

fn labels_bytes(labels: &Labels) -> usize {
    let str_vec = |v: &[String]| slice_bytes(v) + v.iter().map(String::len).sum::<usize>();
    slice_bytes(&labels.containers)
        + labels.containers.iter().map(|(s, items)| s.len() + slice_bytes(items)).sum::<usize>()
        + str_vec(&labels.machines)
        + str_vec(&labels.recipes)
        + str_vec(&labels.belts)
        + slice_bytes(&labels.inserters)
        + labels.inserters.iter().map(|(s, _)| s.len()).sum::<usize>()
        + str_vec(&labels.channels)
        + str_vec(&labels.drills)
        + str_vec(&labels.output_belt_lines)
}

fn fill_report_bytes(report: &FillReport) -> usize {
    match &report.fill {
        Some(BackpressureFill::Cap { changing, .. }) => {
            slice_bytes(changing) + changing.iter().map(String::len).sum::<usize>()
        }
        _ => 0,
    }
}

impl WarmupSnapshot {
    /// Returns `(total_snapshot_bytes, world_bytes, labels_bytes, recorders_bytes)` or `None`
    /// if the world carries an unbounded diagnostic trace.
    pub(crate) fn approx_bytes(&self) -> Option<(usize, usize, usize, usize)> {
        let (world_bytes, mut recorders_bytes) = self.world.warmup_clone_bytes()?;
        let lbl_bytes = labels_bytes(&self.labels);
        let shadow_bytes = self.shadow.as_ref().map_or(0, crate::shadow::Shadow::warmup_clone_bytes);
        recorders_bytes = recorders_bytes.saturating_add(shadow_bytes);
        let extra = size_of::<Self>().saturating_sub(size_of::<World>())
            + lbl_bytes
            + self.lines_statuses.as_deref().map_or(0, slice_bytes)
            + self.fill_report.as_ref().map_or(0, fill_report_bytes)
            + slice_bytes(&self.late_output_hands)
            + self.late_output_hands.iter().map(String::len).sum::<usize>()
            + slice_bytes(&self.latencies)
            + self.settled.as_ref().map_or(0, |s| s.balance.to_string().len())
            + shadow_bytes
            + slice_bytes(&self.at_cycle_starts)
            + slice_bytes(&self.outputs)
            + slice_bytes(&self.fluid_outputs);
        Some((world_bytes.saturating_add(extra), world_bytes, lbl_bytes, recorders_bytes))
    }
}

/// How many finished warm-ups a session keeps, and the bytes they may hold together
const KEPT_WARMUPS: usize = 32;
const KEPT_WARMUP_BYTES: usize = 6 << 20;

struct WarmupEntry {
    hash: u64,
    key: WarmupKey,
    snapshot: WarmupSnapshot,
    bytes: usize,
}

#[derive(Clone, Debug, Default, serde::Serialize)]
pub struct WarmupCacheStats {
    pub limit: usize,
    pub byte_limit: Option<usize>,
    pub lookups: u64,
    pub hits: u64,
    pub misses: u64,
    pub inserts: u64,
    pub evictions: u64,
    pub skipped_oversized: u64,
    pub saved_warmup_ticks: u64,
    pub saved_fill_ticks: u64,
    pub clones_on_insert: u64,
    pub clones_on_hit: u64,
    pub retained_bytes: usize,
    pub peak_retained_bytes: usize,
    pub peak_entries: usize,
    pub min_entry_bytes: usize,
    pub max_entry_bytes: usize,
    pub sum_entry_bytes: u64,
    pub max_world_bytes: usize,
    pub max_key_bytes: usize,
    pub max_labels_bytes: usize,
    pub max_recorders_bytes: usize,
}

pub(crate) struct WarmupCache {
    limit: usize,
    byte_limit: Option<usize>,
    entries: Vec<WarmupEntry>,
    stats: WarmupCacheStats,
}

impl WarmupCache {
    /// The bounds every session has: enough for the runs of a few clocks, small enough for a browser worker
    pub(crate) fn bounded() -> Self {
        Self::with_limits(KEPT_WARMUPS, Some(KEPT_WARMUP_BYTES))
    }

    pub(crate) fn with_limits(limit: usize, byte_limit: Option<usize>) -> Self {
        Self {
            limit,
            byte_limit,
            entries: Vec::new(),
            stats: WarmupCacheStats { limit, byte_limit, ..WarmupCacheStats::default() },
        }
    }

    pub(crate) fn enabled(&self) -> bool {
        self.limit > 0 && self.byte_limit.is_none_or(|b| b > 0)
    }

    pub(crate) fn set_limit(&mut self, limit: usize) {
        self.limit = limit;
        self.stats.limit = limit;
        self.evict_to_fit(0);
    }

    pub(crate) fn set_byte_limit(&mut self, byte_limit: Option<usize>) {
        self.byte_limit = byte_limit;
        self.stats.byte_limit = byte_limit;
        self.evict_to_fit(0);
    }

    pub(crate) fn clear(&mut self) {
        self.entries.clear();
        self.stats.retained_bytes = 0;
    }

    pub(crate) fn stats(&self) -> &WarmupCacheStats {
        &self.stats
    }

    pub(crate) fn get_clone(&mut self, key: &WarmupKey, need: WarmupObservers) -> Option<WarmupSnapshot> {
        if !self.enabled() {
            return None;
        }
        self.stats.lookups += 1;
        let hash = key.hash64();
        if let Some(pos) = self.entries.iter().rposition(|e| {
            e.hash == hash && e.key == *key && e.snapshot.observers.satisfies(need)
        }) {
            let entry = self.entries.remove(pos);
            let snapshot = entry.snapshot.clone();
            self.stats.hits += 1;
            self.stats.clones_on_hit += 1;
            self.stats.saved_warmup_ticks += snapshot.warm_up_ran.saturating_sub(snapshot.drill_warmup_skipped);
            self.stats.saved_fill_ticks += snapshot.fill_ticks.unwrap_or(0);
            self.entries.push(entry);
            Some(snapshot)
        } else {
            self.stats.misses += 1;
            None
        }
    }

    pub(crate) fn insert(&mut self, key: WarmupKey, snapshot: WarmupSnapshot) {
        if !self.enabled() {
            return;
        }
        let Some((snap_bytes, world_bytes, lbl_bytes, recorders_bytes)) = snapshot.approx_bytes() else {
            self.stats.skipped_oversized += 1;
            return;
        };
        let key_bytes = key.bytes();
        let entry_bytes = size_of::<WarmupEntry>()
            .saturating_sub(size_of::<WarmupKey>())
            .saturating_sub(size_of::<WarmupSnapshot>())
            .saturating_add(key_bytes)
            .saturating_add(snap_bytes);
        if let Some(cap) = self.byte_limit {
            if entry_bytes > cap {
                self.stats.skipped_oversized += 1;
                return;
            }
        }
        let hash = key.hash64();
        // Replace any existing entry for the exact same key that this snapshot dominates (or matches).
        let mut i = 0;
        while i < self.entries.len() {
            if self.entries[i].hash == hash
                && self.entries[i].key == key
                && snapshot.observers.satisfies(self.entries[i].snapshot.observers)
            {
                let old = self.entries.remove(i);
                self.stats.retained_bytes = self.stats.retained_bytes.saturating_sub(old.bytes);
            } else {
                i += 1;
            }
        }
        self.evict_to_fit(entry_bytes);
        self.entries.push(WarmupEntry { hash, key, snapshot, bytes: entry_bytes });
        self.stats.inserts += 1;
        self.stats.clones_on_insert += 1;
        self.stats.retained_bytes = self.stats.retained_bytes.saturating_add(entry_bytes);
        self.stats.peak_retained_bytes = self.stats.peak_retained_bytes.max(self.stats.retained_bytes);
        self.stats.peak_entries = self.stats.peak_entries.max(self.entries.len());
        if self.stats.min_entry_bytes == 0 || entry_bytes < self.stats.min_entry_bytes {
            self.stats.min_entry_bytes = entry_bytes;
        }
        self.stats.max_entry_bytes = self.stats.max_entry_bytes.max(entry_bytes);
        self.stats.sum_entry_bytes = self.stats.sum_entry_bytes.saturating_add(entry_bytes as u64);
        self.stats.max_world_bytes = self.stats.max_world_bytes.max(world_bytes);
        self.stats.max_key_bytes = self.stats.max_key_bytes.max(key_bytes);
        self.stats.max_labels_bytes = self.stats.max_labels_bytes.max(lbl_bytes);
        self.stats.max_recorders_bytes = self.stats.max_recorders_bytes.max(recorders_bytes);
    }

    fn evict_to_fit(&mut self, incoming_bytes: usize) {
        while !self.entries.is_empty()
            && (self.entries.len() >= self.limit
                || self.byte_limit.is_some_and(|cap| self.stats.retained_bytes.saturating_add(incoming_bytes) > cap))
        {
            let old = self.entries.remove(0);
            self.stats.retained_bytes = self.stats.retained_bytes.saturating_sub(old.bytes);
            self.stats.evictions += 1;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::RadiusTable;
    use crate::session::Session;
    use serde_json::json;

    fn sample_config() -> Value {
        json!({
            "setpoint": {"item": {"name": "iron-gear-wheel", "quality": "normal"}, "items_per_second": 2.5, "copies": 1},
            "machines": [{"id": 1, "recipe": {"name": "iron-gear-wheel", "quality": "normal"}, "productivity": 0, "crafting_speed": 1.25}],
            "inserters": [
                {"id": 1, "source": {"type": "belt", "id": 1}, "sink": {"type": "machine", "id": 1}, "stack_size": 2,
                    "overrides": {"enable_control": {"mode": "ALWAYS"}}},
                {"id": 2, "source": {"type": "machine", "id": 1}, "sink": {"type": "chest", "id": 1}, "stack_size": 2,
                    "overrides": {"enable_control": {"mode": "CLOCKED", "window_cycle_ticks": 240, "ranges": [{"start": 0, "end": 59}]}}}
            ],
            "belts": [{"id": 1, "type": "turbo-transport-belt", "lanes": [
                {"ingredient": {"name": "iron-plate", "quality": "normal"}, "stack_size": 4, "lane_end": {"kind": "infinite"}},
                {"ingredient": null, "stack_size": 4}
            ]}],
            "chests": [{"id": 1, "type": "buffer-chest", "storage_size": 4800, "item_filter": {"name": "iron-gear-wheel", "quality": "normal"}}]
        })
    }

    fn new_session(limit: usize) -> Session {
        let data = serde_json::from_str(include_str!(
            "../../../../../clock-generator/resources/data-filtered.json"
        )).unwrap();
        let mut s = Session::new(data, RadiusTable::builtin());
        s.set_warmup_cache_limit(limit);
        s
    }

    #[test]
    fn every_pre_warmup_option_and_member_changes_the_key() {
        let cfg = sample_config().to_string();
        let base_opts = json!({
            "cold_start": true,
            "fill_start": true,
            "window_cycle_ticks": 240,
            "warmup_window_cycles": 2
        });
        let base_key = WarmupBaseKey::of(&cfg, &base_opts.to_string(), None, Members::default()).unwrap();

        // Every pre-warm-up option kept verbatim in WarmupBaseKey.options must change it
        // (including build_copies, decider_order, pickup_start).
        let pre_warmup_mutations: Vec<(&str, Value)> = vec![
            ("cold_start", json!(false)),
            ("output_block_trace", json!({"inserter": "inserter:1"})),
            ("phase_crossings", json!({"window_cycle_ticks": 240})),
            ("record_timetable", json!(true)),
            ("timetable_span_only", json!(true)),
            ("fill_start", json!(false)),
            ("output_belt", json!(true)),
            ("window_cycle_ticks", json!(480)),
            ("fractional_swings", json!(true)),
            ("equal_output_shares", json!(true)),
            ("competing_takers_order", json!("descending")),
            ("align_fill", json!(true)),
            ("on_context", json!(true)),
            ("orbit_judging", json!(true)),
            ("counter_runs_through", json!(true)),
            ("moving_pickup_phases", json!({"~map": [["inserter:1", [0]]]})),
            ("build_copies", json!({"later": []})),
            ("shared_lanes", json!([])),
            ("exact_window_cycle", json!({"numerator": 240, "denominator": 1})),
            ("go_on_at", json!({"window_cycles": [1], "stop_at": null})),
            ("pickup_start", json!("entry")),
            ("fill_late_output_hands", json!(true)),
            ("keep_output_buffers", json!(true)),
            ("warmup_window_cycles", json!(3)),
            ("decider_order", json!("reversed")),
            ("start_stock", json!({})),
            ("start_hands", json!({})),
            ("start_containers", json!({})),
            ("output_swing_wait", json!(12)),
            ("internal_terminal_swing_count", json!(true)),
        ];
        for (field, val) in pre_warmup_mutations {
            let mut opts = base_opts.clone();
            opts.as_object_mut().unwrap().insert(field.to_string(), val);
            let mutated = WarmupBaseKey::of(&cfg, &opts.to_string(), None, Members::default()).unwrap();
            assert_ne!(base_key, mutated, "pre-warm-up option `{field}` MUST distinguish WarmupBaseKey");
        }

        // Resolved WarmupKey must distinguish w, warm_up_ticks, settle_ticks==0, and drill-warmup timeline block.
        let rk = base_key.resolve(240.0, 480.0, false, false);
        assert_ne!(rk, base_key.resolve(480.0, 480.0, false, false));
        assert_ne!(rk, base_key.resolve(240.0, 720.0, false, false));
        assert_ne!(rk, base_key.resolve(240.0, 480.0, true, false));
        assert_ne!(rk, base_key.resolve(240.0, 480.0, false, true));

        // Changing enable_control in config must change WarmupBaseKey.
        let mut cfg2 = sample_config();
        cfg2["inserters"][1]["overrides"]["enable_control"]["ranges"][0]["end"] = json!(60);
        let k_cfg2 = WarmupBaseKey::of(&cfg2.to_string(), &base_opts.to_string(), None, Members::default()).unwrap();
        assert_ne!(base_key, k_cfg2, "config enable_control MUST distinguish WarmupBaseKey");

        // Changing copies_text must change WarmupBaseKey.
        let k_copies = WarmupBaseKey::of(&cfg, &base_opts.to_string(), Some(r#"{"rows":[]}"#), Members::default()).unwrap();
        assert_ne!(base_key, k_copies, "copies_text MUST distinguish WarmupBaseKey");

        // Non-observer pre-warm-up Members flags must change WarmupBaseKey.
        for (name, m) in [
            ("copies", Members { copies: true, ..Default::default() }),
            ("drops", Members { drops: true, ..Default::default() }),
        ] {
            let k_m = WarmupBaseKey::of(&cfg, &base_opts.to_string(), None, m).unwrap();
            assert_ne!(base_key, k_m, "pre-warm-up member `{name}` MUST distinguish WarmupBaseKey");
        }

        // Monotonic observers: missing observer never satisfies a required observer.
        let none = WarmupObservers::default();
        assert!(!none.satisfies(WarmupObservers { game_states: true, ..none }));
        assert!(!none.satisfies(WarmupObservers { shadow: true, ..none }));
        assert!(!none.satisfies(WarmupObservers { output_lines: true, ..none }));
        let all = WarmupObservers { game_states: true, shadow: true, output_lines: true };
        assert!(all.satisfies(none));
        assert!(all.satisfies(all));
    }

    #[test]
    fn post_warmup_options_and_downgraded_observers_share_warmup_and_preserve_answers() {
        let cfg = sample_config().to_string();
        let o1 = json!({
            "cold_start": true,
            "fill_start": true,
            "window_cycle_ticks": 240,
            "warmup_window_cycles": 3,
            "simulate_window_cycles": 1,
            "machine_stock": false
        });
        // Call 2 has factorio_states: false, timeline_recording with same w & max_ticks: 0,
        // and different post-warm-up options (exact pattern seen on PM80!).
        let o2 = json!({
            "window_cycle_ticks": 240,
            "warmup_window_cycles": 3,
            "fill_start": true,
            "cold_start": true,
            "factorio_states": false,
            "timeline_recording": {"window_cycle_ticks": 240, "max_ticks": 0},
            "simulate_window_cycles": 4,
            "machine_stock": true,
            "stock_detail": "hands",
            "detect_repeat": true,
            "record_next_repeat": true,
            "first_cycle_stability": true,
            "record_histories": false,
            "log_timetable": true,
            "cut_wait_jump": false,
            "disturbance_trial": {
                "loss": {"kind": "supply", "item": {"name": "iron-plate", "quality": "normal"}},
                "window_cycle_ticks": 240,
                "expected_output_items": 2,
                "places": [0],
                "shares": [1]
            }
        });
        let m1 = Members { transitions: true, shadow: true, ..Default::default() };
        let m2 = Members { transitions: true, shadow: true, stock: true, transfers: true, timeline_recording: true, wake_activations: true, transfer_plan: true, output_lines: Some(false), ..Default::default() };
        let m3 = Members { shadow: false, transitions: false, output_lines: Some(false), ..Default::default() };

        let mut base = new_session(0);
        let mut cached = new_session(4);

        let a1_base = base.run(&cfg, &o1.to_string(), None, m1).unwrap();
        let a2_base = base.run(&cfg, &o2.to_string(), None, m2).unwrap();
        let a3_base = base.run(&cfg, &o2.to_string(), None, m3).unwrap();

        let a1_cached = cached.run(&cfg, &o1.to_string(), None, m1).unwrap();
        let a2_cached = cached.run(&cfg, &o2.to_string(), None, m2).unwrap();
        let a3_cached = cached.run(&cfg, &o2.to_string(), None, m3).unwrap();

        let strip_ledger = |s: &str| {
            let mut v: Value = serde_json::from_str(s).unwrap();
            v.as_object_mut().unwrap().remove("loop_ledger");
            v
        };
        assert_eq!(strip_ledger(&a1_base), strip_ledger(&a1_cached));
        assert_eq!(strip_ledger(&a2_base), strip_ledger(&a2_cached));
        assert_eq!(strip_ledger(&a3_base), strip_ledger(&a3_cached));

        let v2_cached: Value = serde_json::from_str(&a2_cached).unwrap();
        let wu_loops = v2_cached["loops"]["warm_up"].as_u64().unwrap();
        assert!(wu_loops > 0);
        assert_eq!(v2_cached["loop_ledger"]["warm_up"]["stepped"].as_u64(), Some(0));
        assert_eq!(v2_cached["loop_ledger"]["warm_up"]["credited"].as_u64(), Some(wu_loops));
        assert_eq!(v2_cached["loop_ledger"]["warm_up"]["warmup_reused"].as_u64(), Some(wu_loops));
        assert_eq!(cached.warmup_cache_stats().hits, 2);
        assert!(cached.warmup_cache_stats().max_entry_bytes > 0);
    }

    #[test]
    fn upgraded_observer_misses_and_never_reuses_missing_state() {
        let cfg = sample_config().to_string();
        let opts_no_fs = json!({
            "cold_start": true, "fill_start": true, "window_cycle_ticks": 240,
            "warmup_window_cycles": 2, "simulate_window_cycles": 1, "factorio_states": false
        }).to_string();
        let opts_fs = json!({
            "cold_start": true, "fill_start": true, "window_cycle_ticks": 240,
            "warmup_window_cycles": 2, "simulate_window_cycles": 1, "factorio_states": true
        }).to_string();
        let m_tr = Members { transitions: true, ..Default::default() };

        let mut base = new_session(0);
        let mut cached = new_session(4);
        let strip_ledger = |s: &str| {
            let mut v: Value = serde_json::from_str(s).unwrap();
            v.as_object_mut().unwrap().remove("loop_ledger");
            v
        };

        // Run factorio_states=false FIRST, then factorio_states=true SECOND.
        // The second run MUST miss (cannot synthesize game_states from false) and match baseline!
        let r1_b = base.run(&cfg, &opts_no_fs, None, m_tr).unwrap();
        let r2_b = base.run(&cfg, &opts_fs, None, m_tr).unwrap();
        let r1_c = cached.run(&cfg, &opts_no_fs, None, m_tr).unwrap();
        let r2_c = cached.run(&cfg, &opts_fs, None, m_tr).unwrap();
        assert_ne!(strip_ledger(&r1_b), strip_ledger(&r2_b));
        assert_eq!(strip_ledger(&r1_b), strip_ledger(&r1_c));
        assert_eq!(strip_ledger(&r2_b), strip_ledger(&r2_c));
        assert_eq!(cached.warmup_cache_stats().hits, 0);

        // Now a third run with factorio_states=false MUST HIT the upgraded snapshot and match baseline!
        let opts_no_fs_2 = json!({
            "cold_start": true, "fill_start": true, "window_cycle_ticks": 240,
            "warmup_window_cycles": 2, "simulate_window_cycles": 2, "factorio_states": false
        }).to_string();
        let r3_b = base.run(&cfg, &opts_no_fs_2, None, m_tr).unwrap();
        let r3_c = cached.run(&cfg, &opts_no_fs_2, None, m_tr).unwrap();
        assert_eq!(strip_ledger(&r3_b), strip_ledger(&r3_c));
        assert_eq!(cached.warmup_cache_stats().hits, 1);

        // Shadow upgrade must miss too.
        let m_sh = Members { shadow: true, ..Default::default() };
        let sh_b = base.run(&cfg, &opts_fs, None, m_sh).unwrap();
        let sh_c = cached.run(&cfg, &opts_fs, None, m_sh).unwrap();
        assert_eq!(strip_ledger(&sh_b), strip_ledger(&sh_c));
        assert_eq!(cached.warmup_cache_stats().hits, 1);
    }

    #[test]
    fn pre_warmup_difference_never_reuses_wrong_state() {
        let cfg1 = sample_config();
        let mut cfg2 = sample_config();
        cfg2["inserters"][1]["overrides"]["enable_control"]["ranges"][0]["end"] = json!(10);
        let opts = json!({
            "cold_start": true,
            "fill_start": true,
            "window_cycle_ticks": 240,
            "warmup_window_cycles": 3,
            "simulate_window_cycles": 2
        }).to_string();

        let mut base = new_session(0);
        let mut cached = new_session(4);
        let strip_ledger = |s: &str| {
            let mut v: Value = serde_json::from_str(s).unwrap();
            v.as_object_mut().unwrap().remove("loop_ledger");
            v
        };

        let r1_b = base.run(&cfg1.to_string(), &opts, None, Members::default()).unwrap();
        let r2_b = base.run(&cfg2.to_string(), &opts, None, Members::default()).unwrap();
        let r1_c = cached.run(&cfg1.to_string(), &opts, None, Members::default()).unwrap();
        let r2_c = cached.run(&cfg2.to_string(), &opts, None, Members::default()).unwrap();
        assert_ne!(strip_ledger(&r1_b), strip_ledger(&r2_b));
        assert_eq!(strip_ledger(&r1_b), strip_ledger(&r1_c));
        assert_eq!(strip_ledger(&r2_b), strip_ledger(&r2_c));
        assert_eq!(cached.warmup_cache_stats().hits, 0);
    }
}
