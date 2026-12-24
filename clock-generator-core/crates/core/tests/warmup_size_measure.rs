//! Measures exact heap allocation bytes (via GlobalAlloc) of one kept post-warm-up state
//! vs `approx_bytes()` across representative builds.
use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicIsize, Ordering};

struct CountingAlloc;

static LIVE_BYTES: AtomicIsize = AtomicIsize::new(0);

unsafe impl GlobalAlloc for CountingAlloc {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        let ptr = System.alloc(layout);
        if !ptr.is_null() {
            LIVE_BYTES.fetch_add(layout.size() as isize, Ordering::Relaxed);
        }
        ptr
    }

    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        LIVE_BYTES.fetch_sub(layout.size() as isize, Ordering::Relaxed);
        System.dealloc(ptr, layout);
    }

    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        let ptr = System.alloc_zeroed(layout);
        if !ptr.is_null() {
            LIVE_BYTES.fetch_add(layout.size() as isize, Ordering::Relaxed);
        }
        ptr
    }

    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        let out = System.realloc(ptr, layout, new_size);
        if !out.is_null() {
            LIVE_BYTES.fetch_add(new_size as isize - layout.size() as isize, Ordering::Relaxed);
        }
        out
    }
}

#[global_allocator]
static ALLOC: CountingAlloc = CountingAlloc;

use engine::codec::Session;
use engine::config::RadiusTable;
use engine::run::Members;
use serde_json::{json, Value};

fn load_config(rel: &str) -> Value {
    let base = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../clock-generator/resources/config-samples")
        .join(rel);
    let text = std::fs::read_to_string(&base).unwrap_or_else(|e| panic!("{}: {e}", base.display()));
    let mut v: Value = serde_json::from_str(&text).unwrap();
    if let Some(obj) = v.as_object_mut() {
        obj.remove("format");
    }
    v
}

#[test]
fn measure_exact_heap_bytes_of_one_kept_warmup_state() {
    let data_str = include_str!("../../../../clock-generator/resources/data-filtered.json");
    let builds: &[(&str, &str, Option<f64>)] = &[
        ("PRODUCTIVITY_MODULE_80_CHEST_CHAIN", "intermediates/productivity-module/productivity-module-80-chest-chain.json", None),
        ("AGRICULTURAL_SCIENCE_250_HALF", "science/agricultural/agricultural-250.json", Some(0.5)),
        ("ELECTROMAGNETIC_SCIENCE_330", "science/electromagnetic/electromagnetic-330.json", None),
        ("ELECTRIC_FURNACE_20", "intermediates/electric-furnace/electric-furnace-20.json", None),
        ("AUTOMATION_SCIENCE_240", "science/automation/automation-240.json", None),
    ];

    println!("BUILD | approx_bytes | actual_heap_freed | world_bytes | key_bytes | labels_bytes | recorders_bytes | wu_ticks");
    for &(name, rel, scale) in builds {
        let mut cfg = load_config(rel);
        if let Some(s) = scale {
            let ips = cfg["setpoint"]["items_per_second"].as_f64().unwrap();
            cfg["setpoint"]["items_per_second"] = json!(ips * s);
        }
        let cfg_text = cfg.to_string();
        let data: engine::config::FactorioGameData = serde_json::from_str(data_str).unwrap();
        let mut session = Session::new(data, RadiusTable::builtin());
        session.set_warmup_cache_limit(1);

        // Planning run (cold_start: false, default warmup 10 cycles) populates 1 entry.
        let opts = json!({"warmup_window_cycles": 10, "simulate_window_cycles": 1}).to_string();
        let ans = session.run(&cfg_text, &opts, None, Members::default()).unwrap();
        let ans_v: Value = serde_json::from_str(&ans).unwrap();
        let wu_ticks = ans_v["loops"]["warm_up"].as_u64().unwrap();

        let stats = session.warmup_cache_stats().clone();
        assert_eq!(stats.inserts, 1, "{name}: expected 1 warmup entry inserted");
        let before = LIVE_BYTES.load(Ordering::SeqCst);
        session.set_warmup_cache_limit(0);
        let after = LIVE_BYTES.load(Ordering::SeqCst);
        let freed = before - after;
        println!(
            "{name} | {} | {} | {} | {} | {} | {} | {}",
            stats.max_entry_bytes,
            freed,
            stats.max_world_bytes,
            stats.max_key_bytes,
            stats.max_labels_bytes,
            stats.max_recorders_bytes,
            wu_ticks,
        );
        assert!(freed > 0, "{name}: expected positive heap bytes freed");
    }
}
