'use strict';

// A link identifies the project as well as the thread. Switching in one tab
// never changes the other tabs' API routes, previews, or display preferences.
const Projects=(()=>{
  const $=id=>document.getElementById(id), {esc,date,notice}=Views;
  const initial=new URL(location.href);
  const requested=initial.searchParams.get('view');
  let api,current=null,data=null,tab=initial.searchParams.get('pane')||'projects';
  let version=0,started=false,previous='',signature='';
  const path=p=>p.key===data.home?'/':'/p/'+p.key+'/';
  const includes=(q,...values)=>!q||values.some(x=>String(x||'').toLowerCase().includes(q));
  let side=[];
  function update(project,rows) {
    if (!project) return;
    current=project;
    if(current.key==='demo'){
      document.body.classList.add('is-demo');
      $('project-open').querySelector('small').textContent=$('hall-project').querySelector('span').textContent='退出示例 · 返回首页';
      $('wf-status').title='示例改动只在本次运行保留。';
      $('warning').setAttribute('role','status');
    }
    const lookup=new Map(rows.map(r=>[r.id,r]));
    side=rows.filter(r=>r.kind==='attached').sort((a,b)=>b.last-a.last).map(r=>({
      id:r.id,name:r.name,parent:lookup.get(r.parent)?.name||'上级会话',summary:r.summary||r.recent,
      project:project.key,updated:r.last,status:r.status
    }));
    refreshSide();
    $('project-name').textContent=$('hall-name').textContent=project.name;
    $('hall-project').title=$('project-open').title=project.key==='demo'?'示例在停止服务时清空 · 返回首页':'项目与侧边栏 · '+(project.path||project.name);
    document.title='Agent Office · '+project.name;
    if (!started) {
      started=true;
      if (requested==='projects'||requested==='sidebar') {
        if(requested==='sidebar'&&!initial.searchParams.get('pane')) tab='pinned';
        show();
      }
    }
  }
  function refreshSide() {
    if(tab==='side' && $('projects').open && data) render();
  }
  function render(reset=false) {
    if(!data) return;
    const projects=new Map(data.projects.map(p=>[p.key,p]));
    const inbox=projects.get('inbox');
    const q=$('project-query').value.trim().toLowerCase();
    const threads=data.threads;
    const lanes=[['projects','项目',projects.size-1],['pinned','置顶',threads.filter(t=>t.pinned).length],
       ...data.sections.map((s,i)=>['section'+i,s.name,s.count]),['recent','最近',threads.length],
       ['inbox','项目外',inbox?.count||0],['side','本项目侧边',side.length]];
    if (!lanes.some(l=>l[0]===tab)) tab='projects';
    const tabs=lanes.map(([k,name,n])=>'<button data-lane="'+k+'" aria-pressed="'+(k===tab)+'">'+esc(name)+' '+n+'</button>').join('');
    if ($('project-tabs').innerHTML!==tabs) $('project-tabs').innerHTML=tabs;
    const moment=t=>t?date(t,'full').slice(5,16):'';
    const openView=Usage.hallPath();
    function card(p) {
      const selected=p.key===current?.key;
      const href=path(p)+openView;
      const label=p.kind==='inbox'?'没有匹配的本机项目目录':p.path;
      return '<a class="project-card" aria-current="'+selected+'" title="'+esc(label)+'" href="'+esc(href)+'">'+
        '<div class="pc-mark">'+esc(p.name.slice(0,1).toUpperCase())+'</div><div class="pc-info"><b class="clip">'+esc(p.name)+'</b>'+
        '<small class="clip">'+esc(label)+'</small></div><div class="pc-last"><b>'+p.count+' 个会话</b><small>'+
        (selected?'当前项目':moment(p.last)||'可预留工位')+'</small></div><span>›</span></a>';
    }
    const jump=(t,row)=>'<div class="sidebar-item">'+row+Views.link(t,'↗','icon thread-jump')+'</div>';
    function entry(t) {
      const p=projects.get(t.project);
      const href=path(p)+'#'+t.id;
      const group=t.group && t.group!==t.name?t.group+' · ':'';
      return jump(t,'<a class="project-card thread-ref" href="'+esc(href)+'" title="'+esc(t.name+' · '+t.id)+'">'+
        '<span class="pin-dot">'+(t.pinned?'★':'›')+'</span><div class="pc-info"><b class="clip">'+esc(t.name)+'</b>'+
        '<small class="clip">'+esc(group+p.name)+' · '+esc(t.id.slice(-6))+' · '+esc(p.path||'独立会话')+'</small></div>'+
        '<time>'+moment(t.updated)+'</time><span>›</span></a>');
    }
    let html='';
    if(tab==='projects') {
      const choices=data.projects.filter(p=>p!==inbox && includes(q,p.name,p.path,p.key));
      choices.sort((a,b)=>Number(b.key===current?.key)-Number(a.key===current?.key)||b.last-a.last);
      html=choices.map(card).join('');
    } else {
      let selected=(tab==='side'?side:threads).filter(t=>{
        const p=projects.get(t.project);
        if(tab==='pinned'&&!t.pinned) return false;
        if(tab==='inbox'&&t.project!=='inbox') return false;
        if(tab.startsWith('section')&&t.section!==data.sections[Number(tab.slice(7))]?.name) return false;
        return includes(q,t.name,t.group,p.name,t.id,p.path,t.section,t.parent,t.summary);
      });
      if(tab==='pinned'||tab.startsWith('section')) selected.sort((a,b)=>a.order-b.order);
      if(tab==='inbox' && inbox && !q) html=card(inbox);
      if(tab==='side') {
        const root=path(projects.get(current.key));
        html+='<div class="side-tools"><span>'+esc(current.name)+' · 最新在前</span><a href="'+root+'?view=hall&side=1&heat=1&period='+Usage.period()+'">侧边工位</a>'+
          '<a href="'+root+'?view=usage&period='+Usage.period()+'&filter=attached">侧边用量排行 ›</a></div>';
        html+=selected.map(t=>jump(t,'<a class="project-card thread-ref" href="'+root+'#'+t.id+'">'+Views.lamp(t)+
          '<div class="pc-info"><b class="clip">'+esc(t.name)+'</b><small class="clip">'+esc(t.parent)+' › '+esc(t.summary||t.id)+'</small></div>'+
          '<div class="pc-last"><b>'+esc(Usage.bill(t.id))+'</b><small>'+moment(t.updated)+'</small></div><span>›</span></a>')).join('')||
          notice('本项目没有匹配的侧边会话。');
      } else html+=selected.map(entry).join('');
    }
    const scroll=$('project-body');
    if(html!==signature||reset) {
      const top=scroll.scrollTop;
      signature=html;
      scroll.innerHTML=html||notice('没有匹配的本机会话或项目。');
      scroll.scrollTop=reset?0:top;
    }
    $('project-foot').textContent=tab==='side'?'侧边会话跟随上级，单独计算用量。点行看进度与成果，点 ↗ 打开原会话。':
      tab==='projects'?'只显示本机 Codex 项目 · 数量为未归档主会话数 · 点击项目打开办公室':
      '点行进入所属工位 · 点 ↗ 在 Codex 打开原会话 · 置顶与最近不重复计费';
  }
  async function load(force=false) {
    const token=++version;
    try {
      const result=await api.request('/api/projects'+(force?'?refresh=1':''));
      if(token!==version||!$('projects').open) return;
      data=result;
      render(force);
    } catch {
      if(token===version) $('project-foot').textContent='侧边栏目录暂不可用，请刷新。';
    }
  }
  function remember() {
    history.replaceState(null,'','?view=projects&pane='+tab+(tab==='side'?'&period='+Usage.period():'')+location.hash);
  }
  function show() {
    if(current?.key==='demo'){ location.assign('/');return }
    if($('projects').open) return;
    previous=['projects','sidebar'].includes(new URL(location.href).searchParams.get('view'))?
      location.pathname+location.hash:location.pathname+location.search+location.hash;
    $('projects').showModal();
    $('project-query').value='';
    if(data) render(true);
    else $('project-body').innerHTML=notice('正在核对本机项目与侧边栏…');
    remember();
    load(true);
  }
  function boot(actions) {
    api=actions;
    $('project-open').onclick=$('hall-project').onclick=show;
    $('project-tabs').onclick=e=>{
      const lane=e.target.closest('button[data-lane]');
      if (lane) { tab=lane.dataset.lane;render(true);remember() }
    };
    $('project-query').oninput=()=>render(true);
    $('projects-refresh').onclick=()=>load(true);
    $('projects').addEventListener('close',()=>{++version;history.replaceState(null,'',previous)});
    document.addEventListener('click',e=>{if(e.target.closest('[data-catalog]')) show()});
    setInterval(()=>{if ($('projects').open&&!document.hidden) load()},5000);
  }
  return {boot,update,refreshSide,currentPath:()=>current?.path||''};
})();
