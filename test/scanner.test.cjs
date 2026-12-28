'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createServer}=require('node:http');
const {mkdtemp,readFile,rm}=require('node:fs/promises');
const {tmpdir}=require('node:os');
const path=require('node:path');
const {run,candidate,classifyStatus}=require('../scanner.cjs');

test('crawl scope excludes queries, external URLs, files and risky action paths',()=>{
  const base='https://example.com/';
  assert.equal(candidate('/about#team',base,'https://example.com'),'https://example.com/about');
  for(const raw of ['/logout','/api/data','/report.pdf','/login?next=x','https://other.com/','mailto:x@example.com'])assert.equal(candidate(raw,base,'https://example.com'),null);
  assert.equal(classifyStatus(403)[1],'info');
  assert.equal(classifyStatus(404)[1],'high');
});
test('browser run detects controlled defects and blocks writes', {timeout:60000}, async()=>{
  let writes=0;
  const server=createServer((req,res)=>{
    if(req.method==='POST'){writes++;res.end('unexpected write');return;}
    if(req.url==='/broken'||req.url==='/broken.png'){res.writeHead(404);res.end('not found');return;}
    if(req.url==='/favicon.ico'){res.writeHead(204);res.end();return;}
    res.setHeader('Content-Type','text/html');
    res.end('<!doctype html><html><head><title>QA fixture</title></head><body><h1>Fixture</h1><a href="/broken">broken</a><a href="/logout">ignore</a><img src="/broken.png"><button></button><div style="width:1600px">overflow</div><script>fetch("/write",{method:"POST"}).catch(()=>{});setTimeout(()=>{throw new Error("fixture crash")},50);</script></body></html>');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const out=await mkdtemp(path.join(tmpdir(),'qa-fixture-'));
  try{
    const baseUrl='http://127.0.0.1:'+server.address().port+'/';
    const result=await run({baseUrl,maxPages:2,delayMs:500,settleMs:400,timeoutMs:10000,viewports:[{name:'desktop',width:1000,height:800},{name:'mobile',width:390,height:844}],seedPaths:[],screenshots:'all',siteSmokeTests:false},out);
    const codes=new Set(result.findings.map(f=>f.code));
    for(const code of ['HTTP_CLIENT','BROKEN_INTERNAL_LINK','BROKEN_IMAGE','A11Y_BUTTON_NAME','A11Y_ALT','SEO_DESCRIPTION','A11Y_LANG','RESPONSIVE_OVERFLOW','JS_EXCEPTION'])assert.ok(codes.has(code),'Missing '+code);
    assert.equal(writes,0);
    assert.ok(result.pages.some(p=>p.blockedWrites>0));
    assert.equal(result.pages.length,4);
    assert.equal(result.status,'completed');
    assert.ok((await readFile(path.join(out,'report.html'),'utf8')).includes('BROKEN_INTERNAL_LINK'));
    const report=JSON.parse(await readFile(path.join(out,'report.json'),'utf8'));
    assert.equal(report.pages.length,4);
    for(const p of report.pages)assert.ok((await readFile(path.join(out,p.screenshot))).length>0);
  }finally{await new Promise(resolve=>server.close(resolve));await rm(out,{recursive:true,force:true});}
});
test('browser startup failure writes a clearly incomplete report',async()=>{
  const out=await mkdtemp(path.join(tmpdir(),'qa-no-browser-'));
  const previous=process.env.QA_BROWSER_PATH;
  process.env.QA_BROWSER_PATH=path.join(out,'missing-browser');
  try{
    const report=await run({baseUrl:'https://example.com/',maxPages:1,delayMs:500,viewports:[{name:'desktop',width:1000,height:800}],seedPaths:[]},out);
    assert.equal(report.status,'partial: browser launch failed');
    assert.equal(report.pages.length,0);
    assert.equal(report.findings[0].code,'BROWSER_UNAVAILABLE');
    assert.ok((await readFile(path.join(out,'report.html'),'utf8')).includes('partial: browser launch failed'));
  }finally{
    if(previous===undefined)delete process.env.QA_BROWSER_PATH;else process.env.QA_BROWSER_PATH=previous;
    await rm(out,{recursive:true,force:true});
  }
});
