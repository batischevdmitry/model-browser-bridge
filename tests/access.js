// Exercise popup and native request interleaving with a deterministic WebExtension stub.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const values = new Map();
const event = {addListener() {}};
let popup;
const browser = {
  tabs: {
    onRemoved:event, onCreated:event, query:async()=>[{id:1}],
    get:async id=>({id,url:'http://localhost/',status:'complete'}),
    update:async()=>{}, executeScript:async()=>['read']
  },
  runtime:{onMessage:{addListener:f=>popup=f}},
  webNavigation:{onCommitted:event},
  storage:{local:{set:async()=>{},get:async()=>({})}},
  browserAction:{setBadgeText:async()=>{},setBadgeBackgroundColor:async()=>{}},
  sessions:{
    setTabValue:async(id,key,value)=>values.set(id,value),
    getTabValue:async id=>values.get(id),removeTabValue:async id=>values.delete(id)
  }
};
const source = fs.readFileSync('addon/background.js','utf8').split('restore().then')[0];
const context = {browser,console,setTimeout,clearTimeout,AbortController,URL,pageAction:()=>{}};
vm.runInNewContext(source.replace('commandTimeout = 30000','commandTimeout = 150')
  .replace('bounded(1000,','bounded(30,'),context);
(async()=>{
  const send = (action, extra={})=>context.execute({action,session:'A',...extra});
  await context.remember(context.stateFor('A'),1);
  await assert.rejects(send('read',{session:'B',tab_id:1}));
  await send('handoff');
  await assert.rejects(send('tabs'));
  await popup({action:'pause',value:true});
  await popup({action:'pause',value:false});
  assert.equal(context.stateFor('A').paused,true);
  context.stateFor('A').paused=false;
  await context.restore();
  assert.equal(context.stateFor('A').paused,true);
  await popup({action:'resume_session',session:'A'});
  const click=send('click',{tab_id:1});
  setTimeout(()=>popup({action:'release',tab:1}),50);
  await assert.rejects(click);
  assert.equal(values.size,0);
  let receive, resume;
  const replies = new Map();
  browser.runtime.getManifest = () => ({version:'test'});
  browser.runtime.connectNative = () => ({
    onMessage:{addListener:f=>receive=f}, onDisconnect:event,
    postMessage:reply=>replies.get(reply.id)(reply)
  });
  context.connect();
  const request = (id, action, session='A') => new Promise(resolve=>{
    replies.set(id,resolve);
    receive({id, action, session, url:'http://localhost/'});
  });
  await context.remember(context.stateFor('A'),1);
  browser.tabs.create = () => new Promise(resolve=>{resume=resolve;});
  browser.tabs.executeScript = () => new Promise(()=>{});
  const stuck = request(1,'new_tab');
  const queued = request(2,'click');
  assert.match((await request(3,'status')).result.text,/Firefox/);
  assert.ok((await request(4,'tabs','B')).result);
  assert.match((await stuck).error,/время/);
  assert.match((await queued).error,/устарел|время/);
  assert.ok((await request(5,'tabs')).result);
  resume({id:9});
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual([...context.stateFor('A').ids],[1]);
  console.log('PASS timeout, independent status, queue recovery, late tab creation');
  console.log('PASS session isolation, persistence, release during click');
})().catch(error=>{console.error(error);process.exitCode=1;});
