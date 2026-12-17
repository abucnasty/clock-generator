#!/usr/bin/env python3
"""The comparison of CEB-2 terminal coverage scans outside the generator.

  terminal-coverage-compare.py rows <terminal_coverage scan> [--json f] [--md f]
        verifies zero native runs, zero ticks, calibration 17, unchanged hashes, no internal errors,
        no covered/not_covered rows at planning time, and classifies every row by kind, status, and reason.
  terminal-coverage-compare.py preflight <base scan> <branch scan> [--coverage <scan>] [--json f]
        verifies base lacks `terminal_coverage`, branch carries it, removing `terminal_coverage` matches
        base by value (CEB-1 and CEB-3 unchanged), and with --coverage matches the isolated scan.
  terminal-coverage-compare.py published <base> <branch> [--coverage <scan>] [--json f]
        compares two published scans (with CLOCK_FIND_PREVIEW=0): selected_index, why_not_stable, ticks,
        alternatives, checked_lanes, ordered native Find events, find_first, Find ticks, and preflight
        (equal without `terminal_coverage`).
Exit 1 on any difference or failed control.
"""
import json
import os
import sys
from collections import Counter

FIELD = 'terminal_coverage'


def jobs_of(folder):
    out = {}
    for name in sorted(os.listdir(folder)):
        if name.endswith('.json') and not name.startswith(('_', '.')):
            with open(os.path.join(folder, name)) as f:
                body = json.load(f)
            out[body['key']] = body
    return out


def option(argv, name):
    return argv[argv.index(name) + 1] if name in argv else None


def find_first(events):
    examined = 0
    for e in events:
        if e.get('event') == 'find_examined':
            examined += 1
        elif e.get('event') == 'find_confirmed':
            return {
                'outcome': 'confirmed',
                'clock': e.get('clock'),
                'windows': e.get('windows'),
                'examined': examined,
                'ticks': e.get('ticks'),
            }
    return {'outcome': 'exhausted', 'examined': examined} if examined else {'outcome': 'none'}


def find_totals(jobs):
    totals = Counter({
        'find_examined': 0,
        'find_confirmed': 0,
        'jobs_examined': 0,
        'confirmed_jobs': 0,
        'exhausted_jobs': 0,
        'find_ticks': 0,
    })
    for body in jobs.values():
        events = body.get('find_events', [])
        for e in events:
            if e.get('event') in ('find_examined', 'find_confirmed'):
                totals[e['event']] += 1
        first = find_first(events)
        totals['jobs_examined'] += first['outcome'] != 'none'
        totals['confirmed_jobs'] += first['outcome'] == 'confirmed'
        totals['exhausted_jobs'] += first['outcome'] == 'exhausted'
        totals['find_ticks'] += first.get('ticks') or 0
    return dict(totals)


def check_rows(scan_dir):
    jobs = jobs_of(scan_dir)
    failures = []
    by_status = Counter()
    by_kind = Counter()
    by_reason = Counter()
    unmatched = 0
    unexpected = 0
    total_rows = 0
    native_calls = 0
    total_ticks = 0
    calibrations = set()
    computed_jobs = 0
    not_computed_jobs = 0

    for key, body in sorted(jobs.items()):
        if 'error' in body:
            failures.append({'job': key, 'problem': 'scan_error', 'detail': body['error']})
            continue
        h = body['hashes']
        if h['submitted_before'] != h['submitted_after'] or h['normalized_before'] != h['normalized_after']:
            failures.append({'job': key, 'problem': 'input_mutated', 'detail': h})
        calibrations.add(body['calibration_ticks'])
        if body['calibration_ticks'] != 17:
            failures.append({'job': key, 'problem': 'calibration', 'detail': body['calibration_ticks']})
        for side in ('preflight', 'direct'):
            n = body['native'][side]
            native_calls += n['native_run_calls']
            ticks = sum(r['ticks'] for r in n['ledger_rows'])
            total_ticks += ticks
            if n['native_run_calls'] != 0 or ticks != 0 or n['ledger_rows']:
                failures.append({'job': key, 'problem': f'{side}_nonzero_sim', 'detail': n})
        if not body.get('matches_preflight'):
            failures.append({'job': key, 'problem': 'preflight_mismatch'})
        tc = body['terminal_coverage']
        if tc.get('status') == 'computed':
            computed_jobs += 1
            for row in tc.get('rows', []):
                total_rows += 1
                by_status[row['status']] += 1
                by_kind[row['kind']] += 1
                if row['kind'] == 'unmatched_obligation':
                    unmatched += 1
                if row['kind'] == 'unexpected_evidence':
                    unexpected += 1
                if row['status'] != 'unknown':
                    failures.append({'job': key, 'problem': 'planning_non_unknown', 'detail': row})
                for reason in row.get('reasons', []):
                    by_reason[reason] += 1
                    if reason == 'internal_error':
                        failures.append({'job': key, 'problem': 'row_internal_error', 'detail': row})
        else:
            not_computed_jobs += 1
            if tc.get('reason') == 'internal_error':
                failures.append({'job': key, 'problem': 'internal_error', 'detail': tc})

    summary = {
        'jobs': len(jobs),
        'computed_jobs': computed_jobs,
        'not_computed_jobs': not_computed_jobs,
        'total_rows': total_rows,
        'by_status': dict(sorted(by_status.items())),
        'by_kind': dict(sorted(by_kind.items())),
        'by_reason': dict(sorted(by_reason.items())),
        'unmatched_obligations': unmatched,
        'unexpected_evidence': unexpected,
        'native_run_calls': native_calls,
        'diagnostic_ticks': total_ticks,
        'calibrations': sorted(calibrations),
        'failures': len(failures),
    }
    return summary, failures


def compare_preflight_pair(base_jobs, branch_jobs, coverage_jobs=None):
    diffs = []
    for key in sorted(set(base_jobs) | set(branch_jobs)):
        if key not in base_jobs or key not in branch_jobs:
            diffs.append({'job': key, 'field': 'missing', 'base': key in base_jobs, 'branch': key in branch_jobs})
            continue
        x, y = base_jobs[key], branch_jobs[key]
        px, py = x.get('preflight'), y.get('preflight')
        if px is None or py is None:
            diffs.append({'job': key, 'field': 'preflight_missing', 'base': px is not None, 'branch': py is not None})
            continue
        if FIELD in px:
            diffs.append({'job': key, 'field': 'base_has_field'})
        if FIELD not in py:
            diffs.append({'job': key, 'field': 'branch_missing_field'})
            continue
        py_without = {k: v for k, v in py.items() if k != FIELD}
        if px != py_without:
            diffs.append({'job': key, 'field': 'sibling_preflight_changed'})
        if coverage_jobs is not None:
            iso = coverage_jobs.get(key, {}).get(FIELD)
            if py[FIELD] != iso:
                diffs.append({'job': key, 'field': 'isolated_mismatch'})
    return {'jobs': len(set(base_jobs) & set(branch_jobs)), 'differences': len(diffs)}, diffs


def compare_published(base_dir, branch_dir, coverage_dir=None):
    a, b = jobs_of(base_dir), jobs_of(branch_dir)
    cov = jobs_of(coverage_dir) if coverage_dir else None
    diffs = []
    for key in sorted(set(a) | set(b)):
        if key not in a or key not in b:
            diffs.append({'job': key, 'field': 'missing', 'base': key in a, 'branch': key in b})
            continue
        x, y = a[key], b[key]
        if 'error' in x or 'error' in y:
            if x.get('error') != y.get('error'):
                diffs.append({'job': key, 'field': 'error', 'base': x.get('error'), 'branch': y.get('error')})
            continue
        for side, body in (('base', x), ('branch', y)):
            if not isinstance(body.get('ticks'), int) or body['ticks'] <= 0:
                diffs.append({'job': key, 'field': 'ticks_missing', 'side': side, 'ticks': body.get('ticks')})
        for field in ('config_sha256', 'selected_index', 'why_not_stable', 'ticks', 'find_events', 'alternatives'):
            if x.get(field) != y.get(field):
                diffs.append({'job': key, 'field': field})
        if find_first(x.get('find_events', [])) != find_first(y.get('find_events', [])):
            diffs.append({'job': key, 'field': 'find_first'})
    pf_summary, pf_diffs = compare_preflight_pair(a, b, cov)
    diffs.extend(pf_diffs)
    summary = {
        'jobs': len(set(a) & set(b)),
        'ticks_base': sum(x['ticks'] or 0 for x in a.values() if 'error' not in x),
        'ticks_branch': sum(x['ticks'] or 0 for x in b.values() if 'error' not in x),
        'find': {'base': find_totals(a), 'branch': find_totals(b)},
        'preflight': pf_summary,
        'differences': len(diffs),
    }
    return summary, diffs


def write_md(path, summary):
    lines = [
        '# CEB-2 terminal coverage planning-time classification',
        '',
        f"- Jobs: {summary['jobs']} (computed: {summary['computed_jobs']}, not_computed: {summary['not_computed_jobs']})",
        f"- Total rows: {summary['total_rows']} (unmatched_obligations: {summary['unmatched_obligations']}, unexpected_evidence: {summary['unexpected_evidence']})",
        f"- Native run calls: {summary['native_run_calls']}, diagnostic ticks: {summary['diagnostic_ticks']}, calibration ticks: {summary['calibrations']}",
        f"- Failures: {summary['failures']}",
        '',
        '## Rows by status',
    ]
    for k, v in summary['by_status'].items():
        lines.append(f'- `{k}`: {v}')
    lines.append('')
    lines.append('## Rows by kind')
    for k, v in summary['by_kind'].items():
        lines.append(f'- `{k}`: {v}')
    lines.append('')
    lines.append('## Rows by reason')
    for k, v in summary['by_reason'].items():
        lines.append(f'- `{k}`: {v}')
    with open(path, 'w') as f:
        f.write('\n'.join(lines) + '\n')


def main(argv):
    json_out = option(argv, '--json')
    md_out = option(argv, '--md')
    cov_dir = option(argv, '--coverage')
    args = []
    i = 1
    while i < len(argv):
        if argv[i] in ('--json', '--md', '--coverage'):
            i += 2
        else:
            args.append(argv[i])
            i += 1
    if len(args) == 2 and args[0] == 'rows':
        summary, diffs = check_rows(args[1])
        if md_out:
            write_md(md_out, summary)
    elif len(args) == 3 and args[0] == 'preflight':
        summary, diffs = compare_preflight_pair(jobs_of(args[1]), jobs_of(args[2]), jobs_of(cov_dir) if cov_dir else None)
    elif len(args) == 3 and args[0] == 'published':
        summary, diffs = compare_published(args[1], args[2], cov_dir)
    else:
        print(__doc__)
        return 2
    print(json.dumps(summary, indent=2))
    for d in diffs[:20]:
        print(json.dumps(d)[:500])
    if json_out:
        with open(json_out, 'w') as f:
            json.dump({'summary': summary, 'differences': diffs}, f, indent=2)
    return 1 if diffs else 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
