"""unpack.py <engine folder>: writes configs/ from configs.jsonl; the game's version comes from the engine's own fixture"""
import json,os,re,sys
version=re.search(r"\d+\.\d+\.\d+\.\d+",open(sys.argv[1]+"/src/test-data/fluid-rate-hand-config.ts").read()).group(0)
os.makedirs("configs",exist_ok=True)
for l in open("configs.jsonl"):
    name,config=json.loads(l.replace('"GAME_VERSION"',json.dumps(version))); json.dump(config,open(f"configs/{name}.json","w"),indent=1,ensure_ascii=False)
print(len(os.listdir("configs")),"configs, version",version)
