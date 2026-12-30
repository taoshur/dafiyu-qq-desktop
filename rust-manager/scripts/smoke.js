(()=>{
  const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const report={errors:[],pages:[],samples:[]};
  const send=phase=>window.__TAURI_INTERNALS__.invoke('dispatch',{channel:'qa:report',payload:{...report,phase}});
  window.addEventListener('error',e=>report.errors.push(String(e.message||e.error)));
  window.addEventListener('unhandledrejection',e=>report.errors.push(String(e.reason)));
  window.addEventListener('DOMContentLoaded',async()=>{
    try{
      localStorage.setItem('dafiyu.guide.completed.v1','1');
      await send('dom');
      for(let i=0;i<180;i++){
        if(typeof state!=='undefined'&&state.snap&&!state.busy)break;
        await wait(80);
      }
      if(typeof state==='undefined'||!state.snap)throw Error('未就绪 '+document.body.innerText.slice(-120));
      report.readyMs=Math.round(performance.now());
      report.overview=document.getElementById('view').innerText.slice(0,120);
      report.memory=state.memoryOverview?.counts?.messages;
      const panel=document.createElement('div');
      panel.innerHTML=bridgeDiagnostics({nativeDispatch:true,nativeCore:'4.15.0',nativePrepareP95:12,adapterRunning:false,lastNativeReply:{total:89,gateway:4,memory:2},feedSaveFailures:1});
      if(!panel.textContent.includes('89 ms')||!panel.textContent.includes('已释放')||!panel.textContent.includes('保存失败')||bridgeDiagnostics(null)) throw Error('桥接运行指标渲染失败');
      report.bridgePanel=true;
      if(sessionStorage.getItem('reopened')||localStorage.getItem('reopened')){
        await send('reopened');return;
      }
      await send('overview');
      await wait(4500);
      await openWizard(0);
      if(document.querySelectorAll('.migration-choice').length!==2 || document.querySelector('[data-migrate=upgrade]'))throw Error('安装入口缺失');
      await runMigration('fresh');
      if(!document.getElementById('migration-license'))throw Error('缺少许可确认');
      await runMigration('install');
      if(!state.wizard.migration?.error?.includes('LICENSE'))throw Error('许可未拦截');
      await runMigration('back');
      await runMigration('existing');
      await runMigration('preview');
      const plan=state.wizard.migration.plan;
      if(!plan?.memory?.exists || !plan.memory.file.endsWith('custom.db'))throw Error(state.wizard.migration.error||'缺少原记忆库预览');
      if(document.querySelector('[data-migrate=upgrade-now]') || !document.querySelector('[data-migrate=reuse]'))throw Error('原样接入入口异常');
      await runMigration('reuse');
      if(state.wizard.migration.stage!=='done')throw Error(state.wizard.migration.error||'接入失败');
      closeWizard({dismiss:false});
      report.migration='two entry points, consent gate, original bridge and custom DB passed';
      // The QA WebView never shows a window. Simulate visibility only inside this fixture.
      Object.defineProperty(document,'hidden',{configurable:true,value:false});
      try {
        const old=state.snap.at;
        await openPage('services');
        for(let i=0;i<60 && state.snap.at===old;i++)await wait(80);
        const first=state.snap.at;
        if(first===old||!document.getElementById('service-checked'))throw Error('服务页未立即检查');
        for(let i=0;i<70 && state.snap.at===first;i++)await wait(80);
        if(state.snap.at===first)throw Error('服务状态未自动刷新');
        report.serviceRefreshMs=state.snap.at-first;
        await diagnoseServices();
        const checks=state.diagnosticReport?.items;
        if(!checks?.length || !document.querySelector('#diagnosis [data-diagnostic-save]') ||
           !checks.some(x=>x.code==='memory') || JSON.stringify(checks).includes(state.settings.repoRoot))throw Error('诊断中心或脱敏失败');
        report.diagnostics=checks.length;
        await openPage('overview');
        if(serviceWatch.timer && servicesVisible())throw Error('离开服务页后仍在轮询');
      } finally { delete document.hidden; }
      for(const page of ['services','performance','storage','startup','env','diary','memory','logs','bilibili','config','chat','agent','friends','tools','backups','setup','singing','overview']){
        const start=performance.now();
        if(page==='performance')Object.defineProperty(document,'hidden',{configurable:true,value:false});
        try { await openPage(page); } finally { if(page==='performance')delete document.hidden; }
        const content=document.getElementById('view').textContent.trim();
        if(page==='storage'&&(!document.querySelector('[data-storage=inventory]')||!document.querySelector('[data-storage=preview]')||document.querySelector('[data-storage=clean]')))throw Error('存储管理入口或清理保护异常');
        if(page==='performance'&&(!document.querySelector('#perf-live')||!perfView.data?.isolated))throw Error('性能页隔离检查失败');
        if(!content||state.page!==page)throw Error('页面渲染失败 '+page);
        if(page==='tools'&&!document.querySelector('#cfg-owner-tools'))throw Error('本地工具未加载');
        if(page==='agent'&&(!document.querySelector('#agent-page')||!document.querySelector('[data-ag="save"]')))throw Error('智能体页面未加载');
        if(page==='agent'){
          for(const tab of ['tools','sessions','trial','model']){
            document.querySelector('[data-tab="'+tab+'"]').click();
            if(!document.querySelector('[data-tab="'+tab+'"].is-active'))throw Error('智能体分区无法打开 '+tab);
            if(tab==='trial'&&!document.querySelector('[data-ag="send"]')?.disabled)throw Error('试聊必须确认计费');
          }
        }
        if(page==='chat'&&(!document.querySelector('#chat-save')||document.querySelector('#friend-save')))throw Error('聊天设置没有独立加载');
        if(page==='friends'&&(!document.querySelector('#friend-save')||document.querySelector('#chat-save')))throw Error('好友设置没有独立加载');
        if(page==='overview'&&(!document.querySelector('#rail-toggle')||!document.querySelector('[data-page="diary"]')||!document.querySelector('#week-bars')||!document.querySelector('#home-hit')))throw Error('新首页未就绪');
        if(page==='overview'&&(!document.querySelector('#home-tokens')||document.querySelector('#recent-log')))throw Error('首页信息异常');
        if(page==='memory'){
          if(document.querySelector('[data-memory-review],#auto-review-save,[data-memory-type=candidates]'))throw Error('旧审核入口仍可见');
          await openMemoryInsights();
          if(!document.querySelector('#modal-root .growth-modal')?.textContent.includes('完整性检查通过'))throw Error('记忆体检不可用');
          document.querySelector('#modal-root [data-close]').click();
          report.insights=true;
        }
        if(page==='backups'){
          await showBackupCoverage();
          if(!document.querySelector('#modal-root .modal-body')?.textContent.includes('custom.db'))throw Error('自定义库未显示');
          document.querySelector('#modal-root [data-modal-cancel]').click();
          report.coverage=true;
        }
        report.pages.push({page,ms:Math.round(performance.now()-start),length:content.length});
      }
      for(let i=0;i<50;i++){
        const start=performance.now();
        await openPage(i%2?'services':'env');
        report.samples.push(Math.round((performance.now()-start)*10)/10);
      }
      for(const page of ['environment','douyin','about','login','persona','slang','behavior','sessions','access','usage','embed']){
        if(page==='embed')state.embed.service='bridge';
        const t=performance.now();await openPage(page);
        if(page==='about' && (document.querySelector('#update-live,#component-live') || api.updateCheck || api.componentCheck))throw Error('更新入口仍存在');
        if(isPanel(page)){
          if(!state.embed.result?.ok || state.embed.error || state.embed.result.service!==(page==='login'?'snowluma':'bridge') || !document.querySelector('#embed-slot'))throw Error('内嵌面板异常 '+page+' '+state.embed.error);
          await wait(140);
        }
        if(page==='embed'){await wait(1850);if(!state.embed.result?.ok||state.embed.error)throw Error('内嵌页 '+state.embed.error);}
        if(page==='environment'&&!state.environment.status)throw Error('环境 '+state.environment.error);
        if(page==='douyin'&&!state.douyin.status)throw Error('抖音 '+state.douyin.error);
        report.pages.push({page,ms:Math.round(performance.now()-t)});
      }
      await openPage('overview');
      localStorage.setItem('reopened','1');
      await send('rendered');
    }catch(e){
      report.errors.push(String(e.stack||e));await send('failed');
    }
  });
})();