// 首次设置：保存用户自己的 EVE 开发者应用 Client ID（写入本机 EVE-Freight-Data\.env）。
const $=id=>document.getElementById(id);
$('callback').textContent=location.origin+'/auth/callback';
$('setupForm').addEventListener('submit',async e=>{
 e.preventDefault();
 const message=$('setupMessage'),button=e.submitter;button.disabled=true;message.textContent='正在保存…';
 try{
  const response=await fetch('/api/setup',{method:'POST',headers:{'Content-Type':'application/json','X-Courier-Request':'1'},body:JSON.stringify({clientId:$('clientId').value.trim(),clientSecret:$('clientSecret').value.trim()})});
  const data=await response.json();if(!response.ok)throw Error(data.error||'保存失败');
  message.textContent='已保存，正在进入程序…';location.replace('/#esi');
 }catch(error){message.textContent=error.message;button.disabled=false;}
});
