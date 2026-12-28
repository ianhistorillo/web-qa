'use strict';
const {expect}=require('playwright/test');
const TIMEOUT=7000;
class Skip extends Error{}
function check(condition,message){if(!condition)throw Error(message);}
const entries=(page,selector)=>page.locator(selector).evaluateAll(els=>[...new Set(els.filter(e=>e.getClientRects().length&&getComputedStyle(e).visibility!=='hidden').map(e=>e.href).filter(Boolean))].sort());
const articles='a[href^="/news/"], a[href*="/news/"]';
const publishers='a[href^="/publishers/"], a[href*="/publishers/"]';
const unique=(items)=>[...new Set(items)].sort();
const different=(a,b)=>JSON.stringify(unique(a))!==JSON.stringify(unique(b));
function publicActionGuard(locator,kind){
  return locator.evaluate((el,kind)=>{
    const name=[el.innerText,el.getAttribute('aria-label'),el.getAttribute('title'),el.getAttribute('value')].filter(Boolean).join(' ');
    if(/\b(?:submit|send|save|delete|remove|unsubscribe|subscribe|purchase|checkout|pay|buy|sign\s*in|log\s*in|sign\s*up|register|reset password|confirm|download|logout|log\s*out|apply now)\b/i.test(name)&&kind==='click'&&el.matches('button,input,[role=button]'))return false;
    if(el.closest('form')&&el.matches('button:not([type=button]),input[type=submit],input[type=image]'))return false;
    if(el.matches('input[type=password],input[type=file],input[autocomplete*="cc-"]'))return false;
    if(el.closest('a[href]')){
      const u=new URL(el.closest('a[href]').href,location.href);
      if(u.origin!==location.origin||u.search||/(?:^|\/)(?:logout|delete|remove|subscribe|unsubscribe|checkout|purchase|payment|reset-password|verify-email|confirm|download)(?:\/|$)/i.test(u.pathname))return false;
    }
    return true;
  },kind);
}
async function guardedClick(locator){
  await expect(locator).toBeVisible({timeout:TIMEOUT});
  if(!await publicActionGuard(locator,'click'))throw new Skip('Action rejected by production safety guard');
  await locator.click({timeout:TIMEOUT});
}
async function guardedFill(locator,value){
  await expect(locator).toBeVisible({timeout:TIMEOUT});
  if(!await publicActionGuard(locator,'fill'))throw new Skip('Field rejected by production safety guard');
  check(value.length<=200,'Input test value too long');
  await locator.fill(value,{timeout:TIMEOUT});
}
async function runJourney(page,journey){
  const snapshots=new Map();
  const trace=[];
  try{
    for(const step of journey.steps){
      const loc=page.locator(step.selector).first();
      const note=step.type+' '+step.selector;
      trace.push(note);
      switch(step.type){
        case 'visible': await expect(loc).toBeVisible({timeout:TIMEOUT});break;
        case 'textIncludes': await expect(loc).toContainText(step.value,{timeout:TIMEOUT});break;
        case 'attributeEquals': await expect(loc).toHaveAttribute(step.attribute,step.value,{timeout:TIMEOUT});break;
        case 'valueEquals': await expect(loc).toHaveValue(step.value,{timeout:TIMEOUT});break;
        case 'countAtLeast': await expect.poll(()=>page.locator(step.selector).count(),{timeout:TIMEOUT}).toBeGreaterThanOrEqual(step.value);break;
        case 'click': await guardedClick(loc);break;
        case 'fill': await guardedFill(loc,step.value);break;
        case 'selectOption':
          await expect(loc).toBeVisible({timeout:TIMEOUT});
          if(!await publicActionGuard(loc,'fill'))throw new Skip('Select rejected by production safety guard');
          await loc.selectOption({label:step.value},{timeout:TIMEOUT});break;
        case 'captureCount': snapshots.set(step.key,await page.locator(step.selector).count());break;
        case 'countGreater':
          check(snapshots.has(step.key),'Missing earlier captureCount: '+step.key);
          await expect.poll(()=>page.locator(step.selector).count(),{timeout:TIMEOUT}).toBeGreaterThan(snapshots.get(step.key));break;
        case 'captureHrefs': snapshots.set(step.key,await entries(page,step.selector));break;
        case 'hrefsChanged':
          check(snapshots.has(step.key),'Missing earlier captureHrefs: '+step.key);
          await expect.poll(async()=>different(await entries(page,step.selector),snapshots.get(step.key)),{timeout:TIMEOUT}).toBe(true);break;
        case 'nativeEmailValidation': {
          const result=await loc.evaluate(el=>{
            if(el.tagName!=='INPUT'||el.type!=='email')return null;
            const clone=el.cloneNode(); clone.value='invalid-email';const invalid=clone.validity.typeMismatch;
            clone.value='qa@example.invalid';return {invalid,acceptsValid:!clone.validity.typeMismatch};
          });
          check(result?.invalid&&result?.acceptsValid,'Native email input type validation did not behave as expected');break;
        }
        default:throw Error('Unsupported step: '+step.type);
      }
    }
    return {evidence:trace.join(' → '),steps:trace};
  }catch(e){e.steps=trace;throw e;}
}
function makeSpecs(profile,pathname,device){
  const result=[];
  const add=(id,name,fn,steps)=>result.push({id,name,fn,steps});
  add('public-render','Public page renders visible content',async page=>{
    const body=page.locator('body');
    await expect(body).toBeVisible({timeout:TIMEOUT});
    const has=await body.evaluate(e=>Boolean(e.innerText.trim()||e.querySelector('img,video,canvas,svg,iframe')));
    check(has,'No visible text or media detected');
    return {evidence:'Document body visible with text or media'};
  },['Navigate to public URL','Check visible document content']);
  add('native-email-validation','Native email field format validation (no submit)',async page=>{
    const inputs=page.locator('input[type=email]:visible');
    if(!await inputs.count())throw new Skip('No visible native email input on this page');
    const result=await inputs.first().evaluate(el=>{
      const clone=el.cloneNode(); clone.value='invalid-email'; const rejects=clone.validity.typeMismatch;
      clone.value='qa@example.invalid';return {rejects,accepts:!clone.validity.typeMismatch};
    });
    check(result.rejects&&result.accepts,'Native email type constraint did not behave as expected');
    return {evidence:'Detached input clone rejected invalid format and accepted valid format; no form submitted'};
  },['Find visible email input','Validate a detached clone with invalid and valid synthetic addresses']);
  add('native-required-validation','Native required-field constraint (no submit)',async page=>{
    const inputs=page.locator('input[required]:visible:not([disabled]):not([readonly]):not([type=checkbox]):not([type=radio]):not([type=file]), textarea[required]:visible:not([disabled]):not([readonly])');
    if(!await inputs.count())throw new Skip('No supported visible required input; custom application validation not inferred');
    const missing=await inputs.first().evaluate(el=>{const clone=el.cloneNode();clone.value='';return clone.validity.valueMissing;});
    check(missing,'Required input does not report a missing value');
    return {evidence:'Empty detached input clone reports valueMissing; no actual field edited or submitted'};
  },['Find visible required input','Check empty detached clone']);
  if(profile?.builtIn==='megaproject'&&['/','/news','/news/'].includes(pathname)){
    for(const name of ['Plant','Infrastructure','Building']){
      add('mp-tab-'+name.toLowerCase(),'News tab: '+name,async page=>{
        const tab=page.getByRole('tab',{name,exact:true});
        await guardedClick(tab);
        await expect(tab).toHaveAttribute('aria-selected','true',{timeout:TIMEOUT});
        const panel=page.getByRole('tabpanel',{name,exact:true});
        await expect(panel).toBeVisible({timeout:TIMEOUT});
        await expect(panel.getByRole('link').first()).toBeVisible({timeout:TIMEOUT});
        return {evidence:'Selected tab and visible article link in named panel'};
      },['Click '+name+' tab','Verify aria-selected=true','Verify visible panel and article link']);
    }
    add('mp-load-more','Load more news increases unique article links',async page=>{
      const button=page.getByRole('button',{name:'Load more articles',exact:true});
      if(!await button.isVisible()||!await button.isEnabled())throw new Skip('Load more is not available in this viewport/state');
      const before=await entries(page,articles);
      check(before.length>0,'No initial article links');
      await guardedClick(button);
      await expect.poll(async()=> (await entries(page,articles)).length,{timeout:TIMEOUT}).toBeGreaterThan(before.length);
      return {evidence:before.length+' → '+(await entries(page,articles)).length+' unique article links'};
    },['Count unique article links','Click Load more articles','Verify count increases']);
    add('mp-sponsor-pagination','Sponsor pagination moves to a new page',async page=>{
      const counter=page.getByRole('heading',{name:/^\s*\d+\s*\/\s*\d+\s*$/}).first();
      if(!await counter.isVisible())throw new Skip('No visible sponsor page counter');
      const text=await counter.innerText();
      const match=text.match(/(\d+)\s*\/\s*(\d+)/);
      if(!match||Number(match[2])<=1||Number(match[1])>=Number(match[2]))throw new Skip('No next sponsor page available');
      const controls=counter.locator('..').getByRole('button');
      if(await controls.count()!==2)throw new Skip('Cannot reliably identify the previous/next pair without site-specific refinement');
      const next=controls.last();
      if(!await next.isEnabled())throw new Skip('Next sponsor button disabled');
      const before=await entries(page,publishers);
      await guardedClick(next);
      await expect.poll(async()=> (await counter.innerText()).match(/(\d+)\s*\//)?.[1],{timeout:TIMEOUT}).toBe(String(Number(match[1])+1));
      await expect.poll(async()=>different(await entries(page,publishers),before),{timeout:TIMEOUT}).toBe(true);
      return {evidence:'Page '+text.trim()+' → '+(await counter.innerText()).trim()+'; publisher links changed'};
    },['Locate sponsor counter and unambiguous prev/next controls','Click next','Verify counter increments and publisher links change']);
    add('mp-publisher-search','Publisher search narrows visible results',async page=>{
      const search=page.getByPlaceholder('Search publisher...', {exact:true});
      if(!await search.isVisible())throw new Skip('Publisher search is not available');
      const before=await entries(page,publishers);
      const first=page.locator(publishers).filter({visible:true}).first();
      if(before.length<2||!await first.count())throw new Skip('Insufficient publisher results to test narrowing');
      const data=await first.evaluate(e=>({href:e.href,label:e.getAttribute('aria-label')||e.querySelector('img[alt]')?.alt||e.innerText.trim()}));
      if(!data.label)throw new Skip('No reliable publisher search term identified');
      await guardedFill(search,data.label);
      await expect.poll(async()=>{
        const after=await entries(page,publishers);
        return after.length>0&&after.length<before.length&&after.includes(data.href);
      },{timeout:TIMEOUT}).toBe(true);
      const after=await entries(page,publishers);
      await guardedFill(search,'');
      return {evidence:'Search term '+data.label+' narrowed results to '+after.length+' publisher links; matching publisher remains'};
    },['Read a publisher name from current results','Enter name in publisher search','Confirm matching publisher remains and result count decreases','Clear test input']);
    add('mp-location-filter','Location filter selects India and updates articles',async page=>{
      const trigger=page.getByRole('button',{name:/^Filter by location:/});
      if(!await trigger.isVisible())throw new Skip('Location filter not visible');
      const before=await entries(page,articles);
      await guardedClick(trigger);
      const option=page.getByRole('option',{name:'India',exact:true});
      if(!await option.isVisible()){await trigger.press('Escape').catch(()=>{});throw new Skip('India option not present');}
      await guardedClick(option);
      await expect(page.getByRole('button',{name:'Filter by location: India',exact:true})).toBeVisible({timeout:TIMEOUT});
      await expect.poll(async()=>different(await entries(page,articles),before),{timeout:TIMEOUT}).toBe(true);
      return {evidence:'India label selected and article link set changed; geographic accuracy not assessed'};
    },['Open location filter','Select India','Verify selected label and changed article links']);
    add('mp-article-navigation','Article opens from the public news list',async page=>{
      const link=page.locator(articles).filter({visible:true}).first();
      if(!await link.count())throw new Skip('No visible article link');
      const target=await link.evaluate(el=>({url:el.href,target:el.target,headline:el.querySelector('img[alt]')?.alt||''}));
      const expected=new URL(target.url);
      if(target.target==='_blank'||expected.origin!==new URL(page.url()).origin||!/^\/news\/[^/]+\/[^/]+\/?$/.test(expected.pathname))throw new Skip('Article link is not a same-tab public detail route');
      await guardedClick(link);
      await expect.poll(()=>new URL(page.url()).pathname.replace(/\/$/,''),{timeout:TIMEOUT}).toBe(expected.pathname.replace(/\/$/,''));
      const heading=page.locator('h1:visible').first();
      await expect(heading).toBeVisible({timeout:TIMEOUT});
      if(target.headline.length>10)await expect(heading).toContainText(target.headline,{timeout:TIMEOUT,ignoreCase:true});
      return {evidence:'Navigated to '+expected.pathname+' and visible article heading verified'};
    },['Read public article link','Click same-tab article link','Verify target pathname and visible article heading']);
  }
  if(profile?.builtIn==='megaproject'&&/^\/news\/[^/]+\/[^/]+\/?$/.test(pathname)){
    add('mp-article-detail','Article detail page displays a heading',async page=>{
      await expect(page.locator('h1:visible').first()).toBeVisible({timeout:TIMEOUT});
      return {evidence:'Visible article heading; article text or membership entitlement not verified'};
    },['Open discovered news article','Verify visible heading']);
  }
  for(const j of profile?.journeys||[]){
    if(j.path.replace(/\/$/,'')!==pathname.replace(/\/$/,'')||j.device&&j.device!=='all'&&j.device!==device)continue;
    add(j.id,j.name,page=>runJourney(page,j),j.steps.map(s=>s.type+' '+s.selector));
  }
  return result;
}
async function runFunctional(page,profile,record,onFinding,capture){
  const specs=makeSpecs(profile,new URL(record.url).pathname,record.device);
  return executeSpecs(specs,page,record,onFinding,capture);
}
async function executeSpecs(specs,page,record,onFinding,capture){
  for(const spec of specs){
    const start=Date.now(),writes=record.blockedWrites;
    const result={id:spec.id,name:spec.name,page:record.url,device:record.device,status:'passed',steps:spec.steps||[],evidence:'',durationMs:0,screenshot:null};
    try{
      const value=await spec.fn(page);
      result.evidence=value?.evidence||'Assertions passed';
      if(value?.steps)result.steps=value.steps;
    }catch(e){
      result.status=e instanceof Skip?'skipped':record.blockedWrites>writes||record.blockedWrites>0?'blocked':'failed';
      result.evidence=String(e.message).slice(0,750);
      if(e.steps)result.steps=e.steps;
    }
    result.durationMs=Date.now()-start;
    if(result.status==='failed'){
      onFinding('FUNCTIONAL_'+spec.id,'high','Functional test failed: '+spec.name,result.evidence);
      result.screenshot=await capture(spec.id);
    }else if(result.status==='blocked')onFinding('FUNCTIONAL_BLOCKED','info','Functional test inconclusive: '+spec.name,result.evidence);
    record.functionalTests.push(result);
  }
}
module.exports={makeSpecs,runFunctional,runJourney,executeSpecs,different,Skip};
