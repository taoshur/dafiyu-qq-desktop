async function downloadFile(url,target,{signal,onProgress}={}){
  const job=new native.Download();
  const abort=()=>job.cancel();
  if(signal?.aborted)throw new Error('已取消');
  signal?.addEventListener('abort',abort,{once:true});
  const timer=setInterval(()=>onProgress?.(job.progress()),250);
  try {
    const result=await job.run(url,target);
    onProgress?.(job.progress());
    return result;
  } finally {
    clearInterval(timer);
    signal?.removeEventListener('abort',abort);
  }
}
