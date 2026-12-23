//! The answers of single calls (`run_at`): which refusal wins, and that a session which drops old builds and answers from the
//! texts it kept gives the answers of a fresh one.

use engine::codec::{same_answer, Session};
use engine::config::RadiusTable;
use engine_job::run_at;
use engine::config::FactorioGameData;
use serde_json::Value;

const DATA: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../clock-generator/resources/data-filtered.json");


fn session() -> Session {
    let data: FactorioGameData = serde_json::from_str(&std::fs::read_to_string(DATA).expect("data")).expect("data json");
    let radius = RadiusTable::builtin();
    Session::new(data, radius)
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

/// A gear build whose plan takes `100 + 2 * i` ticks a cycle, so that no two builds have the same answer
fn gears(i: usize) -> String {
    let mut config: Value = serde_json::from_str(include_str!("../../core/tests/fixtures/near-whole-gears.json")).expect("gears");
    // 120 / (50 + i) items a second, as a reduced fraction
    let common = (1..=120).rev().find(|n| 120 % n == 0 && (50 + i) % n == 0).expect("1 divides both");
    config["setpoint"]["items_per_second"] = serde_json::json!({"numerator": 120 / common, "denominator": (50 + i) / common});
    config.to_string()
}

#[test]
fn more_builds_than_a_session_keeps_have_the_answers_of_fresh_sessions() {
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
    let mut s = session();
    let shared: Vec<String> = requests.iter().map(|r| run_at(7, r, || Some(&mut s))).collect();
    assert_eq!(first_difference(&shared, &singles), None);
    assert_eq!(s.sizes(), (70, 70));
    // asked again, the last first: from kept texts or run again, the same answers
    let mut again: Vec<String> = requests.iter().rev().map(|r| run_at(7, r, || Some(&mut s))).collect();
    again.reverse();
    assert_eq!(again.len(), singles.len());
    let fields = |text: &str| serde_json::from_str::<Value>(text).expect("an answer")["fields"].clone();
    assert!(again.iter().zip(&singles).all(|(a, b)| fields(a) == fields(b)), "asked again on the same session");
}
