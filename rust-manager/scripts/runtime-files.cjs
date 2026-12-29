'use strict';
// Apply only to packaged third-party trees. Never filter user projects, role
// cards, DSH skills, login data or media. Keep attribution even in test trees.
const path=require('node:path');
const fs=require('node:fs');
const notices=/(?:licen[sc]e|copying|copyright|notice|attribution|third[-_ ]?party|authors|patents)/i;
function dependency(name,file,dir){
 const rel=file.replaceAll('\\','/');
 // node-pty loads the selected prebuild. The third_party folder also holds
 // upstream copies for other architectures, not just attribution.
 if(name==='node-pty'&&/^third_party\/conpty\/[^/]+\/win10-(?:arm64|x64)\/(?:OpenConsole\.exe|conpty\.dll)$/i.test(rel))return false;
 if(notices.test(rel))return true;
 if(/\.map$|\.d\.[cm]?ts$/i.test(rel))return false;
 if(/^(changelog|history|changes|contributing|code_of_conduct|security)\.md$/i.test(rel))return false;
 if(/^readme\.md$/i.test(rel)&&fs.readdirSync(dir).some(x=>/^licen[cs]e(?:\.|$)/i.test(x)))return false;
 if(/^(?:test|tests|__tests__|examples|benchmarks|coverage)\//.test(rel))return false;
 if(/^(?:openai|@anthropic-ai\/sdk|zod|lru-cache|eventsource|eventsource-parser|minisearch)$/.test(name)&&/^src\/.+\.[cm]?tsx?$/.test(rel))return false;
 // The Windows host uses Node's import and require exports, never the browser bundle.
 if(name==='@google/genai'&&/^dist\/(?:web\/|index\.[cm]js$)/.test(rel))return false;
 if(name==='@deepseek-ai/dsh'&&/^docs\/.*\.(md|json)$/.test(rel))return false;
 return true;
}
function bridge(base,file){
 const rel=path.relative(base,file).split(path.sep);
 const start=rel.lastIndexOf('node_modules')+1;
 const end=start+(rel[start]?.startsWith('@')?2:1);
 if(rel.length<=end)return true;
 return dependency(rel.slice(start,end).join('/'),rel.slice(end).join('/'),path.join(base,...rel.slice(0,end)));
}
function python(base,file){
 const rel=path.relative(base,file).replaceAll('\\','/');
 if(rel.split('/').includes('__pycache__'))return false;
 if(notices.test(rel))return true;
 return !/^Lib\/site-packages\/(?:PyWin32\.chm$|(?:win32|win32com)\/(?:libs|include|test|Demos)\/|(?:jsonschema|adodbapi)\/tests?\/|lxml\/includes\/.*\.h$)/i.test(rel);
}
module.exports={dependency,bridge,python};
