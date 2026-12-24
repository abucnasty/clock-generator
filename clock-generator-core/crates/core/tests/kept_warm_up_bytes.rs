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
    let alone = r#"{"warmup_window_cycles":10,"simulate_window_cycles":1}"#;
    let on_its_output_belt = r#"{"warmup_window_cycles":10,"simulate_window_cycles":1,"output_belt":true}"#;
    // without the member the lines keep the recorder of their hands, whose bytes are counted by a bound
    let joined = Some(false);
    for (sample, options, output_lines) in [("intermediates/productivity-module/productivity-module-80-chest-chain", alone, None),
        ("science/electromagnetic/electromagnetic-330", alone, None), ("intermediates/electric-furnace/electric-furnace-20", alone, None),
        ("science/automation/automation-240", alone, None),
        ("science/electromagnetic/electromagnetic-480", on_its_output_belt, joined)] {
        let mut config: Value = serde_json::from_str(&std::fs::read_to_string(format!("{samples}/{sample}.json")).unwrap()).unwrap();
        for member in ["format", "research"] { config.as_object_mut().unwrap().remove(member); }
        let data = serde_json::from_str(include_str!("../../../../clock-generator/resources/data-filtered.json")).unwrap();
        let mut session = Session::new(data, RadiusTable::builtin());
        let members = Members { transitions: true, shadow: true, output_lines, ..Default::default() };
        session.run(&config.to_string(), options, None, members).unwrap();
        let (_, kept, counted) = session.warm_ups_kept();
        assert_eq!(kept, 1, "{sample}");
        let before = LIVE.load(Ordering::SeqCst);
        session.limit_kept_warm_ups(0);
        let held = (before - LIVE.load(Ordering::SeqCst)) as f64;
        println!("{sample}: counted {counted}, held {held}");
        assert!(held > 0.0 && (0.8..1.6).contains(&(counted as f64 / held)), "{sample}: counted {counted}, held {held}");
    }
}
