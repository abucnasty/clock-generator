#!/usr/bin/env python3
"""Shards of the blast: the job list dealt out to runners by each job's measured CI seconds, and the shards' job files joined again.

usage:
  shard.py plan   <_jobs.json> <durations.json> <count>               the split: for each shard its jobs, job-seconds and estimated wall time
  shard.py select <_jobs.json> <durations.json> <index>/<count> [--write <_shard.json>] [--list <_jobs.json>]
                                                                       prints the job names of shard <index> (1-based) as the comma list
                                                                       BLAST_ONLY takes; --write also leaves the shard's record of the
                                                                       split (which shard, which of the jobs, the whole list) for `merge`;
                                                                       --list leaves the shard's own job list, as the blast writes it
                                                                       under that BLAST_ONLY
  shard.py merge  <out> <shard folder>...                             joins the folders of finished shards into <out>: the job files, and
                                                                       one _jobs.json of the whole list; refuses an <out> that exists, a shard
                                                                       that is missing or twice, shards of other splits, a job twice, missing
                                                                       or not in its shard. The folders may be of two runs that complete each
                                                                       other (below)
  each of them takes --builds all|pull-request|after-merge [--after-merge-file <file>]

--builds says which jobs of the list a run generates. `all` is the default. `pull-request` leaves out the jobs that
ci/after-merge-builds.json names, which CI checks on master after the merge, and `after-merge` takes those alone. The file must name jobs
of the list. A shard's record and its job list then hold the jobs left out (`left_out`). `merge` accepts a job that is in no shard only when
--builds, given to it too, leaves out exactly that job, and it names the job.

Without --builds, `merge` also joins the shards of a `pull-request` run and those of an `after-merge` run into the folder of a whole run, which
`record write` takes. Together they must hold every job once. Runs of different engine states are refused where the folders show it: another
job list (the hash of every job's input, which the joined lists must make again), another `.engine-state` (blast.sh; the artifacts of CI do not hold it, and `merge` then says so), or job
files judged by other versions of the property module or the per-job checks, or made in another mode (staged generation, explore mode).

<_jobs.json> is the job list the blast writes (blast.blastrun.ts); <durations.json> is ci/record-durations.json ({job key: seconds on a CI
runner}). Every shard job computes the whole split from the same two files and takes its part, so the shards are disjoint and together
hold every job, as the generation tests' sequencer (ci/duration-sequencer.ts) does for the test files; a job that is not in the durations
counts as the median job. Jobs go longest first onto the shard whose estimated wall time is then smallest (ties: the least job-seconds).

A shard runs its jobs WORKERS at a time (blast.sh -n, 4 on a runner with 4 vCPUs), each as a process of its own, longest first, so its
wall time is that of list scheduling on WORKERS slots (`estimate`), never under its longest job.
"""
import glob, hashlib, heapq, json, os, shutil, sys

FORMAT = 'blast-shard-1'
WORKERS = 4
SHARD_FILE = '_shard.json'
BUILDS = ('all', 'pull-request', 'after-merge')
AFTER_MERGE_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'ci', 'after-merge-builds.json')


def die(message):
    sys.exit(f'shard.py: {message}')


def load_json(path, what):
    try:
        with open(path) as f:
            return json.load(f)
    except OSError as e:
        die(f'cannot read {what} {path}: {e.strerror}')
    except ValueError as e:
        die(f'{what} {path} is not JSON: {e}')


def after_merge_builds(path=None):
    """the job keys that CI checks on master after the merge"""
    path = path or AFTER_MERGE_FILE
    keys = load_json(path, 'the list of builds that are checked after the merge')
    if not isinstance(keys, list) or not keys or any(not isinstance(k, str) for k in keys) or len(set(keys)) != len(keys):
        die(f'{path} is not a list of different job keys')
    return keys


def left_out(keys, builds, path=None):
    """the jobs of `keys` that a run of these builds does not generate, sorted"""
    if builds not in BUILDS:
        die(f"--builds takes {', '.join(BUILDS)}, not {builds!r}")
    if builds == 'all':
        return []
    named = after_merge_builds(path)
    unknown = sorted(set(named) - set(keys))
    if unknown:
        die(f"{path or AFTER_MERGE_FILE} names {', '.join(unknown)}, which is no job")
    return sorted(k for k in keys if (k in named) == (builds == 'pull-request'))


def estimate(seconds, workers=WORKERS):
    """the wall time of jobs of these seconds on `workers` slots, each slot taking the next job, longest first"""
    slots = [0.0] * workers
    heapq.heapify(slots)
    for s in sorted(seconds, reverse=True):
        heapq.heappush(slots, heapq.heappop(slots) + s)
    return max(slots)


def job_seconds(keys, known):
    """{key: seconds}: the measured seconds of the known keys; a key that is not known (a new or renamed job) counts as the median"""
    measured = sorted(known.values())
    median = measured[len(measured) // 2] if measured else 1.0
    return {k: float(known.get(k, median)) for k in keys}


def assign(seconds, count, workers=WORKERS):
    """the split of {key: seconds} into `count` shards (lists of keys): longest first onto the shard that is then estimated to finish
    first. Depends on the keys and seconds only (not on their order), so every shard job computes the same split"""
    shards = [[] for _ in range(count)]
    for key in sorted(seconds, key=lambda k: (-seconds[k], k)):
        best = min(range(count), key=lambda i: (estimate([seconds[k] for k in shards[i]] + [seconds[key]], workers),
                                                sum(seconds[k] for k in shards[i]), i))
        shards[best].append(key)
    return shards


def load_list(path):
    listing = load_json(path, 'the job list')
    jobs = listing.get('jobs')
    if not isinstance(jobs, list) or not jobs:
        die(f'{path} lists no job')
    names = {}
    for job in jobs:
        # BLAST_ONLY takes names, not keys: a name two groups share would run the job of both
        if names.setdefault(job['name'], job['key']) != job['key']:
            die(f"the name {job['name']} is in two groups ({names[job['name']]} and {job['key']}): BLAST_ONLY could not tell them apart")
    return listing, {job['key']: job for job in jobs}


def split(listing_path, durations_path, count, builds, file):
    listing, jobs = load_list(listing_path)
    left = left_out(jobs, builds, file)
    known = load_json(durations_path, 'the durations')
    seconds = job_seconds([k for k in jobs if k not in left], known)
    return listing, jobs, seconds, assign(seconds, count), left


def parse_shard(text):
    try:
        index, count = (int(x) for x in text.split('/'))
    except ValueError:
        die(f'a shard is <index>/<count>, not {text!r}')
    if count < 1 or not 1 <= index <= count:
        die(f'shard {text} is not between 1 and {count}')
    return index, count


def cmd_plan(args):
    builds, file, args = builds_options(args)
    if len(args) != 3:
        die('plan <_jobs.json> <durations.json> <count>')
    count = int(args[2])
    _, _, seconds, shards, left = split(args[0], args[1], count, builds, file)
    for i, shard in enumerate(shards, 1):
        if not shard:
            print(f'shard {i}/{count}: no job')
            continue
        total = sum(seconds[k] for k in shard)
        print(f'shard {i}/{count}: {len(shard):2d} jobs, {total:7.1f} job-s, about {estimate([seconds[k] for k in shard]):6.1f} s; longest {max(shard, key=lambda k: seconds[k])} ({max(seconds[k] for k in shard):.1f} s)')
    print(f'slowest shard about {max(estimate([seconds[k] for k in s]) for s in shards):.1f} s of {sum(seconds.values()):.1f} job-s in all (the longest job: {max(seconds.values()):.1f} s)')
    if builds == 'pull-request':
        print(f"left out: {', '.join(left)}")


def option(args, name):
    """(the file the option names or None, the other arguments)"""
    if name not in args:
        return None, args
    at = args.index(name)
    if at + 1 >= len(args):
        die(f'{name} takes a file')
    return args[at + 1], args[:at] + args[at + 2:]


def builds_options(args):
    """(which builds, the file that names those checked after the merge or None, the other arguments)"""
    builds, args = option(args, '--builds')
    file, args = option(args, '--after-merge-file')
    return 'all' if builds is None else builds, file, args


def list_sha256(format, jobs):
    """the hash of a job list as blast.blastrun.ts makes it (writeJobList), over the entries in the order of the list"""
    hashed = json.dumps({'format': format, 'list': jobs}, separators=(',', ':'), ensure_ascii=False)
    return hashlib.sha256(hashed.encode()).hexdigest()


def part_of(listing, keys, left):
    """the job list of these keys alone, as blast.blastrun.ts writes it (writeJobList) when BLAST_ONLY names them,
    and the jobs that no shard of the run has (record.py reads them)"""
    names = {job['key']: job['name'] for job in listing['jobs']}
    jobs = [job for job in listing['jobs'] if job['key'] in keys]
    return {**listing, **({'left_out': left} if left else {}), 'only': [names[k] for k in keys], 'count': len(jobs), 'jobs_sha256': list_sha256(listing['format'], jobs), 'jobs': jobs}


def cmd_select(args):
    builds, file, args = builds_options(args)
    write, args = option(args, '--write')
    own_list, args = option(args, '--list')
    if len(args) != 3:
        die('select <_jobs.json> <durations.json> <index>/<count> [--write file] [--list file]')
    index, count = parse_shard(args[2])
    listing, jobs, _, shards, left = split(args[0], args[1], count, builds, file)
    mine = sorted(shards[index - 1])
    if not mine:
        die(f'shard {index}/{count} has no job: an empty BLAST_ONLY would run them all')
    if write:
        record = {'format': FORMAT, 'index': index, 'count': count, 'jobs': mine, 'all': list(jobs), 'left_out': left, 'jobs_sha256': listing.get('jobs_sha256')}
        with open(write, 'w') as out:
            json.dump(record, out, indent=1)
    if own_list:
        with open(own_list, 'w') as out:
            json.dump(part_of(listing, mine, left), out, indent=1, ensure_ascii=False)
    print(','.join(jobs[k]['name'] for k in mine))


def job_summary(folder, key):
    """what `merge` needs of a job file: its seconds, and what it shows of the engine state it was made under ({what: value}):
    the versions of the modules that judged it, and the modes of the generation (key.py keys them). Dies when it is the result of another job"""
    path = os.path.join(folder, key + '.json')
    job = load_json(path, 'a job file')
    holds = f"{job.get('group')}-{job.get('name')}"
    if holds != key:
        die(f'{path} holds the result of {holds}, not of {key}')
    shows = {f'the module version of `{part}`': job[part]['module_sha256'] for part in ('properties', 'checks') if (job.get(part) or {}).get('module_sha256')}
    # a job that failed has no result, so it does not show the modes
    if 'error' not in job and 'refused' not in job:
        staged = job.get('staged')
        shows['the staged generation'] = ' '.join(f'{field}={staged.get(field)}' for field in ('stages', 'coverage', 'policy')) if staged else 'off'
        shows['the explore mode'] = 'on' if 'explored' in job else 'off'
    return {'seconds': job.get('seconds') or 0, 'shows': shows}


def one_engine(results):
    """dies when these folders ([(folder, {key: job_summary})]), of more than one run, show that they were made by different
    engine states; returns the folders that hold no `.engine-state`, of which only the job files can show it"""
    seen, unstamped = {}, []

    def short(value):
        return value[:12] if len(value) == 64 else value

    def same(what, value, folder):
        value_there, there = seen.setdefault(what, (value, folder))
        if value_there != value:
            die(f'{there} and {folder} are of different engine states: {what} is {short(value_there)} and {short(value)}')

    for folder, jobs in results:
        stamp = os.path.join(folder, '.engine-state')
        if os.path.isfile(stamp):
            with open(stamp) as f:
                same('.engine-state', f.read().strip(), folder)
        else:
            unstamped.append(folder)
        for job in jobs.values():
            for what, value in job['shows'].items():
                same(what, value, folder)
    return unstamped


def job_files(folder):
    """the keys of the job files of a folder, sorted"""
    return sorted(os.path.basename(f)[:-5] for f in glob.glob(os.path.join(folder, '*.json')) if not os.path.basename(f).startswith('_'))


def cmd_merge(args):
    builds, file, args = builds_options(args)
    if len(args) < 2:
        die('merge <out> <shard folder>...')
    out, folders = args[0], args[1:]
    if os.path.lexists(out):
        die(f'{out} exists: the shards are joined into a new folder')
    # the shards by run: those of one run left out the same jobs
    runs = {}
    for folder in folders:
        info = load_json(os.path.join(folder, SHARD_FILE), f'the shard record of {folder}')
        if info.get('format') != FORMAT:
            die(f"{folder}: the shard record is of format {info.get('format')!r}, not {FORMAT}")
        shards = runs.setdefault(tuple(info.get('left_out', [])), {})
        if info['index'] in shards:
            die(f"shard {info['index']} is in {shards[info['index']][0]} and in {folder}")
        shards[info['index']] = (folder, info)
    for shards in runs.values():
        count = {info['count'] for _, info in shards.values()}
        if len(count) != 1:
            die(f'the shards are of splits of different sizes: {sorted(count)}')
        count = count.pop()
        missing = [i for i in range(1, count + 1) if i not in shards]
        if missing:
            die(f"shard {', '.join(map(str, missing))} of {count} is missing: the shards' jobs are not all there")
    parts = [shards[index] for shards in runs.values() for index in sorted(shards)]
    first = parts[0][1]
    if any(info['all'] != first['all'] or info['jobs_sha256'] != first['jobs_sha256'] for _, info in parts):
        die('the shards were dealt from different job lists')
    # a job that no shard has is accepted only when this run was told to leave out that very job, here and in each shard. Runs that
    # complete each other each left jobs out, and the count below holds them to every job once
    left = left_out(first['all'], builds, file)
    if len(runs) == 1 or builds != 'all':
        for folder, info in parts:
            if info.get('left_out', []) != left:
                die(f"{folder} left out {', '.join(info.get('left_out', [])) or 'no job'}, and --builds {builds} leaves out {', '.join(left) or 'no job'}")
    dealt = [k for _, info in parts for k in info['jobs']]
    if sorted(dealt + left) != sorted(first['all']):
        missed = sorted(set(first['all']) - set(dealt) - set(left))
        twice = sorted({k for k in dealt if dealt.count(k) > 1})
        stray = sorted(set(dealt) - set(first['all']))
        die(f'the shards hold {len(dealt)} jobs ({len(set(dealt))} distinct) of the {len(first["all"])} of the list: none may be missed or run twice'
            f" (missed: {', '.join(missed) or 'none'}; twice: {', '.join(twice) or 'none'}; not of the list: {', '.join(stray) or 'none'})")
    entries, results, formats = [], [], {}
    for folder, info in parts:
        listing = load_json(os.path.join(folder, '_jobs.json'), f'the job list of {folder}')
        listed = listing['jobs']
        formats.setdefault(listing.get('format'), folder)
        if sorted(e['key'] for e in listed) != sorted(info['jobs']):
            die(f"{folder}: its job list ({len(listed)} jobs) is not the shard's {len(info['jobs'])} jobs")
        if listing.get('left_out', info.get('left_out', [])) != info.get('left_out', []):
            die(f"{folder}: its job list says that the run left out {', '.join(listing['left_out']) or 'no job'}, and its shard record {', '.join(info.get('left_out', [])) or 'no job'}")
        files = job_files(folder)
        if files != sorted(info['jobs']):
            gone = sorted(set(info['jobs']) - set(files))
            stray = sorted(set(files) - set(info['jobs']))
            die(f"{folder} (shard {info['index']} of {info['count']}) has no result for {', '.join(gone) or 'no job'}" + (f' and holds {", ".join(stray)}, which is not its job' if stray else ''))
        entries.extend(listed)
        results.append((folder, {key: job_summary(folder, key) for key in files}))
    list_format = next(iter(formats))
    unstamped = []
    if len(runs) > 1:
        if len(formats) > 1:
            die(f"the job lists are of different formats: {', '.join(f'{name} in {folder}' for name, folder in formats.items())}")
        # the entries that are joined are those of the list both runs were dealt from: each job's input, not only its name
        place = {key: i for i, key in enumerate(first['all'])}
        joined = list_sha256(list_format, sorted(entries, key=lambda e: place[e['key']]))
        if joined != first['jobs_sha256']:
            die(f"the job lists of the shards do not make the list they were dealt from: its hash is {str(first['jobs_sha256'])[:12]}, and that of the joined lists {joined[:12]}")
        unstamped = one_engine(results)
    os.makedirs(out)
    rows = []
    for (folder, info), (_, jobs) in zip(parts, results):
        for key in jobs:
            shutil.copyfile(os.path.join(folder, key + '.json'), os.path.join(out, key + '.json'))
        seconds = {key: job['seconds'] for key, job in jobs.items()}
        rows.append((f"{info['index']}/{info['count']}", len(seconds), sum(seconds.values()), max(seconds, key=seconds.get), max(seconds.values())))
    entries.sort(key=lambda e: e['key'])
    body = {'format': list_format, 'only': None, 'count': len(entries),
            'jobs_sha256': first['jobs_sha256'], **({'left_out': left} if left else {}), 'jobs': entries}
    with open(os.path.join(out, '_jobs.json'), 'w') as f:
        json.dump(body, f, indent=1)
    for part, n, total, longest, longest_s in rows:
        print(f'shard {part}: {n:2d} jobs, {total:7.1f} job-s; longest {longest} ({longest_s:.1f} s)')
    print(f"shard.py: joined {len(parts)} shards{f' of {len(runs)} runs' if len(runs) > 1 else ''}, {len(entries)} jobs, into {out}")
    if unstamped:
        print(f"shard.py: no .engine-state in {', '.join(unstamped)}: that the runs are of one engine state shows only in the job lists and the job files")
    if builds == 'pull-request':
        print(f"shard.py: not generated here, checked on master after the merge: {', '.join(left)}")


def main(argv):
    commands = {'plan': cmd_plan, 'select': cmd_select, 'merge': cmd_merge}
    if not argv or argv[0] not in commands:
        sys.exit(__doc__)
    commands[argv[0]](argv[1:])
    return 0


if __name__ == '__main__':
    sys.dont_write_bytecode = True
    sys.exit(main(sys.argv[1:]))
