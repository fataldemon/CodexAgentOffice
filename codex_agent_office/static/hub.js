'use strict';

// This page requests the directory only. No session details are loaded until a project is opened.
(() => {
  const $=id=>document.getElementById(id);
  const make=(tag,text,cls='')=>{
    const node=document.createElement(tag);
    if(cls) node.className=cls;
    node.textContent=text;
    return node;
  };
  const root=key=>'/p/'+key+'/?view=hall';
  const room=$('room');
  room.innerHTML=Studio.sample();
  let cache, timer, pending=false, stopped=false, action, previous;
  const time=t=>{
    if(!t) return '可预留工位';
    const d=new Date(t*1000);
    return d.toDateString()===new Date().toDateString()
      ? '今天 '+d.toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false})
      : (d.getMonth()+1)+' 月 '+d.getDate()+' 日';
  };
  function note(text='') {
    $('notice').textContent=text;
    $('notice').hidden=!text;
  }
  function render() {
    if(!cache) return;
    const q=$('search').value.trim().toLowerCase();
    const entries=cache.projects.filter(p=>p.kind!=='inbox'||p.count);
    entries.sort((a,b)=>(a.kind==='inbox')-(b.kind==='inbox')||b.last-a.last||a.name.localeCompare(b.name));
    $('total').textContent=entries.filter(p=>p.kind!=='inbox').length;
    const cards=document.createDocumentFragment();
    const key=JSON.stringify([entries,q]);
    if(key===previous) return;
    previous=key;
    for(const p of entries) {
      if(![p.name,p.path].some(v=>v.toLowerCase().includes(q))) continue;
      const row=make('div','','row'), card=make('a','','card');
      card.href=root(p.key);
      card.title=p.path||'查看未归入项目的本机会话';
      const info=make('div','','info'), tail=make('div','','tail');
      info.append(make('b',p.name),make('small',p.path||'没有匹配项目目录的本机会话'));
      tail.append(make('span',p.count+' 个主会话'),make('small',time(p.last)));
      const id=p.key.charCodeAt(1)%5;
      const mark=make('div',p.kind==='inbox'?'▤':Array.from(p.name)[0]?.toUpperCase()||'•','mark c'+id);
      mark.setAttribute('aria-hidden','true');
      card.append(mark,info,tail,make('span','›','arrow'));
      row.append(card);
      if(p.count){
        const intake=make('a','接管项目','intake-link');
        intake.href='/p/'+p.key+'/?view=workflow&mode=live';
        intake.setAttribute('aria-label','接管项目 '+p.name);
        row.append(intake);
      }
      if(p.kind==='manual'){
        const remove=make('button','移除','forget');
        remove.title='只移除手动添加的入口';
        remove.setAttribute('aria-label','移除 '+p.name+' 的入口');
        remove.onclick=()=>confirmAction('移除「'+p.name+'」的入口？',
          '只从办公室移除手动添加的目录。原项目、会话和本地方案都会保留，重新添加后可以继续使用。','移除',async()=>{
            await post('/api/folders',{action:'forget',value:p.key});
            await refresh(true);
          });
        row.append(remove);
      }
      cards.append(row);
    }
    if(!cards.childElementCount) {
      const placeholder=make('div',q?'没有找到匹配的项目。':'还没有本机项目。可以先打开一个 Codex 会话，或 ','placeholder');
      if(!q) {
        const link=make('a','试用示例项目 ↗');
        link.href='/p/demo/';
        placeholder.append(link);
      }
      cards.append(placeholder);
    }
    $('cards').replaceChildren(cards);
  }
  async function refresh(force=false){
    if(pending||stopped) return;
    pending=true;
    clearTimeout(timer);
    try {
      const response=await fetch('/api/projects?compact=1'+(force?'&refresh=1':''),{cache:'no-store'});
      if(!response.ok) throw new Error();
      cache=await response.json();
      $('version').textContent='Agent Office　v'+cache.version;
      note(({missing:'还没找到本地会话。请用当前 Windows 用户在 Codex 中发起一次会话，或检查 CODEX_HOME。目录会自动刷新。',
        logs:'正在使用本地会话日志。项目按工作目录分组，置顶和自定义分区需要桌面端的本地索引。',
        unavailable:'本地索引暂时无法读取。请检查 Codex 是否已完成升级，或稍后刷新。'})[cache.source]);
      render();
    } catch {
      note('本机目录暂时不可用。请检查服务是否仍在运行，再点击刷新。');
      if(!cache) $('cards').replaceChildren();
    } finally {
      pending=false;
      if(!stopped) timer=setTimeout(refresh,document.hidden?30000:5000);
    }
  }
  async function post(path,data) {
    const res=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json','X-Office':'local'},
      body:JSON.stringify(data)});
    const reply=await res.json();
    if(!res.ok) throw new Error(reply.error||'操作失败，请刷新后重试。');
    return reply;
  }
  function confirmAction(title,text,caption,callback){
    $('confirm-title').textContent=title;
    $('confirm-text').textContent=text;
    $('accept').textContent=caption;
    action=callback;
    $('confirm').showModal();
  }
  $('accept').onclick=async()=>{
    $('accept').disabled=true;
    try {await action(); $('confirm').close()}
    catch(e){$('confirm-text').textContent=e.message}
    finally{$('accept').disabled=false}
  };
  $('exit').onclick=()=>confirmAction('停止本机服务？',
    '此服务下的办公室页面将断开，示例会清空。请先在其他窗口保存分工方案。Codex 会话会继续运行。','停止服务',async()=>{
      await post('/api/stop',{});
      stopped=true;
      clearTimeout(timer);
      document.querySelector('main').replaceChildren(make('div','办公室已停止，可关闭此页。下次双击 AgentOffice.exe 即可重新打开。','placeholder'));
      document.querySelector('nav').hidden=true;
    });
  $('add').onclick=()=>{
    $('error').hidden=true;
    $('path').value='';
    $('directory').showModal();
    $('path').focus();
  };
  $('enter').onclick=async()=>{
    $('enter').disabled=true;
    try {
      const result=await post('/api/folders',{action:'add',value:$('path').value});
      location.assign(root(result.key));
    } catch(e){
      $('error').textContent=e.message;
      $('error').hidden=false;
      $('path').focus();
    } finally {$('enter').disabled=false}
  };
  $('path').onkeydown=e=>{if(!e.isComposing&&e.key==='Enter') $('enter').click()};
  $('search').oninput=render;
  $('search').onkeydown=e=>{if(!e.isComposing&&e.key==='Enter') $('cards').querySelector('.card')?.click()};
  $('help').onclick=()=>$('manual').showModal();
  $('reload').onclick=()=>refresh(true);
  document.querySelectorAll('.cancel').forEach(button=>button.onclick=()=>button.closest('dialog').close());
  document.addEventListener('visibilitychange',()=>{if(!document.hidden) refresh()});
  refresh(true);
})();
