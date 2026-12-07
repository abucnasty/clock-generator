//! The IEEE 754 operations the simulator takes its minimums, maximums and roundings from: libm's `fminimum` and
//! `fmaximum` (IEEE 754-2019 minimum and maximum) and std's `f64::round` (roundToIntegralTiesToAway).

#[test]
fn minimum_and_maximum_order_negative_zero_below_positive_zero() {
    assert!(libm::fminimum(0.0, -0.0).is_sign_negative());
    assert!(libm::fminimum(-0.0, 0.0).is_sign_negative());
    assert!(libm::fmaximum(-0.0, 0.0).is_sign_positive());
    assert!(libm::fmaximum(0.0, -0.0).is_sign_positive());
}

#[test]
fn minimum_and_maximum_propagate_nan() {
    assert!(libm::fminimum(f64::NAN, 1.0).is_nan());
    assert!(libm::fminimum(1.0, f64::NAN).is_nan());
    assert!(libm::fmaximum(f64::NAN, 1.0).is_nan());
    assert!(libm::fmaximum(1.0, -f64::NAN).is_nan());
}

#[test]
fn round_takes_a_half_away_from_zero() {
    assert_eq!((-2.5f64).round(), -3.0);
    assert_eq!(2.5f64.round(), 3.0);
    assert_eq!(0.49999999999999994f64.round(), 0.0);
    assert!((-0.4f64).round().is_sign_negative());
}
