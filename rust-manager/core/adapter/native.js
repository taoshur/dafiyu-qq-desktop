import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const file = fileURLToPath(new URL('./dafiyu-core.node', import.meta.url));
process.env.TOKIO_WORKER_THREADS ??= '2';
const enabled = process.env.DAFIYU_NATIVE !== '0';
export const core = enabled && existsSync(file) ? require(file) : null;
if (enabled && !core) console.warn('[bridge] Rust 模块缺失，使用 JS 兼容路径');
if (core && core.coreVersion() !== '4.13.0') throw Error('Rust 核心与桥接版本不一致');
export function localEndpoint(value, protocol) {
  try {
    const u = new URL(value);
    return u.protocol === protocol && ['127.0.0.1','localhost','[::1]'].includes(u.hostname)
      && !u.username && !u.password && !u.hash;
  } catch { return false; }
}

// The SDK keeps its echo table, reconnection policy and account refresh hooks.
export class Socket extends EventTarget {
  static CONNECTING=0; static OPEN=1; static CLOSING=2; static CLOSED=3;
  readyState=0;
  constructor(value, opts) {
    super();
    if (!core || !localEndpoint(value,'ws:') || typeof opts==='string' || (Array.isArray(opts)&&opts.length)) {
      return new globalThis.WebSocket(value,opts);
    }
    this.url=String(value);
    this.pump(opts?.headers?.cookie || '');
  }
  async pump(cookie) {
    try {
      this.channel=await core.openChannel(this.url,cookie);
      if(this.readyState!==0) return this.channel.stop();
      this.readyState=1;
      this.dispatchEvent(new Event('open'));
      while(this.readyState===1){
        const frames=await this.channel.nextFrames();
        if(!frames.length)break;
        for(const frame of frames){
          if(this.readyState!==1)return;
          if(frame.code)return this.finish(frame.code,frame.reason||'');
          this.dispatchEvent(new MessageEvent('message',{data:frame.data}));
          if(frames.length>1)await new Promise(resolve=>setImmediate(resolve));
        }
      }
    } catch(error) {
      if(this.readyState<=1)this.dispatchEvent(Object.assign(new Event('error'),{error,message:error.message}));
    } finally {
      this.channel?.stop();
      this.finish(1006,'');
    }
  }
  send(text) {
    if(this.readyState!==1)throw Error('socket not open');
    this.channel.write(text);
  }
  finish(code,reason){
    if(this.readyState===3)return;
    this.readyState=3;
    this.dispatchEvent(Object.assign(new Event('close'),{code,reason,wasClean:code===1000}));
  }
  close(code=1000,reason='') {
    if(this.readyState>=2)return;
    this.readyState=2;
    this.channel?.stop();
    queueMicrotask(()=>this.finish(code,reason));
  }
}

export async function runNative(kind, exe, args, opts={}) {
  // Match execFile environment replacement while omitting undefined values.
  const env=opts.env ? Object.fromEntries(Object.entries(opts.env).filter(([,v])=>typeof v==='string')) : undefined;
  const result=await core.runTask(kind,exe,args.map(String),{...opts,env}).catch(error=>{
    if(error.message.includes('TASK_TIMEOUT'))error.killed=true;
    throw error;
  });
  if(result.code)throw Object.assign(Error(kind+' exited '+result.code),result);
  return result;
}
export function runCallback(kind,exe,args,opts,cb) {
  runNative(kind,exe,args,opts).then(
    r=>cb(null,r.stdout,r.stderr),
    e=>cb(e,e.stdout||'',e.stderr||''));
}
