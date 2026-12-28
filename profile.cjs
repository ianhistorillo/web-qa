'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const megaproject=require('./profiles/megaproject.json');
const generic=()=>({name:'generic',seedPaths:[],journeys:[]});
const types=new Set(['visible','textIncludes','attributeEquals','valueEquals','countAtLeast','click','fill','selectOption','captureCount','countGreater','captureHrefs','hrefsChanged','nativeEmailValidation']);
function parseTarget(value){
  const raw=String(value||'').trim();
  const url=new URL(raw.includes('://')?raw:'https://'+raw);
  if(!['https:','http:'].includes(url.protocol)||url.username||url.password||url.search||url.hash)throw Error('Enter an HTTP(S) page URL without credentials, query or fragment');
  return url;
}
function validateProfile(profile,origin){
  if(!profile||typeof profile.name!=='string'||!profile.name.trim())throw Error('Profile requires a name');
  if(profile.origin!==origin)throw Error('Profile origin must match target origin: '+origin);
  if(profile.builtIn)throw Error('Custom profiles cannot enable built-in site workflows');
  if(!Array.isArray(profile.seedPaths)||!Array.isArray(profile.journeys))throw Error('Profile requires seedPaths and journeys arrays');
  if(profile.seedPaths.length>100||profile.journeys.length>50)throw Error('Profile is too large');
  for(const p of profile.seedPaths)if(typeof p!=='string'||!p.startsWith('/')||p.startsWith('//')||/[?#]/.test(p))throw Error('Seed paths must be relative to the target origin, without query or fragment');
  const ids=new Set();
  for(const j of profile.journeys){
    if(typeof j.id!=='string'||!/^[-a-zA-Z0-9_]{1,80}$/.test(j.id)||ids.has(j.id)||['public-render','http-navigation','native-email-validation','native-required-validation'].includes(j.id)||typeof j.name!=='string'||typeof j.path!=='string'||!j.path.startsWith('/')||j.path.startsWith('//')||/[?#]/.test(j.path)||!['desktop','mobile','all',undefined].includes(j.device)||!Array.isArray(j.steps)||j.steps.length<1||j.steps.length>20)throw Error('Invalid journey: '+j.id);
    ids.add(j.id);
    for(const s of j.steps){
      if(!types.has(s.type)||typeof s.selector!=='string'||!s.selector||s.selector.length>500)throw Error('Unsupported journey step: '+s.type);
      if(['fill','selectOption','textIncludes','attributeEquals','valueEquals'].includes(s.type)&&typeof s.value!=='string')throw Error('Step requires a string value: '+s.type);
      if(s.type==='attributeEquals'&&typeof s.attribute!=='string')throw Error('attributeEquals requires attribute');
      if(s.type==='countAtLeast'&&(!Number.isInteger(s.value)||s.value<1))throw Error('countAtLeast requires a positive integer');
      if(['captureCount','countGreater','captureHrefs','hrefsChanged'].includes(s.type)&&(!s.key||typeof s.key!=='string'))throw Error('Snapshot step requires key');
    }
    if(!j.steps.some(s=>['visible','textIncludes','attributeEquals','valueEquals','countAtLeast','countGreater','hrefsChanged','nativeEmailValidation'].includes(s.type)))throw Error('Journey needs at least one assertion');
  }
  return profile;
}
async function resolveProfile(requested,target){
  if(!requested||requested==='auto')return target.origin===megaproject.origin?megaproject:generic();
  if(requested==='generic')return generic();
  if(requested==='megaproject'){
    if(target.origin!==megaproject.origin)throw Error('Megaproject profile is restricted to its exact production origin');
    return megaproject;
  }
  return validateProfile(JSON.parse(await fs.readFile(path.resolve(requested),'utf8')),target.origin);
}
async function configure(config,options={}){
  const original=parseTarget(config.baseUrl);
  const target=parseTarget(options.url||config.baseUrl);
  const requested=options.profile||config.profile||'auto';
  // A CLI URL override must not silently inherit a custom origin-specific profile.
  const selected=options.url&&target.origin!==original.origin&&!options.profile?'auto':requested;
  const profile=await resolveProfile(selected,target);
  const mode=options.mode||config.mode||'all';
  if(!['all','audit','functional'].includes(mode))throw Error('Mode must be all, audit or functional');
  const seedPaths=[...new Set([...(profile.seedPaths||[]),...(profile.journeys||[]).map(j=>j.path),...(target.origin===original.origin?config.seedPaths||[]:[])])];
  return {...config,baseUrl:target.href,mode,profile:profile.name,profileData:profile,seedPaths,siteSmokeTests:false,
    ...(options.maxPages!==undefined?{maxPages:Number(options.maxPages)}:{})};
}
module.exports={parseTarget,resolveProfile,validateProfile,configure};
