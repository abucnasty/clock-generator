//! Ordered observations from the original enable control, including the scaled/float singleton drift.
use super::*;
use crate::planning::key_words;
use crate::world::{next_due, FloatClock};
use serde::Deserialize;

#[derive(Deserialize)]
struct Fixture {
    w: f64,
    samples: Vec<Sample>,
    sequences: Vec<Sequence>,
    threshold: Vec<(f64, f64)>,
}

#[derive(Deserialize)]
struct Sample {
    ranges: Vec<Range>,
    reset: i64,
    latency: i64,
    rows: Vec<Row>,
}

#[derive(Deserialize)]
struct Row {
    now: i64,
    ahead: i64,
    local: i64,
    position: f64,
    answer: bool,
    nested: bool,
    approximation: bool,
    key: String,
}

#[derive(Deserialize)]
struct Sequence {
    ranges: Vec<Range>,
    end: i64,
    scaled: bool,
    open: Vec<i64>,
}

fn fixture() -> Fixture {
    serde_json::from_str(include_str!("../../tests/fixtures/floating-clock.json")).unwrap()
}

fn float_node(w: f64, ranges: &[Range]) -> FloatClock {
    FloatClock { period: w, ranges: config::merged_clock_windows(ranges), offset: 0, dark_until: 0 }
}

#[test]
fn floating_clock_answers_match_the_original_positions_and_reads() {
    let source = fixture();
    for (tick, position) in source.threshold {
        assert_eq!(FloatClock::position(tick, source.w).to_bits(), position.to_bits());
    }
    for sample in source.samples {
        let (window_cycle_ticks, scale, starts, ends) = config::clock_windows(source.w, &sample.ranges).unwrap();
        let mut approximate = Tree(vec![Node::Clock { window_cycle_ticks, scale, starts, ends, offset: -sample.reset }]).control(0);
        if let ControlKind::Clock { dark_until, .. } = &mut approximate.kind {
            *dark_until = sample.latency;
        }
        let mut clock = float_node(source.w, &sample.ranges);
        clock.reset(sample.reset, sample.latency);
        let mut direct = Tree(vec![Node::FloatClock(clock.clone())]).control(0);
        let mut nested = Tree(vec![Node::Fixed(true), Node::FloatClock(clock.clone()), Node::All(vec![0, 1])]).control(2);
        assert!(direct.looks_ahead && !nested.looks_ahead);
        for row in sample.rows {
            let local = row.now + clock.offset + row.ahead;
            assert_eq!(local, row.local);
            if local >= 0 {
                assert_eq!(approximate.enabled_kept(row.now, row.ahead), row.approximation, "decimal-only clock at {local}");
            }
            assert_eq!(FloatClock::position(local as f64, source.w).to_bits(), row.position.to_bits(), "position at {local}");
            assert_eq!(direct.enabled_in(row.now, row.ahead), row.answer, "read at {local}");
            assert_eq!(direct.enabled_kept(row.now, row.ahead), row.answer, "kept read at {local}");
            assert_eq!(nested.ask(&[], &[], row.now, 0.0), row.nested, "nested read at {}", row.now);
            assert_eq!(next_due(&mut direct, row.now), row.now + 1);
            assert_eq!(next_due(&mut nested, row.now), i64::MAX);
            let ControlKind::Planned(nodes) = &nested.kind else { unreachable!() };
            let mut words = Vec::new();
            key_words(nodes, 0, row.now, 0.0, &f64::to_bits, &mut words);
            assert_eq!(words.iter().map(u64::to_string).collect::<Vec<_>>().join(","), row.key);
        }
    }
}

#[test]
fn clocks_preserve_the_original_fractional_drift_and_whole_windows() {
    let w = 640.0 / 3.0;
    for seq in fixture().sequences {
        let node = if seq.scaled {
            let (window_cycle_ticks, scale, starts, ends) = config::clock_windows(w, &seq.ranges).unwrap();
            Node::Clock { window_cycle_ticks, scale, starts, ends, offset: 0 }
        } else {
            Node::FloatClock(float_node(w, &seq.ranges))
        };
        let mut control = Tree(vec![node]).control(0);
        let mut opened = seq.open.iter().peekable();
        for tick in 0..seq.end {
            assert_eq!(control.enabled_kept(tick, 0), opened.next_if_eq(&&tick).is_some(), "scaled {} tick {tick}, {:?}", seq.scaled, seq.ranges);
        }
        assert!(opened.next().is_none());
    }
}

#[test]
fn gear_planner_clock_runs_every_tick_of_the_unarmed_warmup() {
    use crate::codec::Session;
    use crate::config::RadiusTable;
    use crate::run::Members;
    use serde_json::Value;
    use std::fs::read_to_string;

    let data = read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../../../clock-generator/resources/data-filtered.json")).unwrap();
    let radius = read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../../data/pickup-radius.json")).unwrap();
    let mut session = Session::new(serde_json::from_str(&data).unwrap(), RadiusTable::parse(&radius).unwrap());
    let config = include_str!("../../tests/fixtures/near-whole-gears.json");
    let members = Members { transitions: true, ..Default::default() };
    let run = session.run_unkept(config, "{}", None, members).unwrap();
    let answer: Value = serde_json::from_str(&run).unwrap();
    assert_eq!(answer["fields"]["clock_tick_at_start"].as_f64(), Some(1050.0));
    assert_eq!(answer["fields"]["every_clock_runs_through"], false);
    assert!(answer["ticks"].as_u64().unwrap() > 1050);
    let transitions = answer["transitions"]["entities"].as_array().unwrap();
    assert!(transitions.iter().any(|e| e["entity_id"] == "inserter:2" && !e["tick"].as_array().unwrap().is_empty()));
}
