//! Existing entry points for host sessions and their JSON projections.

pub use crate::contracts::options::PrepareOptions;
pub use crate::contracts::response::{
    fields_as_codec, fill_as_report, inserter_status_name, machine_status_name, same, same_answer,
    shadow_as_value, transfers_as_value,
};
pub use crate::contracts::response::plan::transfer_plan_as_value;
pub use crate::contracts::response::stock::{stock_as_periods, stock_as_value, stock_periods_expanded, stock_runs_expanded};
pub use crate::serialization::json_numbers::{codec_number, number};
pub use crate::serialization::undefined;
pub use crate::session::{plan_facts, prepared_key, world_key, Admitted, Session};

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contracts::options::RunOptions;
    use serde_json::{json, Value};

    #[test]
    fn input_value_contract_checks_numbers_in_unknown_envelope_fields() {
        use crate::request::Request;
        let request = |extra: &str| format!(r#"{{"config":"null","options":"{{}}","kind":"part","steps":[],"extra":{extra}}}"#);
        assert!(Request::read(&request("1e300")).is_ok());
        for (extra, column) in [("1e400", 70), (r#"{"nested":1e400}"#, 80)] {
            assert_eq!(Request::read(&request(extra)).err(), Some(format!("request: number out of range at line 1 column {column}")));
        }
    }

    #[test]
    fn input_value_contract_checks_extra_positional_fields() {
        assert!(PrepareOptions::parse("[false,false,false]").is_ok());
        assert_eq!(PrepareOptions::parse("[false,false,false,false]").err(), Some("prepare_only option: invalid length 4".into()));
    }

    #[test]
    fn world_key_drops_enable_control_and_sorts_members() {
        let a: Value = serde_json::from_str(r#"{"b":1,"a":{"enable_control":{"x":1},"z":2,"y":[{"q":1,"p":2}]}}"#).unwrap();
        let b: Value = serde_json::from_str(r#"{"a":{"y":[{"p":2,"q":1}],"z":2},"b":1}"#).unwrap();
        assert_eq!(world_key(&a), world_key(&b));
        assert_eq!(world_key(&a), r#"{"a":{"y":[{"p":2,"q":1}],"z":2},"b":1}"#);
    }

    #[test]
    fn a_request_kind_and_the_prepare_options_are_read_by_name() {
        use crate::request::{Operation,Request};
        let read = |v: Value| Request::read(&v.to_string()).map(|r| r.operation);
        assert!(matches!(read(json!({"config":"{}","options":"{}"})), Ok(Operation::Run { .. })));
        assert!(matches!(read(json!({"config":"{}","options":"{}", "kind":"prepare_only"})), Ok(Operation::Prepare)));
        for (key,value) in [("members",json!({})),("copies",json!("{}"))] {
            assert!(read(json!({"config":"{}","options":"{}","kind":"prepare_only",key:value})).is_err_and(|e| e.contains("members or copies")));
        }
        assert!(read(json!({"config":"{}","options":"{}", "kind":1})).is_err_and(|e| e.contains("kind 1")));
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
}
