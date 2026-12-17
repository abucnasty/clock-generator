#!/usr/bin/env python3
"""The comparison of the solid-input conservation rows (CEB-3), outside the generator. It reads only the scan folders that
preflight-scan.sh writes and the bundled game data; it imports nothing of the generator.

  conservation-compare.py rows <conservation scan> <data-filtered.json> [--json f] [--md f]
        the controls of one conservation scan (zero native runs and zero ticks for both functions, the calibration seen,
        the hash unchanged, no thrown error), the classification of every machine (awaiting_state, or unknown by reason),
        and each row derived again here from the build without its outside supply and the game data alone: every reason,
        and for a rule each ingredient's amount and modulus and the period, must agree
  conservation-compare.py preflight <base scan> <branch scan> [--conservation <scan>] [--json f]
        two obligations scans (or two published scans): job for job, the branch's top-level `preflight` without
        `solid_input_conservation` equals the base's, the base has no such field and the branch always has it; with
        --conservation, a computed field equals the rows of the conservation scan
  conservation-compare.py published <base> <branch> [--json f]
        two published scans: every published field but `preflight` equal, and `preflight` as in the `preflight` mode
Exit 1 on any difference or failed control.
"""
import json
import math
import os
import sys
from collections import Counter

FIELD = 'solid_input_conservation'
REASONS = ['missing_or_unknown_prototype', 'not_fixed_recipe', 'unknown_recipe', 'non_integer_ingredient_amount',
           'no_solid_inputs', 'unaccounted_drill_source', 'unaccounted_direct_placement', 'fuel_overlaps_ingredient',
           'spoiling_ingredient', 'self_ingredient', 'missing_feeder', 'unverified_feeder_hand',
           'conflicting_research_hand_size', 'explicit_hand_above_capacity', 'variable_deliveries_unconstrained',
           'internal_error']
SPOIL_WALK_LIMIT = 64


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


def option(argv, name):
    return argv[argv.index(name) + 1] if name in argv else None


class Data:
    def __init__(self, path):
        with open(path) as f:
            self.d = json.load(f)

    def fields(self, name):
        return self.d['item_prototype'].get(name, {})

    def spoils_into(self, held, target):
        seen = {held}
        current = held
        for _ in range(SPOIL_WALK_LIMIT):
            if current not in self.d['item']:
                return True
            nxt = self.fields(current).get('spoil_result')
            if nxt is None:
                return False
            if nxt == target:
                return True
            if nxt in seen:
                return False
            seen.add(nxt)
            current = nxt
        return True

    def burner_fuels(self, categories):
        return {n for n, f in self.d['item_prototype'].items()
                if 'fuel_value' in f and set(f.get('fuel_categories') or []) & set(categories)}


def items_of(recipe, kind):
    parts = recipe.get(kind)
    return parts if isinstance(parts, list) else []


def carried(arm, config, data, accepted):
    """What a feeder can carry into its machine, from its filters or its source, cut to what the machine takes"""
    names = [f['name'] for f in arm.get('filters') or []]
    if names and arm.get('filter_mode', 'whitelist') == 'whitelist':
        source = set(names)
    else:
        src = arm['source']
        if src['type'] == 'belt':
            belt = next((b for b in config['belts'] if b['id'] == src['id']), None)
            source = {lane['ingredient']['name'] for lane in (belt or {}).get('lanes', []) if lane.get('ingredient')}
        elif src['type'] == 'machine':
            other = [m for m in config['machines'] if m['id'] == src['id']]
            recipe = data.d['recipe'].get(other[-1]['recipe']['name'], {}) if other else {}
            source = {r['name'] for r in items_of(recipe, 'results') if r['type'] == 'item'}
        elif src['type'] == 'chest':
            chest = next((c for c in config.get('chests') or [] if c['id'] == src['id']), None)
            # an infinity chest's filters, a logistic chest's one item, else whatever the machine takes
            filters = (chest or {}).get('item_filter')
            if isinstance(filters, list):
                source = {f['item_name']['name'] for f in filters} or set(accepted)
            elif isinstance(filters, dict):
                source = {filters['name']}
            else:
                source = set(accepted)
        else:
            source = set(accepted)
        if names:
            source -= set(names)
    return source & set(accepted)


def derive(machine, config, data):
    """The row of a machine, derived again from the stripped build and the game data"""
    reasons = set()
    facts = {}

    def note(reason, fact):
        reasons.add(reason)
        facts.setdefault(reason, [])
        if fact not in facts[reason]:
            facts[reason].append(fact)
    d = data.d
    proto = d['crafting_machine'].get(machine.get('prototype')) if machine.get('prototype') is not None else None
    if proto is None:
        note('missing_or_unknown_prototype', f"prototype {machine.get('prototype')!r} is not a crafting machine in the data")
    elif proto['type'] != 'assembling-machine':
        note('not_fixed_recipe', f"{machine.get('prototype')} is a {proto['type']}")
    recipe = d['recipe'].get(machine['recipe']['name'])
    solids = None
    if recipe is None:
        note('unknown_recipe', f"recipe {machine['recipe']['name']} is not in the data")
    else:
        solids = [(i['name'], i['amount']) for i in items_of(recipe, 'ingredients') if i['type'] == 'item']
        if len({n for n, _ in solids}) != len(solids) or any(not isinstance(a, int) or a <= 0 for _, a in solids):
            note('non_integer_ingredient_amount', f"item ingredients {solids}")
        if not solids:
            note('no_solid_inputs', 'ingredients ' + ' '.join(i['name'] + ':' + i['type'] for i in items_of(recipe, 'ingredients')))
    fuels = set()
    if proto is not None and proto['energy_source'].get('type') == 'burner' and solids is not None:
        cats = proto['energy_source'].get('fuel_categories') or ['chemical']
        for n, _ in solids:
            if 'fuel_value' in data.fields(n) and set(data.fields(n).get('fuel_categories') or []) & set(cats):
                note('fuel_overlaps_ingredient', f"burner categories {cats}; ingredient {n} is fuel of {sorted(set(data.fields(n).get('fuel_categories') or []) & set(cats))}")
        fuels = data.burner_fuels(cats)
    mid = machine['id']
    for dr in (config.get('drills') or {}).get('configs', []):
        if dr['target']['type'] == 'machine' and dr['target']['id'] == mid:
            note('unaccounted_drill_source', f"drill {dr.get('id')} targets this machine")
    for m in config['machines']:
        if (m.get('result_target') or {}).get('type') == 'machine' and m['result_target']['id'] == mid:
            note('unaccounted_direct_placement', f"machine {m['id']} places its results here")
    for n, _ in (solids or []):
        if (d['item'].get(n, {}).get('spoil_ticks') or 0) > 0:
            note('spoiling_ingredient', f"{n} spoil_ticks {d['item'][n]['spoil_ticks']}")
    if solids is not None:
        made = {r['name'] for r in items_of(recipe, 'results') if r['type'] == 'item'
                and (r.get('amount', 0) > 0 or (r.get('amount_max') or 0) > 0) and r.get('probability', 1) > 0}
        if made & {n for n, _ in solids}:
            note('self_ingredient', f"recipe makes ingredient {sorted(made & {n for n, _ in solids})}")
    ingredients = []
    if solids and 'non_integer_ingredient_amount' not in reasons:
        accepted = {n for n, _ in solids} | fuels
        feeders = []
        for index, arm in enumerate(config['inserters']):
            if arm['sink']['type'] == 'machine' and arm['sink']['id'] == mid:
                feeders.append((arm.get('id', index + 1), arm, carried(arm, config, data, accepted)))
        research = (config.get('research') or {}).get('bonuses')
        data_research = d['inserter_research']
        for name, amount in solids:
            carriers = [f for f in feeders if name in f[2]]
            if not carriers:
                note('missing_feeder', f"no inserter into this machine carries {name}")
                continue
            proven, hands, relax = True, [], []
            stack = d['item'][name]['stack_size']
            for _, arm, _ in carriers:
                p = d['inserter'].get(arm.get('prototype', 'stack-inserter'))
                if p is None or p['energy_source']['type'] == 'burner':
                    note('unverified_feeder_hand', f"inserter {arm.get('id')} prototype {arm.get('prototype', 'stack-inserter')}")
                    proven = False
                    continue
                bulk = p.get('bulk') is True
                bonus = p.get('stack_size_bonus') or 0
                full = 1 + bonus + (data_research['bulk_inserter_capacity_bonus'] if bulk else data_research['inserter_stack_size_bonus'])
                explicit = 'stack_size' in arm
                nominal = arm['stack_size'] if explicit else full
                if research is not None:
                    stated = research['bulk_inserter_capacity_bonus'] if bulk else research['inserter_stack_size_bonus']
                    if not explicit and stated != (data_research['bulk_inserter_capacity_bonus'] if bulk else data_research['inserter_stack_size_bonus']):
                        note('conflicting_research_hand_size', f"inserter {arm.get('id')} {arm.get('prototype', 'stack-inserter')}: stated bonus {stated}, full research {data_research['bulk_inserter_capacity_bonus'] if bulk else data_research['inserter_stack_size_bonus']}")
                    if explicit and min(255, 1 + bonus + stated) < nominal:
                        note('conflicting_research_hand_size', f"inserter {arm.get('id')} {arm.get('prototype', 'stack-inserter')}: stack_size {nominal} above stated capacity {1 + bonus + stated}")
                if explicit and nominal > full:
                    note('explicit_hand_above_capacity', f"inserter {arm.get('id')} stack_size {nominal} above full capacity {full}")
                    proven = False
                    continue
                if p.get('wait_for_full_hand') is not True and 'non_full_hand_feeder' not in relax:
                    relax.append('non_full_hand_feeder')
                hands.append(min(nominal, full, stack))
            for _, arm, items in feeders:
                p = d['inserter'].get(arm.get('prototype', 'stack-inserter'))
                drops = p is None or p.get('enter_drop_mode_if_held_stack_spoiled') is True or p.get('wait_for_full_hand') is not True
                if drops and any(data.spoils_into(x, name) for x in items) and 'spoiled_hand_feeder' not in relax:
                    relax.append('spoiled_hand_feeder')
            if not proven:
                continue
            modulus = 1 if relax else math.gcd(*hands)
            ingredients.append({'item': name, 'per_craft': amount, 'delivery_modulus': modulus, 'relax_reasons': sorted(relax)})
    if ingredients and all(i['delivery_modulus'] == 1 for i in ingredients):
        note('variable_deliveries_unconstrained', 'every derived ingredient relaxed: ' + ', '.join(i['item'] + ' ' + '+'.join(i['relax_reasons']) for i in ingredients))
    period = 1
    for i in ingredients:
        m = i['delivery_modulus'] // math.gcd(i['delivery_modulus'], i['per_craft'])
        period = period * m // math.gcd(period, m)
    ordered = [r for r in REASONS if r in reasons]
    return {'reasons': ordered, 'facts': {r: facts[r] for r in ordered}, 'ingredients': ingredients, 'period': str(period)}


def machines_in_order(config):
    last = {m['id']: m for m in config['machines']}
    seen = []
    for m in config['machines']:
        if m['id'] not in seen:
            seen.append(m['id'])
    return [last[i] for i in seen]


def rows(scan, data_file, argv):
    data = Data(data_file)
    jobs = jobs_of(scan)
    with open(os.path.join(scan, '_jobs.json')) as f:
        listed = json.load(f)
    failures, table, mismatches = [], [], []
    by_status, by_reason, by_reason_jobs = Counter(), Counter(), {}
    checks = Counter()
    if sorted(listed) != sorted(jobs):
        failures.append({'control': 'jobs', 'listed': len(listed), 'written': len(jobs)})
    for key, body in sorted(jobs.items()):
        if 'error' in body:
            failures.append({'job': key, 'control': 'thrown', 'error': body['error']})
            continue
        for name in ('derive', 'check'):
            n = body['native'][name]
            if n['native_run_calls'] != 0 or n['ledger_rows'] != []:
                failures.append({'job': key, 'control': f'{name}: native runs or ticks', 'native': n['native_run_calls'], 'ledger': n['ledger_rows']})
        if body['calibration_ticks'] != 17:
            failures.append({'job': key, 'control': 'calibration', 'ticks': body['calibration_ticks']})
        if body['hashes']['normalized_before'] != body['hashes']['normalized_after']:
            failures.append({'job': key, 'control': 'hash'})
        result = body['conservation']
        if result['status'] != 'computed':
            failures.append({'job': key, 'control': 'not computed', 'reason': result.get('reason')})
            continue
        for check in body['checks']:
            checks[check['result']['status']] += 1
            if check['result']['status'] not in ('ruled_out', 'not_ruled_out'):
                failures.append({'job': key, 'control': 'check of a valid stock is unknown', 'check': check})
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
            theirs_reasons = row.get('reasons', [])
            if ours['reasons'] != theirs_reasons:
                mismatches.append({'job': key, 'machine': row['machine_id'], 'field': 'reasons', 'module': theirs_reasons, 'derived': ours['reasons']})
            if row['status'] == 'awaiting_state':
                got = [{'item': i['item']['name'], 'per_craft': i['per_craft'], 'delivery_modulus': i['delivery_modulus'],
                        'relax_reasons': sorted(i['relax_reasons'])} for i in row['ingredients']]
                if got != ours['ingredients'] or row['lcm_period'] != ours['period']:
                    mismatches.append({'job': key, 'machine': row['machine_id'], 'field': 'rule', 'module': [got, row['lcm_period']], 'derived': [ours['ingredients'], ours['period']]})
                if row['premises']['independent_start_count_per_copy'] != (config['setpoint']['copies'] > 1):
                    mismatches.append({'job': key, 'machine': row['machine_id'], 'field': 'independent_start_count_per_copy'})
            table.append({'job': key, 'machine': label, 'status': row['status'],
                          'detail': (f"period {row['lcm_period']}; " + ', '.join(f"{i['item']['name']} a={i['per_craft']} d={i['delivery_modulus']}" for i in row['ingredients']))
                          if row['status'] == 'awaiting_state' else ', '.join(row['reasons']),
                          'facts': '' if row['status'] == 'awaiting_state' else '; '.join(f"{r}: {' / '.join(ours['facts'].get(r, ['NOT DERIVED']))}" for r in row['reasons'])})
    summary = {
        'jobs': len(jobs), 'machines': sum(by_status.values()), 'by_status': dict(by_status),
        'by_reason': {r: {'machines': by_reason[r], 'jobs': len(by_reason_jobs[r])} for r in REASONS if r in by_reason},
        'checks': dict(checks), 'failures': failures, 'mismatches': mismatches,
    }
    print(json.dumps({k: v for k, v in summary.items() if k not in ('failures', 'mismatches')}, indent=1))
    print(f'failures: {len(failures)}; mismatches with the derivation here: {len(mismatches)}')
    for item in (failures + mismatches)[:20]:
        print(json.dumps(item)[:400])
    out = option(argv, '--json')
    if out:
        with open(out, 'w') as f:
            json.dump({**summary, 'table': table}, f, indent=1)
    md = option(argv, '--md')
    if md:
        with open(md, 'w') as f:
            f.write('| Job | Machine | Status | Rule or reasons | Fact behind each reason (derived here from the build and the game data) |\n|---|---|---|---|---|\n')
            for row in table:
                f.write(f"| {row['job']} | {row['machine']} | {row['status']} | {row['detail']} | {row['facts']} |\n")
    return 1 if failures or mismatches else 0


def preflight_diffs(base, branch, scan=None):
    diffs = []
    if sorted(base) != sorted(branch):
        diffs.append({'field': 'jobs', 'only_base': sorted(set(base) - set(branch)), 'only_branch': sorted(set(branch) - set(base))})
    conservation = jobs_of(scan) if scan else None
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
        if conservation is not None and got['status'] == 'computed' and canon(got) != canon(conservation.get(key, {}).get('conservation')):
            diffs.append({'job': key, 'field': f'{FIELD} against the conservation scan'})
    return diffs


def preflight(base_dir, branch_dir, argv):
    base, branch = jobs_of(base_dir), jobs_of(branch_dir)
    diffs = preflight_diffs(base, branch, option(argv, '--conservation'))
    statuses = Counter(b['preflight'][FIELD]['status'] + ('' if b['preflight'][FIELD]['status'] == 'computed' else ':' + b['preflight'][FIELD]['reason'])
                       for b in branch.values() if FIELD in b.get('preflight', {}))
    summary = {'jobs_base': len(base), 'jobs_branch': len(branch), 'field_by_status': dict(statuses), 'differences': diffs}
    print(json.dumps(summary, indent=1)[:4000])
    out = option(argv, '--json')
    if out:
        with open(out, 'w') as f:
            json.dump(summary, f, indent=1)
    return 1 if diffs else 0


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
    summary = {'jobs_base': len(base), 'jobs_branch': len(branch), 'fields_compared': dict(fields),
               'find_events': {'base': sum(len(b.get('find_events') or []) for b in base.values()),
                               'branch': sum(len(b.get('find_events') or []) for b in branch.values())},
               'ticks': {'base': sum(b.get('ticks') or 0 for b in base.values()), 'branch': sum(b.get('ticks') or 0 for b in branch.values())},
               'differences': diffs}
    print(json.dumps(summary, indent=1)[:4000])
    out = option(argv, '--json')
    if out:
        with open(out, 'w') as f:
            json.dump(summary, f, indent=1)
    return 1 if diffs else 0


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
