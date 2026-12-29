// Only invoked by verify.py with a fresh synthetic session on the local fixture.
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {NodeApiClient} from '../stage/resources/qq-bridge/src/dsh-client.js';

const {base,token,sid,economy,finalSend,bootstrap}=JSON.parse(readFileSync(0,'utf8'));
assert.match(base,/^http:\/\/127\.0\.0\.1:\d+$/);
const api=new NodeApiClient(base,undefined,{token,tokenExplicit:true,allowRemote:false});
api.browserSessionSecret=()=>null;
api.events.follow(sid);
const controller=new AbortController();
const timer=setTimeout(()=>process.exit(2),18000);
let sent=false,reply=false,completed=false;
try {
  for await(const {payload:p} of api.events.mux({},controller.signal)){
    if(p.sessionId!==sid)continue;
    if(p.type==='session/snapshot'&&!sent){
      console.log('bridge snapshot OK');
      sent=true;
      await api.callUnary('session/prompt',{sessionId:sid,mode:'queue',content:economy?[
        {type:'text',text:bootstrap?'【私聊托管】【引导唤醒】synthetic':'【私聊单图】synthetic'},
        {type:'image',mediaType:'image/png',data:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='}
      ]:[{type:'text',text:'hello'}]});
    }else if(p.type==='session/event'){
      assert(sent);
      const event=JSON.stringify(p.event);
      reply ||= event.includes(finalSend?'localReady':economy?'localObservation':'QA-OK');
      if(event.includes('turn/end')){
        assert(reply && event.includes('completed'));
        completed=true;
        console.log('bridge live reply and turn/end OK');
        controller.abort();
        break;
      }
    }
  }
  assert(completed);
}finally{
  clearTimeout(timer);
  controller.abort();
}
