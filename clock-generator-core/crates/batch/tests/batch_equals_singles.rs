//! A batch of N requests gives the answers of N single calls (each the same value, `codec::same_answer`), on real
//! requests of a job (a sample of one job's requests
//! as the adapter sends them), at 1, 2 and 8 threads; in groups as the adapter sends them and as one batch; against
//! single calls made in another order on a session that has already seen other runs (the session's caches change no
//! answer); and asked again of the same session, answered from the texts it kept.
//!
//! The sample is not in the repository: that test reads the file CLOCK_GENERATOR_CORE_BATCH_SAMPLE names (JSON lines: one
//! request text a line, as a JSON string), with the generator's game data and built-in pickup geometry, and checks
//! nothing when the variable is unset.

use engine::codec::{same_answer, Session};
use engine::config::RadiusTable;
use engine_batch::{run_at, run_batch};
use engine::config::FactorioGameData;
use serde_json::Value;

const DATA: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../clock-generator/resources/data-filtered.json");


fn session() -> Session {
    let data: FactorioGameData = serde_json::from_str(&std::fs::read_to_string(DATA).expect("data")).expect("data json");
    let radius = RadiusTable::builtin();
    Session::new(data, radius)
}

fn requests(sample: &std::path::Path) -> Vec<String> {
    std::fs::read_to_string(sample)
        .unwrap_or_else(|e| panic!("{}: {e}", sample.display()))
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(|l| serde_json::from_str::<String>(l).expect("a request text"))
        .collect()
}

fn first_difference(a: &[String], b: &[String]) -> Option<usize> {
    if a.len() != b.len() {
        return Some(a.len().min(b.len()));
    }
    a.iter().zip(b).position(|(x, y)| !same_answer(x, y))
}

#[test]
fn bad_requests_take_precedence_over_a_closed_job() {
    for text in ["not json", r#"{"kind":null,"config":"{}","options":"{}"}"#, r#"{"config":"{}","options":"{}","copies":3}"#] {
        let answer = run_at(7, text, || panic!("looked up a job for {text}"));
        assert!(answer.starts_with(r#"{"ok":false,"refused":"request: "#), "{answer}");
    }
    let valid = r#"{"config":"{}","options":"{}"}"#;
    assert_eq!(run_at(7, valid, || None), r#"{"ok":false,"refused":"no job 7","panic":false}"#);
    // `jobSizes` refuses a closed job as a request does; an open job gives its counts
    assert_eq!(engine::request::job_sizes(None, 7), run_at(7, valid, || None));
    assert_eq!(engine::request::job_sizes(Some((0, 2)), 7), r#"{"configs":0,"prepared":2}"#);
}

#[test]
fn a_batch_equals_single_calls() {
    let Some(sample) = std::env::var_os("CLOCK_GENERATOR_CORE_BATCH_SAMPLE") else {
        println!("a_batch_equals_single_calls: not checked: CLOCK_GENERATOR_CORE_BATCH_SAMPLE is unset");
        return;
    };
    let requests = requests(std::path::Path::new(&sample));
    assert!(requests.len() >= 50, "a sample of {} requests", requests.len());
    let mut alone = session();
    let singles: Vec<String> = requests.iter().map(|r| run_at(7, r, || Some(&mut alone))).collect();
    let ok = singles.iter().filter(|a| serde_json::from_str::<Value>(a).is_ok_and(|v| v["ok"] == Value::Bool(true))).count();
    eprintln!("{} requests, {} answered, {} refused; {} answer bytes", requests.len(), ok, requests.len() - ok,
        singles.iter().map(String::len).sum::<usize>());
    assert!(ok * 10 >= requests.len() * 9, "most of the sample is answered");
    // the same requests asked again of the same session, the last asked first: those whose texts it still keeps are
    // answered from them (the sample's answers are more than it keeps), the same answers
    let (_, _, kept_bytes) = alone.answers_kept();
    assert!(kept_bytes <= 32 << 20, "the session keeps {kept_bytes} bytes");
    let mut asked_again: Vec<String> = requests.iter().rev().map(|r| run_at(7, r, || Some(&mut alone))).collect();
    asked_again.reverse();
    assert_eq!(first_difference(&asked_again, &singles), None, "asked again on the same session");
    let (hits, _, _) = alone.answers_kept();
    eprintln!("asked again: {hits} answered from a kept text");
    assert!(hits >= 10, "the requests asked again answered from kept texts: {hits}");

    for threads in [1, 2, 8] {
        // one batch of all
        let mut s = session();
        let whole = run_batch(&mut s, &requests, threads);
        assert_eq!(whole.member_ms.len(), requests.len());
        assert_eq!(first_difference(&whole.answers, &singles), None, "one batch at {threads} threads");
        // groups of 10, one after another on one session, as the adapter sends a group of orders
        let mut s = session();
        let mut grouped = Vec::new();
        for group in requests.chunks(10) {
            grouped.extend(run_batch(&mut s, group, threads).answers);
        }
        assert_eq!(first_difference(&grouped, &singles), None, "groups of 10 at {threads} threads");
        eprintln!("threads {threads}: equal");
    }

    // another order, on a session that has already seen every run: single calls backwards, then a batch backwards
    let mut seen = session();
    let _ = run_batch(&mut seen, &requests, 8);
    let backwards: Vec<String> = requests.iter().rev().map(|r| run_at(7, r, || Some(&mut seen))).collect();
    let mut again: Vec<String> = backwards.into_iter().rev().collect();
    assert_eq!(first_difference(&again, &singles), None, "singles backwards on a used session");
    let reversed: Vec<String> = requests.iter().rev().cloned().collect();
    let mut fresh = session();
    again = run_batch(&mut fresh, &reversed, 8).answers.into_iter().rev().collect();
    assert_eq!(first_difference(&again, &singles), None, "a batch backwards on a fresh session");
}

/// A gear build whose plan takes `100 + 2 * i` ticks a cycle, so that no two builds have the same answer
fn gears(i: usize) -> String {
    let mut config: Value = serde_json::from_str(include_str!("../../core/tests/fixtures/near-whole-gears.json")).expect("gears");
    // 120 / (50 + i) items a second, as a reduced fraction
    let common = (1..=120).rev().find(|n| 120 % n == 0 && (50 + i) % n == 0).expect("1 divides both");
    config["setpoint"]["items_per_second"] = serde_json::json!({"numerator": 120 / common, "denominator": (50 + i) / common});
    config.to_string()
}

#[test]
fn a_batch_of_more_builds_than_a_session_keeps_equals_single_calls() {
    let request = |i: usize| serde_json::json!({"config": gears(i), "options": "{}"}).to_string();
    let requests: Vec<String> = (0..70).map(request).collect();
    // each on a session of its own: no build is dropped before its run
    let singles: Vec<String> = requests.iter().map(|r| {
        let mut own = session();
        run_at(7, r, || Some(&mut own))
    }).collect();
    let refused: Vec<(usize, &String)> = singles.iter().enumerate().filter(|(_, a)| !serde_json::from_str::<Value>(a).is_ok_and(|v| v["ok"] == Value::Bool(true))).collect();
    assert!(refused.is_empty(), "every build runs: {refused:?}");
    assert!(singles.windows(2).all(|pair| !same_answer(&pair[0], &pair[1])), "the builds differ in their answers");
    for threads in [1, 8] {
        let mut s = session();
        assert_eq!(first_difference(&run_batch(&mut s, &requests, threads).answers, &singles), None, "at {threads} threads");
        assert_eq!(s.sizes(), (70, 70));
        // the build asked last is still kept; the one asked first was dropped and is read again, its prepared world is not made again
        assert!(same_answer(&run_at(7, &requests[69], || Some(&mut s)), &run_batch(&mut s, &requests[69..], 1).answers[0]));
        assert_eq!(s.sizes(), (70, 70));
        assert!(same_answer(&run_at(7, &requests[0], || Some(&mut s)), &run_batch(&mut s, &requests[..1], 1).answers[0]));
        assert_eq!(s.sizes(), (71, 70));
    }
}
