'use strict';

function createTokenMarket({ apiKey, fetchImpl = global.fetch, now = Date.now }) {
  const cache = new Map();
  async function movement(token) {
    if (!apiKey || !(token.priceUsd > 0)) return null;
    const key = token.tokenAddress ? `${token.network}:${token.tokenAddress}` : `native:${token.symbol}`;
    const cached = cache.get(key);
    if (cached && cached.expires > now()) return cached.promise;
    const end = now(), target = end - 86400000;
    const promise = (async () => {
      try {
        const response = await fetchImpl(`https://api.g.alchemy.com/prices/v1/${encodeURIComponent(apiKey)}/tokens/historical`, {
          method:'POST',headers:{'Content-Type':'application/json'},signal:AbortSignal.timeout(3000),
          body:JSON.stringify({...(token.tokenAddress ? {network:token.network,address:token.tokenAddress} : {symbol:token.symbol}), startTime:new Date(target-1800000).toISOString(),endTime:new Date(target+1800000).toISOString(),interval:'5m'})
        });
        if (!response.ok) return null;
        const payload = await response.json();
        if (String(payload.currency || '').toLowerCase() !== 'usd') return null;
        const points = (Array.isArray(payload.data) ? payload.data : []).filter(p=>Number.isFinite(Number(p.value)) && Number(p.value)>0 && Math.abs(Date.parse(p.timestamp)-target)<=1800000);
        points.sort((a,b)=>Math.abs(Date.parse(a.timestamp)-target)-Math.abs(Date.parse(b.timestamp)-target));
        return points[0] ? {price:Number(points[0].value),at:points[0].timestamp} : null;
      } catch { return null; }
    })();
    if (cache.size >= 500) cache.delete(cache.keys().next().value);
    cache.set(key,{promise,expires:now()+15*60*1000});
    return promise;
  }
  async function enrich(tokens) {
    let index=0;
    const output=tokens.map(token=>({...token,change24h:null}));
    const candidates=output.filter(token=>token.priceUsd>0 && !token.defaultHidden).sort((a,b)=>(b.usdValue||0)-(a.usdValue||0)).slice(0,12);
    await Promise.all(Array.from({length:Math.min(4,candidates.length)},async()=>{
      while(index<candidates.length){
        const token=candidates[index++];
        const currentAt=Date.parse(token.priceUpdatedAt);
        if (!Number.isFinite(currentAt) || Math.abs(now()-currentAt)>3600000) continue;
        const baseline=await movement(token);
        if(baseline && Math.abs(currentAt-Date.parse(baseline.at)-86400000)<=5400000){
          const change=(token.priceUsd/baseline.price-1)*100;
          if(Number.isFinite(change)) {token.change24h=Number(change.toFixed(2));token.changeBaselineAt=baseline.at;}
        }
      }
    }));
    return output;
  }
  return {enrich};
}
module.exports={createTokenMarket};
