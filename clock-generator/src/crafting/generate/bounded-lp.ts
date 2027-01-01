/**
 * Two-phase bounded-variable Simplex solver for `maximize c^T x` subject to `A x <= b`, `0 <= x <= upper`.
 * Upper bounds are handled implicitly (non-basic variables flip between 0 and `upper[j]`), so bound
 * constraints add no rows and their shadow prices are read directly from reduced costs at optimum.
 */

export interface LinearRow {
    readonly coeffs: readonly { readonly col: number; readonly val: number }[];
    readonly rhs: number;
}

export type BoundedLpOutcome =
    | { readonly status: "optimal"; readonly value: number; readonly upper_duals: ReadonlyMap<number, number> }
    | { readonly status: "unbounded" }
    | { readonly status: "infeasible" }
    | { readonly status: "incomplete" };

const PIVOT_TOL = 1e-10;
const OPT_TOL = 1e-9;
const BLAND_STALL_LIMIT = 50;
const DEFAULT_MAX_ITERS = 20_000;

const STATE_BASIC = 0;
const STATE_AT_LOWER = 1;
const STATE_AT_UPPER = 2;
type VarState = typeof STATE_BASIC | typeof STATE_AT_LOWER | typeof STATE_AT_UPPER;

/**
 * Solves `maximize c^T x` subject to `A x <= b`, `0 <= x <= upper_bounds`.
 * Returns shadow prices `d(z*)/d(upper_bounds[j])` for non-basic structural variables tight at their upper bound.
 * Returns `{ status: "incomplete" }` if the iteration limit is reached.
 */
export function solveBoundedLp(
    num_vars: number,
    objective: readonly number[],
    upper_bounds: readonly number[],
    rows: readonly LinearRow[],
    max_iters: number = DEFAULT_MAX_ITERS,
): BoundedLpOutcome {
    const m = rows.length;
    const has_negative_rhs = rows.some(row => row.rhs < -PIVOT_TOL);
    const aux_col = has_negative_rhs ? num_vars : -1;
    const struct_count = has_negative_rhs ? num_vars + 1 : num_vars;
    const total_vars = struct_count + m;
    const stride = total_vars;

    // Dense tableau with sparse row-skipping during pivots: row r holds basic variable basis[r]
    // such that x_{basis[r]} + sum_{j nonbasic} tab[r * stride + j] * (x_j - cur_j) = val_b[r].
    const tab = new Float64Array(m * stride);
    const val_b = new Float64Array(m);
    const upper = new Float64Array(total_vars);
    const state = new Uint8Array(total_vars);
    const basis = new Int32Array(m);
    const rc = new Float64Array(total_vars);

    for (let j = 0; j < num_vars; j++) {
        upper[j] = upper_bounds[j];
        state[j] = STATE_AT_LOWER;
    }
    if (has_negative_rhs) {
        upper[aux_col] = Infinity;
        state[aux_col] = STATE_AT_LOWER;
    }
    for (let r = 0; r < m; r++) {
        const slack = struct_count + r;
        upper[slack] = Infinity;
        state[slack] = STATE_BASIC;
        basis[r] = slack;
        const row = rows[r];
        const base = r * stride;
        for (const { col, val } of row.coeffs) {
            tab[base + col] += val;
        }
        if (has_negative_rhs && row.rhs < -PIVOT_TOL) {
            tab[base + aux_col] = -1;
        }
        tab[base + slack] = 1;
        val_b[r] = row.rhs;
    }

    const pivot_cols = new Int32Array(total_vars);
    const pivot_vals = new Float64Array(total_vars);

    const pivot = (leave_r: number, enter: number, leave_state: VarState): void => {
        const leave_var = basis[leave_r];
        const p_base = leave_r * stride;
        const p_val = tab[p_base + enter];
        const inv_p = 1 / p_val;

        const leave_target = leave_state === STATE_AT_UPPER ? upper[leave_var] : 0;
        const enter_old = state[enter] === STATE_AT_UPPER ? upper[enter] : 0;
        const step_signed = (val_b[leave_r] - leave_target) * inv_p;
        const enter_new = enter_old + step_signed;

        let nz_count = 0;
        for (let j = 0; j < total_vars; j++) {
            const v = tab[p_base + j];
            if (v !== 0) {
                const scaled = j === enter ? 1 : v * inv_p;
                tab[p_base + j] = scaled;
                if (j !== enter && Math.abs(scaled) > 1e-15) {
                    pivot_cols[nz_count] = j;
                    pivot_vals[nz_count] = scaled;
                    nz_count++;
                } else if (j !== enter) {
                    tab[p_base + j] = 0;
                }
            }
        }
        val_b[leave_r] = enter_new;

        for (let r = 0; r < m; r++) {
            if (r === leave_r) continue;
            const r_base = r * stride;
            const factor = tab[r_base + enter];
            if (factor === 0) continue;
            tab[r_base + enter] = 0;
            val_b[r] -= factor * step_signed;
            for (let k = 0; k < nz_count; k++) {
                const col = pivot_cols[k];
                const next = tab[r_base + col] - factor * pivot_vals[k];
                tab[r_base + col] = Math.abs(next) <= 1e-15 ? 0 : next;
            }
        }

        const rc_factor = rc[enter];
        if (rc_factor !== 0) {
            rc[enter] = 0;
            for (let k = 0; k < nz_count; k++) {
                const col = pivot_cols[k];
                const next = rc[col] - rc_factor * pivot_vals[k];
                rc[col] = Math.abs(next) <= 1e-15 ? 0 : next;
            }
        }

        state[leave_var] = leave_state;
        state[enter] = STATE_BASIC;
        basis[leave_r] = enter;
    };

    const runPhase = (col_limit: number): "optimal" | "unbounded" | "incomplete" => {
        let stall = 0;
        for (let iter = 0; iter < max_iters; iter++) {
            const use_bland = stall >= BLAND_STALL_LIMIT;
            let enter = -1;
            let enter_dir = 0;
            let best_gain = OPT_TOL;

            for (let j = 0; j < col_limit; j++) {
                const st = state[j];
                if (st === STATE_BASIC) continue;
                const r = rc[j];
                if (st === STATE_AT_LOWER && r > OPT_TOL) {
                    if (use_bland) { enter = j; enter_dir = 1; break; }
                    if (r > best_gain) { best_gain = r; enter = j; enter_dir = 1; }
                } else if (st === STATE_AT_UPPER && r < -OPT_TOL) {
                    if (use_bland) { enter = j; enter_dir = -1; break; }
                    if (-r > best_gain) { best_gain = -r; enter = j; enter_dir = -1; }
                }
            }
            if (enter === -1) return "optimal";

            let min_t = upper[enter];
            let leave_r = -1;
            let leave_state: VarState = STATE_AT_LOWER;
            let leave_var_idx = Infinity;

            for (let r = 0; r < m; r++) {
                const a = enter_dir * tab[r * stride + enter];
                if (a > PIVOT_TOL) {
                    const t = Math.max(0, val_b[r]) / a;
                    const tie = Math.abs(t - min_t) <= 1e-12;
                    if (t < min_t - 1e-12 || (tie && (leave_r === -1 || (use_bland && basis[r] < leave_var_idx)))) {
                        min_t = t;
                        leave_r = r;
                        leave_state = STATE_AT_LOWER;
                        leave_var_idx = basis[r];
                    }
                } else if (a < -PIVOT_TOL) {
                    const ub = upper[basis[r]];
                    if (ub < Infinity) {
                        const t = Math.max(0, ub - val_b[r]) / (-a);
                        const tie = Math.abs(t - min_t) <= 1e-12;
                        if (t < min_t - 1e-12 || (tie && (leave_r === -1 || (use_bland && basis[r] < leave_var_idx)))) {
                            min_t = t;
                            leave_r = r;
                            leave_state = STATE_AT_UPPER;
                            leave_var_idx = basis[r];
                        }
                    }
                }
            }

            if (min_t === Infinity) return "unbounded";

            if (min_t <= 1e-12) stall++;
            else stall = 0;

            if (leave_r === -1 || (upper[enter] < Infinity && upper[enter] <= min_t + 1e-12)) {
                const delta = enter_dir * upper[enter];
                for (let r = 0; r < m; r++) {
                    const coeff = tab[r * stride + enter];
                    if (coeff !== 0) val_b[r] -= coeff * delta;
                }
                state[enter] = enter_dir === 1 ? STATE_AT_UPPER : STATE_AT_LOWER;
            } else {
                pivot(leave_r, enter, leave_state);
            }
        }
        return "incomplete";
    };

    const setObjective = (obj: readonly number[], col_limit: number): void => {
        rc.fill(0);
        for (let j = 0; j < obj.length; j++) rc[j] = obj[j];
        for (let r = 0; r < m; r++) {
            const c_b = rc[basis[r]];
            if (c_b === 0) continue;
            const r_base = r * stride;
            for (let j = 0; j < col_limit; j++) {
                const v = tab[r_base + j];
                if (v !== 0) rc[j] -= c_b * v;
            }
            rc[basis[r]] = 0;
        }
    };

    if (has_negative_rhs) {
        let worst_r = 0;
        for (let r = 1; r < m; r++) {
            if (val_b[r] < val_b[worst_r]) worst_r = r;
        }
        const phase1_obj = new Array<number>(total_vars).fill(0);
        phase1_obj[aux_col] = -1;
        setObjective(phase1_obj, total_vars);
        pivot(worst_r, aux_col, STATE_AT_LOWER);
        const phase1 = runPhase(total_vars);
        if (phase1 === "incomplete") return { status: "incomplete" };

        const aux_val = state[aux_col] === STATE_BASIC
            ? val_b[basis.indexOf(aux_col)]
            : state[aux_col] === STATE_AT_UPPER ? upper[aux_col] : 0;
        if (aux_val > 1e-6) return { status: "infeasible" };

        if (state[aux_col] === STATE_BASIC) {
            const aux_r = basis.indexOf(aux_col);
            const r_base = aux_r * stride;
            let enter = -1;
            for (let j = 0; j < total_vars; j++) {
                if (j !== aux_col && state[j] !== STATE_BASIC && Math.abs(tab[r_base + j]) > PIVOT_TOL) {
                    enter = j;
                    break;
                }
            }
            if (enter !== -1) pivot(aux_r, enter, STATE_AT_LOWER);
        }
        upper[aux_col] = 0;
    }

    setObjective(objective, total_vars);
    const phase2 = runPhase(total_vars);
    if (phase2 === "unbounded") return { status: "unbounded" };
    if (phase2 === "incomplete") return { status: "incomplete" };

    let value = 0;
    for (let j = 0; j < objective.length; j++) {
        if (objective[j] === 0) continue;
        if (state[j] === STATE_AT_UPPER) value += objective[j] * upper[j];
    }
    for (let r = 0; r < m; r++) {
        const b = basis[r];
        if (b < objective.length && objective[b] !== 0) value += objective[b] * val_b[r];
    }

    const upper_duals = new Map<number, number>();
    for (let j = 0; j < num_vars; j++) {
        if (state[j] === STATE_AT_UPPER && upper[j] < Infinity && rc[j] > 0) {
            upper_duals.set(j, rc[j]);
        }
    }
    return { status: "optimal", value, upper_duals };
}
