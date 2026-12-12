'use strict';
// Real installed packet codec/dispatcher, memory-only transport and a controlled clock.
// The one-second peer model reproduces the observed 962 ms unanswered request;
// it is a regression model, not an observation of the private server's code.
const assert = require('assert').strict;
const path = require('path');
const moduleRoot = path.resolve(__dirname, '..');
const toolbox = process.argv[2] || path.resolve(moduleRoot, '..', '..');
global.TeraProxy = {DevMode:false};
const Dispatch = require(path.join(toolbox, 'node_modules/tera-network-proxy/lib/connection/dispatch'));
const data = require(path.join(toolbox, 'data/data.json'));
const setup = require(path.join(moduleRoot, 'lib/instant'));
const originalNow = Date.now;
const item = {contract:41, dbid:99223344n, id:981016};
let fixtures = [], passed = 0, failed = 0;

function fixture({unavailable=[], reject=false, patch=100}={}) {
  let now=0, sequence=0, sending=null;
  const timers=new Map(), sent=[], client=[], commands=new Map();
  Date.now=()=>now;
  const codec=new Dispatch({metadata:{protocolVersion:376012, majorPatchVersion:patch,
    minorPatchVersion:2, platform:'pc', dataFolder:path.join(toolbox,'data'),
    maps:{protocol:data.maps[376012],sysmsg:{}}},
    sendServer:packet=>sent.push({ms:now,name:sending,
      event:codec.fromRaw(sending,1,packet)}), sendClient:packet=>client.push(packet)});
  const config={instant:{enchant:true,upgrade:true,soulbind:true,merge:true,dismantle:true}};
  const mod={majorPatchVersion:patch,dispatch:codec,info:{path:moduleRoot},
    hook:(...args)=>codec.hook('game-utils',...args),
    tryHook(...args){if(unavailable.includes(args[0]))return null;try{return this.hook(...args);}catch(_){return null;}},
    unhook:token=>codec.unhook(token),
    toServer(name,version,event){sending=name;try{return codec.write(true,name,version,event);}finally{sending=null;}},
    toClient:(...args)=>codec.write(false,...args),
    setTimeout(fn,delay){const token=++sequence;timers.set(token,{fn,at:now+Math.max(0,delay)});return token;},
    clearTimeout:token=>timers.delete(token),nextTick:fn=>fn(),
    game:{me:{is:()=>false}},command:{add:(name,fn)=>commands.set(name,fn),message(){}},warn(){}};
  if(reject)codec.hook('foreign','C_REQUEST_ENCHANT',1,{filter:{fake:true}},()=>false);
  const instance=setup(mod,config,()=>{});
  const f={sent,client,timers,config,commands,codec,instance,
    out(name,event){return codec.handle(codec.toRaw(name,1,event),false,false);},
    incoming(name,version,event){return codec.handle(codec.toRaw(name,version,event),true,false);},
    register(target=item){return this.out('C_REGISTER_ENCHANT_ITEM',target);},
    start(target=item){return this.out('C_START_ENCHANT',{contract:target.contract});},
    request(target=item){return this.out('C_REQUEST_ENCHANT',target);},
    result(target=item,result=1){return this.incoming('S_RESULT_ENCHANT',2,{...target,result,enchant:10});},
    at(time){assert(time>=now);let iterations=0;for(;;){
      const next=[...timers].filter(([,t])=>t.at<=time).sort((a,b)=>a[1].at-b[1].at)[0];
      if(!next)break;assert(++iterations<100,'timer loop');timers.delete(next[0]);now=next[1].at;next[1].fn();
    }now=time;},
    dispose(){instance.reset();codec.destructor();}};
  fixtures.push(f);return f;
}
function test(name,fn){try{fn();passed++;console.log('PASS '+name);}catch(error){
  failed++;console.error('FAIL '+name+'\n'+error.stack);
}finally{for(const f of fixtures.splice(0))f.dispose();Date.now=originalNow;}}

test('replays the captured unanswered third click without sending inside the peer interval',()=>{
  const f=fixture(),first={...item,dbid:11n,id:981076};
  f.at(4422);f.register(first);f.at(6544);assert.equal(f.start(first),false);
  f.at(6634);f.result(first);f.at(8158);f.register();
  f.at(9404);f.start();f.at(9492);f.result({...item,contract:52});
  f.at(10365);assert.equal(f.start(),false);
  assert.equal(f.sent.length,2,'the native third click must queue, not disappear at the peer');
  f.at(10491);assert.equal(f.sent.length,2);
  f.at(10492);assert.equal(f.sent.length,3);
  assert(f.sent[2].ms-f.sent[1].ms>=1000);
  assert.deepEqual(f.sent[2].event,item);
  f.at(10582);f.result();f.at(12549);assert.equal(f.request(),false);
  assert.equal(f.sent.length,3,'late native completion cannot spend materials a second time');
});
test('first deliberate click remains immediate and result bytes are unmodified',()=>{
  const f=fixture();f.register();f.start();assert.equal(f.sent[0].ms,0);
  f.at(90);const raw=f.codec.toRaw('S_RESULT_ENCHANT',2,{...item,result:1,enchant:10});
  assert.deepEqual(f.incoming('S_RESULT_ENCHANT',2,{...item,result:1,enchant:10}),raw);
  f.at(5000);assert.equal(f.sent.length,1,'no autonomous next enchant');
});
test('a hundred rapid clicks coalesce into one queued action without postponing it',()=>{
  const f=fixture();f.register();f.start();f.at(100);f.result();
  for(let t=200;t<300;t++){f.at(t);f.start();}
  assert.equal(f.sent.length,1);assert.equal(f.timers.size,1);
  f.at(1099);assert.equal(f.sent.length,1);
  f.at(1100);assert.equal(f.sent.length,2);assert.equal(f.timers.size,0);
  f.at(1200);f.result();f.at(10000);assert.equal(f.sent.length,2);
});
test('an outstanding unanswered action is never retried or timed out into another spend',()=>{
  const f=fixture();f.register();f.start();f.at(200);f.start();f.request();
  f.at(60000);assert.equal(f.sent.length,1);assert.equal(f.timers.size,0);
});
test('very late acknowledgement anchors the next queued action to that real result',()=>{
  const f=fixture();f.register();f.start();f.at(5000);f.result();
  f.at(5100);f.start();f.at(5999);assert.equal(f.sent.length,1);
  f.at(6000);assert.equal(f.sent.length,2);
});
test('each real result kind retains result ownership and permits one subsequent queued action',()=>{
  for(const result of [1,2,3,4,5]){
    const f=fixture();f.register();f.start();f.at(100);f.result({...item,contract:52,id:981017},result);
    f.at(200);f.start();assert.equal(f.request({...item,contract:52}),false);
    f.at(1100);assert.equal(f.sent.length,2);f.dispose();fixtures.pop();
  }
});
test('selection change cancels the old queue and preserves connection-wide pacing',()=>{
  const f=fixture(),other={...item,dbid:33n};f.register();f.start();f.at(100);f.result();
  f.at(200);f.start();f.at(300);f.register(other);f.at(1100);assert.equal(f.sent.length,1);
  f.start(other);assert.equal(f.sent.length,2);assert.equal(f.sent[1].event.dbid,33n);
});
test('a different item clicked before the interval expires queues only that selected item',()=>{
  const f=fixture(),other={...item,dbid:33n};f.register();f.start();f.at(100);f.result();
  f.at(200);f.register(other);f.start(other);f.at(1100);
  assert.equal(f.sent.length,2);assert.equal(f.sent[1].event.dbid,33n);
});
test('unregister, client cancel, server cancel and module reset cancel the queued action',()=>{
  for(const how of ['unregister','client','server','reset']){
    const f=fixture();f.register();f.start();f.at(100);f.result();f.at(200);f.start();
    if(how==='unregister')f.out('C_UNREGISTER_ENCHANT_ITEM',item);
    if(how==='client')f.out('C_CANCEL_CONTRACT',{type:32,id:item.contract});
    if(how==='server')f.incoming('S_CANCEL_CONTRACT',1,{type:32,id:item.contract});
    if(how==='reset')f.instance.reset();
    f.at(10000);assert.equal(f.sent.length,1,how);assert.equal(f.timers.size,0,how);
    f.dispose();fixtures.pop();
  }
});
test('disabling from command or UI cancels a queued action without changing the native workflow',()=>{
  for(const how of ['command','UI']){
    const f=fixture();f.register();f.start();f.at(100);f.result();f.at(200);f.start();
    if(how==='command')f.commands.get('instant')('enchant','off');else f.config.instant.enchant=false;
    f.at(2000);assert.equal(f.sent.length,1);assert.notEqual(f.start(),false);
    assert.notEqual(f.request(),false);f.dispose();fixtures.pop();
  }
});
test('a fake or silenced result cannot release a pending action',()=>{
  const f=fixture();f.register();f.start();
  f.codec.hook('foreign','S_RESULT_ENCHANT',2,{order:-10},()=>false);
  f.at(100);f.result();f.at(200);f.start();f.at(5000);assert.equal(f.sent.length,1);
});
test('a UI off/on cycle retires the old click immediately',()=>{
  const f=fixture();f.register();f.start();f.at(100);f.result();f.at(200);f.start();
  f.config.instant.enchant=false;f.instance.refresh();f.config.instant.enchant=true;f.instance.refresh();
  f.at(1100);assert.equal(f.sent.length,1);assert.equal(f.timers.size,0);
});
test('a duplicate completed result cannot postpone the queued manual click',()=>{
  const f=fixture();f.register();f.start();f.at(100);f.result();f.at(200);f.start();
  f.at(500);f.result();f.at(1100);assert.equal(f.sent.length,2);
});
test('result identity remains DBID-based and unrelated results cannot extend the deadline',()=>{
  const f=fixture();f.register();f.start();f.at(100);f.result({...item,contract:52,id:981099});
  f.at(200);f.start();f.at(500);f.result({...item,dbid:44n});f.at(1100);
  assert.equal(f.sent.length,2);assert.equal(f.request({...item,contract:52}),false);
});
test('missing lifecycle hooks keep native Enchant available',()=>{
  for(const missing of ['S_RESULT_ENCHANT','C_UNREGISTER_ENCHANT_ITEM']){
    const f=fixture({unavailable:[missing]});f.register();assert.notEqual(f.start(),false);
    assert.notEqual(f.request(),false);assert.equal(f.sent.length,0);f.dispose();fixtures.pop();
  }
});
test('a rejected injected handoff falls back to the genuine client path without automatic retry',()=>{
  const f=fixture({reject:true});f.register();assert.notEqual(f.start(),false);
  assert.notEqual(f.request(),false);f.at(10000);assert.equal(f.sent.length,0);
});
test('a rejected queued follow-up cannot release the preceding paid native completion',()=>{
  const f=fixture();f.register();f.start();f.at(100);f.result();f.at(200);f.start();
  const block=f.codec.hook('foreign','C_REQUEST_ENCHANT',1,{filter:{fake:true}},()=>false);
  f.at(1100);assert.equal(f.sent.length,1);assert.equal(f.request(),false);
  f.codec.unhook(block);f.at(1200);f.start();assert.equal(f.sent.length,2);
  f.at(1300);f.result();assert.equal(f.request(),false);
});
test('a rejected immediate follow-up retains the preceding paid completion guard',()=>{
  const f=fixture();f.register();f.start();f.at(100);f.result();f.at(2000);
  f.codec.hook('foreign','C_REQUEST_ENCHANT',1,{filter:{fake:true}},()=>false);
  assert.equal(f.start(),false);assert.equal(f.request(),false);assert.equal(f.sent.length,1);
});
test('another contract and item cannot replace an unresolved transaction',()=>{
  const f=fixture(),other={...item,contract:52,dbid:33n};
  f.register();f.start();f.at(50);f.register(other);f.start(other);
  assert.equal(f.sent.length,1);assert.equal(f.request(),false);
  f.at(100);f.result();f.at(200);f.start(other);f.at(1100);
  assert.equal(f.sent.length,2);assert.equal(f.sent[1].event.dbid,other.dbid);
});
test('an old paid item stays protected after a queued handoff to another contract and item',()=>{
  const f=fixture(),other={...item,contract:52,dbid:33n};
  f.register();f.start();f.at(100);f.result();f.at(200);f.register(other);f.start(other);
  f.at(1100);assert.equal(f.sent.length,2);assert.equal(f.request(),false);
  assert.equal(f.request({...item,contract:53}),false,'an alias must not bypass item protection');
  f.at(1200);f.result(other);assert.equal(f.request(other),false);
});
test('paid-item history is retired on contract closure and reset',()=>{
  for(const how of ['client','server','reset']){
    const f=fixture(),other={...item,contract:52,dbid:33n};
    f.register();f.start();f.at(100);f.result();f.at(200);f.register(other);f.start(other);
    f.at(1100);f.at(1200);f.result(other);assert.equal(f.request(),false);
    if(how==='client')f.out('C_CANCEL_CONTRACT',{type:32,id:item.contract});
    if(how==='server')f.incoming('S_CANCEL_CONTRACT',1,{type:32,id:item.contract});
    if(how==='reset')f.instance.reset();
    assert.notEqual(f.request(),false,how);f.dispose();fixtures.pop();
  }
});
test('legacy Enchant and Evolution retain their immediate behavior',()=>{
  const f=fixture({patch:78});f.register();f.start();f.register();f.start();assert.equal(f.sent.length,2);
  f.dispose();fixtures.pop();const g=fixture();
  g.out('C_REGISTER_EVOLUTION_ITEM',item);g.out('C_START_EVOLUTION',{contract:item.contract});
  assert.equal(g.sent.length,1);assert.equal(g.sent[0].name,'C_REQUEST_EVOLUTION');
  assert.equal(g.out('C_REQUEST_EVOLUTION',item),false);assert.equal(g.timers.size,0);
});
console.log('TOTAL '+passed+' passed, '+failed+' failed; actual376012 dispatcher on '+process.version+'; no live network/item use.');
process.exitCode=failed?1:0;
