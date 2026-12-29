// Run only the historical desktop settings serializer against isolated files.
'use strict';
const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process'),assert=require('node:assert/strict');
const target=path.join(__dirname,'../target');
const dir=process.argv[2]?fs.realpathSync(process.argv[2]):fs.mkdtempSync(path.join(target,'1x-fixtures-'));
assert.equal(path.dirname(dir),fs.realpathSync(target));
assert.match(path.basename(dir),/^1x-fixtures-[a-zA-Z0-9_-]+$/);
assert.equal(fs.readdirSync(dir).length,0);
const git=(...args)=>execFileSync('git',args,{cwd:path.resolve(__dirname,'../..'),maxBuffer:8*1024*1024,encoding:'utf8',windowsHide:true});
const tags=git('tag','-l','v1.*').trim().split(/\r?\n/).filter(t=>/^v1\.\d+\.\d+$/.test(t));
assert.ok(tags.includes('v1.0.1')&&tags.includes('v1.3.0'));
for(const tag of tags){
 const home=path.join(dir,tag),repoRoot=path.join(home,'旧机器人'),snowlumaRoot=path.join(home,'另一个目录','SnowLuma'),dshExe=path.join(home,'DSH.exe'),dbPath=path.join(home,'独立库','history.db');
 for(const sub of [repoRoot,snowlumaRoot,path.dirname(dbPath)])fs.mkdirSync(sub,{recursive:true});
 fs.writeFileSync(path.join(snowlumaRoot,'index.mjs'),'// isolated marker');
 for(const part of ['src/bridge.js','scripts/start-bridge.mjs']){
   fs.mkdirSync(path.dirname(path.join(repoRoot,part)),{recursive:true});
   fs.writeFileSync(path.join(repoRoot,part),git('show',tag+':vendor/qq-bridge/'+part));
 }
 const old=path.join(home,'old-paths.cjs');
 fs.writeFileSync(old,git('show',tag+':src/main/paths.js'));
 const paths=require(old);
 const config=paths.createPaths(home);
 assert.equal(config.configFile,path.join(home,'config','config.json'));
 paths.saveSettings(config,{repoRoot,snowlumaRoot,dshExe,theme:'light',ownerTitle:'旧版称呼',botAutostart:true,managerAutostart:false,autoRecovery:false,controlEnabled:true});
 const files=git('ls-tree','-r','--name-only',tag,'vendor/qq-bridge/src/memory').split(/\r?\n/);
 const folder=path.join(repoRoot,'src','memory');fs.mkdirSync(folder,{recursive:true});
 for(const file of files.filter(s=>/^vendor\/qq-bridge\/src\/memory\/[\w.-]+\.js$/.test(s))){
   fs.writeFileSync(path.join(folder,path.basename(file)),git('show',tag+':'+file));
 }
 fs.writeFileSync(path.join(repoRoot,'package.json'),git('show',tag+':vendor/qq-bridge/package.json'));
 fs.writeFileSync(path.join(repoRoot,'config.json'),JSON.stringify({consolePort:61281,consoleToken:'mock-console-fixture',snowluma:{wsUrl:'ws://127.0.0.1:61282',httpUrl:'http://127.0.0.1:61283'},dsh:{baseUrl:'http://127.0.0.1:61284'},socialV2:{memory:{dbPath,ingest:true}}}));
 execFileSync(process.execPath,['--input-type=module','-e',[
 "import {openMemoryDb} from './src/memory/db.js';import {ensureExtractSchema,ingestMessage} from './src/memory/extractor.js';",
 "const db=openMemoryDb(process.argv[1]);ensureExtractSchema(db);ingestMessage(db,{convKey:'private:42',messageId:'99',senderQq:42,sentAt:1798176899204,text:'fixture',isSelf:false});db.close();"
 ].join(''),dbPath],{cwd:repoRoot,windowsHide:true});
 assert.equal(paths.readProjectConfig(repoRoot).memory.dbPath,dbPath);
}
console.error('Generated',tags.length,'profiles');
console.log(dir);
