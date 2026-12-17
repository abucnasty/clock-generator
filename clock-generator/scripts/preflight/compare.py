#!/usr/bin/env python3
"""The comparison of the verification preflight (CEB-1), outside the generator. It reads only the scan folders that
preflight-scan.sh writes (the preflight result, and the published fields of each generated job) and joins them by job key
and by Watson's lane key (belt/lane); a field the published results do not carry is not guessed.

  compare.py obligations <scan>                   the controls of one obligations scan: zero native runs and zero ticks
                                                  for every job, the calibration seen, hashes unchanged, the same result
                                                  from the submitted and the normalized config, no internal error
  compare.py plans <scan> <plans.json> [--json f] the obligations against Watson's plans.json, row for row, and the
                                                  structural-gap and requirement counts; a job on one side only, or any
                                                  `supported` requirement, fails
  compare.py published <base> <branch> [--obligations <scan>] [--json f]
                                                  the published fields of two generations of the jobs (preflight-scan.sh
                                                  published): selected index, every alternative's id, clock identity,
                                                  windows and checked_lanes, the ticks and the ordered native Find events
                                                  with each job's first confirmation or exhaustion and its Find ticks, job
                                                  by job; with --obligations, the branch's top-level `preflight` against the
                                                  isolated call
Exit 1 on any difference or failed control.
"""
import hashlib
import json
import os
import sys
from collections import Counter


def jobs_of(folder):
    out = {}
    for name in sorted(os.listdir(folder)):
        if name.endswith('.json') and not name.startswith(('_', '.')):
            with open(os.path.join(folder, name)) as f:
                body = json.load(f)
            out[body['key']] = body
    return out


def canon(x):
    return json.dumps(x, sort_keys=True, separators=(',', ':'))


def method_of(obligation):
    code = obligation['requirements'][0]['code']
    return 'unknown' if code == 'unresolved_lane' else code


def key_of(row):
    return f"{row['belt_id']}/{row['lane']}"


def watson_view(preflight):
    """The preflight in the shape of Watson's plans.json rows (plan.cjs describe), from its own fields only"""
    scopes = [s for s in preflight['scopes'] if 'checks' in s]
    obligations = []
    for o in preflight['obligations']:
        k = key_of(o)
        row = {'k': k, 'role': o['role'], 'item': o['item'], 'method': method_of(o), 'step': o.get('assumed_step_tiles'),
               'takers': o.get('takers'), 'droppers': o['droppers'], 'transfers': o.get('transfers'),
               'members': [[s['reading'], s['layout'], s['copy'], s['partial'], c['taker_ids'], c['modelled_positions'], c['why']]
                           for s in scopes for c in s['checks'] if key_of(c) == k],
               'outside': o.get('outside_feeder_ids')}
        obligations.append(row)
    graph = preflight['terminals'] if isinstance(preflight['terminals'], list) else preflight['terminals']
    return {'status': preflight['status'], 'copies': preflight['copies'], 'obligations': obligations, 'graph': graph}


def scopes_view(scopes):
    drop = {'source', 'scope_id'}
    return [{k: ([{ck: cv for ck, cv in c.items() if ck != 'requirements'} for c in v] if k == 'checks' else v)
             for k, v in s.items() if k not in drop} for s in scopes]


FIELDS = ['role', 'item', 'method', 'step', 'takers', 'droppers', 'transfers', 'members', 'outside']


def plans(scan, plans_file):
    ours = jobs_of(scan)
    with open(plans_file) as f:
        theirs = {p['key']: p for p in json.load(f)['result']}
    diffs, missing = [], sorted(set(theirs) ^ set(ours))
    gaps, requirement_codes, assumed = [], Counter(), []
    for key in sorted(set(theirs) & set(ours)):
        p = ours[key]['preflight']
        if 'obligations' not in p:
            diffs.append({'job': key, 'field': 'status', 'watson': theirs[key]['status'], 'ours': p})
            continue
        view, w = watson_view(p), theirs[key]
        if view['status'] != w['status']:
            diffs.append({'job': key, 'field': 'status', 'watson': w['status'], 'ours': view['status']})
        if view['copies'] != w['copies']:
            diffs.append({'job': key, 'field': 'copies', 'watson': w['copies'], 'ours': view['copies']})
        a, b = {o['k']: o for o in w['obligations']}, {o['k']: o for o in view['obligations']}
        if list(a) != list(b):
            diffs.append({'job': key, 'field': 'lanes', 'watson': list(a), 'ours': list(b)})
        for k in a.keys() & b.keys():
            for field in FIELDS:
                if canon(a[k].get(field)) != canon(b[k].get(field)):
                    diffs.append({'job': key, 'lane': k, 'field': field, 'watson': a[k].get(field), 'ours': b[k].get(field)})
        if canon(w['graph']) != canon(view['graph']):
            diffs.append({'job': key, 'field': 'graph', 'watson': w['graph'], 'ours': view['graph']})
        # the scopes directly, as plans.json lists them: every field but `source` and `scope_id` (Watson's hashes of his
        # source rows), and each check without `requirements` (ours only; its classes are compared through `method`)
        if canon(scopes_view(w['scopes'])) != canon(scopes_view(p['scopes'])):
            diffs.append({'job': key, 'field': 'scopes', 'watson': scopes_view(w['scopes']), 'ours': scopes_view(p['scopes'])})
        for o in p['obligations']:
            for r in o['requirements']:
                requirement_codes[f"{r['class']}:{r['code']}"] += 1
            if o['structural_gap']:
                gaps.append([key, key_of(o), [r['code'] for r in o['requirements']]])
            elif any(r['code'] == 'within_copy_order_assumed' for r in o['requirements']):
                assumed.append([key, key_of(o)])
    summary = {'jobs': len(set(theirs) & set(ours)), 'missing_jobs': missing, 'differences': len(diffs),
               'structural_gap_jobs': len({g[0] for g in gaps}), 'structural_gap_lanes': len(gaps), 'structural_gaps': gaps,
               'within_copy_order_assumed_lanes': len(assumed), 'within_copy_order_assumed_jobs': len({a[0] for a in assumed}),
               'obligations': sum(len(ours[k]['preflight'].get('obligations', [])) for k in ours),
               'scopes': sum(len(ours[k]['preflight'].get('scopes', [])) for k in ours),
               'graph_terminals': sum(len(ours[k]['preflight'].get('terminals', [])) for k in ours),
               'requirements': dict(sorted(requirement_codes.items())),
               'supported': sum(n for code, n in requirement_codes.items() if code.startswith('supported:'))}
    return summary, diffs


def obligations(scan):
    ours = jobs_of(scan)
    failures = []
    totals = Counter()
    for key, body in ours.items():
        if 'error' in body:
            failures.append([key, 'error', body['error']])
            continue
        h = body['hashes']
        if h['submitted_before'] != h['submitted_after'] or h['normalized_before'] != h['normalized_after']:
            failures.append([key, 'input_mutated', h])
        if body['calibration_ticks'] != 17:
            failures.append([key, 'calibration', body['calibration_ticks']])
        for side in ('submitted', 'normalized'):
            n = body['native'][side]
            if n['native_run_calls'] != 0 or n['ledger_rows']:
                failures.append([key, f'{side}_native', n['native_run_calls'], n['ledger_rows']])
            totals[f'{side}_geometry_queries'] += n['geometry_queries']
            totals[f'{side}_native_run_calls'] += n['native_run_calls']
            totals[f'{side}_ticks'] += sum(r['ticks'] for r in n['ledger_rows'])
        if not body['same_on_normalized']:
            failures.append([key, 'normalized_differs'])
        p = body['preflight']
        if p.get('reason') == 'internal_error':
            failures.append([key, 'internal_error', p])
        totals[p['status']] += 1
    return {'jobs': len(ours), 'failures': len(failures), 'totals': dict(totals)}, failures


def find_first(events):
    """A job's native Find outcome from its ordered find_* events: the first confirmation (its clock, windows, the clocks
    examined up to it and its ticks, `ticksSoFar` when it was confirmed), an exhaustion (clocks examined, none confirmed),
    or none (no clock examined)"""
    examined = 0
    for e in events:
        if e.get('event') == 'find_examined':
            examined += 1
        elif e.get('event') == 'find_confirmed':
            return {'outcome': 'confirmed', 'clock': e.get('clock'), 'windows': e.get('windows'), 'examined': examined, 'ticks': e.get('ticks')}
    return {'outcome': 'exhausted', 'examined': examined} if examined else {'outcome': 'none'}


def find_totals(jobs):
    totals = Counter({'find_examined': 0, 'find_confirmed': 0, 'jobs_examined': 0, 'confirmed_jobs': 0, 'exhausted_jobs': 0, 'find_ticks': 0})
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


def published(base, branch, scan=None):
    a, b = jobs_of(base), jobs_of(branch)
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
        for field in ('config_sha256', 'selected_index', 'why_not_stable', 'ticks', 'find_events'):
            if canon(x[field]) != canon(y[field]):
                diffs.append({'job': key, 'field': field, 'base': x[field], 'branch': y[field]})
        first_x, first_y = find_first(x['find_events']), find_first(y['find_events'])
        if canon(first_x) != canon(first_y):
            diffs.append({'job': key, 'field': 'find_first', 'base': first_x, 'branch': first_y})
        strip = lambda alts: [{k: v for k, v in alt.items() if k != 'checked_lanes'} for alt in alts]
        if canon(strip(x['alternatives'])) != canon(strip(y['alternatives'])):
            diffs.append({'job': key, 'field': 'alternatives', 'base': strip(x['alternatives']), 'branch': strip(y['alternatives'])})
        if 'preflight' in x:
            diffs.append({'job': key, 'field': 'base_has_preflight'})
        if scan is not None:
            isolated = scan.get(key, {}).get('preflight')
            if canon(y.get('preflight')) != canon(isolated):
                diffs.append({'job': key, 'field': 'preflight_vs_isolated'})
    joins = join_checked_lanes(b)
    diffs.extend({'job': j, 'field': 'checked_lane_without_obligation', 'alternative': alt, 'lane': lane}
                 for j, alt, lane in joins.pop('unexplained'))
    totals = {'jobs': len(set(a) & set(b)), 'checked_lanes_join': joins,
              'ticks_base': sum(x['ticks'] or 0 for x in a.values() if 'error' not in x),
              'ticks_branch': sum(x['ticks'] or 0 for x in b.values() if 'error' not in x),
              'find_events_base': sum(len(x.get('find_events', [])) for x in a.values()),
              'find_events_branch': sum(len(x.get('find_events', [])) for x in b.values()),
              'find': {'base': find_totals(a), 'branch': find_totals(b)},
              'checked_lane_rows': sum(len((alt.get('checked_lanes') or {}).get('rows', [])) for x in b.values() for alt in x.get('alternatives', [])),
              'branch_preflight_fields': sum(1 for x in b.values() if 'preflight' in x),
              'differences': len(diffs)}
    return totals, diffs


def join_checked_lanes(jobs):
    """Each published checked_lanes row of the branch joined to the obligation of its lane (belt/lane) in the same
    generation's top-level preflight, or to one of its graph terminals (an output-line lane). A row with neither is
    unexplained. The judged configuration of a row is not
    published, so a row's step cannot be checked from these fields: every joined row is counted `step_unknown`."""
    by_state, unexplained, joined, to_terminal, null_calls, alternatives = Counter(), [], 0, 0, 0, 0
    for key, body in jobs.items():
        lanes = {key_of(o) for o in (body.get('preflight') or {}).get('obligations', [])}
        terminals = {key_of(t) for t in (body.get('preflight') or {}).get('terminals', [])}
        for alt in body.get('alternatives', []):
            alternatives += 1
            checked = alt.get('checked_lanes')
            if checked is None:
                null_calls += 1
                continue
            for row in checked.get('rows', []):
                k = key_of(row)
                if k in lanes or k in terminals:
                    joined += 1
                    to_terminal += k not in lanes
                    state = row['state']
                    by_state[state['kind'] + (':' + state['reason']['code'] if 'reason' in state else '')] += 1
                else:
                    unexplained.append((key, alt['id'], k))
    return {'alternatives': alternatives, 'null_checked_lanes': null_calls, 'joined_rows': joined,
            'joined_to_obligation': joined - to_terminal, 'joined_to_graph_terminal': to_terminal,
            'step_unknown': joined, 'by_state': dict(sorted(by_state.items())), 'unexplained_count': len(unexplained),
            'unexplained': unexplained}


def main(argv):
    out = None
    if '--json' in argv:
        i = argv.index('--json')
        out = argv[i + 1]
        argv = argv[:i] + argv[i + 2:]
    if argv[:1] == ['obligations'] and len(argv) == 2:
        summary, diffs = obligations(argv[1])
    elif argv[:1] == ['plans'] and len(argv) == 3:
        summary, diffs = plans(argv[1], argv[2])
    elif argv[:1] == ['published'] and len(argv) in (3, 5):
        scan = jobs_of(argv[4]) if len(argv) == 5 and argv[3] == '--obligations' else None
        summary, diffs = published(argv[1], argv[2], scan)
    else:
        print(__doc__)
        return 2
    print(json.dumps(summary, indent=1))
    for d in diffs[:20]:
        print(json.dumps(d)[:600])
    if out:
        with open(out, 'w') as f:
            json.dump({'summary': summary, 'differences': diffs}, f, indent=1)
    # a job on one side only, or any supported requirement (CEB-1 emits none), fails as a difference does
    return 1 if diffs or summary.get('missing_jobs') or summary.get('supported') else 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
