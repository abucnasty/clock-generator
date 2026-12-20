export const evidence = {
    first_bin: 0, closing_bin: 2, repeat_ticks: 120, observed_repeats: 1,
    epsilon: 1e-10, margin: null, margin_below: null, margin_above: null, drift_per_repeat: 0,
    ulp_per_repeat: 0, safe_repeats: null, safe_ticks: null, safe_ticks_two_sided: null, safe_ticks_strict: null,
};
export const proof = {
    proof_ledger: [
        { part: 'long_run', status: 'proved', evidence },
        { part: 'recovery', loss: 'none', plan_index: 0, status: 'proved', evidence },
    ] as const,
    priced_proof: { pilot: 'proved', rerun_ticks: 400, fork_ticks: 600 } as const,
};
