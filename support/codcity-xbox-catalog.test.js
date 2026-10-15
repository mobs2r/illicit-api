'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { validateCatalog, requiredMap, entitlementStatus, catalogSummary } = require('./codcity-xbox-catalog');
const { createXboxLicenseService, ENDPOINTS } = require('./codcity-xbox-licenses');
const time=Date.parse('2026-10-15T12:00:00Z');
const p=(productId,kind='Game',extra={})=>({productId,kind,name:'Call of Duty test',skuIds:['0001'],platforms:['XboxOne'],...extra});
const sample={schema:1,generatedAt:new Date(time).toISOString(),markets:['US','CA'],products:[p('C2N2L6MHMV34'),p('C1K9426124PR'),p('C4P9QWXCHKNJ'),p('BVMGCSX6XPC9'),p('BXZLCHZT8NDF'),p('9DLC00000000','Durable'),p('9COIN0000000','Consumable')]};
const valid=(id,kind='Game',extra={})=>({productId:id,skuId:'0001',productKind:kind,status:'Active',startDate:'2026-01-01',endDate:'2027-01-01',trialData:{isTrial:false,isInTrialPeriod:false},...extra});
test('shipped public catalog has five exact legacy base games and independently identified DLC',()=>{
  const raw=require('./codcity-xbox-catalog.json'),catalog=validateCatalog(raw),required=requiredMap(catalog);
  assert.ok(catalog.products.length>500);assert.ok(catalog.products.some(p=>p.kind==='Durable'));
  for(const title of ['cod3','cod4','waw','black-ops','mw3']) {assert.ok(required[title].some(p=>p.skuId==='0001'));assert.ok(required[title].every(p=>p.visibilityConfirmed===false));}
  assert.equal(raw.visibilityConfirmed,false);assert.ok(raw.products.every(p=>p.source.startsWith('https://displaycatalog.mp.microsoft.com/')));
});
test('catalog validates unique exact SKUs, bounds and code-owned required-title bindings',()=>{
  const c=validateCatalog(sample);assert.equal(Object.keys(requiredMap(c)).length,5);
  for(const changed of [{...sample,products:[p('bad')]},{...sample,products:[p('9DLC00000000','Durable',{requiredTitle:'cod3'})]},
    {...sample,products:[p('C2N2L6MHMV34'),p('C2N2L6MHMV34')]}, {...sample,products:[p('9DLC00000000','Game',{skuIds:['0001','0001']})]}])assert.throws(()=>validateCatalog(changed));
});
test('DLC, currency and unknown visibility never substitute for base-game licenses',()=>{
  assert.equal(entitlementStatus([valid('C2N2L6MHMV34','Durable')],'C2N2L6MHMV34','0001','Game',time).status,'not-found');
  assert.equal(entitlementStatus([],'C2N2L6MHMV34','0001','Game',time).status,'unconfirmed');
  assert.equal(entitlementStatus([valid('9COIN0000000','Consumable',{quantity:0})],'9COIN0000000','0001','Consumable',time).status,'not-found');
  assert.equal(entitlementStatus([valid('9COIN0000000','Consumable',{quantity:5})],'9COIN0000000','0001','Consumable',time).status,'verified');
});
test('catalog reports every SKU; missing batches are partial, permission failure is not unowned',()=>{
  const c=validateCatalog(sample),outcomes=new Map([['9DLC00000000:0001',{items:[valid('9DLC00000000','Durable')]}],['C2N2L6MHMV34:0001',{error:'authorization-required'}]]);
  const result=catalogSummary(c,outcomes,time,time+120000);
  assert.equal(result.complete,false);assert.equal(result.visibilityConfirmed,false);
  assert.equal(result.entries.find(p=>p.kind==='Durable').status,'verified');
  assert.equal(result.entries[0].status,'authorization-required');
});
test('bundled catalog runs without invented visibility approval; checks DLC separately and keeps the five-title gate',async()=>{
  const calls=[], expiry=new Date(time+3600000).toISOString();
  const service=createXboxLicenseService({env:{CODCITY_XBOX_LICENSE_ENABLED:'true',CODCITY_XBOX_LICENSE_SANDBOX:'RETAIL',CODCITY_XBOX_PFX_BASE64:'dGVzdA==',CODCITY_XBOX_PFX_PASSWORD:'private',CODCITY_XBOX_LICENSE_PRODUCTS:'{}',CODCITY_XBOX_LICENSE_CATALOG:'bundled'},catalogData:sample,
    clientId:'app',clientSecret:'secret',callbackUrl:'https://example.test/auth/xbox/callback',validateCertificate:false,now:()=>time,
    getGrant:async()=>({accessToken:'private',refreshToken:'private',expiresAt:time+3600000}),
    request:async(url,options)=>{calls.push({url,body:JSON.parse(options.body)});if(url===ENDPOINTS.query)return {items:[valid('9DLC00000000','Durable')]};return {Token:'private',NotAfter:expiry,DisplayClaims:{xui:[{uhs:'123'}]}};}});
  assert.equal(service.configured,true);const result=await service.check('account',{includeCatalog:true});
  assert.equal(result.status,'checked');assert.equal(result.access.status,'locked');assert.equal(result.titles.cod3.status,'unconfirmed');
  assert.equal(result.catalog.entries.find(p=>p.kind==='Durable').status,'verified');
  assert.ok(calls.filter(c=>c.url===ENDPOINTS.query).length>=2);
  assert.ok(calls.filter(c=>c.url===ENDPOINTS.query).every(c=>c.body.productSkuIds.every(p=>Object.keys(p).sort().join(',')==='productId,skuId')));
  assert.doesNotMatch(JSON.stringify(result),/private|refreshToken|accessToken|xuid/);
  const before=calls.length, fast=await service.check('account');
  assert.equal(fast.catalog,undefined);assert.equal(calls.length-before,3,'gameplay polling checks required games, not hundreds of DLC SKUs');
});
test('large catalogs use bounded batches; optional failures do not discard valid required games',async()=>{
  const data={...sample,products:[...sample.products,...Array.from({length:170},(_,i)=>p('9'+String(i).padStart(11,'0'),'Durable'))]};
  let queries=0;
  const service=createXboxLicenseService({env:{CODCITY_XBOX_LICENSE_ENABLED:'true',CODCITY_XBOX_LICENSE_SANDBOX:'RETAIL',CODCITY_XBOX_PFX_BASE64:'dGVzdA==',CODCITY_XBOX_PFX_PASSWORD:'private',CODCITY_XBOX_LICENSE_CATALOG:'bundled'},catalogData:data,
    clientId:'app',clientSecret:'secret',callbackUrl:'https://example.test',validateCertificate:false,now:()=>time,
    getGrant:async()=>({accessToken:'private',refreshToken:'private',expiresAt:time+3600000}),
    request:async(url,options)=>{if(url===ENDPOINTS.query){const pairs=JSON.parse(options.body).productSkuIds;assert.ok(pairs.length<=75);if(++queries>1)throw Object.assign(Error(),{code:'authorization-required'});return {items:sample.products.slice(0,5).map(p=>valid(p.productId))};}return {Token:'private',NotAfter:new Date(time+3600000).toISOString(),DisplayClaims:{xui:[{uhs:'123'}]}};}});
  const result=await service.check('account',{includeCatalog:true});assert.equal(queries,4);assert.equal(result.access.status,'verified');assert.equal(result.catalog.complete,false);
  assert.equal(result.catalog.entries.find(p=>p.kind==='Durable').status,'authorization-required');
});
