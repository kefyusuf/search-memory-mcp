import json, math, hashlib
from pathlib import Path
root = Path(__file__).resolve().parents[2]
prefix = 'evals/providers/time-windows-v1'
def read(name): return json.loads((root/name).read_text(encoding='utf-8'))
def save(name, data): (root/name).write_text(json.dumps(data, indent=2)+'\n', encoding='utf-8')
def stats(rows):
    def pct(key, q):
        values = sorted(r[key] for r in rows)
        return values[math.ceil(len(values)*q)-1] if values else None
    successes = sum(r['resultCount'] > 0 and r['durationMs'] < 5000 for r in rows)
    return dict(total=len(rows), resultful=sum(r['resultCount'] > 0 for r in rows),
        resultfulUnder5s=successes, rate=successes/len(rows) if rows else None,
        p50Ms=pct('durationMs', .5), p95Ms=pct('durationMs', .95), maxMs=pct('durationMs', 1),
        excludingPacingP95Ms=pct('durationMsExcludingPacing', .95))
def summarize(rows, attempts):
    return dict(overall=stats(rows),
        byRepetition=[dict(repetition=i, **stats([r for r in rows if r['repetition']==i])) for i in [1,2,3]],
        byQuery=[dict(queryId=f'q{i:03}', **stats([r for r in rows if r['queryId']==f'q{i:03}'])) for i in range(1,11)],
        firstRepetition=stats([r for r in rows if r['repetition']==1]),
        laterRepetitions=stats([r for r in rows if r['repetition']>1]),
        providers={p:dict(records=len(a:=[x for x in attempts if x['provider']==p]),
            calls=sum(x['status']!='backoff' and not x.get('cachedEmpty',False) for x in a),
            cachedEmpty=sum(bool(x.get('cachedEmpty')) for x in a),
            **{s:sum(x['status']==s for x in a) for s in ['ok','empty','error','backoff']})
            for p in ['duckduckgo','marginalia','bing']},
        slowObservations=[dict(**r, attempts=[a for a in attempts if a['window']==r['window'] and a['queryId']==r['queryId'] and a['repetition']==r['repetition']]) for r in rows if r['durationMs']>=5000 or not r['resultCount']])
windows=[]; all_rows=[]; all_attempts=[]
for i in [1,2,3]:
    r=read(f'{prefix}-w{i}.json')
    assert len(r['runs'])==30 and r['delayMs']==1500 and r['repeats']==3 and r['concurrency']==1
    assert r['network']['requests']<=100 and r['cost']['reservedUpperBound']==0
    for x in r['runs']:
        assert x['durationMs']==x['pacingMs']+x['durationMsExcludingPacing']
        assert x['locale']['source']=='fixture'
        assert x['locale']['language']==('en' if int(x['queryId'][1:])%2 else 'tr')
    rows=[dict(window=i, **x) for x in r['runs']]; attempts=[dict(window=i, **x) for x in r['attempts']]
    all_rows+=rows; all_attempts+=attempts
    windows.append(dict(window=i, startedAt=r['startedAt'],finishedAt=r['finishedAt'],network=r['network'],**summarize(rows,attempts)))
from datetime import datetime
starts=[datetime.fromisoformat(w['startedAt'].replace('Z','+00:00')) for w in windows]
spacing=[(b-a).total_seconds() for a,b in zip(starts,starts[1:])]; assert all(x>=300 for x in spacing)
report=dict(issue=288, implementationCommit='9d10724d554ec63c1382cf1d7694178c3271ccdf',
    protocolCommit='5d519c9', thresholdMs=5000, strictThreshold=True, startSpacingSeconds=spacing,
    windows=windows, pooled=summarize(all_rows,all_attempts),
    network={k:sum(w['network'][k] for w in windows) for k in ['requests','failures','rejected']},
    limitations='Three clustered same-evening windows, one workstation/network; no independent-trial confidence interval, sustained SLO or causal attribution.')
save(prefix+'-summary.json',report)
print(json.dumps(dict(windows=[dict(window=w['window'],**w['overall']) for w in windows],pooled=report['pooled']['overall'],network=report['network'],spacing=spacing),indent=2))
