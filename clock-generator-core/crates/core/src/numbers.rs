//! JavaScript's Math.min and Math.max on doubles, exactly: NaN wins, and of two zeros min gives -0 and max gives +0.
//! Rust's f64::min and f64::max differ on both.
#![forbid(unsafe_code)]

pub fn js_max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        return f64::NAN;
    }
    if a.total_cmp(&b).is_gt() { a } else { b }
}

pub fn js_min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        return f64::NAN;
    }
    if a.total_cmp(&b).is_lt() { a } else { b }
}

/// JavaScript's Math.round: the nearest integer, a half rounded up (towards +Infinity), the sign of zero kept for
/// -0.5 <= x <= -0. Rust's f64::round rounds a half away from zero; `(x + 0.5).floor()` fails at 0.49999999999999994.
pub fn js_round(x: f64) -> f64 {
    if !x.is_finite() || x == 0.0 {
        return x;
    }
    let floor = x.floor();
    let r = if x - floor >= 0.5 { floor + 1.0 } else { floor };
    if r == 0.0 && x < 0.0 {
        -0.0
    } else {
        r
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_as_javascript() {
        assert_eq!(js_round(2.5), 3.0);
        assert_eq!(js_round(-2.5), -2.0);
        assert_eq!(js_round((-2.5_f64).next_down()), -3.0);
        assert_eq!(js_round((-2.5_f64).next_up()), -2.0);
        assert_eq!(js_round(0.5_f64.next_up()), 1.0);
        assert_eq!(js_round(0.49999999999999994), 0.0);
        assert_eq!(js_round(1.4999999999999998), 1.0);
        assert!(js_round(-0.4).is_sign_negative() && js_round(-0.4) == 0.0);
        assert!(js_round(-0.5).is_sign_negative());
        assert_eq!(js_round(-0.6), -1.0);
        assert_eq!(js_round(128.0), 128.0);
        assert_eq!(js_round(4503599627370495.5), 4503599627370496.0);
    }

    #[test]
    fn signed_zero_as_javascript() {
        assert!(js_max(0.0, -0.0).is_sign_positive());
        assert!(js_max(-0.0, 0.0).is_sign_positive());
        assert!(js_max(-0.0, -0.0).is_sign_negative());
        assert!(js_min(0.0, -0.0).is_sign_negative());
        assert!(js_min(0.0, 0.0).is_sign_positive());
        assert!(js_min(-0.0, 0.0).is_sign_negative());
        assert!(js_min(-0.0, -0.0).is_sign_negative());
        assert!(js_max(0.0, 0.0).is_sign_positive());
    }

    #[test]
    fn infinity_and_nan() {
        assert_eq!(js_min(16.0, js_max(0.0, f64::INFINITY)), 16.0);
        assert!(js_max(f64::NAN, 1.0).is_nan());
        assert!(js_min(1.0, f64::NAN).is_nan());
        assert_eq!(js_min(-f64::NAN, f64::INFINITY).to_bits(), f64::NAN.to_bits());
        assert_eq!(js_max(f64::NEG_INFINITY, -f64::NAN).to_bits(), f64::NAN.to_bits());
    }
}
