(async () => {
  if (window.__ambidexNativeTest) return;
  window.__ambidexNativeTest = true;
  const logError=value=>window.__TAURI_INTERNALS__.invoke('dispatch',{channel:'test:jsError',args:[String(value)]});
  const oldError=console.error;console.error=(...args)=>{logError(args.map(String).join(' '));oldError.apply(console,args)};
  addEventListener('error',e=>logError(e.message+' '+e.error?.stack));
  addEventListener('unhandledrejection',e=>logError(String(e.reason)+' '+e.reason?.stack));
  const sleep = ms => new Promise(r => setTimeout(r,ms));
  const until = async (fn, ms=15000) => {const end=Date.now()+ms;while(Date.now()<end){const v=await fn();if(v)return v;await sleep(40)}throw Error('Tiempo de espera agotado')};
  const results=[];
  const progress=value=>window.__TAURI_INTERNALS__.invoke('dispatch',{channel:'test:progress',args:[value]});
  const check=async(name,fn)=>{await progress({name,phase:'start',hidden:document.hidden,focused:document.hasFocus(),text:document.body.innerText.slice(0,500),results});const start=performance.now();try{await fn();results.push({name,ok:true,ms:Math.round(performance.now()-start)})}catch(e){results.push({name,ok:false,error:String(e)+'\n'+String(e.stack||'')})}await progress({name,phase:'done',results})};
  const assert=(v,message='Comprobación fallida')=>{if(!v)throw Error(message)};
  await until(()=>window.bridge);
  // WebKit can suspend animation timelines in background test windows. Keep
  // screenshots deterministic without changing the application's stylesheet.
  const motion=document.createElement('style');
  motion.textContent='*,*::before,*::after{animation:none!important;transition:none!important;scroll-behavior:auto!important}';
  document.head.append(motion);
  const invoke=(channel,...args)=>window.bridge.invoke(channel,...args);
  const context=await invoke('test:context');
  const {root,url}=context;
  let project,session,thread;
  await check('React renders inside WebKit',async()=>{await until(()=>document.querySelector('.tabbar'));await until(()=>document.body.innerText.includes('native-e2e'));});
  await check('Native runtime and existing SQLite projects',async()=>{const info=await invoke('app:info');assert(info.runtime.includes('Rust'));const projects=await invoke('projects:list');project=projects.find(p=>p.path===root);assert(project&&project.isOpen);});
  await check('Rust files, symlink containment and image attachments',async()=>{
    await invoke('fs:write',root+'/native.txt','escrito desde Rust 🦀');
    assert((await invoke('fs:read',root+'/native.txt')).content==='escrito desde Rust 🦀');
    assert((await invoke('fs:list',root)).some(e=>e.name==='native.txt'));
    let blocked=false;try{await invoke('fs:read',root+'/escape/passwd')}catch{blocked=true}assert(blocked,'Symlink escape was allowed');
    const bytes=Array.from(Uint8Array.from(atob(context.png),c=>c.charCodeAt(0)));
    const path=await invoke('attachments:save',bytes,'image/png');assert((await invoke('attachments:read',path)).startsWith('data:image/png;base64,'));
  });
  await check('Rust watcher reports actual changes',async()=>{
    let changed=false;const off=window.bridge.on('fs:changed',p=>{if(p.projectId===project.id&&p.paths.some(path=>path.endsWith('/watch.txt')))changed=true});
    await invoke('fs:watch',project.id,root);await invoke('fs:write',root+'/watch.txt','watch');await until(()=>changed);off();await invoke('fs:unwatch',project.id);
  });
  await check('Native PTY, Unicode, resize and shared scrollback',async()=>{
    let output='';const off=window.bridge.on('term:data',p=>{if(p.id==='e2e')output+=p.data});
    await invoke('term:create','e2e',{cwd:root});await invoke('term:resize','e2e',110,32);
    await invoke('term:write','e2e',"printf '\\n%s_%s\\n' 'NATIVE' 'PTY_🦀'\r");await until(()=>output.includes('NATIVE_PTY_🦀'));
    assert((await invoke('term:create','e2e',{cwd:root})).buffer.includes('NATIVE_PTY_🦀'));await invoke('term:kill','e2e');off();
  });
  await check('Git staging, commits, branches and history',async()=>{
    assert((await invoke('git:status',root)).isRepo);await invoke('git:stage',root,['native.txt','watch.txt']);await invoke('git:commit',root,'native integration',false);
    assert((await invoke('git:log',root,10,0,false))[0].subject==='native integration');assert((await invoke('git:branches',root)).some(b=>b.current));
  });
  for(const agent of ['claude','codex'])await check(agent+' streaming persists and reaches the UI event bridge',async()=>{
    session=await invoke('sessions:create',project.id,{agent,title:'Native '+agent});let received=false;
    const off=window.bridge.on('session:items',p=>{if(p.sessionId===session.id)received=true});
    const started=await invoke('sessions:send',session.id,'Di HOLA');assert(started.runId);
    await until(async()=>{const runs=await invoke('runs:recent',project.id,10);return runs.find(r=>r.id===started.runId&&r.status!=='running')});
    const messages=await invoke('sessions:messages',session.id);assert(received);assert(messages.some(m=>m.type==='assistant'&&m.text.includes('HOLA')),JSON.stringify(messages));off();
  });
  for(const agent of ['claude','codex'])await check(agent+' live approval card answers through native IPC',async()=>{
    await invoke('settings:save',{[agent+'Path']:context.approvalPaths[agent+'Path']});
    const title='Permiso nativo '+agent;
    const current=await invoke('sessions:create',project.id,{agent,title,permission:agent==='claude'?'manual':'workspace-write'});
    await invoke('panel:sync',project.id,'permission-test',{layout:'chat',sidebar:'chats',panels:{sidebar:true,right:false,activity:false,bottom:false}});
    const run=await invoke('sessions:send',current.id,'Pide permiso para el comando');
    const row=await until(()=>[...document.querySelectorAll('.chat-row')].find(e=>e.textContent.includes(title)));
    row.click();await sleep(50);
    const pending=await until(async()=>(await invoke('perm:pending',project.id)).find(r=>r.sessionId===current.id));
    const card=await until(()=>document.querySelector('[data-approval-id="'+pending.id+'"]'));
    assert(document.querySelector('.ptab-approval'),'Missing project approval indicator');
    assert(await invoke('test:park')===false,'The pending approval was parked');
    await invoke('test:window',{width:640,height:720});await until(()=>innerWidth===640);await sleep(80);
    assert(card.scrollWidth<=card.clientWidth+1,'The permission card overflows');
    assert(document.documentElement.scrollWidth<=innerWidth+1,'The permission card widens the document');
    const label=agent==='claude'?'Permitir en esta conversación':'Denegar';
    const button=[...card.querySelectorAll('button')].find(b=>b.textContent===label);assert(button,label+' missing');
    const chat=card.closest('.chat');assert(chat,'Approval is outside the chat');
    for(const action of card.querySelectorAll('.approval-actions button')){
      const b=action.getBoundingClientRect(),viewport=chat.getBoundingClientRect();
      assert(b.width>0&&b.height>0&&b.top>=0&&b.bottom<=innerHeight,'Approval actions are outside the window');
      assert(b.top>=viewport.top-1&&b.bottom<=viewport.bottom+1,'Approval actions require scrolling');
      assert(action.contains(document.elementFromPoint((b.left+b.right)/2,(b.top+b.bottom)/2)),'Approval actions are covered by another panel');
    }
    if(agent==='claude'){
      assert(getComputedStyle(card.closest('.workspace')).opacity==='1','The project is transparent');
      await invoke('test:capture','approval');
    }
    button.click();
    const expected=agent==='claude'?'allowed':'denied';
    await until(async()=>(await invoke('sessions:messages',current.id)).some(i=>i.type==='approval'&&i.request.id===pending.id&&i.request.state===expected));
    await until(async()=>(await invoke('runs:recent',project.id,30)).some(r=>r.id===run.runId&&r.status==='completed'));
    if(agent==='claude'){
      await until(async()=>(await invoke('perm:grants',current.id)).length===1);
      assert(await invoke('test:park')===false,'Conversation permissions were lost to engine sleep');
      const grants=await until(()=>card.querySelector('.approval-grants'));grants.open=true;
      const revoke=[...grants.querySelectorAll('button')].find(b=>b.textContent==='Revocar');assert(revoke,'Revoke button missing');revoke.click();
      await until(async()=>(await invoke('perm:grants',current.id)).length===0);
    }
    assert((await invoke('perm:pending',project.id)).length===0);
    const late=await invoke('perm:answer',pending.id,{allow:true,scope:'once'});assert(!late.ok,'A late answer was accepted');
    await invoke('settings:save',{[agent+'Path']:context.normalPaths[agent+'Path']});
    await invoke('test:window',{width:1100,height:760});
  });
  for (const mode of ['approval', 'multi-pending']) await check('Background agents in the chat: ' + mode, async () => {
    await invoke('settings:save', { codexPath: context.backgroundPaths[mode] });
    try {
      const current = await invoke('sessions:create', project.id, { agent: 'codex', title: 'Subagentes ' + mode, permission: 'workspace-write' });
      const run = await invoke('sessions:send', current.id, 'Delega el trabajo');
      const row = await until(() => [...document.querySelectorAll('.chat-row')].find(el => el.textContent.includes(current.title)));
      row.click();
      const indicator = await until(() => [...document.querySelectorAll('.subagent-indicator')].find(el =>
        el.querySelectorAll('.subagent-row.running').length === (mode === 'approval' ? 1 : 2) && el.textContent.includes('Codex')));
      indicator.querySelector('summary').click();
      if (mode === 'approval') {
        await until(() => indicator.textContent.includes('Espera tu permiso'));
        const card = await until(() => document.querySelector('.approval-pending'));
        const allow = [...card.querySelectorAll('button')].find(b => b.textContent.includes('una vez'));
        assert(allow, 'Missing approval action');
        allow.click();
        await until(() => indicator.textContent.includes('Terminado'));
        await until(async () => (await invoke('sessions:messages', current.id)).some(i => i.type === 'assistant' && i.text.includes('Resultados revisados')));
      } else {
        await until(() => indicator.querySelectorAll('.subagent-row.running').length === 2);
        indicator.querySelector('button').click();
        await until(() => indicator.querySelectorAll('.subagent-row.cancelled').length === 2);
      }
      const expected = mode === 'approval' ? 'completed' : 'cancelled';
      await until(async () => (await invoke('runs:recent', project.id, 30)).some(r => r.id === run.runId && r.status === expected));
    } finally { await invoke('settings:save', { codexPath: context.normalPaths.codexPath }); }
  });
  await check('Team shows a completed proposal while the other agent is working',async()=>{
    await invoke('settings:save',context.teamPaths);
    const teamThread=await invoke('threads:create',project.id);
    const o=await invoke('orch:start',project.id,{request:'Plan con feedback nativo',mode:'C',options:{maxRounds:1,approvePlan:true,parallel:2}},teamThread.id);
    await invoke('panel:sync',project.id,'team-test',{layout:'chat',agentView:'auto',activeThread:teamThread.id,sidebar:'chats',panels:{sidebar:true,right:false,activity:false,bottom:false}});
    const card=await until(()=>[...document.querySelectorAll('.team-card')].find(el=>el.querySelector('.team-activity')));
    try{await until(()=>card.textContent.includes('1 de 2 propuestas listas. Esperando a Claude Code.')&&card.textContent.includes('Codex propone:')&&card.textContent.includes('fake-planning-model')&&card.textContent.includes('README.md'));}
    catch(error){throw Error(String(error)+' Team card: '+card.textContent)}
    const step=await until(()=>[...card.querySelectorAll('.team-step')].find(el=>el.textContent.includes('Claude Code')&&el.textContent.includes('En curso')));
    await until(()=>step.textContent.includes('README.md'));
    await invoke('test:window',{width:640,height:720});await until(()=>innerWidth===640);await sleep(80);
    assert(card.scrollWidth<=card.clientWidth+1&&document.documentElement.scrollWidth<=innerWidth+1,'Team progress overflows at 640 px');
    await invoke('test:capture','team');
    [...step.querySelectorAll('button')].find(b=>b.textContent.includes('Ver conversación')).click();
    await until(()=>document.querySelector('.drawer')?.textContent.includes('Propuesta de Claude Code'));
    document.querySelector('.drawer button[title="Cerrar"]').click();await until(()=>!document.querySelector('.drawer'));
    await until(async()=>(await invoke('orch:get',o.id)).status==='awaiting_plan');
    const stored=await invoke('orch:runs',o.id);assert(stored.length===4&&stored.every(r=>r.status==='completed'),'The step history cannot be recovered');
    await invoke('orch:discard',o.id);
    await invoke('settings:save',context.normalPaths);
    await invoke('test:window',{width:1100,height:760});
  });
  await check('Threads, queue and project layout persist',async()=>{
    thread=await invoke('threads:create',project.id);await invoke('threads:rename',thread.id,'Native thread');
    const queued=await invoke('queue:add',{projectId:project.id,threadId:thread.id,prompt:'En cola'});
    assert((await invoke('queue:list',project.id)).some(q=>q.id===queued.id));await invoke('queue:update',queued.id,'Editado');await invoke('queue:remove',queued.id);
    await invoke('projects:saveUi',project.id,{nativeSmoke:true});assert((await invoke('projects:getUi',project.id)).nativeSmoke);
  });
  await check('Cancellation crosses native IPC and terminates the run',async()=>{
    const canceled=await invoke('sessions:create',project.id,{agent:'claude',title:'Cancel'});
    const run=await invoke('sessions:send',canceled.id,'Cancelar este turno');
    assert(await invoke('test:park')===false,'An active agent was parked');
    await invoke('sessions:cancel',canceled.id);
    const final=await until(async()=>(await invoke('runs:recent',project.id,20)).find(r=>r.id===run.runId&&r.status!=='running'));
    assert(final.status==='cancelled',final.status);
  });
  await check('React WebPanel creates and controls a native child view',async()=>{
    await invoke('panel:openWeb',project.id,url);
    const page=await until(()=>{const p=document.querySelector('.web-page.on');return p&&typeof p.getWebContentsId==='function'?p:null});
    await until(async()=>{try{return await invoke('test:browserEval',page.getWebContentsId(),'document.title')==='Native test'}catch{return false}});
    await page.loadURL(url+'/?native-navigation=1');
    await until(()=>page.getURL().includes('native-navigation=1'));
    await until(()=>page.canGoBack());page.goBack();await until(()=>!page.getURL().includes('native-navigation=1'));
    await until(()=>page.canGoForward());page.goForward();await until(()=>page.getURL().includes('native-navigation=1'));
    await until(async()=>await invoke('test:browserVisible',page.getWebContentsId()));
    document.querySelector('.web-tabs button[title="Pestaña nueva (⌘T)"]').click();
    await until(()=>document.querySelector('.web-page.on')!==page);
    await until(async()=>!(await invoke('test:browserVisible',page.getWebContentsId())));
    const blank=await until(()=>{const p=document.querySelector('.web-page.on');return p&&typeof p.getWebContentsId==='function'?p:null});
    await until(async()=>{try{return !(await invoke('test:browserVisible',blank.getWebContentsId()))}catch{return false}});
    document.querySelector('.web-tab').click();
    await until(async()=>await invoke('test:browserVisible',page.getWebContentsId()));
  });
  const id=750001; let browserStage='create';
  await check('Isolated native browser navigates, captures and denies app IPC',async()=>{
    try { await invoke('browser:create',id,url);browserStage='bounds';await invoke('browser:bounds',id,{x:200,y:200,width:650,height:350,visible:true});
    browserStage='read';await until(async()=>await invoke('test:browserEval',id,"document.querySelector('h1')?.textContent")==='Native WebKit');
    assert(await invoke('test:browserEval',id,'typeof window.bridge')==='undefined');
    await invoke('test:browserEval',id,"window.__ipcDenied=false;window.__TAURI_INTERNALS__?.invoke('dispatch',{channel:'settings:get',args:[]}).then(()=>window.__ipcDenied=false,()=>window.__ipcDenied=true);true");
    const noIPC=await invoke('test:browserEval',id,"typeof window.__TAURI_INTERNALS__==='undefined'");
    if(!noIPC)await until(async()=>await invoke('test:browserEval',id,'window.__ipcDenied'));
    browserStage='screenshot';const capture=await invoke('web:capture',id);assert(capture.url.startsWith('data:image/png;base64,'));
    const typed=await invoke('test:browserEval',id,"document.querySelector('input').focus();document.execCommand('insertText',false,'Rust');document.querySelector('input').value");assert(typed==='Rust');
    await invoke('browser:close',id); } catch(e) { throw new Error(browserStage+': '+String(e)) }
  });
  await check('Panel windows open and synchronize',async()=>{await invoke('panel:open',project.id,'activity');let synced=false;const off=window.bridge.on('panel:sync',p=>{if(p.origin==='e2e')synced=true});await invoke('panel:sync',project.id,'e2e',{terminal:'shared'});await until(()=>synced);off();});
  await check('Idle engine releases its process and concurrent calls wake it safely',async()=>{
    assert(await invoke('test:park')===true);
    assert(await invoke('test:engineRunning')===false);
    let terminal='';const off=window.bridge.on('term:data',p=>{if(p.id==='sleep-terminal')terminal+=p.data});
    await invoke('term:create','sleep-terminal',{cwd:root});
    await invoke('term:write','sleep-terminal',"printf '%s_%s\\n' 'IDLE' 'TERMINAL'\r");
    await until(()=>terminal.includes('IDLE_TERMINAL'));off();await invoke('term:kill','sleep-terminal');
    assert(await invoke('test:engineRunning')===false,'The native terminal woke Node');
    const [settings,projects,messages]=await Promise.all([invoke('settings:get'),invoke('projects:list'),invoke('sessions:messages',session.id)]);
    assert(settings.setupComplete&&projects.some(p=>p.id===project.id));
    assert(messages.some(m=>m.type==='assistant'&&m.text.includes('HOLA')));
    assert(await invoke('test:engineRunning')===true);
  });
  await check('Empty editor defers Monaco; opening a file loads the editor',async()=>{
    const commands=[];const off=window.bridge.on('menu',p=>commands.push(p));
    try{
      await invoke('test:command','toggle-layout');
      try{await until(()=>document.querySelector('.editor-welcome'));}catch(e){await progress({name:'Monaco failure',commands,text:document.body.innerText});throw e}
      assert(commands.length===1,'A native command was delivered more than once across windows');
    }finally{off()}
    const monacoLoaded=()=>[...document.querySelectorAll('link[href]')].some(el=>/\/monaco-[^/]+\.(js|css)/.test(el.href));
    assert(!monacoLoaded(),'Monaco loaded for an empty editor');
    await progress({name:'Monaco',phase:'quick-open'});
    await invoke('test:command','quick-open');
    const row=await until(()=>[...document.querySelectorAll('.palette-item')].find(el=>el.textContent.includes('native.txt')));
    row.click();
    await progress({name:'Monaco',phase:'loading-file'});
    try{await until(()=>document.querySelector('.monaco-editor .view-lines')?.textContent.includes('escrito'),30000);}catch(e){await progress({name:'Monaco failure',text:document.body.innerText,html:document.querySelector('.editor-area')?.outerHTML,links:[...document.querySelectorAll('link')].map(el=>el.href)});throw e}
    assert(monacoLoaded(),'The file editor did not load its Monaco assets');
  });
  await check('Native title bar restores on double click and supports a narrow movable window',async()=>{
    // Al cambiar de pantalla, macOS puede actualizar la escala después del
    // movimiento. Fijar el tamaño en una llamada posterior evita mezclarla.
    await invoke('test:window',{x:180,y:140});
    await until(async()=>{const b=await invoke('test:window',{});return Math.abs(b.x-180)<2&&Math.abs(b.y-140)<2});
    await sleep(100);
    await invoke('test:window',{width:900,height:700});
    try{await until(()=>innerWidth===900&&innerHeight===700)}catch(error){throw Error(String(error)+' '+JSON.stringify({innerWidth,innerHeight,native:await invoke('test:window',{}),screen:{width:screen.availWidth,height:screen.availHeight}}))}
    assert((await invoke('test:window',{})).resizable,'The main window is not resizable');
    const bar=document.querySelector('.tabbar-drag');
    const doubleClick=()=>{
      bar.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0,detail:2,clientX:30,clientY:30}));
      bar.dispatchEvent(new MouseEvent('mouseup',{bubbles:true,button:0,detail:2,clientX:30,clientY:30}));
    };
    doubleClick();await until(async()=>(await invoke('test:window',{})).maximized);
    doubleClick();await until(async()=>!(await invoke('test:window',{})).maximized);
    await until(()=>innerWidth===900&&innerHeight===700);
    const moved=await invoke('test:window',{x:220,y:160});
    assert(Math.abs(moved.x-220)<2&&Math.abs(moved.y-160)<2,'Native window movement failed');
    assert(document.querySelector('.ptab').getAttribute('data-tauri-drag-region')==='false','Project tabs must remain draggable independently of the window');
  });
  await check('Review tabs, diffs and Git rows remain contained while resizing the window',async()=>{
    const rel=context.reviewPath;
    // Las dos listas deben encoger y desplazarse por dentro, incluso con muchos
    // archivos. min-height:auto las haría crecer y movería todo el panel.
    const scrollFiles=Array.from({length:32},(_,i)=>'scroll-file-'+i+'.txt');
    await Promise.all(scrollFiles.map(path=>invoke('fs:write',root+'/'+path,'Scroll regression\n')));
    await invoke('git:stage',root,scrollFiles.slice(0,12));
    const before=(await invoke('fs:read',root+'/'+rel)).content;
    await invoke('fs:write',root+'/'+rel,before.replace('old value 27','new value 27').replace('old value 72','new value 72')+'const veryLongLine = "'+('long value '.repeat(100))+'";\n');
    const tabs=Array.from({length:12},(_,i)=>({id:'native-review-'+i,kind:'diff',cwd:root,rel,mode:'unstaged',title:'AgentPanel-review-'+i+' (cambios)'}));
    await invoke('panel:sync',project.id,'e2e',{tabs,activeTab:tabs.at(-1).id,layout:'code',sidebar:'git',panels:{sidebar:true,right:false,activity:false,bottom:false},web:{open:false,tabs:[],active:null},popped:[]});
    await invoke('test:command','git-refresh');
    await until(()=>document.querySelector('.diff-editor-host .monaco-diff-editor'));
    await until(()=>document.querySelector('.diff-editor-host[aria-busy="false"]'));
    await until(()=>document.querySelector('.diff-editor-host .view-lines')?.textContent.includes('value'));
    const contained=async(width,height)=>{
      await invoke('test:window',{width,height});await until(()=>innerWidth===width&&innerHeight===height);
      // Monaco lays out asynchronously after the native resize and React update.
      await until(()=>{
        const host=document.querySelector('.diff-editor-host'),editor=host?.querySelector('.monaco-diff-editor');
        return host&&editor&&host.scrollWidth<=host.clientWidth+1&&Math.abs(host.getBoundingClientRect().width-editor.getBoundingClientRect().width)<3;
      });
      assert(document.documentElement.scrollWidth<=innerWidth+1,'The document overflows horizontally');
      for(const selector of ['.tabbar','.editor-area','.editor-tabs','.diff-bar','.diff-editor-host']){
        const el=document.querySelector(selector);assert(el,selector+' missing');
        assert(el.scrollWidth<=el.clientWidth+1,selector+' overflows its panel');
      }
      const host=document.querySelector('.diff-editor-host').getBoundingClientRect();
      const editor=document.querySelector('.monaco-diff-editor').getBoundingClientRect();
      assert(Math.abs(host.width-editor.width)<3,'The diff did not resize with its panel');
      assert(editor.height>100&&editor.height<=host.height+1,'The diff height escaped its viewport');
      const strip=document.querySelector('.editor-tabs .tabs');
      const selected=strip.querySelector('[aria-selected="true"]').getBoundingClientRect();
      const frame=strip.getBoundingClientRect();
      assert(selected.left>=frame.left-1&&selected.right<=frame.right+1,'The selected review tab is lost outside the tab strip');
    };
    await contained(1200,800);
    await until(()=>document.querySelectorAll('.sec-changes .file-row').length>=20);
    for(const selector of ['.sec-staged > .section-scroll','.sec-changes > .section-scroll']){
      const list=document.querySelector(selector);assert(list,selector+' missing');
      assert(list.scrollHeight>list.clientHeight+1,selector+' has no internal overflow');
      assert(list.clientHeight>=3*26,selector+' hides the minimum file rows');
      list.scrollTop=100;assert(list.scrollTop>0,selector+' does not scroll');list.scrollTop=0;
    }
    const body=document.querySelector('.git-body');
    assert(body.scrollHeight<=body.clientHeight+1,'The file lists push scrolling onto the entire Git panel');
    await invoke('test:capture','wide');
    await contained(640,640);
    const strip=document.querySelector('.editor-tabs .tabs'),initial=strip.scrollLeft;
    document.querySelector('button[title="Desplazar pestañas a la izquierda"]').click();
    await until(()=>strip.scrollLeft<initial);
    strip.querySelector('[role="tab"]').click();
    await until(()=>strip.querySelector('[aria-selected="true"]')===strip.firstElementChild);
    await until(()=>document.querySelector('.diff-editor-host[aria-busy="false"]'));
    assert(strip.scrollLeft<2,'Switching tabs did not reveal the selected file');
    const row=await until(()=>document.querySelector('.git-body .file-row[title="'+rel+'"]'));
    assert(row.scrollWidth<=row.clientWidth+1,'Git file rows overflow');
    assert(![...document.querySelectorAll('.file-stats .add,.file-stats .del')].some(el=>/^[+−]0$/.test(el.textContent)),'Empty change counters clutter the Git rows');
    await invoke('test:capture','narrow');
  });
  await invoke('projects:saveUi',project.id,{nativeSmoke:true});
  await invoke('test:report',{results,projectId:project?.id,sessionId:session?.id,threadId:thread?.id});
})().catch(async error=>{try{await window.__TAURI_INTERNALS__.invoke('dispatch',{channel:'test:report',args:[{results:[{name:'driver',ok:false,error:String(error)+'\n'+String(error.stack||'')}]}]})}catch{}});
