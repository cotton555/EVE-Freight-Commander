// 星际货运 · 便携桌面版外壳
// 便携版：所有个人数据（设置、授权、运输档案）只保存在 exe 旁边的 EVE-Freight-Data\ 文件夹。
// 窗口只负责显示；业务服务仍是原项目 server.mjs，由内置 Node 24 运行，装箱由内置 Python + OR-Tools 运行。
const {app,BrowserWindow,dialog,shell,Menu,screen}=require('electron');
const path=require('path'),fs=require('fs'),net=require('net'),http=require('http'),{spawn}=require('child_process');

const exeDir=process.env.PORTABLE_EXECUTABLE_DIR||path.dirname(process.execPath);
const dataRoot=path.join(exeDir,'EVE-Freight-Data');
const res=process.resourcesPath;
const files={node:path.join(res,'node','node.exe'),python:path.join(res,'python','python.exe'),server:path.join(res,'app','server.mjs'),icon:path.join(res,'icon.ico'),logo:path.join(res,'app','public','assets','app-icon.png')};
fs.mkdirSync(dataRoot,{recursive:true});
app.setPath('userData',path.join(dataRoot,'browser'));   // 登录 cookie 与页面缓存也随文件夹走
app.setAppUserModelId('eve-freight-commander.portable');

let win=null,server=null,quitting=false,port=8787,origin='http://127.0.0.1:8787';
const log=fs.createWriteStream(path.join(dataRoot,'server.log'),{flags:'a'});
const stamp=()=>new Date().toISOString();

function readEnv(file){const out={};if(!fs.existsSync(file))return out;for(const raw of fs.readFileSync(file,'utf8').split(/\r?\n/)){const line=raw.trim();if(!line||line.startsWith('#'))continue;const i=line.indexOf('=');if(i<0)continue;out[line.slice(0,i).trim()]=line.slice(i+1).trim().replace(/^['"]|['"]$/g,'');}return out;}
function occupied(p){return new Promise(r=>{const s=net.connect({host:'127.0.0.1',port:p});s.setTimeout(600);s.on('connect',()=>{s.destroy();r(true);});s.on('error',()=>r(false));s.on('timeout',()=>{s.destroy();r(false);});});}
function healthy(){return new Promise(r=>{const q=http.get(origin+'/api/session',{timeout:1500},x=>{let b='';x.on('data',d=>b+=d);x.on('end',()=>{try{const j=JSON.parse(b);r(x.statusCode===200&&'configured' in j);}catch{r(false);}});});q.on('error',()=>r(false));q.on('timeout',()=>{q.destroy();r(false);});});}
const splash=msg=>win?.loadFile(path.join(__dirname,'splash.html'),{query:{msg,icon:'file:///'+files.logo.replace(/\\/g,'/')}});

async function startServer(){
  // 首次启动自动生成 .env；Client ID 在程序内的「首次设置」页填写
  if(!fs.existsSync(path.join(dataRoot,'.env')))fs.writeFileSync(path.join(dataRoot,'.env'),'PORT=8787\r\nEVE_CLIENT_ID=\r\nEVE_CLIENT_SECRET=\r\n');
  const env=readEnv(path.join(dataRoot,'.env'));
  port=Number(env.PORT||8787);origin=env.APP_ORIGIN||`http://127.0.0.1:${port}`;
  for(const f of ['node','python','server'])if(!fs.existsSync(files[f]))throw Error('内置文件缺失：'+files[f]);
  if(await occupied(port)){
    const again=await healthy();
    dialog.showMessageBoxSync({type:'warning',title:'星际货运',message:`端口 ${port} 已被占用`,detail:again?'另一个星际货运正在运行。请先关闭它（或在任务管理器结束 node.exe），再打开本程序。':'有其他程序占用了该端口，请关闭后重试。',noLink:true});
    return false;
  }
  log.write(`\r\n=== ${stamp()} start ${files.server}\r\n`);
  server=spawn(files.node,[`--env-file-if-exists=${path.join(dataRoot,'.env')}`,files.server],{cwd:path.dirname(files.server),windowsHide:true,env:{...process.env,PORT:String(port),APP_ORIGIN:origin,BIND_HOST:'127.0.0.1',COURIER_STORAGE_DIR:path.join(dataRoot,'.commander'),COURIER_DATA_DIR:path.join(dataRoot,'data'),COURIER_PYTHON:files.python,COURIER_ENV_FILE:path.join(dataRoot,'.env'),PYTHONDONTWRITEBYTECODE:'1',PYTHONUTF8:'1'}});
  server.stdout.pipe(log,{end:false});server.stderr.pipe(log,{end:false});
  let exited=false;server.on('exit',code=>{exited=true;log.write(`=== ${stamp()} server exit ${code}\r\n`);if(!quitting){dialog.showMessageBox({type:'error',title:'星际货运',message:'本机服务已停止',detail:`退出代码 ${code}。日志：${path.join(dataRoot,'server.log')}`,noLink:true}).then(()=>{quitting=true;app.quit();});}});
  for(let i=0;i<80&&!exited;i++){if(await healthy())return true;await new Promise(r=>setTimeout(r,250));}
  if(!exited)dialog.showMessageBoxSync({type:'error',title:'星际货运',message:'服务启动超时',detail:'日志：'+path.join(dataRoot,'server.log'),noLink:true});
  return false;
}

function stopServer(){if(server&&!server.killed&&server.exitCode===null){try{spawn('taskkill',['/pid',String(server.pid),'/t','/f'],{windowsHide:true});}catch{server.kill();}}}

// 记住上次窗口大小、位置与是否最大化（存在 EVE-Freight-Data\window-state.json）
const stateFile=path.join(dataRoot,'window-state.json');
function loadWindowState(){try{const v=JSON.parse(fs.readFileSync(stateFile,'utf8'));const b=v.bounds;if(!b||!(b.width>=600&&b.height>=400))return null;
 // 只在仍有显示器能看到窗口时恢复位置（拔掉副屏后不会开到屏幕外）
 const area=screen.getDisplayMatching(b).workArea,visible=b.x<area.x+area.width-80&&b.x+b.width>area.x+80&&b.y>=area.y-20&&b.y<area.y+area.height-80;
 return {bounds:visible?b:{width:Math.min(b.width,area.width),height:Math.min(b.height,area.height)},maximized:!!v.maximized};}catch{return null;}}
function saveWindowState(){if(!win||win.isDestroyed()||win.isMinimized())return;try{fs.writeFileSync(stateFile,JSON.stringify({bounds:win.isMaximized()?win.getNormalBounds():win.getBounds(),maximized:win.isMaximized()}));}catch{}}
async function main(){
  Menu.setApplicationMenu(null);
  const saved=loadWindowState();
  win=new BrowserWindow({width:1600,height:1000,...(saved?.bounds||{}),minWidth:1100,minHeight:700,title:'星际货运 · EVE Freight Commander',icon:files.icon,backgroundColor:'#f3f5fa',show:false,webPreferences:{contextIsolation:true,sandbox:true}});
  win.once('ready-to-show',()=>{if(!saved||saved.maximized)win.maximize();win.show();});
  let timer=null;const later=()=>{clearTimeout(timer);timer=setTimeout(saveWindowState,400);};
  for(const ev of ['resize','move','maximize','unmaximize'])win.on(ev,later);win.on('close',saveWindowState);
  win.on('page-title-updated',e=>e.preventDefault());
  splash('正在启动本机服务…');
  if(!await startServer()){quitting=true;stopServer();app.quit();return;}
  // EVE 登录（login.eveonline.com）在本窗口内完成；其他外部链接用系统浏览器打开
  const inside=u=>u.startsWith(origin)||/^https:\/\/login\.eveonline\.com\//.test(u);
  const plannerSizeFile=path.join(dataRoot,'planner-window-size.json');
  const readPlannerSize=()=>{
    try{
      const {width,height}=JSON.parse(fs.readFileSync(plannerSizeFile,'utf8'));
      const {width:maxWidth,height:maxHeight}=screen.getDisplayMatching(win.getBounds()).workAreaSize;
      if(Number.isInteger(width)&&Number.isInteger(height)&&width>=520&&height>=440){
        return {width:Math.min(width,Math.max(520,maxWidth)),height:Math.min(height,Math.max(440,maxHeight))};
      }
    }catch{}
    return {width:1180,height:760};
  };
  win.webContents.on('did-create-window',(child,{frameName})=>{
    if(frameName!=='eve-route-planner')return;
    child.on('close',()=>{
      const {width,height}=child.getNormalBounds();
      try{fs.writeFileSync(plannerSizeFile,JSON.stringify({width,height}));}catch{}
    });
  });
  win.webContents.setWindowOpenHandler(({url,frameName})=>{
    if(url===origin+'/?popout=planner#planner'&&frameName==='eve-route-planner'){
      return {action:'allow',overrideBrowserWindowOptions:{title:'航线管理 · 星际货运',...readPlannerSize(),minWidth:520,minHeight:440,autoHideMenuBar:true,webPreferences:{contextIsolation:true,sandbox:true,nodeIntegration:false}}};
    }
    if(inside(url))win.loadURL(url);else shell.openExternal(url);return {action:'deny'};});
  win.webContents.on('will-navigate',(e,url)=>{if(!inside(url)&&!url.startsWith('file:')){e.preventDefault();shell.openExternal(url);}});
  await win.loadURL(origin+'/');
}

if(!app.requestSingleInstanceLock())app.quit();
else{
  app.on('second-instance',()=>{if(win){if(win.isMinimized())win.restore();win.focus();}});
  app.whenReady().then(()=>main().catch(e=>{dialog.showErrorBox('星际货运 · 启动失败',String(e?.stack||e));quitting=true;stopServer();app.quit();}));
  app.on('before-quit',()=>{quitting=true;stopServer();});
  app.on('window-all-closed',()=>{quitting=true;stopServer();app.quit();});
}
