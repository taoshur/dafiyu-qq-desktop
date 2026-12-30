'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process'),crypto=require('node:crypto');
const res=path.resolve(process.argv[2]||'stage/resources');
const main=path.join(res,'compat/src/main'),snow=path.join(res,'SnowLuma'),bridge=path.join(res,'qq-bridge');
const temp=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'df-full-'));
const hash=f=>crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const scan=dir=>Object.fromEntries(fs.readdirSync(dir,{recursive:true,withFileTypes:true}).filter(f=>f.isFile()).map(f=>{
 const file=path.join(f.parentPath,f.name);return [path.relative(dir,file),hash(file)];
}));
process.resourcesPath=res;
process.env.PATH=path.join(process.env.SystemRoot,'System32');
const py=process.env.DAFIYU_DOUYIN_PYTHON=path.join(res,'python/python.exe');
async function run(){
 const {ensureDouyinPython}=require(path.join(main,'douyin/adapters/python.js'));
 const result=await ensureDouyinPython({homeDir:temp});
 assert.equal(result.python,py,result.reason);
 execFileSync(py,['-B','-c','import sys,ssl,httpx,curl_cffi,cffi,certifi;assert sys.version_info[:3]==(3,13,12);assert sys.dont_write_bytecode;assert httpx.Client(trust_env=False).close() is None;curl_cffi.Curl().close()'],{windowsHide:true,cwd:temp});
 const probe="import runpy,sys,asyncio; app=runpy.run_path(sys.argv[1])['mcp']; tools=asyncio.run(app.list_tools());assert tools; print(len(tools))";
 const count=execFileSync(py,['-B','-c',probe,path.join(bridge,'tools/bilibili-mcp/mcp_server.py')],{windowsHide:true,cwd:temp,timeout:30000,encoding:'utf8'}).trim();
 console.log('Bilibili MCP startup and local tool discovery passed:',count);
 console.log('Embedded Python imports and local TLS client initialization passed');
 const {createInstallManager}=require(path.join(main,'install-task.js'));
 const paths={stateDir:path.join(temp,'state'),cacheDir:path.join(temp,'cache')};
 for(const dir of Object.values(paths))fs.mkdirSync(dir);
 const agent=createInstallManager({paths});
 const service=require(path.join(main,'domain/tasks/service.js')).createTaskService({installManager:agent});
 const to=path.join(temp,'空 目录');
 const params={component:'snowluma',targetDir:to,confirmed:true};
 assert.equal(service.startInstall(params).ok,false);
 assert.equal(fs.existsSync(to),false);
 const install=async opts=>{
  const start=service.startInstall(opts);assert.ok(start.ok,start.reason);
  for(let i=0;i<650;i++){
   const task=service.status().install;if(['completed','failed'].includes(task.status))return task;
   await new Promise(r=>setTimeout(r,100));
  }
  throw Error('Installation timed out');
 };
 params.licenseAccepted=true;
 const task=await install(params);assert.equal(task.status,'completed',task.error);
 assert.equal(task.version,'v2.4.0');
 const original=scan(snow);
 assert.deepEqual(scan(to),original);
 const {check,pins}=require('./snow-runtime.cjs');
 check(snow);check(to);
 for(const name of ['.private-build','config','data','logs'])assert(!fs.existsSync(path.join(to,name)));
 for(const name of ['compiler.mjs','observation.mjs','actions.mjs','dafiyu-host.exe'])assert(fs.statSync(path.join(res,name)).isFile());
 assert(!fs.existsSync(path.join(res,'snow-host.cjs')),'obsolete Node parent in build');
 const base=scan(path.resolve(__dirname,'../../vendor/SnowLuma'));
 assert.deepEqual(Object.keys(original).sort(),[...new Set([...Object.keys(base),...Object.keys(pins)])].sort());
 for(const [name,value] of Object.entries(base))if(!(name in pins))assert.deepEqual(original[name],value);
 assert.equal((await install(params)).status,'failed');assert.deepEqual(scan(to),original);
 console.log('SnowLuma 2.4.0: license gate, local install, matching original files, nonempty protection passed');
 const dest=path.join(temp,'桥接 安装');
 const r=await install({component:'bridge',targetDir:dest,confirmed:true});assert.equal(r.status,'completed',r.error);
 for (const file of ['switch.cjs','switch-hashes.json']) assert(!fs.existsSync(path.join(res,'offline',file)));
 for (const file of ['src/bridge.js','src/native.js','src/dafiyu-core.node','package.json']) {
   assert.equal(hash(path.join(dest,file)),hash(path.join(bridge,file)));
 }
 assert.deepEqual(fs.readdirSync(path.join(dest,'roles')).filter(name=>name.endsWith('.md') && name!=='README.md'),['大肥鱼.md']);
 const before=scan(dest);
 const retry=await install({component:'bridge',targetDir:dest,confirmed:true});
 assert.equal(retry.status,'failed');
 assert.match(retry.error,/非空|不能覆盖/);
 assert.deepEqual(scan(dest),before);
 assert.equal(fs.existsSync(path.join(bridge,'config.json')),false);
 assert.ok(fs.existsSync(path.join(dest,'config.json')));
 console.log('Offline QQ Bridge deployment, native addon and occupied-directory protection passed');
}
run().catch(e=>{console.error(e.message.slice(0,700),e.stack.split('\n').slice(-4));process.exitCode=1}).finally(()=>fs.rmSync(temp,{recursive:true,force:true,maxRetries:3}));
