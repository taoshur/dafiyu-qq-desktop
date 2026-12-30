// Scanning can touch thousands of files. Never run on a dashboard refresh.
const diskView={busy:false};
function storagePage(){
  if(!api.storageReport)return '<p class="notice">存储管理需要 Rust 桌面版。</p>';
  const {space,report:r,covers:c,busy,message}=diskView;
  const size=n=>n>=1073741824?(n/1073741824).toFixed(2)+' GiB':
    n>=1048576?(n/1048576).toFixed(1)+' MiB':(n/1024).toFixed(1)+' KiB';
  const button=(id,title)=>'<button type="button" class="btn" data-storage="'+id+'" '+(busy?'disabled':'')+'>'+title+'</button>';
  const row=(cells,tag)=>'<tr>'+cells.map(x=>'<'+tag+'>'+esc(String(x))+'</'+tag+'>').join('')+'</tr>';
  const table=(headers,rows)=>'<div class="perf-stack"><table><thead>'+row(headers,'th')+'</thead><tbody>'+rows.map(cells=>row(cells,'td')).join('')+'</tbody></table></div>';
  const categories={resources:'安装资源',models:'语音与翻唱模型项目',envs:'工具虚拟环境',tools:'其他工具和资源',logs:'管理器日志',state:'桥接状态（不含曲库）',database:'记忆库主文件',shared:'共享曲库',owner:'主人曲库',friend:'好友曲库',backups:'项目备份',snow:'SnowLuma 数据'};
  const total=r?.files.reduce((a,b)=>a+b,0)||0;
  const labels={shared:'共享',private:'主人',friend:'好友'};
  return '<section class="perf-stack" id="storage-actions">'+
    (busy||message?'<p class="notice" role="status">'+(busy?'正在核对文件，请稍候…':esc(message))+'</p>':'')+
    '<article class="card panel"><div class="section-title"><h3>空间占用</h3>'+button('inventory',space?'重新扫描':'扫描本机目录')+'</div>'+
    '<p class="service-detail">仅统计文件大小。记忆库可能已包含在桥接状态中。跳过链接和云端占位文件，基础目录最多检查 5 万项，另按已知模型与环境目录各检查 1 万项。只统计本项目 tools 下的资源，不移动或清理模型。— 表示目录不存在或不可读。</p>'+
    (space?table(['目录','文件数','逻辑大小'],Object.entries(categories).map(([key,title])=>{
      const x=space[key];return [title,x?String(x.count):'—',x?size(x.bytes)+(x.partial?'（部分）':''):'—'];
    })):'')+'</article>'+
    '<article class="card panel"><div class="section-title"><h3>过期文件</h3><span>'+(r?r.auto?'每日自动清理':'仅手动清理':'')+'</span></div>'+
    '<p class="service-detail">只删除超过 30 天的已轮换管理器日志、超过 7 天且内容与现用文件一致的临时副本，以及超过 7 天的绘画暂存。记忆、原图、备份和曲库均不在清理范围内。</p>'+
    (r?'<p>'+['历史日志','重复副本','绘画暂存'].map((name,i)=>name+' '+r.files[i]+' 项 · '+size(r.bytes[i])).join('　')+'</p>':'')+
    button('scan','预览过期文件')+' '+(total?button('clean','清理 '+total+' 项'):'')+' '+(r?button(r.auto?'off':'on',r.auto?'关闭每日清理':'开启每日清理'):'')+'</article>'+
    '<article class="card panel"><div class="section-title"><h3>翻唱成品</h3>'+button('preview','核对缓存')+' '+button('saved','查看可恢复成品')+'</div>'+
    '<p class="service-detail">独立操作，不参与每日清理。只整理超过 7 天且未被现用设置、定稿和已知回退记录引用的生成文件。移至原曲库下的 .dafiyu-retired，仍占用磁盘空间。恢复时跳过同名文件。</p>'+
    (c?'<p>'+(c.savedOnly?'':'保留 '+c.protectedCount+' 项　待移出 '+c.count+' 项 · '+size(c.bytes)+'　')+'可恢复 '+c.restorable+' 项</p>'+
      (c.count?'<details><summary>查看候选文件（最多 20 项）</summary>'+table(['曲库','文件名'],c.items.map(([k,n])=>[labels[k],n]))+'</details>'+button('retire','移出待整理成品'):'')+
      (c.restorable?' '+button('restore','恢复已移出成品'):''):'')+'</article></section>';
}
document.addEventListener('click',async e=>{
  const action=e.target.closest?.('#storage-actions [data-storage]')?.dataset.storage;
  if(!action||diskView.busy)return;
  const ask={on:'管理器运行时每天自动永久删除上述过期文件，确定开启吗？',
    clean:'将重新核对并永久删除符合范围的历史日志和临时文件，继续吗？',
    retire:'将本次预览的候选成品移出可用曲库，继续吗？',restore:'恢复所有可恢复的成品，继续吗？'};
  if(ask[action]&&!confirm(ask[action]))return;
  diskView.busy=true;diskView.message='';render();
  try{
    if(action==='inventory') diskView.space=await api.storageReport(action);
    else if(['preview','retire','restore','saved'].includes(action)){
      const previous=diskView.covers;
      diskView.covers=null;
      if(action==='retire'||action==='restore'){
        const result=await api.singingCache(action,action==='restore'?previous.restoreToken:previous.token);
        diskView.message=(action==='restore'?'已恢复 ':'已移出 ')+result.moved+' 项。';
        diskView.space=null;
      }
      diskView.covers=await api.singingCache(action==='saved'||action==='restore'?'saved':'preview');
    }else{
      const result=await api.storageReport(action);
      if(action==='clean'){
        diskView.message='已清理 '+result.cleaned+' 项，合计 '+(result.freed/1048576).toFixed(2)+' MiB。';
        diskView.space=null;
        diskView.report=await api.storageReport('scan');
      }else diskView.report=result;
    }
  }catch{
    diskView.message+='暂时无法完成核对，请检查翻唱环境、只读模式和正在运行的任务后重新扫描。';
  }finally{diskView.busy=false;if(state.page==='storage')render()}
});
