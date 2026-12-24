//! The bytes a session counts for its kept warm-ups, against what the allocator gives back when they are dropped
use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicIsize, Ordering};

use engine::codec::Session;
use engine::config::RadiusTable;
use engine::run::Members;
use serde_json::Value;

struct Counting;

static LIVE: AtomicIsize = AtomicIsize::new(0);

// SAFETY: every call goes to the system's allocator as it came
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        LIVE.fetch_add(layout.size() as isize, Ordering::Relaxed);
        unsafe { System.alloc(layout) }
    }

    unsafe fn dealloc(&self, at: *mut u8, layout: Layout) {
        LIVE.fetch_sub(layout.size() as isize, Ordering::Relaxed);
        unsafe { System.dealloc(at, layout) }
    }
}

#[global_allocator]
static ALLOCATOR: Counting = Counting;

#[test]
fn the_counted_bytes_are_near_the_bytes_held() {
    let samples = format!("{}/../../../clock-generator/resources/config-samples", env!("CARGO_MANIFEST_DIR"));
    for sample in ["intermediates/productivity-module/productivity-module-80-chest-chain", "science/electromagnetic/electromagnetic-330",
        "intermediates/electric-furnace/electric-furnace-20", "science/automation/automation-240"] {
        let mut config: Value = serde_json::from_str(&std::fs::read_to_string(format!("{samples}/{sample}.json")).unwrap()).unwrap();
        config.as_object_mut().unwrap().remove("format");
        let data = serde_json::from_str(include_str!("../../../../clock-generator/resources/data-filtered.json")).unwrap();
        let mut session = Session::new(data, RadiusTable::builtin());
        let members = Members { transitions: true, shadow: true, ..Default::default() };
        session.run(&config.to_string(), r#"{"warmup_window_cycles":10,"simulate_window_cycles":1}"#, None, members).unwrap();
        let (_, kept, counted) = session.warm_ups_kept();
        assert_eq!(kept, 1, "{sample}");
        let before = LIVE.load(Ordering::SeqCst);
        session.limit_kept_warm_ups(0);
        let held = (before - LIVE.load(Ordering::SeqCst)) as f64;
        println!("{sample}: counted {counted}, held {held}");
        assert!(held > 0.0 && (0.8..1.6).contains(&(counted as f64 / held)), "{sample}: counted {counted}, held {held}");
    }
}
