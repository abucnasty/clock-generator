"""par.py <name> <engine folder> <jobs file> <builds side by side> [options of run-cpu.py]: one run-cpu.py for each build with an output folder of its own; then all outputs in out/<name> and the packed result <name>.json.xz"""
import glob,os,shutil,subprocess,sys,time
from concurrent.futures import ThreadPoolExecutor
name,engine,jobs,n=sys.argv[1:5]; more=sys.argv[5:]; H="/content/pack"; E=f"/content/run/{engine}/clock-generator"
os.environ["PATH"]="/content/run/node-v26.15.1-linux-x64/bin:"+os.environ["PATH"]
steps=lambda t:open("/content/run/steps","a").write(time.strftime("%H:%M:%S ",time.gmtime())+t+"\n")
def one(line):
    job,config=line.split(); d=f"/content/run/single/{name}/{job}"; os.makedirs(d,exist_ok=True); f=f"{d}.txt"; open(f,"w").write(f"{job} {os.path.join(os.path.dirname(os.path.abspath(jobs)),config)}\n")
    return job,subprocess.run([sys.executable,H+"/scripts/run-cpu.py",E,H+"/strategy",d,f,"--scorer",H+"/scorer/score.js",*more],stdin=subprocess.DEVNULL).returncode
steps(f"{name} start, {n} side by side")
with ThreadPoolExecutor(int(n)) as p: bad=[r for r in p.map(one,[l for l in open(jobs) if l.strip()]) if r[1]]
O=f"/content/run/out/{name}"; os.makedirs(O,exist_ok=True); lines=[]
for f in sorted(glob.glob(f"/content/run/single/{name}/*/*")):
    if f.endswith("progress.jsonl"): lines.append(open(f).read())
    else: shutil.copy(f,O)
open(O+"/progress.jsonl","w").write("".join(lines))
subprocess.run([sys.executable,H+"/scripts/pack-results.py",O,f"/content/run/{name}.json.xz"],check=True)
subprocess.run(["tar","czf",f"/content/run/{name}.tgz","-C","/content/run/out",name],check=True)
steps(f"{name} end, runner errors {bad}")
