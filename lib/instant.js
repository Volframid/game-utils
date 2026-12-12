'use strict';

module.exports=function instant(mod,config,open){
  const registered={enchant:null,upgrade:null},pending=new Map();
  // Retain suppression for previously accelerated items until their Forge
  // contract closes; selecting another item does not cancel old client timers.
  const nativeEnchant=new Map();
  let queuedEnchant=null,enchantTimer=null,enchantReadyAt=0;
  // The captured 962 ms follow-up received no result; all captured successful
  // follow-ups were >=1007 ms apart. Pace from a genuine acknowledgement so
  // packet travel time cannot shorten the interval at the server.
  const enchantInterval=1000;
  const trace=require('./forge-trace')(mod,()=>({enabled:config.instant.enchant,
    tracksResult:tracksEnchantResult,registered:registered.enchant,attempt:enchantOwner()?.[1]}));
  const purposes=['enchant','upgrade','soulbind','merge','dismantle','cards'];
  function key(purpose,id){return purpose+':'+id;}
  function send(purpose,id,name,payload,owner=true){
    if(!Number.isInteger(id)||id<=0)return false;
    if(pending.has(key(purpose,id)))return true;
    const forwarded=mod.toServer(name,1,payload)!==false;
    if(!forwarded){if(purpose==='enchant')trace.record('instant-handoff',{contract:id,...payload},{forwarded:false});return false;}
    for(const entry of [...pending.keys()])if(entry.startsWith(purpose+':'))pending.delete(entry);
    pending.set(key(purpose,id),owner);
    if(purpose==='enchant'&&typeof owner==='object')nativeEnchant.set(payload.dbid,id);
    if(purpose==='enchant')trace.record('instant-handoff',payload,{forwarded:true});
    return true;
  }
  function duplicate(purpose,id){if(pending.has(key(purpose,id)))return false;}
  function sameForgeItem(entry,event){
    return entry&&entry.contract===event.contract&&entry.dbid===event.dbid&&entry.id===event.id;
  }
  function enchantOwner(){
    for(const entry of pending)if(entry[0].startsWith('enchant:'))return entry;
  }
  function clearQueuedEnchant(){
    if(enchantTimer!==null)mod.clearTimeout(enchantTimer);
    enchantTimer=null;queuedEnchant=null;
  }
  function dispatchQueuedEnchant(){
    enchantTimer=null;
    const entry=queuedEnchant;
    if(!entry)return;
    if(!config.instant.enchant||!sameForgeItem(registered.enchant,entry)){clearQueuedEnchant();return;}
    const owner=enchantOwner();
    if(owner&&!owner[1].completed)return;
    const wait=enchantReadyAt-Date.now();
    if(wait>0){enchantTimer=mod.setTimeout(dispatchQueuedEnchant,wait);return;}
    queuedEnchant=null;
    if(owner?.[1].completed)pending.delete(owner[0]);
    const forwarded=send('enchant',entry.contract,'C_REQUEST_ENCHANT',entry,{...entry,completed:false});
    if(!forwarded&&owner?.[1].completed&&sameForgeItem(registered.enchant,entry)){
      pending.set(owner[0],owner[1]);
    }
    trace.record('queued-start-dispatched',entry,{forwarded});
  }
  function queueEnchant(entry){
    if(sameForgeItem(queuedEnchant,entry))return;
    clearQueuedEnchant();queuedEnchant={...entry};
    const wait=Math.max(0,enchantReadyAt-Date.now());
    enchantTimer=mod.setTimeout(dispatchQueuedEnchant,wait);
    trace.record('start-queued',entry,{waitMs:wait});
  }
  const visible={order:Number.MAX_SAFE_INTEGER,filter:{fake:false,modified:null,silenced:false}};
  const enchantResultHook=mod.majorPatchVersion>=79&&mod.tryHook('S_RESULT_ENCHANT',2,visible,event=>{
    const attempt=enchantOwner()?.[1];
    // The result belongs to the outstanding item instance. Its contract and
    // template can differ from the client's registered request.
    const matches=Boolean(attempt&&!attempt.completed&&attempt.dbid===event.dbid);
    if(matches){
      attempt.completed=true;enchantReadyAt=Date.now()+enchantInterval;
      if(queuedEnchant&&enchantTimer===null)enchantTimer=mod.setTimeout(dispatchQueuedEnchant,enchantInterval);
    }
    trace.record('result-ownership',event,{matches});
  });
  const enchantUnregisterHook=enchantResultHook&&mod.tryHook('C_UNREGISTER_ENCHANT_ITEM',1,visible,event=>{
    if(sameForgeItem(registered.enchant,event)){clearQueuedEnchant();registered.enchant=null;}
  });
  const tracksEnchantResult=Boolean(enchantUnregisterHook);
  if(enchantResultHook&&!tracksEnchantResult)mod.unhook(enchantResultHook);
  for(const [purpose,kind,minPatch] of [['enchant','ENCHANT',61],['upgrade','EVOLUTION',79]])if(mod.majorPatchVersion>=minPatch){
    const trackResult=purpose==='enchant'&&tracksEnchantResult;
    // Keep the native workflow if any required Enchant lifecycle hook is unavailable.
    if(purpose==='enchant'&&mod.majorPatchVersion>=79&&!trackResult)continue;
    mod.hook('C_REGISTER_'+kind+'_ITEM',1,trackResult?visible:{filter:{fake:false}},event=>{
      if(trackResult&&queuedEnchant&&!sameForgeItem(queuedEnchant,event))clearQueuedEnchant();
      registered[purpose]={contract:event.contract,dbid:event.dbid,id:event.id};
      if(!trackResult)pending.delete(key(purpose,event.contract));
    });
    mod.hook('C_START_'+kind,1,{filter:{fake:false}},event=>{
      const entry=registered[purpose];
      const previous=trackResult&&enchantOwner();
      if(trackResult){
        const attempt=previous?.[1];
        // There can only be one unresolved Enchant, including across item or
        // contract changes. Do not replace the owner before its real result.
        if(attempt&&!attempt.completed){trace.record('start-waiting-for-result',entry||event);return false;}
      }
      if(config.instant[purpose]&&entry&&entry.contract===event.contract){
        const {contract,dbid,id}=entry;
        if(trackResult&&(typeof dbid!=='bigint'||dbid<=0n))return;
        if(trackResult&&Date.now()<enchantReadyAt){queueEnchant(entry);return false;}
        if(trackResult){
          clearQueuedEnchant();
          const owner=enchantOwner();
          if(owner?.[1].completed)pending.delete(owner[0]);
        }
        if(send(purpose,contract,'C_REQUEST_'+kind,{contract,dbid,id},trackResult?{...entry,completed:false}:true))return false;
        if(previous?.[1].completed&&sameForgeItem(registered.enchant,entry)){
          // A rejected follow-up must not release the already-paid attempt's
          // indistinguishable delayed native completion.
          pending.set(previous[0],previous[1]);return false;
        }
      }
      if(trackResult){
        const owner=enchantOwner();
        if(owner?.[1].completed)pending.delete(owner[0]);
        if(!config.instant.enchant&&entry?.contract===event.contract)nativeEnchant.delete(entry.dbid);
      }
    });
    mod.hook('C_REQUEST_'+kind,1,{filter:{fake:false}},event=>{
      const attempt=trackResult&&enchantOwner()?.[1];
      if((attempt&&attempt.dbid===event.dbid)||(trackResult&&
        (queuedEnchant?.dbid===event.dbid||nativeEnchant.has(event.dbid)))){
        trace.record('native-completion-suppressed',event);return false;
      }
      return duplicate(purpose,event.contract);
    });
  }
  mod.hook('C_BIND_ITEM_BEGIN_PROGRESS',1,{filter:{fake:false}},event=>{
    if(!config.instant.soulbind)return;
    if(send('soulbind',event.contractId,'C_BIND_ITEM_EXECUTE',{contractId:event.contractId}))mod.nextTick(()=>{
      if(pending.has(key('soulbind',event.contractId)))mod.toClient('S_CANCEL_CONTRACT',1,{type:32,id:event.contractId});
    });
  });
  mod.hook('C_BIND_ITEM_EXECUTE',1,{filter:{fake:false}},event=>duplicate('soulbind',event.contractId));
  mod.hook('S_REQUEST_CONTRACT',mod.majorPatchVersion>107?2:1,{filter:{fake:false}},event=>{
    if(!config.instant.merge||event.type!==33||!mod.game.me.is(event.senderId))return;
    if(send('merge',event.id,'C_MERGE_ITEM_EXECUTE',{contractId:event.id}))mod.nextTick(()=>{
      if(pending.has(key('merge',event.id)))mod.toClient('S_CANCEL_CONTRACT',1,{type:33,id:event.id});
    });
  });
  mod.hook('C_MERGE_ITEM_EXECUTE',1,{filter:{fake:false}},event=>duplicate('merge',event.contractId));
  if(mod.majorPatchVersion>=77){
    mod.hook('C_RQ_START_SOCIAL_ON_PROGRESS_DECOMPOSITION',1,{filter:{fake:false}},event=>{
      if(config.instant.dismantle&&send('dismantle',event.contract,'C_RQ_COMMIT_DECOMPOSITION_CONTRACT',{contract:event.contract}))return false;
    });
    mod.hook('C_RQ_COMMIT_DECOMPOSITION_CONTRACT',1,{filter:{fake:false}},event=>duplicate('dismantle',event.contract));
  }
  function cancel(event,client=false){
    if(queuedEnchant?.contract===event.id)clearQueuedEnchant();
    for(const [dbid,contract] of nativeEnchant)if(contract===event.id)nativeEnchant.delete(dbid);
    const selection=registered.enchant;
    if(client&&selection&&selection.contract===event.id){
      const attempt=enchantOwner()?.[1];
      // Closing a renewed contract still leaves the previous native completion to suppress.
      if(attempt&&attempt.dbid===selection.dbid)attempt.completed=true;
    }
    for(const entry of pending.keys())if(entry.endsWith(':'+event.id))pending.delete(entry);
    for(const purpose of Object.keys(registered)){
      if(registered[purpose]?.contract===event.id)registered[purpose]=null;
    }
  }
  mod.hook('S_CANCEL_CONTRACT',1,{filter:{fake:false}},event=>cancel(event));
  mod.hook('C_CANCEL_CONTRACT',1,tracksEnchantResult?visible:{filter:{fake:false}},event=>cancel(event,true));
  mod.command.add('instant',(purpose,argument)=>{
    if(!purpose||purpose==='gui')return open('inventory');
    if(purpose==='trace')return trace.command(argument);
    if(!purposes.includes(purpose))return mod.command.message('instant '+purposes.join('/')+' [on/off] | trace [on/off/status]');
    if(argument!==undefined&&!['on','off'].includes(argument))return mod.command.message('Use on or off.');
    config.instant[purpose]=argument===undefined?!config.instant[purpose]:argument==='on';
    if(purpose==='enchant'&&!config.instant.enchant)clearQueuedEnchant();
    const restart = purpose==='cards'?' Restart TERA to apply.':'';
    mod.command.message('Instant '+purpose+': '+(config.instant[purpose]?'ON':'OFF')+restart);
  });
  return {
    refresh(){if(!config.instant.enchant)clearQueuedEnchant();},
    reset(){clearQueuedEnchant();enchantReadyAt=0;trace.stop('reset',true);registered.enchant=null;registered.upgrade=null;pending.clear();nativeEnchant.clear();}
  };
};
