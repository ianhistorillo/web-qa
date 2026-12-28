'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createServer}=require('node:http');
const {mkdtemp,rm,readFile}=require('node:fs/promises');
const {tmpdir}=require('node:os');
const path=require('node:path');
const {run}=require('../scanner.cjs');
test('browser integration: custom search, pagination, selection, failure evidence and no form submission',{timeout:90000},async()=>{
  let writes=0,submits=0;
  const server=createServer((req,res)=>{
    if(req.method==='POST'){writes++;res.end();return;}
    if(req.url.startsWith('/submit')){submits++;res.end();return;}
    if(req.url==='/favicon.ico'){res.writeHead(204);res.end();return;}
    res.setHeader('Content-Type','text/html');
    res.end(`<!doctype html><html lang="en"><head><title>Functional fixture</title></head><body>
    <h1>Fixture</h1><input id="search" type="search" aria-label="Search"><div id="results"><a class="item" href="/alpha">Alpha</a><a class="item" href="/beta">Beta</a></div>
    <button id="more" type="button">Load more</button><select id="sort"><option>Default</option><option>Newest</option></select>
    <form action="/submit" method="get"><input type="email" name="email" required><button type="submit">Submit</button></form>
    <script>
    document.querySelector('#search').addEventListener('input',e=>{
      [...document.querySelectorAll('.item')].forEach(x=>x.hidden=!x.textContent.toLowerCase().includes(e.target.value.toLowerCase()));
    });
    document.querySelector('#more').addEventListener('click',()=>document.querySelector('#results').insertAdjacentHTML('beforeend','<a class="item" href="/gamma">Gamma</a>'));
    </script></body></html>`);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const out=await mkdtemp(path.join(tmpdir(),'functional-fixture-'));
  try{
    const baseUrl='http://127.0.0.1:'+server.address().port+'/';
    const profileData={name:'fixture',origin:new URL(baseUrl).origin,seedPaths:[],journeys:[
      {id:'search',name:'Filter article list',path:'/',steps:[{type:'fill',selector:'#search',value:'Beta'},{type:'textIncludes',selector:'.item:visible',value:'Beta'},{type:'fill',selector:'#search',value:''},{type:'countAtLeast',selector:'.item:visible',value:2}]},
      {id:'more',name:'Load more',path:'/',steps:[{type:'captureCount',selector:'.item',key:'before'},{type:'click',selector:'#more'},{type:'countGreater',selector:'.item',key:'before'}]},
      {id:'sort',name:'Selection control',path:'/',steps:[{type:'selectOption',selector:'#sort',value:'Newest'},{type:'textIncludes',selector:'#sort option:checked',value:'Newest'}]},
      {id:'no-submit',name:'Reject submit',path:'/',steps:[{type:'click',selector:'button[type=submit]'},{type:'visible',selector:'body'}]},
      {id:'intentional-fail',name:'Detect wrong text',path:'/',steps:[{type:'textIncludes',selector:'h1',value:'Wrong heading'}]}
    ]};
    const result=await run({baseUrl,mode:'functional',profile:'fixture',profileData,maxPages:1,delayMs:500,settleMs:100,timeoutMs:10000,viewports:[{name:'desktop',width:1000,height:800}],seedPaths:[],screenshots:'issues'},out);
    const t=Object.fromEntries(result.functionalTests.map(t=>[t.id,t]));
    for(const id of ['http-navigation','public-render','native-email-validation','search','more','sort'])assert.equal(t[id]?.status,'passed',id);
    assert.equal(t['no-submit'].status,'skipped');
    assert.equal(t['intentional-fail'].status,'failed');
    assert.ok(t['intentional-fail'].screenshot);
    assert.equal(writes,0);assert.equal(submits,0);
    assert.ok((await readFile(path.join(out,'report.html'),'utf8')).includes('intentional-fail'));
    assert.ok(!result.findings.some(f=>f.code==='SEO_DESCRIPTION'));
  }finally{await new Promise(resolve=>server.close(resolve));await rm(out,{recursive:true,force:true});}
});
