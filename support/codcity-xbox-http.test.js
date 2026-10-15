'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {microsoftRequest,safeDiagnostic,ENDPOINTS,createXboxLicenseService}=require('./codcity-xbox-licenses');
function transport(status,body,extra={}) {
  const calls=[];
  const requestImpl=(url,options,receive)=>{
    calls.push({url,options});const req=new EventEmitter();
    req.setTimeout=()=>{};req.destroy=error=>req.emit('error',error);
    req.end=value=>{calls[0].body=value;queueMicrotask(()=>{
      const res=Object.assign(new EventEmitter(),{statusCode:status,headers:extra.headers||{}});
      receive(res);res.emit('data',Buffer.from(body));res.emit('end');
    });};return req;
  };
  return {requestImpl,calls};
}
test('non-JSON Microsoft errors retain HTTP authorization/rate status and never include response bodies',async()=>{
  for(const [status,expected] of [[401,'authorization-required'],[403,'authorization-required'],[429,'rate-limited'],[500,'service-unavailable']]) {
    const f=transport(status,'private token and XUID in an HTML error');
    await assert.rejects(microsoftRequest(ENDPOINTS.query,{body:'{}'},{requestImpl:f.requestImpl}),error=>{
      assert.equal(error.code,expected);assert.equal(safeDiagnostic(error).httpStatus,status);
      assert.doesNotMatch(JSON.stringify(error),/private token|XUID/);return true;
    });
  }
});
test('request length is exact UTF-8 bytes; TLS validation stays enabled and successful JSON is untouched',async()=>{
  const f=transport(200,'{"items":[]}'),body=JSON.stringify({test:'é'});
  assert.deepEqual(await microsoftRequest(ENDPOINTS.query,{body},{requestImpl:f.requestImpl}),{items:[]});
  assert.equal(f.calls[0].options.headers['Content-Length'],Buffer.byteLength(body));
  assert.equal(f.calls[0].options.minVersion,'TLSv1.2');assert.notEqual(f.calls[0].options.rejectUnauthorized,false);
});
test('only bounded numeric provider codes, known enums and UUID request IDs reach diagnostics',async()=>{
  const f=transport(400,JSON.stringify({XErr:2148916233,Identity:'private-xuid',Message:'private-access-token',error:'private-secret'}),{headers:{'x-xblcorrelationid':'123e4567-e89b-42d3-a456-426614174000'}});
  await assert.rejects(microsoftRequest(ENDPOINTS.xsts,{body:'{}'},{requestImpl:f.requestImpl}),error=>{
    assert.deepEqual(safeDiagnostic(error),{httpStatus:400,xerr:2148916233,requestId:'123e4567-e89b-42d3-a456-426614174000',reason:'http-error'});
    assert.doesNotMatch(JSON.stringify(error),/private/);return true;
  });
  assert.deepEqual(safeDiagnostic({code:'private-secret',diagnostic:{httpStatus:999,xerr:'private',requestId:'private',reason:'private',oauthError:'private'}}),{});
  assert.equal(safeDiagnostic({code:'EPROTO',message:'private-key certificate required secret'}).reason,'tls-client-certificate-required');
});
test('stage logging never leaks credential-bearing errors and logger failures cannot break checks',async()=>{
  const logs=[],env={CODCITY_XBOX_LICENSE_ENABLED:'true',CODCITY_XBOX_LICENSE_SANDBOX:'RETAIL',CODCITY_XBOX_PFX_BASE64:'dGVzdA==',CODCITY_XBOX_PFX_PASSWORD:'private-password',CODCITY_XBOX_LICENSE_PRODUCTS:JSON.stringify({cod3:[{productId:'C2N2L6MHMV34',skuId:'0001',platform:'Xbox'}]})};
  for(const brokenLogger of [false,true]) {
    const service=createXboxLicenseService({env,clientId:'id',clientSecret:'private-client-secret',callbackUrl:'https://example.test',validateCertificate:false,
      getGrant:async()=>({accessToken:'private-access',refreshToken:'private-refresh',expiresAt:Date.now()+3600000}),
      log:event=>{logs.push(event);if(brokenLogger)throw Error('logger failure');},
      request:async()=>{throw Object.assign(Error('private-token response'),{code:'EPROTO',diagnostic:{reason:'http-error',httpStatus:400,xerr:1,token:'private-token'}});}});
    assert.equal((await service.check('private-account-id')).status,'service-unavailable');
  }
  assert.equal(logs[0].stage,'service-auth');assert.equal(logs[0].httpStatus,400);
  assert.doesNotMatch(JSON.stringify(logs),/private|accessToken|refreshToken|password|account/);
});
