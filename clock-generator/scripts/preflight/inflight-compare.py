#!/usr/bin/env python3
"""The comparison of the in-flight inventory bound rows (CEB-5), outside the generator. It reads only the scan folders that
preflight-scan.sh writes and the bundled game data; of the repository it imports only conservation-compare.py's readers.

  inflight-compare.py rows <inflight scan> <data-filtered.json> [--json f] [--md f]
        the controls of one inflight scan (zero native runs and zero ticks for the rows, the checks and the visits, the
        calibration seen, the config, rule-row and proposal hashes unchanged, no thrown error), every check and visit with the status
        it must have, one row a machine of CEB-3's rows in their order, the classification (awaiting_state, or unknown by
        reason), and each row derived again here from the build without its outside supply and the game data alone: every
        reason, and for a row m, B, the incoming arms and each input's L, feeder capacities, raw and even ceilings
  inflight-compare.py preflight <base scan> <branch scan> [--inflight <scan>] [--json f]
        two obligations scans (or two published scans): job for job, the branch's top-level `preflight` without
        `in_flight_inventory_bound` equals the base's, the base has no such field and the branch always has it; with
        --inflight, a computed field equals the rows of the inflight scan
  inflight-compare.py published <base> <branch> [--json f]
        two published scans: every published field but `preflight` equal, and `preflight` as in the `preflight` mode
Exit 1 on any difference or failed control.
"""
import importlib.util
import json
import math
import os
import sys
from collections import Counter

FIELD = 'in_flight_inventory_bound'
REASONS = ['missing_or_unknown_prototype', 'not_fixed_recipe', 'not_electric', 'unknown_recipe',
           'non_integer_ingredient_amount', 'no_solid_inputs', 'unsupported_output', 'places_own_results', 'invalid_threshold',
           'unaccounted_drill_source', 'unaccounted_direct_placement',
           'spoiling_ingredient', 'spoiled_hand_feeder', 'self_ingredient',
           'missing_feeder', 'ambiguous_feeder_identity', 'unsupported_feeder_source', 'unsupported_feeder_filter',
           'unverified_feeder_hand', 'conflicting_research_hand_size', 'explicit_hand_above_capacity', 'internal_error']
DETERMINISTIC_RESULT_FIELDS = {'type', 'name', 'amount', 'item', 'ignored_by_stats', 'ignored_by_productivity',
                               'show_details_in_recipe_tooltip', 'reset_freshness_on_craft', 'percent_spoiled'}
DEFAULT_ENERGY_REQUIRED = 0.5

_spec = importlib.util.spec_from_file_location('conservation_compare', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'conservation-compare.py'))
cc = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(cc)
jobs_of, canon, option, Data, items_of, machines_in_order = cc.jobs_of, cc.canon, cc.option, cc.Data, cc.items_of, cc.machines_in_order


def ref(x):
    """An item as (name, quality); the config writes an item as a name and a quality"""
    return (x['name'], x.get('quality', 'normal'))


def carried(arm, config, data, accepted, quality_of_machine):
    """What a feeder carries into its machine, by the rule of carriedItems: a belt pickup carries what its lanes give
    (cut to its whitelist, else to what the machine takes, less a blacklist); any other source carries its filter list as
    written, else what the machine takes of what the source gives"""
    filters = [ref(f) for f in arm.get('filters') or []]
    mode = arm.get('filter_mode', 'whitelist')
    src = arm['source']
    if src['type'] == 'belt':
        belt = next((b for b in config['belts'] if b['id'] == src['id']), None)
        given = {ref(lane['ingredient']) for lane in (belt or {}).get('lanes', []) if lane.get('ingredient')}
        if mode == 'blacklist':
            return (set(accepted) & given) - set(filters)
        if filters:
            return set(filters) & given
        return set(accepted) & given
    if filters:
        return set(filters)
    if src['type'] == 'machine':
        other = [m for m in config['machines'] if m['id'] == src['id']]
        recipe = data.d['recipe'].get(other[-1]['recipe']['name'], {}) if other else {}
        q = quality_of_machine(other[-1]) if other else 'normal'
        given = {(r['name'], q) for r in items_of(recipe, 'results') if r['type'] == 'item'}
    elif src['type'] == 'chest':
        chest = next((c for c in config.get('chests') or [] if c['id'] == src['id']), None)
        item_filter = (chest or {}).get('item_filter')
        if isinstance(item_filter, list):
            given = {ref(f['item_name']) for f in item_filter} or set(accepted)
        elif isinstance(item_filter, dict):
            given = {ref(item_filter)}
        else:
            given = set(accepted)
    else:
        given = set(accepted)
    return set(accepted) & given


def spoils_into(data, held, target):
    """The spoil walk from a held item to an ingredient, by name, bounded and cycle-safe (Data.spoils_into)"""
    return data.spoils_into(held[0], target[0])


def derive(machine, config, data):
    """The row of a machine, derived again from the stripped build and the game data"""
    reasons, facts = set(), {}

    def note(reason, fact):
        reasons.add(reason)
        facts.setdefault(reason, [])
        if fact not in facts[reason]:
            facts[reason].append(fact)
    d = data.d
    mid = machine['id']
    proto_name = machine.get('prototype')
    proto = d['crafting_machine'].get(proto_name) if proto_name is not None else None
    if proto is None:
        note('missing_or_unknown_prototype', f"prototype {proto_name!r} is not a crafting machine in the data")
    else:
        if proto['type'] != 'assembling-machine':
            note('not_fixed_recipe', f"{proto_name} is a {proto['type']}")
        if proto['energy_source'].get('type') != 'electric':
            note('not_electric', f"{proto_name} energy source {proto['energy_source'].get('type')}")
    q = machine['recipe'].get('quality', 'normal')
    recipe = d['recipe'].get(machine['recipe']['name'])
    solids, main, energy = None, None, None
    if recipe is None:
        note('unknown_recipe', f"recipe {machine['recipe']['name']} is not in the data")
    else:
        solids = [((i['name'], q), i['amount']) for i in items_of(recipe, 'ingredients') if i['type'] == 'item']
        if len({n for n, _ in solids}) != len(solids) or any(not isinstance(a, int) or isinstance(a, bool) or a <= 0 for _, a in solids):
            note('non_integer_ingredient_amount', f"item ingredients {solids}")
        if not solids:
            note('no_solid_inputs', 'ingredients ' + ' '.join(i['name'] + ':' + i['type'] for i in items_of(recipe, 'ingredients')))
        results = items_of(recipe, 'results')
        items, fluids = [r for r in results if r['type'] == 'item'], [r for r in results if r['type'] != 'item']
        r0 = items[0] if len(items) == 1 else None
        if (r0 is None or fluids or not isinstance(r0.get('amount'), int) or isinstance(r0.get('amount'), bool) or r0['amount'] <= 0
                or set(r0) - DETERMINISTIC_RESULT_FIELDS):
            note('unsupported_output', 'results ' + json.dumps(results))
        else:
            main = ((r0['name'], q), r0['amount'])
        energy = recipe.get('energy_required', DEFAULT_ENERGY_REQUIRED)
        made = {(r['name'], q) for r in items}
        if made & {n for n, _ in solids}:
            note('self_ingredient', f"recipe makes ingredient {sorted(n for n, _ in made & {n for n, _ in solids})}")
    if proto is not None and proto.get('vector_to_place_result') is not None:
        note('places_own_results', f"{proto_name} has vector_to_place_result {proto['vector_to_place_result']}")
    if machine.get('result_target') is not None:
        note('places_own_results', f"result_target {machine['result_target']}")
    threshold = None
    if solids and 'non_integer_ingredient_amount' not in reasons:
        speed = machine.get('crafting_speed')
        if not (isinstance(speed, (int, float)) and math.isfinite(speed) and speed > 0 and energy and energy > 0):
            note('invalid_threshold', f"crafting_speed {speed}, energy_required {energy}")
        else:
            m = min(100, max(2, math.ceil(1.166 / (energy / speed)) + 1))
            limits = [math.ceil(a * m) for _, a in solids]
            threshold = {'ratio': 1.166 / (energy / speed), 'm': m, 'limits': limits, 'B': m * main[1] if main else None}
    for dr in (config.get('drills') or {}).get('configs', []):
        if dr['target']['type'] == 'machine' and dr['target']['id'] == mid:
            note('unaccounted_drill_source', f"drill {dr.get('id')} targets this machine")
    for other in config['machines']:
        if (other.get('result_target') or {}).get('type') == 'machine' and other['result_target']['id'] == mid:
            note('unaccounted_direct_placement', f"machine {other['id']} places its results here")
    for n, _ in (solids or []):
        if d['item'].get(n[0], {}).get('spoil_ticks') is not None:
            note('spoiling_ingredient', f"{n[0]} spoil_ticks {d['item'][n[0]]['spoil_ticks']}")
    ids = [arm.get('id', index + 1) for index, arm in enumerate(config['inserters'])]
    arms = [(arm, ids[index]) for index, arm in enumerate(config['inserters']) if arm['sink']['type'] == 'machine' and arm['sink']['id'] == mid]
    inputs = []
    if solids and 'non_integer_ingredient_amount' not in reasons:
        burner = proto is not None and proto['energy_source'].get('type') == 'burner'
        fuels = set()
        if burner:
            cats = proto['energy_source'].get('fuel_categories') or ['chemical']
            fuels = {(n, 'normal') for n in data.burner_fuels(cats)}
        solid_set = {n for n, _ in solids}
        accepted = solid_set | fuels
        is_fuel = (lambda x: burner and 'fuel_value' in data.fields(x[0]))
        research = (config.get('research') or {}).get('bonuses')
        data_research = d['inserter_research']
        feeders = []
        for arm, aid in arms:
            items = carried(arm, config, data, accepted, lambda other: other['recipe'].get('quality', 'normal'))
            if ids.count(aid) > 1:
                note('ambiguous_feeder_identity', f"inserter id {aid} named {ids.count(aid)} times")
            if arm['source']['type'] not in ('belt', 'machine'):
                note('unsupported_feeder_source', f"inserter {aid} source {arm['source']['type']}")
            filters = [ref(f) for f in arm.get('filters') or []]
            if arm['source']['type'] != 'belt' and (arm.get('filter_mode') == 'blacklist' or any(f not in solid_set and not is_fuel(f) for f in filters)):
                note('unsupported_feeder_filter', f"inserter {aid} from a {arm['source']['type']}: {arm.get('filter_mode', 'whitelist')} {filters}")
            odd = sorted(x for x in items if x not in solid_set and not is_fuel(x))
            if odd:
                note('unsupported_feeder_filter', f"inserter {aid} carries {odd}, not an ingredient")
            for held in sorted(items):
                for n, _ in solids:
                    if spoils_into(data, held, n):
                        note('spoiled_hand_feeder', f"inserter {aid} carries {held[0]}, which spoils into {n[0]}")
            pname = arm.get('prototype', 'stack-inserter')
            p = d['inserter'].get(pname)
            fact = None
            if p is None or p['energy_source']['type'] == 'burner':
                note('unverified_feeder_hand', f"inserter {aid} prototype {pname}")
            else:
                bulk = p.get('bulk') is True
                bonus = p.get('stack_size_bonus') or 0
                drb = data_research['bulk_inserter_capacity_bonus'] if bulk else data_research['inserter_stack_size_bonus']
                full = 1 + bonus + drb
                explicit = arm.get('stack_size')
                if research is not None:
                    stated = research['bulk_inserter_capacity_bonus'] if bulk else research['inserter_stack_size_bonus']
                    if explicit is None and stated != drb:
                        note('conflicting_research_hand_size', f"inserter {aid} {pname}: stated bonus {stated}, full research {drb}")
                    if explicit is not None and min(255, 1 + bonus + stated) < explicit:
                        note('conflicting_research_hand_size', f"inserter {aid} {pname}: stack_size {explicit} above stated capacity {1 + bonus + stated}")
                if explicit is not None and explicit > full:
                    note('explicit_hand_above_capacity', f"inserter {aid} stack_size {explicit} above full capacity {full}")
                fact = {'full': full, 'explicit': explicit, 'waits': p.get('wait_for_full_hand') is True}
            feeders.append({'id': aid, 'prototype': pname, 'items': [x for x in items if x in solid_set], 'fact': fact})
        for index, (n, amount) in enumerate(solids):
            carriers = [f for f in feeders if n in f['items']]
            if not carriers:
                note('missing_feeder', f"no inserter into this machine carries {n[0]}")
                continue
            if any(f['fact'] is None for f in carriers) or threshold is None:
                continue
            stack = d['item'][n[0]]['stack_size']
            caps = [min(f['fact']['explicit'] if f['fact']['explicit'] is not None else f['fact']['full'], f['fact']['full'], stack) for f in carriers]
            L = threshold['limits'][index]
            total = sum(caps)
            refusals = []
            if amount % 2:
                refusals.append('odd_use')
            if any(c % 2 for c in caps):
                refusals.append('odd_capacity')
            if any(not f['fact']['waits'] for f in carriers):
                refusals.append('partial_hand_feeder')
            even_below = L - 2 if L % 2 == 0 else L - 1
            inputs.append({'item': n[0], 'per_craft': amount, 'limit': L, 'feeders': [[f['id'], c, f['prototype']] for f, c in zip(carriers, caps)],
                           'raw': str(L - 1 + total), 'even': str(even_below + total) if not refusals else refusals})
    ordered = [r for r in REASONS if r in reasons]
    return {'reasons': ordered, 'facts': {r: facts[r] for r in ordered}, 'inputs': inputs,
            'm': threshold['m'] if threshold else None, 'B': threshold['B'] if threshold else None,
            'arms': sorted(set(aid for _, aid in arms))}


def module_view(row):
    return {'inputs': [{'item': i['item']['name'], 'per_craft': i['per_craft'], 'limit': i['limit'],
                        'feeders': [[f['inserter_id'], f['capacity'], f['prototype']] for f in i['feeders']], 'raw': i['raw_ceiling'],
                        'even': i['even']['ceiling'] if i['even']['eligible'] else i['even']['refusals']} for i in row['inputs']],
            'm': row['overload_multiplier'], 'B': row['output_threshold'], 'arms': row['incoming_arm_ids']}


def rows(scan, data_file, argv):
    data = Data(data_file)
    jobs = jobs_of(scan)
    with open(os.path.join(scan, '_jobs.json')) as f:
        listed = json.load(f)
    failures, table, mismatches = [], [], []
    by_status, by_reason, by_reason_jobs = Counter(), Counter(), {}
    checks, visits, even = Counter(), Counter(), Counter()
    if sorted(listed) != sorted(jobs):
        failures.append({'control': 'jobs', 'listed': len(listed), 'written': len(jobs)})
    for key, body in sorted(jobs.items()):
        if 'error' in body:
            failures.append({'job': key, 'control': 'thrown', 'error': body['error']})
            continue
        for name in ('derive', 'check', 'visit'):
            n = body['native'][name]
            if n['native_run_calls'] != 0 or n['ledger_rows'] != []:
                failures.append({'job': key, 'control': f'{name}: native runs or ticks', 'native': n['native_run_calls'], 'ledger': n['ledger_rows']})
        if body['calibration_ticks'] != 17:
            failures.append({'job': key, 'control': 'calibration', 'ticks': body['calibration_ticks']})
        h = body['hashes']
        if h['normalized_before'] != h['normalized_after'] or h['proposals_before'] != h['proposals_after'] or h['rows_before'] != h['rows_after']:
            failures.append({'job': key, 'control': 'hash'})
        result, conservation = body['in_flight'], body['conservation']
        if result['status'] != 'computed':
            failures.append({'job': key, 'control': 'not computed', 'reason': result.get('reason')})
            continue
        for check in body['checks']:
            checks[f"{check['expected']}:{check['result']['status']}"] += 1
            if check['result']['status'] != check['expected']:
                failures.append({'job': key, 'control': 'check status', 'check': check})
            if 'even ceiling' in check['what']:
                even[check['result']['status']] += 1
        for visit in body['visits']:
            visits[f"{visit['expected']}:{visit['result']['status']}"] += 1
            if visit['result']['status'] != visit['expected']:
                failures.append({'job': key, 'control': 'visit status', 'visit': visit})
        ceb3 = [r['machine_id'] for r in conservation['machines']] if conservation['status'] == 'computed' else None
        if ceb3 != [r['machine_id'] for r in result['machines']]:
            failures.append({'job': key, 'control': "one row a CEB-3 machine, in CEB-3's order"})
        config = body['stripped']
        expected = machines_in_order(config)
        if [m['id'] for m in expected] != [r['machine_id'] for r in result['machines']]:
            failures.append({'job': key, 'control': 'one row a machine, in order'})
        for machine, row in zip(expected, result['machines']):
            label = f"M{row['machine_id']} {row['recipe']['name']} ({row.get('prototype', '-')})"
            by_status[row['status']] += 1
            if row['status'] == 'unknown':
                if not row['reasons'] or any(r not in REASONS for r in row['reasons']) or 'internal_error' in row['reasons']:
                    failures.append({'job': key, 'control': 'unexplained exclusion', 'row': row})
                for r in row['reasons']:
                    by_reason[r] += 1
                    by_reason_jobs.setdefault(r, set()).add(key)
            ours = derive(machine, config, data)
            if ours['reasons'] != row.get('reasons', []):
                mismatches.append({'job': key, 'machine': row['machine_id'], 'field': 'reasons', 'module': row.get('reasons', []), 'derived': ours['reasons'], 'facts': ours['facts']})
            if row['status'] == 'awaiting_state':
                got = module_view(row)
                mine = {k: ours[k] for k in ('inputs', 'm', 'B', 'arms')}
                if got != mine:
                    mismatches.append({'job': key, 'machine': row['machine_id'], 'field': 'row', 'module': got, 'derived': mine})
                if row['premises']['independent_per_copy'] != (config['setpoint']['copies'] > 1):
                    mismatches.append({'job': key, 'machine': row['machine_id'], 'field': 'independent_per_copy'})
            table.append({'job': key, 'machine': label, 'status': row['status'],
                          'detail': (f"m {row['overload_multiplier']}, B {row['output_threshold']}; "
                                     + ', '.join(f"{i['item']['name']} L={i['limit']} H={'+'.join(str(f['capacity']) for f in i['feeders'])} raw={i['raw_ceiling']}"
                                                 + (f" even={i['even']['ceiling']}" if i['even']['eligible'] else '') for i in row['inputs']))
                          if row['status'] == 'awaiting_state' else ', '.join(row['reasons']),
                          'facts': '' if row['status'] == 'awaiting_state' else '; '.join(f"{r}: {' / '.join(ours['facts'].get(r, ['NOT DERIVED']))}" for r in row['reasons'])})
    summary = {
        'jobs': len(jobs), 'machines': sum(by_status.values()), 'by_status': dict(by_status),
        'by_reason': {r: {'machines': by_reason[r], 'jobs': len(by_reason_jobs[r])} for r in REASONS if r in by_reason},
        'checks': dict(checks), 'even_checks': dict(even), 'visits': dict(visits), 'failures': failures, 'mismatches': mismatches,
    }
    print(json.dumps({k: v for k, v in summary.items() if k not in ('failures', 'mismatches')}, indent=1))
    print(f'failures: {len(failures)}; mismatches with the derivation here: {len(mismatches)}')
    for item in (failures + mismatches)[:12]:
        print(json.dumps(item)[:400])
    out = option(argv, '--json')
    if out:
        with open(out, 'w') as f:
            json.dump({**summary, 'table': table}, f, indent=1)
    md = option(argv, '--md')
    if md:
        with open(md, 'w') as f:
            f.write('| Job | Machine | Status | Bound or reasons | Fact behind each reason (derived here from the build and the game data) |\n|---|---|---|---|---|\n')
            for row in table:
                f.write(f"| {row['job']} | {row['machine']} | {row['status']} | {row['detail']} | {row['facts']} |\n")
    return 1 if failures or mismatches else 0


def preflight_diffs(base, branch, scan=None):
    diffs = []
    if sorted(base) != sorted(branch):
        diffs.append({'field': 'jobs', 'only_base': sorted(set(base) - set(branch)), 'only_branch': sorted(set(branch) - set(base))})
    inflight = jobs_of(scan) if scan else None
    for key in sorted(set(base) & set(branch)):
        x, y = base[key], branch[key]
        if ('preflight' in x) != ('preflight' in y):
            diffs.append({'job': key, 'field': 'preflight presence'})
            continue
        if 'preflight' not in x:
            continue
        if FIELD in x['preflight']:
            diffs.append({'job': key, 'field': f'base has {FIELD}'})
        if FIELD not in y['preflight']:
            diffs.append({'job': key, 'field': f'branch lacks {FIELD}'})
            continue
        rest = {k: v for k, v in y['preflight'].items() if k != FIELD}
        if canon(rest) != canon(x['preflight']):
            diffs.append({'job': key, 'field': 'preflight without the field'})
        got = y['preflight'][FIELD]
        if inflight is not None and got['status'] == 'computed' and canon(got) != canon(inflight.get(key, {}).get('in_flight')):
            diffs.append({'job': key, 'field': f'{FIELD} against the inflight scan'})
    return diffs


def status_counts(branch):
    return dict(Counter(b['preflight'][FIELD]['status'] + ('' if b['preflight'][FIELD]['status'] == 'computed' else ':' + b['preflight'][FIELD]['reason'])
                        for b in branch.values() if FIELD in b.get('preflight', {})))


def write(summary, argv):
    print(json.dumps(summary, indent=1)[:4000])
    out = option(argv, '--json')
    if out:
        with open(out, 'w') as f:
            json.dump(summary, f, indent=1)
    return 1 if summary['differences'] else 0


def preflight(base_dir, branch_dir, argv):
    base, branch = jobs_of(base_dir), jobs_of(branch_dir)
    diffs = preflight_diffs(base, branch, option(argv, '--inflight'))
    return write({'jobs_base': len(base), 'jobs_branch': len(branch), 'field_by_status': status_counts(branch), 'differences': diffs}, argv)


def published(base_dir, branch_dir, argv):
    base, branch = jobs_of(base_dir), jobs_of(branch_dir)
    diffs = preflight_diffs(base, branch)
    fields = Counter()
    for key in sorted(set(base) & set(branch)):
        x, y = base[key], branch[key]
        for name in sorted((set(x) | set(y)) - {'preflight', 'seconds', 'mode', 'key'}):
            fields[name] += 1
            if canon(x.get(name)) != canon(y.get(name)):
                diffs.append({'job': key, 'field': name})
    return write({'jobs_base': len(base), 'jobs_branch': len(branch), 'field_by_status': status_counts(branch), 'fields_compared': dict(fields),
                  'find_events': {'base': sum(len(b.get('find_events') or []) for b in base.values()),
                                  'branch': sum(len(b.get('find_events') or []) for b in branch.values())},
                  'ticks': {'base': sum(b.get('ticks') or 0 for b in base.values()), 'branch': sum(b.get('ticks') or 0 for b in branch.values())},
                  'differences': diffs}, argv)


def main(argv):
    if len(argv) >= 4 and argv[1] == 'rows':
        return rows(argv[2], argv[3], argv)
    if len(argv) >= 4 and argv[1] == 'preflight':
        return preflight(argv[2], argv[3], argv)
    if len(argv) >= 4 and argv[1] == 'published':
        return published(argv[2], argv[3], argv)
    print(__doc__)
    return 2


if __name__ == '__main__':
    sys.exit(main(sys.argv))
