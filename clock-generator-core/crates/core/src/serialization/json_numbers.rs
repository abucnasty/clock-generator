use serde::{Serialize, Serializer};
use serde_json::Value;

/// A finite double as a JSON number (panics on NaN and the infinities, which the twelve fields never hold but in the
/// members `codec_number` writes)
pub fn number(x: f64) -> Value {
    Value::Number(serde_json::Number::from_f64(x).expect("a finite field value"))
}

/// A double as the codec writes it: -0, NaN and the infinities as its markers
pub fn codec_number(x: f64) -> Value {
    serde_json::to_value(Number::from(x)).expect("a codec number serializes")
}

#[derive(Serialize)]
#[serde(untagged)]
pub(crate) enum Number {
    Finite(f64),
    Marker {
        #[serde(rename = "~")]
        value: &'static str,
    },
}

impl From<f64> for Number {
    fn from(x: f64) -> Self {
        let value = if x.is_nan() {
            "NaN"
        } else if x == f64::INFINITY {
            "+Inf"
        } else if x == f64::NEG_INFINITY {
            "-Inf"
        } else if x == 0.0 && x.is_sign_negative() {
            "-0"
        } else {
            return Self::Finite(x);
        };
        Self::Marker { value }
    }
}

pub(crate) fn serialize_number<S: Serializer>(x: &f64, serializer: S) -> Result<S::Ok, S::Error> {
    Number::from(*x).serialize(serializer)
}

pub(crate) fn serialize_optional_number<S: Serializer>(x: &Option<f64>, serializer: S) -> Result<S::Ok, S::Error> {
    x.map(Number::from).serialize(serializer)
}

pub(crate) fn serialize_numbers<S: Serializer>(xs: &[f64], serializer: S) -> Result<S::Ok, S::Error> {
    serializer.collect_seq(xs.iter().copied().map(Number::from))
}

pub(crate) fn serialize_optional_numbers<S: Serializer>(xs: &Option<Vec<f64>>, serializer: S) -> Result<S::Ok, S::Error> {
    match xs {
        Some(xs) => serialize_numbers(xs, serializer),
        None => serializer.serialize_none(),
    }
}
