'use strict';
const path=require('node:path'),fs=require('node:fs');
module.exports=({ui,edit,read})=>{
 const app=path.join(ui,'app.js');
 const setup=path.join(ui,'pages/setup.js'),environment=path.join(ui,'pages/environment.js');
 const over=path.join(ui,'pages/overview.js');
 edit(over,[['api.settingsSave(state.settings).catch','api.settingsSave({onboardingDismissed:true}).catch']]);
 const html=read(environment).split('\n').filter(l=>!l.includes('id="install-target"')).join('\n');
 fs.writeFileSync(environment,html.replace('可在确认官方许可后自动下载安装；DSH 需要手动安装。','可单独选择目录。请先确认许可，安装完成后点击「设为路径」。'));
 const label='<label class="migration-field"><span>组件安装目录</span><input class="input" id="install-'+'$'+'{item.id}" value="'+'$'+'{esc(componentTarget(item.id))}" data-target-path="'+'$'+'{item.id}" placeholder="绝对路径"></label><button class="btn" data-path-picker="'+'$'+'{item.id}" type="button">浏览…</button> ';
 edit(setup,[['<button class="btn primary" data-env-install=',label+'<button class="btn primary" data-env-install=']]);
 let s=read(app);
 const begin=s.indexOf('function startInstall(component) {'),end=s.indexOf('  if (!targetDir)',begin);
 if(begin<0||end<0)throw Error('Install dispatcher missing');
 s=s.slice(0,begin)+[
   'const componentTargets = Object.create(null);',
   'function componentTarget(key) {',
   "  const saved=state.settings?.[key==='snowluma'?'snowlumaRoot':'repoRoot'];",
   "  const root=state.install.catalog?.defaultRoot;",
   "  return componentTargets[key] ?? saved ?? (root ? root+'\\\\'+(key==='snowluma'?'SnowLuma':'qq-bridge') : '');",
   '}',
   "document.addEventListener('input',event=>{const key=event.target.dataset?.targetPath;if(key)componentTargets[key]=event.target.value;});",
   "document.addEventListener('click',async event=>{",
   "  const key=event.target.closest('[data-path-picker]')?.dataset.pathPicker;if(!key)return;",
   "  try{const dir=await api.installPickTarget();if(!dir)return;componentTargets[key]=dir;const field=$('install-'+key);if(field)field.value=dir;}",
   "  catch(e){toast(e.message)}",
   "});",
   'function startInstall(component) {',
   "  const targetDir=($('install-'+component)?.value ?? componentTarget(component)).trim();",
   ''
 ].join('\n')+s.slice(end);
 s=s.replace('state.install.targetDir = targetDir;','componentTargets[component] = targetDir;')
    .replace('api.settingsSave({ ...current, snowlumaRoot: root })','api.settingsSave({ snowlumaRoot: root })')
    .replace('api.settingsSave({ ...current, repoRoot: root })','api.settingsSave({ repoRoot: root })');
 fs.writeFileSync(app,s);
 fs.appendFileSync(path.join(ui,'styles.css'),'\n.env-component .migration-field{margin:10px 0}.env-component .migration-field input{width:100%;min-width:0}.migration .wizard-nav{flex-wrap:wrap}.migration .wizard-foot{flex-wrap:wrap;gap:8px}.migration .env-check{margin:12px 0;display:flex;align-items:center;gap:8px}\n');
};
