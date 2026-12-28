'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {configure,parseTarget,resolveProfile,validateProfile}=require('../profile.cjs');
const {makeSpecs,executeSpecs,Skip,different}=require('../functional.cjs');
const {renderReport}=require('../scanner.cjs');
const defaults=require('../config.json');
test('automatic profile selection isolates origins and supports all three modes',async()=>{
  const a=await configure(defaults,{});
  assert.equal(a.profile,'megaproject');
  assert.ok(a.seedPaths.includes('/data'));
  assert.ok(makeSpecs(a.profileData,'/','desktop').some(x=>x.id==='mp-location-filter'));
  for(const mode of ['all','audit','functional']){
    const b=await configure(defaults,{url:'example.com',mode});
    assert.equal(b.baseUrl,'https://example.com/');
    assert.equal(b.profile,'generic');
    assert.equal(b.mode,mode);
    assert.deepEqual(b.seedPaths,[]);
    assert.ok(makeSpecs(b.profileData,'/','desktop').every(x=>!x.id.startsWith('mp-')));
  }
  const edited=await configure({...defaults,baseUrl:'https://other.example/'},{});
  assert.equal(edited.profile,'generic');
  await assert.rejects(configure(defaults,{url:'https://example.com',profile:'megaproject'}),/restricted/);
});
test('profile files enforce matching origin and declared steps',async()=>{
  const p=await resolveProfile(require('node:path').join(__dirname,'../profiles/example.json'),parseTarget('example.com'));
  assert.equal(p.name,'example-site');
  assert.ok(makeSpecs(p,'/','desktop').some(s=>s.id==='homepage-content'));
  assert.ok(!makeSpecs(p,'/','mobile').some(s=>s.id==='homepage-content'));
  await assert.rejects(resolveProfile(require('node:path').join(__dirname,'../profiles/example.json'),parseTarget('different.example')),/origin/);
  assert.throws(()=>validateProfile({...p,journeys:[{id:'bad',name:'bad',path:'/',steps:[{type:'eval',selector:'body'}]}]},p.origin),/Unsupported/);
  for(const u of ['ftp://example.com','https://u:p@example.com','https://example.com/?token=x','https://example.com/#hash'])assert.throws(()=>parseTarget(u));
  assert.equal(different(['b','a'],['a','b']),false);
  assert.equal(different(['a'],['b']),true);
});
test('structured functional execution classifies pass, fail, skip and blocked separately',async()=>{
  const record={url:'https://example.com/',device:'desktop',blockedWrites:0,functionalTests:[]};
  const specs=[
    {id:'ok',name:'Good',fn:async()=>({evidence:'verified'})},
    {id:'fail',name:'Bad',fn:async()=>{throw Error('broken')}},
    {id:'skip',name:'Optional',fn:async()=>{throw new Skip('not available')}},
    {id:'blocked',name:'API blocked',fn:async()=>{record.blockedWrites++;throw Error('request blocked')}}
  ];
  const findings=[];
  await executeSpecs(specs,{},record,(...args)=>findings.push(args),async id=>'screenshots/'+id+'.png');
  assert.deepEqual(record.functionalTests.map(r=>r.status),['passed','failed','skipped','blocked']);
  assert.equal(record.functionalTests[1].screenshot,'screenshots/fail.png');
  assert.ok(findings.some(f=>f[0]==='FUNCTIONAL_fail'));
  assert.ok(findings.some(f=>f[0]==='FUNCTIONAL_BLOCKED'));
  const html=renderReport({baseUrl:record.url,mode:'all',profile:'generic',pages:[],findings:[],functionalTests:record.functionalTests,functionalSummary:{passed:1,failed:1,skipped:1,blocked:1},status:'completed'});
  assert.ok(html.includes('Functional test results'));
  assert.ok(html.includes('Failure screenshot'));
});
