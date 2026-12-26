// The original callbacks still enforce permissions, source visibility and tool-specific limits.
import {core} from './native.js';
import {z} from 'zod';
import {once} from 'node:events';
import {createInterface} from 'node:readline';

class NativeServer {
  #handlers = new Map();
  constructor(info) { this.info=info; }
  tool(name,description,shape,callback) {
    if(typeof description!=='string'||typeof callback!=='function'||this.#handlers.has(name))
      throw Error('Invalid MCP tool registration: '+name);
    const schema=z.object(shape);
    this.#handlers.set(name,{description,schema,callback});
  }
  async connect() {
    const defs=Array.from(this.#handlers,([name,{description,schema}])=>({
      name,description,inputSchema:z.toJSONSchema(schema,{target:'draft-7',io:'input'})
    }));
    const router=new core.ToolRouter(this.info.name,this.info.version,defs);
    const active=new Map();
    const pending=new Set();
    let output=Promise.resolve();
    const send=reply=>{
      output=output.then(async()=>{
        if(!process.stdout.write(JSON.stringify(reply)+'\n'))await once(process.stdout,'drain');
      });
      return output;
    };
    const error=(id,code,message)=>send({jsonrpc:'2.0',id,error:{code,message}});
    async function run(call,tool,entry){
      try{
        const parsed=tool.schema.safeParse(call.args);
        if(!parsed.success)return await error(call.id,-32602,'Invalid tool arguments');
        const result=await tool.callback(parsed.data,{signal:entry.signal,requestId:call.id});
        if(!entry.signal.aborted)await send({jsonrpc:'2.0',id:call.id,result});
      }catch{
        if(!entry.signal.aborted)await error(call.id,-32603,'Tool execution failed');
      }finally{active.delete(call.id);}
    }
    for await(const line of createInterface({input:process.stdin,crlfDelay:Infinity})){
      if(!line.trim())continue;
      const call=router.route(line);
      if(!call)continue;
      if(call.reply){await send(call.reply);continue;}
      if(Object.hasOwn(call,'cancel')){active.get(call.cancel)?.abort();continue;}
      if(active.has(call.id)){await error(call.id,-32600,'Duplicate request id');continue;}
      if(active.size>=64){await error(call.id,-32000,'Tool queue full');continue;}
      const entry=new AbortController();
      active.set(call.id,entry);
      const task=run(call,this.#handlers.get(call.invoke),entry);
      pending.add(task);task.finally(()=>pending.delete(task));
    }
    await Promise.allSettled(pending);
    await output;
  }
}
// Load the SDK only for a compatibility launch; keep separate processes for separate grants.
const native=core?.ToolRouter && process.env.DAFIYU_MCP_SDK!=='1';
export const McpServer=native ? NativeServer : (await import('@modelcontextprotocol/sdk/server/mcp.js')).McpServer;
export const StdioServerTransport=native ? class {} : (await import('@modelcontextprotocol/sdk/server/stdio.js')).StdioServerTransport;
