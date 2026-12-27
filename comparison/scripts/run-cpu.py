"""run-cpu.py <engine folder> <strategy folder> <out folder> <jobs file> --scorer <file> [--cap-cpu 360] [--hang 1800] [--limit N]: one process a step, one after another; a finished step has its file and is not done again"""
import json,os,resource,subprocess,sys,time
root,proto,out,jobs=map(os.path.abspath,sys.argv[1:5])
opt=dict(zip(sys.argv[5::2],sys.argv[6::2])); known={"--steps","--cap-cpu","--hang","--limit","--skip","--scorer","--earlier","--one"}
if len(sys.argv)%2==0 or set(opt)-known: sys.exit(f"options are {sorted(known)}, each with a value; given {sys.argv[5:]}")
steps=opt.get("--steps","ours,today").split(","); cap=float(opt.get("--cap-cpu","360")); hang=float(opt.get("--hang","1800")); left=int(opt.get("--limit","1000000"))
here=os.path.dirname(os.path.abspath(__file__)); one=os.path.abspath(opt.get("--one",here+"/one.js")); os.makedirs(out,exist_ok=True)
env={**os.environ,"CLOCK_GENERATOR_ROOT":root,"PROTO":proto,"EARLIER":os.path.abspath(opt["--earlier"]) if "--earlier" in opt else ""}
if "--scorer" in opt: env["SCORER"]=os.path.abspath(opt["--scorer"])
node_version=subprocess.run(["node","-v"],capture_output=True,text=True).stdout.strip()
if node_version!="v26.15.1" and "--one" not in opt: sys.exit(f"Node is {node_version}, not v26.15.1")
names=lambda f:[l.split() for l in open(f) if l.strip()]
skip={l[0] for l in names(opt["--skip"])} if "--skip" in opt else set()
kind={"recheck":"recheck","ours":"judge","propose":"propose","judge":"judge","today":"gen"}
def cpu_of(pid):
    stat=f"/proc/{pid}/stat"
    if os.path.exists("/proc/self/stat"):
        try: x=open(stat).read().rsplit(")",1)[1].split()
        except OSError: return None
        return (int(x[11])+int(x[12]))/os.sysconf("SC_CLK_TCK")
    r=subprocess.run(["ps","-o","time=","-p",str(pid)],capture_output=True,text=True).stdout.strip()
    if not r: return None
    days,_,r=r.rpartition("-"); s=0.0
    for part in r.split(":"): s=s*60+float(part)
    return s+86400*int(days or 0)
def note(d):
    with open(f"{out}/progress.jsonl","a") as f: f.write(json.dumps(d)+"\n")
    print(json.dumps(d)[:400],flush=True)
for job,config in names(jobs):
    if job in skip: continue
    config=os.path.join(os.path.dirname(jobs),config)
    for step in steps:
        f=f"{out}/{job}.{kind[step]}.json"
        if os.path.exists(f) and not (step=="today" and '"rescored"' not in open(f).read() and '"selected":null' not in open(f).read()): continue
        if os.path.exists(f"{out}/{job}.{step}.failed"): continue
        if step=="judge" and not os.path.exists(f"{out}/{job}.propose.json"): continue
        if left==0: print("LIMIT: more steps are left",flush=True); sys.exit(0)
        left-=1; proposes=step in("ours","propose"); made=f"{out}/{job}.propose.json"
        if proposes and os.path.exists(made): os.unlink(made)
        t=time.time(); c0=resource.getrusage(resource.RUSAGE_CHILDREN); load=os.getloadavg()[0]; why=ended=None; err=f"{out}/{job}.{step}.stderr"
        with open(err,"w+") as e:
            p=subprocess.Popen(["node","--max-old-space-size=8192",one,step,job,config,out],env=env,stdout=subprocess.DEVNULL,stderr=e)
            while True:
                try: p.wait(0.5); break
                except subprocess.TimeoutExpired: pass
                wall=time.time()-t; proposing=proposes and not os.path.exists(made)
                if proposing and (cpu_of(p.pid) or 0)>=cap: ended="cpu"; why=f"no proposal in {cap:g} CPU seconds"
                elif proposing and wall>=hang: ended="wall"; why=f"hang: no proposal in {hang:g} s of wall time"
                elif not proposing and wall>=3000+(hang if proposes else 0): ended="wall"; why="hang: the step did not end in its wall limit"
                if ended: p.kill(); p.wait(); break
            if not ended and p.returncode: e.seek(0); why=e.read()[-1500:] or f"exit {p.returncode}"; ended="error"
        if not os.path.getsize(err): os.unlink(err)
        c1=resource.getrusage(resource.RUSAGE_CHILDREN); cpu=c1.ru_utime+c1.ru_stime-c0.ru_utime-c0.ru_stime
        d={"job":job,"step":step,"node":node_version,"wall":round(time.time()-t,2),"cpu":round(cpu,2),"load":round(load,1),"load_end":round(os.getloadavg()[0],1),"ended_by":ended,"failed":why}
        if proposes and os.path.exists(made):
            try: d["proposal_cpu"]=round(json.load(open(made)).get("cpu") or 0,2)
            except ValueError: pass
        if why: open(f"{out}/{job}.{step}.failed","w").write(json.dumps({**d,"why":why}))
        note(d)
