'use strict';
const fs=require('node:fs'), path=require('node:path');
const get=file=>fs.readFileSync(path.resolve(__dirname,'../..',file),'utf8').replaceAll('\r\n','\n');
module.exports.stage=({compat,edit})=>{
  const main=path.join(compat,'src/main'),file=f=>path.join(main,f+'.js');
  // Explicit allowlist keeps local models, media and credentials out of releases.
  const files=[
    "engines/singing/README.md",
    "engines/singing/cover.py",
    "engines/singing/cover_rvc_v4.py",
    "engines/singing/cover_transitions.py",
    "engines/singing/dafiyu_render_1215/__init__.py",
    "engines/singing/dafiyu_render_1215/guard.py",
    "engines/singing/dafiyu_render_1215/mix.py",
    "engines/singing/dafiyu_render_1215/pitch.py",
    "engines/singing/dafiyu_render_1215/sing.py",
    "engines/singing/dafiyu_render_1219/__init__.py",
    "engines/singing/dafiyu_render_1219/controls.py",
    "engines/singing/dafiyu_render_1219/guard_notes.py",
    "engines/singing/dafiyu_render_1219/master.py",
    "engines/singing/dafiyu_render_1219/synth.py",
    "engines/singing/dafiyu_render_1219/voice.py",
    "engines/singing/engine.json",
    "engines/singing/requirements.txt"
];
  for(const entry of files){
    if(!/^engines\/singing\/[\w/]+\.(py|txt|md|json)$/.test(entry))throw Error(entry);
    const out=path.join(compat,'..',entry.slice(8));
    fs.mkdirSync(path.dirname(out),{recursive:true});
    fs.writeFileSync(out,get(entry));
  }
  edit(file('ipc/contracts'),[["'migration:preview',","'migration:preview',\n  'install:pick-target',"]]);
  edit(file('ipc'),[
    ['registerSettingsHandlers(router, { operation,','const recordCandidates = registerSettingsHandlers(router, { operation,'],
    ['    stopOwnedServices: () =>','    recordCandidates,\n    stopOwnedServices: () =>']
  ]);
  edit(file('ipc/handlers/settings'),[
    ["  const migration = createMigration", "  router.handle('install:pick-target',async()=>null); // The native dialog is handled by Tauri.\n  const migration = createMigration"],
    ["    return getSettings();\n  });\n}","    return getSettings();\n  });\n  return migration.record;\n}"]
  ]);
  return get('src/preload/index.js').replace('  migrationPreview:',"  installPickTarget: () => ipcRenderer.invoke('install:pick-target'),\n  migrationPreview:");
};
