'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('playwright');
const { parseArgs } = require('node:util');
const { configure } = require('./profile.cjs');
const { runFunctional, makeSpecs } = require('./functional.cjs');
let axePath;
try { axePath = require.resolve('axe-core/axe.min.js'); } catch {}

const ranks = { info:0, low:1, medium:2, high:3, critical:4 };
const pause = ms => new Promise(resolve=>setTimeout(resolve,ms));
const escape = s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const safePath = p=>!/(?:^|\/)(?:logout|log-out|signout|sign-out|delete|remove|unsubscribe|checkout|purchase|payment|reset-password|verify-email|confirm|download|api)(?:\/|$)/i.test(p);
const filePath = p=>/\.(?:pdf|zip|docx?|xlsx?|pptx?|csv|png|jpe?g|webp|gif|svg|mp4|mp3|xml|json|css|js|ico)$/i.test(p);

function candidate(raw, base, origin) {
  try {
    const u=new URL(raw,base);
    if(u.origin!==origin || !['http:','https:'].includes(u.protocol) || u.username || u.password || u.search || !safePath(u.pathname)||filePath(u.pathname)) return null;
    u.hash=''; return u.href;
  } catch {return null;}
}
function scrub(raw){
  try {const u=new URL(raw); u.search='';u.hash='';return u.href;}catch{return String(raw).slice(0,240);}
}
function issue(page,device,code,severity,message,evidence='',target=''){
  return {page,device,code,severity,message,evidence:String(evidence).slice(0,1200),target};
}
function addUnique(list, finding){
  const key=x=>[x.page,x.device,x.code,x.target,x.evidence].join('|');
  if(!list.some(x=>key(x)===key(finding))) list.push(finding);
}
function classifyStatus(status){
  if([401,403,429].includes(status))return ['ACCESS_RESTRICTED','info','Access restricted or rate limited; not counted as a website defect'];
  if(status>=500)return ['HTTP_SERVER','high','Server error observed; verify from another network'];
  if(status>=400)return ['HTTP_CLIENT','high','Public page returns an HTTP error'];
  return null;
}
async function inspect(page){
  return page.evaluate(()=>{
    const visible=e=>!!e.getClientRects().length&&getComputedStyle(e).visibility!=='hidden'&&getComputedStyle(e).display!=='none';
    const meta=n=>document.querySelector('meta[name="'+n+'"]')?.content?.trim()||'';
    const links=[...document.querySelectorAll('a[href]')].map(a=>a.href);
    const images=[...document.images].filter(visible);
    const root=document.documentElement;
    const scrollWidth=Math.max(root.scrollWidth,document.body?.scrollWidth||0);
    const overflow=[...document.querySelectorAll('body *')].filter(e=>{
      if(!visible(e))return false;
      const r=e.getBoundingClientRect();return r.right>root.clientWidth+5&&r.width>0&&getComputedStyle(e).position!=='fixed';
    }).slice(0,8).map(e=>e.tagName.toLowerCase()+(e.id?'#'+e.id:''));
    const timing=performance.getEntriesByType('navigation')[0];
    return {title:document.title.trim(),description:meta('description'),language:root.lang,
      canonical:document.querySelector('link[rel="canonical"]')?.href||'',
      h1:[...document.querySelectorAll('h1')].filter(visible).map(e=>e.innerText.trim().slice(0,160)),
      links,images:images.length,
      badImages:images.filter(i=>i.currentSrc&&i.complete&&i.naturalWidth===0).map(i=>i.currentSrc),
      missingAlt:images.filter(i=>!i.hasAttribute('alt')).length,
      scrollWidth,clientWidth:root.clientWidth,overflow,
      domContentLoadedMs:timing?Math.round(timing.domContentLoadedEventEnd):null,
      loadMs:timing?.loadEventEnd?Math.round(timing.loadEventEnd):null};
  });
}
async function scanPage(browser,url,viewport,config,folder,origin,index){
  const device=viewport.name;
  const results={url,device,status:null,finalUrl:null,outcome:'incomplete',findings:[],links:[],functionalTests:[],screenshot:null,blockedWrites:0};
  const add=(code,severity,message,evidence='',target='')=>addUnique(results.findings,issue(url,device,code,severity,message,evidence,target));
  let context;
  const viewportOptions={viewport:{width:viewport.width,height:viewport.height},deviceScaleFactor:1,isMobile:device==='mobile',hasTouch:device==='mobile',serviceWorkers:'block',acceptDownloads:false};
  let page;
  const functionalEnabled=config.mode==='functional'||config.mode==='all';
  const auditEnabled=config.mode!=='functional';
  const pageResult=(status,evidence)=>{
    if(functionalEnabled)results.functionalTests.push({id:'http-navigation',name:'Public URL navigation',page:url,device,status,steps:['Navigate to public URL','Check document HTTP status'],evidence,durationMs:0,screenshot:null});
  };
  try{
    context=await browser.newContext(viewportOptions);
    await context.route('**/*', async route=>{
      const request=route.request();
      if(!['GET','HEAD','OPTIONS'].includes(request.method())){results.blockedWrites++;return route.abort();}
      if(request.isNavigationRequest()&&request.resourceType()==='document'){
        try{
          const requested=new URL(request.url());
          const frame=request.frame();
          if(!frame.parentFrame() && (requested.origin!==origin||!safePath(requested.pathname))) return route.abort();
        }catch{return route.abort();}
      }
      return route.continue();
    });
    // Do not submit even GET forms; the scanner is for public read-only interactions.
    await context.addInitScript(()=>{
      document.addEventListener('submit',event=>event.preventDefault(),true);
      HTMLFormElement.prototype.submit=function(){};
    });
    if(typeof context.routeWebSocket==='function'){
      await context.routeWebSocket('**/*',socket=>{results.blockedWrites++;return socket.close().catch(()=>{});});
    }
    page=await context.newPage();
    page.on('dialog',dialog=>dialog.dismiss().catch(()=>{}));
    page.on('pageerror',e=>add('JS_EXCEPTION','high','Uncaught JavaScript exception',e.message));
    page.on('console',msg=>{
      if(msg.type()==='error'&&!/Failed to load resource/i.test(msg.text())) add('CONSOLE_ERROR','medium','Browser console error; review context',msg.text().slice(0,500),scrub(msg.location().url||''));
    });
    page.on('response',response=>{
      const req=response.request(),s=response.status();
      if(s<400 || req.resourceType()==='document')return;
      const resource=scrub(response.url());
      let same=false;try{same=new URL(response.url()).origin===origin;}catch{}
      const level=([401,403,429].includes(s)||!same)?'info':'medium';
      add('RESOURCE_HTTP',level,'Resource returned HTTP '+s,req.resourceType(),resource);
    });
    page.on('requestfailed',req=>{
      const error=req.failure()?.errorText||'';
      if(!['GET','HEAD','OPTIONS'].includes(req.method())||/ERR_ABORTED|ERR_BLOCKED_BY_CLIENT|ERR_FAILED/.test(error)||req.resourceType()==='document')return;
      add('RESOURCE_FAILED','info','Resource request failed; verify environment',error,scrub(req.url()));
    });
    const response=await page.goto(url,{waitUntil:'domcontentloaded',timeout:config.timeoutMs});
    results.status=response?.status()??null;results.finalUrl=page.url();
    if(results.status===null)throw Error('No HTTP document response');
    if(new URL(results.finalUrl).origin!==origin)throw Error('Navigation left the configured origin; use final destination URL explicitly');
    const statusFinding=classifyStatus(results.status);
    if(statusFinding){
      add(...statusFinding,'HTTP '+results.status,results.finalUrl);
      results.outcome=[401,403,429].includes(results.status)?'restricted':'http-error';
      pageResult(results.outcome==='restricted'?'blocked':'failed','HTTP '+results.status);
      if(config.screenshots!=='none') await saveScreenshot();
      if(functionalEnabled)results.functionalTests[results.functionalTests.length-1].screenshot=results.screenshot;
      return results;
    }
    await page.waitForLoadState('load',{timeout:Math.min(config.timeoutMs,7000)}).catch(()=>{});
    await pause(config.settleMs);
    const data=await inspect(page);
    results.outcome='scanned';
    pageResult('passed','HTTP '+results.status+'; document loaded');
    results.metrics={domContentLoadedMs:data.domContentLoadedMs,loadMs:data.loadMs,images:data.images,visibleH1:data.h1.length,width:data.clientWidth,scrollWidth:data.scrollWidth};
    results.links=data.links;
    if(auditEnabled){
    if(!data.title)add('SEO_TITLE','medium','Missing page title');
    if(!data.description)add('SEO_DESCRIPTION','low','Missing meta description');
    if(!data.canonical)add('SEO_CANONICAL','low','No canonical URL; review duplicate-content policy');
    if(!data.language)add('A11Y_LANG','medium','Missing document language');
    if(data.h1.length===0)add('SEO_H1','low','No visible H1');
    else if(data.h1.length>1)add('SEO_H1','low','Multiple visible H1s; review heading hierarchy',data.h1.join(' | '));
    if(data.missingAlt)add('A11Y_ALT','medium','Visible images missing alt attribute',data.missingAlt+' image(s)');
    for(const src of data.badImages.slice(0,20))add('BROKEN_IMAGE','medium','Loaded image has zero natural width','',scrub(src));
    if(data.scrollWidth>data.clientWidth+5)add('RESPONSIVE_OVERFLOW','medium','Document exceeds viewport width',data.scrollWidth+'px document / '+data.clientWidth+'px viewport; candidates: '+data.overflow.join(', '));
    const unnamed=await page.getByRole('button',{name:'',exact:true}).count();
    if(unnamed)add('A11Y_BUTTON_NAME','medium','Buttons without accessible names',unnamed+' button(s)');
    if(axePath){
      try{
        await page.addScriptTag({path:axePath});
        const axe=await page.evaluate(async()=>await window.axe.run({runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa']}}));
        for(const v of axe.violations){
          add('AXE_'+v.id, v.impact==='critical'||v.impact==='serious'?'medium':'low',v.help,
            v.nodes.slice(0,5).map(n=>n.target.join(' ')).join(' | ')+ ' ('+v.nodes.length+' nodes)',v.helpUrl);
        }
      }catch(e){add('AXE_INCOMPLETE','info','Accessibility engine did not complete',e.message);}
    }
    }
    if(config.screenshots==='all'||(config.screenshots==='issues'&&results.findings.some(x=>ranks[x.severity]>=1)))await saveScreenshot();
    if(functionalEnabled){
      await runFunctional(page,config.profileData,results,add,async id=>{
        if(config.screenshots==='none')return null;
        try{
          const filename='screenshots/'+String(index).padStart(3,'0')+'-'+device+'-test-'+id.replace(/[^A-Za-z0-9_-]/g,'_')+'.png';
          await page.screenshot({path:path.join(folder,filename),timeout:6000});
          return filename;
        }catch{return null;}
      });
    }
  }catch(e){
    results.outcome='incomplete';
    if(!results.functionalTests.some(t=>t.id==='http-navigation'))pageResult('blocked','Navigation/inspection interrupted');
    add('SCAN_INCOMPLETE','info','Could not complete navigation or inspection; check access/environment',String(e.message).slice(0,600));
  }finally{ if(context)await context.close().catch(()=>{}); }
  return results;
  async function saveScreenshot(){
    try{
      const filename='screenshots/'+String(index).padStart(3,'0')+'-'+device+'.png';
      await page.screenshot({path:path.join(folder,filename),timeout:6000});
      results.screenshot=filename;
    }catch(e){add('SCREENSHOT_INCOMPLETE','info','Screenshot unavailable',e.message);}
  }
}
function renderReport(report){
  const findings=report.findings;
  const tests=report.functionalTests||[];
  const summary=report.functionalSummary||{};
  const testRows=tests.map(t=>'<tr data-result="'+escape(t.status)+'"><td><b class="test-'+escape(t.status)+'">'+escape(t.status.toUpperCase())+'</b></td><td><b>'+escape(t.name)+'</b><small>'+escape(t.id)+'</small></td><td>'+escape(t.page)+'<small>'+escape(t.device)+' · '+escape(t.durationMs)+' ms</small></td><td>'+escape(t.evidence)+'<small>'+escape((t.steps||[]).join(' → '))+'</small>'+(t.screenshot?'<small><a href="'+escape(t.screenshot)+'">Failure screenshot</a></small>':'')+'</td></tr>').join('');
  const functionalSection=report.mode==='audit'?'': '<h2>Functional test results</h2><div class="stats">'+['passed','failed','skipped','blocked'].map(k=>'<div class="stat test-'+k+'"><b>'+(summary[k]||0)+'</b><span>'+k+'</span></div>').join('')+'</div><p>Passed means the stated assertion ran successfully; skipped/blocked are not passes. Each viewport is counted separately.</p><label>Result <select id="test-filter"><option value="all">All</option><option>passed</option><option>failed</option><option>skipped</option><option>blocked</option></select></label><div class="scroll"><table id="tests"><thead><tr><th>Result</th><th>Test</th><th>Page</th><th>Evidence and steps</th></tr></thead><tbody>'+testRows+'</tbody></table></div>';

  const count=level=>findings.filter(f=>f.severity===level).length;
  const cards=['critical','high','medium','low','info'].map(s=>'<div class="stat '+s+'"><b>'+count(s)+'</b><span>'+s+'</span></div>').join('');
  const rows=findings.map(f=>'<tr data-level="'+escape(f.severity)+'"><td><span class="pill '+escape(f.severity)+'">'+escape(f.severity)+'</span></td><td><b>'+escape(f.message)+'</b><small>'+escape(f.code)+'</small></td><td>'+escape(f.page)+'<small>'+escape(f.device)+'</small></td><td>'+escape(f.evidence)+(f.target?'<small>'+escape(f.target)+'</small>':'')+'</td></tr>').join('');
  const pages=report.pages.map(p=>'<tr><td>'+escape(p.url)+'</td><td>'+escape(p.device)+'</td><td>'+escape(p.status??'—')+'</td><td>'+escape(p.outcome)+'</td><td>'+escape(p.metrics?.domContentLoadedMs??'—')+'</td><td>'+p.blockedWrites+'</td><td>'+(p.screenshot?'<a href="'+escape(p.screenshot)+'">View PNG</a>':'—')+'</td></tr>').join('');
  return '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Production QA report</title><style>body{font:15px/1.5 system-ui,sans-serif;background:#f4f7fa;color:#172638;margin:0}main{max-width:1250px;margin:auto;padding:30px}h1{font-size:32px;margin:0}h2{margin-top:32px}p{color:#4b6075}.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:12px}.stat{background:white;padding:18px;border:1px solid #dfe7ee;border-radius:10px}.stat b{display:block;font-size:30px}.stat span,.pill{text-transform:capitalize}.test-passed{color:#14734f}.test-failed,.critical,.high{color:#b42318}.test-skipped,.test-blocked{color:#8b5a11}.medium{color:#a15c00}.low{color:#2563a2}.info{color:#526477}.scroll{overflow:auto;background:white;border:1px solid #dfe7ee;border-radius:10px}table{border-collapse:collapse;width:100%;min-width:700px}td,th{padding:12px;text-align:left;border-bottom:1px solid #e4e9ef;vertical-align:top;overflow-wrap:anywhere;max-width:350px}thead{background:#eaf0f6}small{display:block;color:#536577;margin-top:6px}.pill{font-weight:700}select{font:inherit;padding:8px;border-radius:6px;border:1px solid #c7d4e2}a{color:#176a99}</style><main><h1>Production QA report</h1><p>'+escape(report.baseUrl)+' · '+escape(report.startedAt)+' · '+escape(report.status)+' · '+escape(report.profile||'generic')+' · '+escape(report.mode||'audit')+' · '+escape(report.browserSource||'')+'</p><p>'+report.pages.filter(p=>p.outcome==='scanned').length+' successful viewport scans / '+report.pages.length+' attempted · '+report.discoveredLinks+' distinct eligible links discovered · '+report.unscannedLinks+' unscanned eligible links · Axe engine '+(report.mode==='functional'?'not run':report.axeEnabled?'available':'not installed')+'</p><div class="stats">'+cards+'</div><p>Findings are observations, not all confirmed defects. Review informational access failures and heuristic findings. Counts are per page / viewport, not unique defects.</p>'+functionalSection+'<h2>Findings</h2><label>Severity <select id="filter"><option value="all">All</option><option>critical</option><option>high</option><option>medium</option><option>low</option><option>info</option></select></label><div class="scroll"><table id="findings"><thead><tr><th>Severity</th><th>Finding</th><th>Page</th><th>Evidence</th></tr></thead><tbody>'+rows+'</tbody></table></div><h2>Page coverage</h2><div class="scroll"><table><thead><tr><th>Page</th><th>Viewport</th><th>HTTP</th><th>Outcome</th><th>DOM ready (ms)</th><th>Blocked writes</th><th>Screenshot</th></tr></thead><tbody>'+pages+'</tbody></table></div><p>Public navigation only; no logins, form submissions or external link validation. Timing is a browser observation, not Lighthouse or real-user data. Screenshots show the viewport at capture time; dynamic and lazy-loaded content may be missed.</p></main><script>document.querySelector("#test-filter")?.addEventListener("change",e=>document.querySelectorAll("#tests tbody tr").forEach(r=>r.hidden=e.target.value!=="all"&&r.dataset.result!==e.target.value));document.querySelector("#filter").addEventListener("change",e=>document.querySelectorAll("#findings tbody tr").forEach(r=>r.hidden=e.target.value!=="all"&&r.dataset.level!==e.target.value));</script></html>';
}
async function run(config,folder){
  const startedAt=new Date().toISOString();
  const initial=new URL(config.baseUrl);
  const functionalEnabled=['all','functional'].includes(config.mode);
  const origin=initial.origin;
  if(!candidate(initial.href,initial.href,origin))throw Error('Invalid or unsafe start URL');
  if(!Number.isInteger(config.maxPages)||config.maxPages<1||config.maxPages>100)throw Error('maxPages must be 1–100');
  if(!Number.isFinite(config.delayMs)||config.delayMs<500)throw Error('delayMs must be at least 500');
  if(!Array.isArray(config.viewports)||!config.viewports.length||config.viewports.some(v=>!/^[-a-zA-Z0-9_]+$/.test(v.name)||!Number.isInteger(v.width)||!Number.isInteger(v.height)||v.width<200||v.height<200))throw Error('Configure valid named viewports');
  const queue=[],queued=new Set(),discovered=new Set(),sources=new Map(),attempted=new Set();
  function enqueue(u){if(u&&!queued.has(u)){queued.add(u);queue.push(u);}}
  enqueue(candidate(initial.href,initial.href,origin));
  for(const p of config.seedPaths||[])enqueue(candidate(p,initial.href,origin));
  const report={baseUrl:initial.href,mode:config.mode||'audit',profile:config.profile||'generic',browserSource:process.env.QA_BROWSER_PATH?'custom browser executable':'Playwright bundled Chromium',startedAt,axeEnabled:!!axePath&&config.mode!=='functional',pages:[],findings:[],functionalTests:[],status:'completed',discoveredLinks:0,unscannedLinks:0};
  await fs.mkdir(path.join(folder,'screenshots'),{recursive:true});
  let browser;
  try{browser=await chromium.launch({headless:true,executablePath:process.env.QA_BROWSER_PATH||undefined});}
  catch(e){
    report.status='partial: browser launch failed';
    report.findings.push(issue(initial.href,'runner','BROWSER_UNAVAILABLE','info','Browser could not start; install Chromium and retry',String(e.message).split('\n')[0]));
    return await finish();
  }
  try{
    all: while(queue.length&&attempted.size<config.maxPages){
      const url=queue.shift();attempted.add(url);
      for(const viewport of config.viewports){
        console.log('Scanning',viewport.name,url);
        const result=await scanPage(browser,url,viewport,config,folder,origin,attempted.size);
        const links=result.links;delete result.links;
        report.pages.push(result);
        report.findings.push(...result.findings);
        report.functionalTests.push(...result.functionalTests);
        for(const link of links){
          const u=candidate(link,result.finalUrl||url,origin);
          if(!u)continue;
          discovered.add(u);
          if(!sources.has(u))sources.set(u,new Set());sources.get(u).add(url);
          enqueue(u);
        }
        if(result.status===429||(attempted.size===1&&['restricted','incomplete'].includes(result.outcome))){report.status='partial: initial access restricted/incomplete or rate-limited';break all;}
        await pause(config.delayMs);
      }
    }
  }finally{await browser.close();}
  for(const p of report.pages.filter(x=>x.device===config.viewports[0].name&&[404,410].includes(x.status))){
    const linkedBy=[...(sources.get(p.url)||[])];
    for(const from of linkedBy)report.findings.push(issue(from,p.device,'BROKEN_INTERNAL_LINK','high','Discovered internal link returns HTTP '+p.status,'Target tested by browser navigation',p.url));
  }
  report.discoveredLinks=discovered.size;
  const inspected=new Set(report.pages.filter(p=>['scanned','http-error'].includes(p.outcome)).map(p=>p.url));
  report.unscannedLinks=[...discovered].filter(u=>!inspected.has(u)).length;
  if(report.status==='completed'&&report.pages.some(p=>['restricted','incomplete'].includes(p.outcome)))report.status='partial: one or more scans restricted/incomplete';
  return await finish();
  async function finish(){
    // Account for expected site journeys not executed because a route was never reached.
    if(functionalEnabled){
      for(const rawPath of [initial.pathname,...(config.profileData?.seedPaths||[]),...(config.profileData?.journeys||[]).map(j=>j.path)]){
        const url=candidate(rawPath,initial.href,origin);
        if(!url)continue;
        for(const viewport of config.viewports){
          const planned=makeSpecs(config.profileData,new URL(url).pathname,viewport.name).filter(t=>!['public-render','native-email-validation','native-required-validation'].includes(t.id));
          for(const spec of planned){
            if(!report.functionalTests.some(t=>t.id===spec.id&&t.page===url&&t.device===viewport.name)){
              report.functionalTests.push({id:spec.id,name:spec.name,page:url,device:viewport.name,status:'skipped',evidence:'Route not reached or scan unavailable; not tested',steps:spec.steps||[],durationMs:0,screenshot:null});
            }
          }
        }
      }
      if(report.status==='completed'&&report.functionalTests.some(t=>t.status==='blocked'))report.status='partial: functional tests inconclusive';
    }
    report.functionalSummary=Object.fromEntries(['passed','failed','skipped','blocked'].map(status=>[status,report.functionalTests.filter(t=>t.status===status).length]));
    report.finishedAt=new Date().toISOString();
    report.findings.sort((a,b)=>ranks[b.severity]-ranks[a.severity]);
    await fs.writeFile(path.join(folder,'report.json'),JSON.stringify(report,null,2));
    await fs.writeFile(path.join(folder,'report.html'),renderReport(report));
    return report;
  }
}
async function main(){
  const {values}=parseArgs({options:{url:{type:'string'},config:{type:'string'},profile:{type:'string'},mode:{type:'string'},out:{type:'string'},'max-pages':{type:'string'},'fail-on':{type:'string'},interactive:{type:'boolean'},help:{type:'boolean'}}});
  if(values.help){console.log('npm run qa -- [--url URL] [--mode all|audit|functional] [--profile auto|generic|megaproject|FILE] [--max-pages N] [--out FOLDER] [--config FILE] [--fail-on critical|high|medium|low|none] [--interactive]');return;}
  const defaults=JSON.parse(await fs.readFile(values.config||path.join(__dirname,'config.json'),'utf8'));
  if(values.interactive){
    const readline=require('node:readline/promises').createInterface({input:process.stdin,output:process.stdout});
    try{
      values.url=(await readline.question('Website URL ['+defaults.baseUrl+']: ')).trim()||defaults.baseUrl;
      values.mode=(await readline.question('Mode (all / audit / functional) [all]: ')).trim()||'all';
      values['max-pages']=(await readline.question('Maximum pages ['+defaults.maxPages+']: ')).trim()||String(defaults.maxPages);
      const authorized=(await readline.question('Do you have permission to test this website? (yes/no): ')).trim().toLowerCase();
      if(authorized!=='yes'){console.log('Scan cancelled.');return;}
    }finally{readline.close();}
  }
  const config=await configure(defaults,{url:values.url,profile:values.profile,mode:values.mode,maxPages:values['max-pages']});
  if(values['fail-on'])config.failOn=values['fail-on'];
  if(config.failOn!=='none'&&!(config.failOn in ranks))throw Error('Invalid fail-on threshold');
  const folder=path.resolve(values.out||path.join('reports',new URL(config.baseUrl).hostname,new Date().toISOString().replace(/[:.]/g,'-')));
  console.log('Target:',config.baseUrl,'| Profile:',config.profile,'| Mode:',config.mode);
  const report=await run(config,folder);
  console.log('Report:',path.join(folder,'report.html'),'\nStatus:',report.status,'\nFunctional:',JSON.stringify(report.functionalSummary));
  if(report.status.startsWith('partial'))process.exitCode=2;
  else if(config.failOn!=='none'&&report.findings.some(f=>ranks[f.severity]>=ranks[config.failOn]))process.exitCode=1;
}
module.exports={run,candidate,classifyStatus,renderReport};
if(require.main===module)main().catch(e=>{console.error(e);process.exitCode=2;});
