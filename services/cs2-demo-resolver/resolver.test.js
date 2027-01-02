'use strict';
require('./commands.test');
require('./steam-gc.test');
require('./card-message.test');

const assert = require('node:assert/strict');
const test = require('node:test');
require('./messenger.test');
const { extractValveReplay, normalizeShareCode, privateAddress, timingSafeTokenMatches, uint64Text } = require('./resolver');
const { decompressReplay } = require('./resolver');
const { Readable } = require('node:stream');
const fs = require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {spawn}=require('node:child_process');
const compressedFixture=Buffer.from('QlpoOTFBWSZTWRCTM8kAAAPOgMAEEAAWAkgAAEAACCAAMQDTTQFUmgZE3d87VX2PBAD0gQA+LuSKcKEgISZnkg==','base64');
const childBunzip=(command,args,options)=>{
  assert.equal(command,'bzip2');assert.deepEqual(args,['-dc']);
  return spawn(process.execPath,['-e',`process.stdin.pipe(require(${JSON.stringify(require.resolve('unbzip2-stream'))})()).pipe(process.stdout)`],options);
};

test('native-process decompression streams verified data without blocking the bot process',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'resolver-stream-test-'));
  try {
    for(const native of [true,false]){
      const target=path.join(dir,`${native}.dem`);
      await decompressReplay(Readable.from([compressedFixture]),target,{native,spawn:childBunzip,compressedLimit:1024,decompressedLimit:2097152});
      const body=await fs.readFile(target);assert.equal(body.length,1048584);assert.equal(body.subarray(0,8).toString('hex'),Buffer.from('PBDEMS2\0').toString('hex'));
    }
  } finally {await fs.rm(dir,{recursive:true,force:true});}
});
test('both streaming paths enforce compressed and expanded limits and refuse overwriting files',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'resolver-limit-test-'));
  try {
    for(const native of [true,false])for(const limits of [{compressedLimit:10,decompressedLimit:2097152},{compressedLimit:1024,decompressedLimit:1024}]){
      const target=path.join(dir,`${native}-${limits.compressedLimit}.dem`);
      await assert.rejects(decompressReplay(Readable.from([compressedFixture]),target,{native,spawn:childBunzip,...limits}),e=>e.statusCode===413);
    }
    const target=path.join(dir,'existing.dem');await fs.writeFile(target,'preserve');
    await assert.rejects(decompressReplay(Readable.from([compressedFixture]),target,{native:true,spawn:childBunzip,compressedLimit:1024,decompressedLimit:2097152}),e=>e.code==='EEXIST');
    assert.equal(await fs.readFile(target,'utf8'),'preserve');
  } finally {await fs.rm(dir,{recursive:true,force:true});}
});
test('native subprocess timeout and missing executable fail safely without hanging',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'resolver-process-test-'));
  try {
    const options={native:true,compressedLimit:1024,decompressedLimit:2097152};
    await assert.rejects(decompressReplay(Readable.from([compressedFixture]),path.join(dir,'missing.dem'),{...options,spawn:(_c,_a,o)=>spawn('missing-bzip2-test-executable',[],o)}),/unavailable/);
    await assert.rejects(decompressReplay(Readable.from([compressedFixture]),path.join(dir,'slow.dem'),{...options,timeoutMs:100,spawn:(_c,_a,o)=>spawn(process.execPath,['-e','setInterval(()=>{},1000)'],o)}),/abort/i);
  } finally {await fs.rm(dir,{recursive:true,force:true});}
});

test('normalizes only CS2 sharing-code shaped input', () => {
  assert.equal(normalizeShareCode(' CSGO-AAAAA-BBBBB-CCCCC-DDDDD-EEEEE '), 'CSGO-AAAAA-BBBBB-CCCCC-DDDDD-EEEEE');
  assert.throws(() => normalizeShareCode('https://example.test/demo'));
});

test('bearer tokens are checked without comparing variable-length plaintext', () => {
  assert.equal(timingSafeTokenMatches('Bearer secret-value', 'secret-value'), true);
  assert.equal(timingSafeTokenMatches('Bearer nope', 'secret-value'), false);
  assert.equal(timingSafeTokenMatches('', 'secret-value'), false);
});

test('extracts the newest Valve replay and stable metadata', () => {
  const replay = extractValveReplay({
    matchid: { toString: () => '123456789012345678' },
    matchtime: 1712345678,
    roundstatsall: [{ map: 'de_dust2' }, { map: 'http://replay123.valve.net/730/abc.dem.bz2' }]
  });
  assert.equal(replay.matchId, '123456789012345678');
  assert.equal(replay.matchTime, 1712345678);
  assert.equal(replay.replayUrl, 'http://replay123.valve.net/730/abc.dem.bz2');
  assert.equal(uint64Text(123n), '123');
  const legacy = extractValveReplay({
    matchid: 42n,
    matchtime: 1712345679,
    roundstatsall: [],
    roundstats_legacy: { map: 'http://replay200.csgo.com.cn/730/def.dem.bz2' }
  });
  assert.equal(legacy.replayUrl, 'http://replay200.csgo.com.cn/730/def.dem.bz2');
});

test('recognizes loopback and private address families', () => {
  for (const address of ['127.0.0.1', '10.0.0.2', '172.20.1.1', '192.168.1.1', '169.254.1.1', '0.1.2.3', '::1', 'fd00::1', '::ffff:10.1.2.3', '::ffff:127.0.0.1', '::ffff:172.16.0.1', '::ffff:172.31.255.255', '::ffff:192.168.0.5', '::ffff:169.254.169.254', '::ffff:0.0.0.1', '::FFFF:10.9.8.7']) assert.equal(privateAddress(address), true, address);
  assert.equal(privateAddress('23.45.67.89'), false);
  assert.equal(privateAddress('172.15.1.1'), false);
  assert.equal(privateAddress('::ffff:23.45.67.89'), false);
  assert.equal(privateAddress('::ffff:172.15.255.255'), false);
  assert.equal(privateAddress('::ffff:999.1.1.1'), true);
});
