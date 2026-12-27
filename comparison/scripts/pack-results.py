"""pack-results.py <out folder> <result file .json.xz>: counts and verdicts of every step in one packed file, with a sha256 in place of each list of clocks"""
import glob,hashlib,json,lzma,os,platform,resource,subprocess,sys
out,to=sys.argv[1:3]; res={"machine":{},"builds":{},"steps":[]}
sha=lambda v:hashlib.sha256(json.dumps(v,sort_keys=True,separators=(",",":")).encode()).hexdigest()
def first(f,key):
    try: return next(l.split(":",1)[1].strip() for l in open(f) if l.startswith(key))
    except (OSError,StopIteration): return None
res["machine"]={"node":subprocess.run(["node","-v"],capture_output=True,text=True).stdout.strip(),"system":platform.system(),"arch":platform.machine(),"processor":first("/proc/cpuinfo","model name") or platform.processor(),"cores":os.cpu_count(),"memory":first("/proc/meminfo","MemTotal"),"python":platform.python_version()}
for f in sorted(glob.glob(out+"/*.json")+glob.glob(out+"/*.failed")):
    n=os.path.basename(f); job,kind=n[:-5].rsplit(".",1) if n.endswith(".json") else n[:-7].rsplit(".",1); v=json.load(open(f))
    if n.endswith(".failed"): kind+=" failed"
    if kind=="propose": v["clocks_sha256"]=sha(v["clocks"]); v["clocks_count"]=len(v.pop("clocks"))
    if kind=="today-clock": v={"sha256":sha(v)}
    res["builds"].setdefault(job,{})[kind]=v
if os.path.exists(out+"/progress.jsonl"): res["steps"]=[json.loads(l) for l in open(out+"/progress.jsonl")]
b=lzma.compress(json.dumps(res,separators=(",",":")).encode(),preset=9|lzma.PRESET_EXTREME); open(to,"wb").write(b)
print(len(res["builds"]),"builds",len(res["steps"]),"steps",len(b),"bytes",hashlib.sha256(b).hexdigest())
