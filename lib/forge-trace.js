'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const MAX_EVENTS = 600;
const DURATION_MS = 60000;
const PACKETS = [
  ['C_REGISTER_ENCHANT_ITEM',1],['C_UNREGISTER_ENCHANT_ITEM',1],
  ['C_START_ENCHANT',1],['C_REQUEST_ENCHANT',1],
  ['S_REGISTER_ENCHANT_ITEM',4],['S_RESULT_ENCHANT',2],['S_FAIL_ENCHANT',null],
  ['C_CANCEL_CONTRACT',1],['S_CANCEL_CONTRACT',1],['S_REJECT_CONTRACT',1],
  ['S_SYSTEM_MESSAGE',1]
];

module.exports = function createForgeTrace(mod, snapshot = () => null) {
  let active = null;

  function stop(reason, quiet = false) {
    if (!active) return;
    const capture = active;
    active = null;
    mod.clearTimeout(capture.timer);
    for (const hook of capture.hooks) mod.unhook(hook);
    const name = 'forge-' + process.pid + '-' + capture.start + '-' + capture.suffix + '.json';
    try {
      const directory = path.join(mod.info.path,'logs');
      fs.mkdirSync(directory,{recursive:true});
      fs.writeFileSync(path.join(directory,name),JSON.stringify({
        durationMs:Date.now()-capture.start,reason,protocol:mod.dispatch.protocolVersion,
        patch:mod.majorPatchVersion,unavailable:capture.unavailable,events:capture.events
      },null,2)+'\n',{flag:'wx'});
      if (!quiet) mod.command.message('Forge trace saved to Game-utils/logs/' + name);
    } catch (error) {
      if (mod.warn) mod.warn('Forge trace could not be saved: ' + error.message);
      if (!quiet) mod.command.message('Forge trace could not be saved: ' + error.message);
    }
  }

  function alias(table,value) {
    if (typeof value !== 'number' && typeof value !== 'bigint') return undefined;
    if (!table.has(value)) table.set(value,table.size+1);
    return table.get(value);
  }

  function identity(capture,value) {
    if (!value) return null;
    return {contract:alias(capture.contracts,value.contract),item:alias(capture.items,value.dbid),
      idField:value.id,completed:value.completed};
  }

  function record(stage,event = {},fields = {}) {
    if (!active) return;
    const capture = active;
    let state,stateError;
    try {
      const current = snapshot();
      if (current) state = {enabled:current.enabled,tracksResult:current.tracksResult,
        registered:identity(capture,current.registered),attempt:identity(capture,current.attempt)};
    } catch (error) { stateError = String(error.message).slice(0,200); }
    capture.events.push({ms:Date.now()-capture.start,stage,
      contract:alias(capture.contracts,event.contract ?? event.contractId),
      item:alias(capture.items,event.dbid ?? event.uniqueId),
      idField:event.id,itemIdField:event.itemId,
      level:event.enchant ?? event.enchantLevel,result:event.result,state,stateError,...fields});
    if (capture.events.length >= MAX_EVENTS) stop('event-limit');
  }

  function observe(name,version,data) {
    if (!active) return;
    const fields = {fake:!!data.$fake,blocked:!!data.$silenced,modified:!!data.$modified,size:data.length};
    let event;
    if (version !== null) {
      try { event = mod.dispatch.fromRaw(name,version,data); }
      catch (_) {
        if (name !== 'S_SYSTEM_MESSAGE') record(name,{}, {...fields,decoded:false});
        return;
      }
    }
    if (name.endsWith('CANCEL_CONTRACT') || name.endsWith('REJECT_CONTRACT')) {
      if (!active.contracts.has(event.id)) return;
      event = {contract:event.id};
    }
    if (name === 'S_SYSTEM_MESSAGE') {
      try {
        const messageId = mod.parseSystemMessage(event.message)?.id;
        // Keep public message identifiers only, including generic money/material
        // errors; never include system-message parameters or unrelated text.
        if (typeof messageId === 'string' && /^SMT_[A-Z0-9_]+$/.test(messageId)) {
          record(name,{}, {...fields,messageId});
        }
      } catch (_) {}
      return;
    }
    if (version === null && Buffer.isBuffer(data)) {
      // This mapped failure packet has no installed definition. Retain at most
      // 64 body bytes for field diagnosis, never an unrestricted packet stream.
      fields.bodyHex = data.subarray(4,68).toString('hex');
    }
    record(name,event,fields);
  }

  function command(mode) {
    if (mode === 'off') return stop('manual');
    if (mode === 'status') return mod.command.message(active ? 'Forge trace: ' + active.events.length + ' events' : 'Forge trace: off');
    if (mode && mode !== 'on') return mod.command.message('Use instant trace [on/off/status].');
    if (active) return mod.command.message('Forge trace is already running.');
    active = {start:Date.now(),suffix:crypto.randomBytes(3).toString('hex'),events:[],hooks:[],
      unavailable:[],contracts:new Map(),items:new Map()};
    try {
      for (const [name,version] of PACKETS) {
        const token = mod.tryHook(name,'raw',{
          order:Number.MAX_SAFE_INTEGER,filter:{fake:null,modified:null,silenced:null}
        },(_code,data) => observe(name,version,data));
        if (token) active.hooks.push(token); else active.unavailable.push(name);
      }
      active.timer = mod.setTimeout(() => stop('time-limit'),DURATION_MS);
    } catch (error) { stop('setup-failed',true); throw error; }
    mod.command.message('Forge trace on for 60 seconds. Use instant trace off to save early.');
  }

  return {command,record,stop};
};
