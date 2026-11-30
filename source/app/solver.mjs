import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('./',import.meta.url));
const local=fileURLToPath(new URL(process.platform==='win32'?'./.venv/Scripts/python.exe':'./.venv/bin/python',import.meta.url));
let active=0;
const failure=(message,status=503)=>Object.assign(Error(message),{status});
export function solveFleet(payload,{signal}={}){
 if(active>=2)throw Object.assign(Error('已有两项装箱计算在运行，请稍后重试'),{status:429});
 const python=process.env.COURIER_PYTHON||(existsSync(local)?local:process.platform==='win32'?'python':'python3');
 return new Promise((resolve,reject)=>{
  active++;let output='',errors='',settled=false;
  const child=spawn(python,[root+'fleet_solver.py'],{cwd:root,windowsHide:true,stdio:['pipe','pipe','pipe']});
  const finish=(error,result)=>{if(settled)return;settled=true;active--;clearTimeout(timer);signal?.removeEventListener('abort',abort);error?reject(error):resolve(result);};
  const abort=()=>{child.kill();finish(Error('装箱计算已取消'));};
  const timeout=Math.max(60000,Math.min(300000,Number(payload.options?.timeLimit)||4000))+15000;
  const timer=setTimeout(()=>{child.kill();finish(failure('求解器超时，请稍后重试',504));},timeout);
  signal?.addEventListener('abort',abort,{once:true});
  child.on('error',()=>finish(failure('无法启动 CP-SAT。请先安装 Python 并执行项目 requirements.txt，或配置 COURIER_PYTHON。')));
  child.stdout.on('data',chunk=>{output+=chunk;if(output.length>8e6)abort();});
  child.stderr.on('data',chunk=>{errors=(errors+chunk).slice(-2000);});
  child.stdin.on('error',()=>{});
  child.on('close',()=>{if(settled)return;let parsed;try{parsed=JSON.parse(output);}catch{finish(failure('CP-SAT 未返回有效结果，请检查求解器安装。'+(errors.includes('ortools')?' 缺少 OR-Tools 依赖。':'')));return;}if(parsed.error){finish(failure(parsed.error,422));return;}if(!parsed.result){finish(failure('求解器未返回装箱方案'));return;}finish(null,parsed.result);});
  if(signal?.aborted){abort();return;}
  child.stdin.end(JSON.stringify(payload));
 });
}
