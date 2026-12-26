'use strict';

(() => {
  const {esc,status,kinds,date,lamp,notice} = Views;
  const $ = id => document.getElementById(id);
  const byRecent = (a,b) => b.last-a.last || a.id.localeCompare(b.id);
  const byRole = (a,b) => (b.kind==='agent')-(a.kind==='agent') || (b.status==='active')-(a.status==='active') || byRecent(a,b);
  const expanded=new Set();
  let rows=[], index=new Map(), children=new Map(), counts=new Map(), zones=[], roots=[], plans={};
  let selected='', tab='overview', floor='', page=0, filter='all', work='all', record='all', heroKey='';
  let details=null, detailEpoch=0, loadedAt=0, sceneRevision='', snapshot='', serverBoot=0;
  let pending=false, repeat, stopped=false, timer, toastTimer;
  let startInHall=new URLSearchParams(location.search).get('view')==='hall';
  let projectActivity=false;
  let preview=[], position=0;
  let includeAttached=new URLSearchParams(location.search).get('side')==='1', hoverId='', hallRevision='';
  const current = () => index.get(selected);
  const kids = id => children.get(id) || [];
  const pressed = (id,attr,name) => $(id).querySelectorAll('button').forEach(b=>b.setAttribute('aria-pressed',b.dataset[attr]===name));
  function setHtml(id,html,reset=false) {
    const target=$(id);
    if (target._html!==html) {
      const scroll=target.scrollTop;
      target.innerHTML=html;
      target._html=html;
      target.scrollTop=scroll;
    }
    if (reset) target.scrollTop=0;
  }
  function toast(text) {
    clearTimeout(toastTimer);
    $('toast').textContent=text;
    $('toast').hidden=false;
    toastTimer=setTimeout(()=>$('toast').hidden=true,2700);
  }
  async function request(path,post=false,body=null,prefix=Views.prefix,timeoutMs=10000) {
    const controller = new AbortController();
    const timeout=setTimeout(()=>controller.abort(),timeoutMs);
    try {
      const res=await fetch(prefix+path,{cache:'no-store',signal:controller.signal,
        ...(post?{method:'POST',headers:{'X-Office':'local','Content-Type':'application/json'},
          body:body===null?null:JSON.stringify(body)}:{})});
      if (!res.ok) {
        const info=await res.json().catch(()=>null);
        throw Object.assign(new Error(info?.error||String(res.status)),{status:res.status});
      }
      return await res.json();
    } finally {clearTimeout(timeout)}
  }
  function ancestors(row) {
    const parents=[];
    for (let p=index.get(row?.parent);p;p=index.get(p.parent)) parents.unshift(p);
    return parents;
  }
  function organize(data) {
    const newcomers=index.size?data.threads.filter(r=>!index.has(r.id)):[];
    if (newcomers.length) toast('自动接入 '+newcomers.length+' 个新会话 · '+newcomers[0].name);
    rows=data.threads;
    $('quick-usage').disabled=$('seat-open').disabled=!rows.length;
    plans=data.plans || {};
    index=new Map(rows.map(r=>[r.id,r]));
    children=new Map();
    counts=new Map();
    for (const r of rows) {
      if (!r.parent) continue;
      if (!children.has(r.parent)) children.set(r.parent,[]);
      children.get(r.parent).push(r);
      if (r.kind==='agent') counts.set(r.parent,(counts.get(r.parent)||0)+1);
    }
    for (const part of children.values()) part.sort(byRole);
    if (typeof Projects!=='undefined') Projects.update(data.project,rows);
    roots=rows.filter(t=>!t.parent).sort((a,b)=>data.sections.indexOf(a.zone)-data.sections.indexOf(b.zone)||a.rank-b.rank||a.id.localeCompare(b.id));
    zones=[...new Set([...data.sections,...roots.map(r=>r.zone)])].filter(z=>roots.some(t=>t.zone===z));
    if (current() && !current().parent && floor!=='live' && !floor.startsWith('team/') && current().zone!==floor) focusFloor(current(),true);
    const totals=[['执行中',rows.filter(t=>t.status==='active').length],['主会话',roots.length],
                  ['子 Agent',rows.filter(t=>t.kind==='agent').length],['侧边会话',rows.filter(t=>t.kind==='attached').length]];
    setHtml('totals',totals.map(([title,n],i)=>'<span class="count '+(i?'':'current')+'"><b>'+n+'</b>'+title+'</span>').join(''));
  }
  function tree() {
    const q=$('query').value.trim().toLowerCase();
    const matches=r=>(filter==='all'||r.kind===filter||r.status===filter) &&
      (!q || [r.name,r.nickname,r.title,r.summary,r.request,r.id,r.label,r.insight?.duty,r.insight?.label,
        r.insight?.tags.join(' ')].some(s=>s?.toLowerCase().includes(q)));
    const hits=rows.filter(matches), visible=new Set(), parents=new Set();
    const filtering=!!q || filter!=='all';
    for (const r of hits) {
      visible.add(r.id);
      for (const p of ancestors(r)) {
        visible.add(p.id);
        parents.add(p.id);
      }
    }
    const entry=(r,depth)=>{
      if (!visible.has(r.id)) return '';
      const branch=kids(r.id).filter(t=>visible.has(t.id));
      const open=filtering?parents.has(r.id):expanded.has(r.id);
      const arrow=branch.length?'<button class="twist" data-expand="'+r.id+'" aria-expanded="'+open+'" aria-label="'+
        (open?'收起':'展开')+esc(r.name)+'" '+(filtering?'disabled':'')+'>'+(open?'▾':'▸')+'</button>':'<span class="spacer"></span>';
      const badge=branch.length?'<span class="number" title="下级会话数">'+branch.length+'</span>':
        r.kind==='attached'?'<small>侧</small>':'';
      const hint=[Views.caption(r),kinds[r.kind],status[r.status],r.nickname,r.id,Views.activity(r)].filter(Boolean).join(' · ');
      const title=Views.caption(r);
      return '<div class="member '+(selected===r.id?'chosen':'')+(matches(r)?' match':'')+'" style="--depth:'+depth+'">'+arrow+
        '<button class="who" data-id="'+r.id+'" aria-current="'+(selected===r.id)+'" title="'+esc(hint)+'">'+lamp(r)+
        '<span class="name '+(depth?'sub':'')+'">'+(r.pinned?'<span class="pin-dot" title="Codex 已置顶">★ </span>':'')+esc(title)+'</span>'+badge+'</button></div>'+
        (open?branch.map(t=>entry(t,depth+1)).join(''):'');
    };
    let html='';
    for (const zone of zones) {
      const items=roots.filter(r=>r.zone===zone).map(t=>entry(t,0)).join('');
      if (items) html+='<div class="tree-section">'+esc(zone)+'</div>'+items;
    }
    setHtml('tree',html||notice('没有匹配的会话。'));
    $('tree-footer').textContent=filtering ? '找到 '+hits.length+' 个会话 · 保留上级路径' :
      rows.length+' 个会话 · '+children.size+' 个有下级的工位';
    $('expand').textContent=filtering?'清空筛选':[...children.keys()].every(id=>expanded.has(id))?'收起全部':'展开全部';
    pressed('filters','filter',filter);
  }
  function floorItems() {
    if (floor==='live') return rows.filter(r=>r.status==='active').sort((a,b)=>a.created-b.created);
    if (floor.startsWith('team/')) {
      const id=floor.slice(5);
      return [index.get(id),...kids(id)].filter(Boolean);
    }
    return roots.filter(r=>r.zone===floor);
  }
  function focusFloor(r,force=false) {
    let list=floorItems();
    if (force || !list.some(t=>t.id===r.id)) {
      floor=r.parent?'team/'+r.parent:r.zone;
      list=floorItems();
    }
    page=Math.max(0,Math.floor(list.findIndex(t=>t.id===r.id)/6));
  }
  function drawFloor() {
    const options=new Map(zones.map(z=>[z,z]));
    options.set('live','执行中');
    for (const r of rows.filter(t=>kids(t.id).length).sort((a,b)=>b.kind.localeCompare(a.kind)||a.rank-b.rank)) {
      options.set('team/'+r.id,r.name+' · 成员');
    }
    if (!options.has(floor)) floor=zones[0]||'live';
    setHtml('zone',[...options].map(([id,name])=>'<option value="'+esc(id)+'">'+esc(name)+'</option>').join(''));
    $('zone').value=floor;
    const list=floorItems(), pages=Math.max(1,Math.ceil(list.length/6));
    page=Math.min(Math.max(0,page),pages-1);
    const shown=list.slice(page*6,page*6+6);
    setHtml('paging',pages===1?'':'<button class="icon" data-page="-1" aria-label="上一页" '+(page===0?'disabled':'')+
      '>‹</button>'+(page+1)+' / '+pages+'<button class="icon" data-page="1" aria-label="下一页" '+(page===pages-1?'disabled':'')+'>›</button>');
    $('room-count').textContent=list.length+' 个工位 · '+list.filter(r=>r.status==='active').length+' 个执行中';
    $('live-floor').textContent=floor==='live'?'返回分区':'只看执行中';
    activity();
    const signature=JSON.stringify([selected,shown.map(t=>[t.id,t.name,t.label,t.status,counts.get(t.id),Views.activity(t)])]);
    if (signature!==sceneRevision) {
      sceneRevision=signature;
      if (shown.length) Studio.draw($('scene'),shown,selected,counts,esc,status);
      else $('scene').innerHTML=rows.length?notice('当前没有执行中的会话'):emptyProject();
    }
  }
  function emptyProject() {
    return '<div class="empty-project"><b>这里还没有主会话</b><p>仅复制项目文件不能恢复另一台电脑的会话。在本机 Codex 里开始新会话后，工位会自动出现。</p>'+
      '<div><button class="control" data-catalog>项目与侧边栏</button><button class="control" data-preseat>预留工位</button></div></div>';
  }
  function activity() {
    const recent=projectActivity?rows.filter(r=>r.last && r.data!=='none').sort(byRecent).slice(0,16):
      floorItems().slice(page*6,page*6+6);
    $('activity-title').textContent=projectActivity?'全项目动态':'本页工作';
    $('activity-switch').textContent=projectActivity?'看本页工作':'全项目动态';
    setHtml('activity',recent.map(t=>{
      const text=projectActivity?t.summary || t.recent || status[t.status]:Views.activity(t);
      return '<button class="feed-row" data-id="'+t.id+'" title="'+esc(t.name+' · '+text)+'"><time>'+date(t.last,'clock')+
        '</time><b>'+lamp(t)+'<span class="clip">'+esc(t.label)+'</span></b><span class="clip">'+esc(text)+'</span></button>';
    }).join('') || notice('等待会话消息。'));
  }
  $('activity-switch').onclick=()=>{projectActivity=!projectActivity;activity();$('activity').scrollTop=0};
  // Keep each team on the same bench while balancing row widths. Assignment is
  // stable across status changes so live updates don't move a seat under the pointer.
  function benches() {
    const groups=[];
    for (const zone of zones) {
      const list=roots.filter(r=>r.zone===zone);
      for (let i=0;i<list.length;i+=10) groups.push({name:zone,list:list.slice(i,i+10)});
    }
    for (const r of rows.filter(r=>children.has(r.id)).sort((a,b)=>a.id.localeCompare(b.id))) {
      for (const type of includeAttached?['agent','attached']:['agent']) {
        const list=kids(r.id).filter(t=>t.kind===type).sort((a,b)=>a.id.localeCompare(b.id));
        for (let i=0;i<list.length;i+=10) {
          groups.push({name:r.name+' · '+kinds[type],list:list.slice(i,i+10)});
        }
      }
    }
    const total=groups.reduce((n,g)=>n+g.list.length,0);
    const lines=Array.from({length:Math.ceil(total/14)},()=>({used:0,groups:[]}));
    const first=groups.shift();
    if (!first) return [];
    const ordered=[first,...groups.sort((a,b)=>b.list.length-a.list.length)];
    for (const group of ordered) {
      const row=lines.reduce((best,g)=>g.used<best.used?g:best);
      row.used+=group.list.length;
      row.groups.push(group);
    }
    return lines.filter(l=>l.used>0);
  }
  function peek(id) {
    const r=index.get(id) || current();
    if (!r) return;
    hoverId=r.id;
    const head=[...ancestors(r),r].map(t=>t.name).join(' › ')+(r.nickname?' · '+r.nickname:'');
    setHtml('hall-peek',Studio.avatar(r)+'<div><div class="line"><b class="clip">'+esc(head)+'</b><span class="state '+r.status+'">'+
      lamp(r)+status[r.status]+' · '+date(r.last)+'</span></div><div class="clip">'+esc(Views.activity(r))+
      '</div></div><button class="control" data-id="'+r.id+'">查看详情 ›</button>');
  }
  function drawHall() {
    if (!$('hall').open) return;
    const visible=rows.filter(r=>includeAttached || r.kind!=='attached');
    $('hall-total').textContent=visible.length+' 个工位 · '+visible.filter(r=>r.status==='active').length+' 个执行中';
    $('hall-attached').textContent=includeAttached?'隐藏侧边会话':'显示侧边会话';
    $('hall-attached').setAttribute('aria-pressed',includeAttached);
    if (!visible.length) {
      hallRevision='';
      setHtml('hall-rows',emptyProject());
      setHtml('hall-peek',Views.notice('办公室会自动检查新会话。'));
      Usage.heat();
      return;
    }
    const revision=JSON.stringify([selected,includeAttached,visible.map(r=>[r.id,r.status,r.name,r.label,r.zone,r.rank,r.parent,Views.activity(r)])]);
    if (hallRevision!==revision) {
      hallRevision=revision;
      const seat=r=>'<button class="hall-seat '+r.status+'" data-id="'+r.id+'" aria-pressed="'+(selected===r.id)+
        '" title="'+esc(Views.caption(r)+' · '+status[r.status]+'\n'+Views.activity(r))+'">'+Studio.desk(r)+'<span class="tag">'+lamp(r)+'<b>'+esc(r.label)+'</b></span></button>';
      const bench=g=>'<section style="--seats:'+g.list.length+'"><h3>'+esc(g.name)+'</h3><div>'+g.list.map(seat).join('')+'</div></section>';
      setHtml('hall-rows',benches().map(l=>'<div class="bench">'+l.groups.map(bench).join('')+'</div>').join(''));
    }
    if (typeof Usage!=='undefined') Usage.heat();
    peek(hoverId);
  }
  function detailPanel(reset=false) {
    const r=current();
    if (!r) {
      setHtml('identity','');
      setHtml('content',notice('未读取到项目会话。'));
      return;
    }
    const parents=ancestors(r), list=kids(selected);
    setHtml('identity',Views.identity(r,parents));
    pressed('tabs','tab',tab);
    const buttons=$('tabs').querySelectorAll('button');
    const total=details?Views.buckets(details).all.length:0;
    buttons[1].textContent='成员'+(list.length?' '+list.length:'');
    buttons[2].textContent='成果'+(total?' '+total:'');
    let html='';
    if (tab==='children') html=Views.children(r,parents,list);
    else if (!details) html=notice('正在读取记录与成果…');
    else if (tab==='overview') html=Views.overview(r,details,list,heroKey);
    else if (tab==='work') html=Views.work(details,work);
    else if (tab==='timeline') html=Views.timeline(details,record);
    setHtml('content',html,reset);
  }
  async function loadDetail(force=false) {
    const r=current();
    if (!r) return;
    const epoch=++detailEpoch;
    try {
      const data=await request('/api/thread/'+r.id+(force?'?refresh=1':''));
      if (epoch!==detailEpoch || r.id!==selected) return;
      const previous=details && Views.reel(details)[0], newest=Views.reel(data)[0];
      if (newest && (previous?.key!==newest.key || previous?.modified!==newest.modified)) heroKey='';
      details=data;
      loadedAt=Date.now();
      detailPanel();
    } catch {
      if (epoch!==detailEpoch) return;
      if (!details && tab!=='children') setHtml('content',notice('会话详情暂不可用，正在重试。'));
      else if (details) toast('暂时无法更新成果，保留上次内容。');
    }
  }
  function select(id,options={}) {
    const r=index.get(id);
    if (!r) return;
    const change=selected!==id;
    if (change) {
      selected=id;
      details=null;
      tab='overview'; work=record='all'; heroKey='';
      ++detailEpoch;
      for (const p of ancestors(r)) expanded.add(p.id);
    }
    if (!options.keepFloor) focusFloor(r);
    if (location.hash!=='#'+id) history[options.replace?'replaceState':'pushState'](null,'','#'+id);
    tree();drawFloor();detailPanel(change);drawHall();
    syncUsage();
    if (change || !details) loadDetail();
    if (options.locate) {
      const tn=$('tree').querySelector('.chosen');
      if (tn) tn.scrollIntoView({block:'nearest'});
    }
    document.body.classList.remove('show-tree');
    if (options.jump && matchMedia('(max-width:710px)').matches) $('detail').scrollIntoView({block:'start',behavior:'instant'});
  }
  function zoneChange(name,at=0) {
    floor=name; page=at;
    const list=floorItems();
    if (list[6*page]) select(list[6*page].id,{keepFloor:true,locate:true});
    else drawFloor();
  }
  async function poll(force=false) {
    if (stopped) return;
    if (pending) {
      if (!force) return;
      // Callers that changed labels need the scan that starts *after* their write.
      if (!repeat) {
        let finish;
        const ready=new Promise(resolve=>{finish=resolve});
        repeat={ready,finish};
      }
      return repeat.ready;
    }
    pending=true;
    clearTimeout(timer);
    if (force) $('refresh').classList.add('busy');
    try {
      const data=await request('/api/overview'+(force?'?refresh=1':''));
      if (stopped) return;
      $('warning').hidden=!data.warning;
      $('warning').textContent=data.warning;
      $('connection').classList.toggle('off',!!data.warning);
      $('connection').textContent=(data.project.key==='demo'?'示例':data.warning?'部分数据':'实时')+' · '+date(data.serverTime,'clock');
      const next=data.boot+'/'+data.seq+'/'+data.project.name;
      const restart=serverBoot!==data.boot;
      serverBoot=data.boot;
      if (force || next!==snapshot) {
        organize(data);
        if (!current()) {
          const want=location.hash.slice(1);
          const first=index.get(want) || roots[0];
          if (first) {
            if (want && !index.has(want)) toast('该链接的会话未在当前项目中找到。');
            select(first.id,{replace:true,locate:true});
            if (startInHall) {
              startInHall=false;
              $('hall-toggle').click();
            }
          } else {
            selected=''; details=null;
            tree(); drawFloor(); detailPanel(); drawHall(); syncUsage(force||restart);
            if (startInHall) {startInHall=false;$('hall-toggle').click()}
          }
          snapshot=next;
          return;
        }
        tree();drawFloor();detailPanel();drawHall();
        snapshot=next;
      }
      if (current() && (force || restart || details?.info.revision!==current().revision || Date.now()-loadedAt>45000)) loadDetail(force || restart);
      syncUsage(force||restart);
    } catch {
      $('connection').classList.add('off');
      $('connection').textContent='重连中';
      $('warning').hidden=false;
      $('warning').textContent='暂时无法连接本机服务。正在重试，若服务已退出，请重新启动 Agent Office。';
    } finally {
      pending=false;
      $('hall-sync').textContent=$('connection').textContent;
      $('hall-sync').title=$('warning').hidden?'按本机记录刷新':$('warning').textContent;
      $('hall-sync').classList.toggle('off',$('connection').classList.contains('off'));
      $('refresh').classList.remove('busy');
      if (repeat) {
        const next=repeat;
        repeat=null;
        next.finish(poll(true));
      } else if (!stopped) timer=setTimeout(()=>poll(),document.hidden?10000:2000);
    }
  }

  function openAsset(key,onlyImages=false,external=null) {
    preview=external || (onlyImages?Views.reel(details):tab==='work' && work!=='reply'?Views.buckets(details)[work]:details.assets);
    if (!preview.some(a=>a.key===key)) preview=details.assets;
    position=preview.findIndex(a=>a.key===key);
    if (position<0) return;
    if (!$('viewer').open) $('viewer').showModal();
    showPreview(0);
  }
  async function showPreview(delta) {
    position=(position+delta+preview.length)%preview.length;
    const a=preview[position];
    const url=Views.media(a), body=$('viewer-body');
    $('viewer-title').textContent=a.caption+(a.kind==='page'?' · 静态预览，脚本已停用':'');
    const pages=preview.length>1 ? '<button class="icon" data-slide="-1" aria-label="上一个文件">‹</button>'+
      '<small>'+(position+1)+' / '+preview.length+'</small><button class="icon" data-slide="1" aria-label="下一个文件">›</button>' : '';
    $('viewer-footer').innerHTML='<div><small>'+esc(a.name)+' · '+Views.size(a.size)+' · '+a.source+
      ' · '+date(a.modified,'full')+'</small><small class="clip" title="'+esc(a.path)+'">'+esc(a.path)+'</small></div>'+
      '<div class="asset-actions">'+pages+'<button class="control" data-copy="path">复制路径</button>'+
      '<button class="control" data-reveal="'+a.key+'">定位文件</button></div>';
    body.scrollTop=0;
    if (a.kind==='image') body.innerHTML='<img alt="'+esc(a.caption)+'" src="'+url+'">';
    else if (['video','audio'].includes(a.kind)) body.innerHTML='<'+a.kind+' controls preload="metadata" src="'+url+'"></'+a.kind+'>';
    else if (a.kind==='page') body.innerHTML='<iframe sandbox="allow-same-origin" title="静态网页预览" src="'+Views.prefix+'/preview/'+a.key+'?v='+a.modified+'"></iframe>';
    else if (a.kind==='text') {
      body.innerHTML=notice('读取文件…');
      try {
        const doc=await request('/preview/'+a.key);
        if (a!==preview[position]) return;
        const pre=document.createElement('pre');
        pre.textContent=doc.text+(doc.partial?'\n\n…预览已截断，请定位原文件查看完整内容。':'');
        body.replaceChildren(pre);
      } catch { if(a===preview[position]) body.innerHTML=notice('文件暂时不可用，请刷新后重试。') }
    } else body.innerHTML=notice('此格式可在本机查看。点击「定位文件」在资源管理器中选中原件。');
  }
  async function copy(key) {
    const text=key==='path'?preview[position].path:key==='thread'?Views.codex(current()):selected;
    try {
      await navigator.clipboard.writeText(text);
      if (key==='path') {
        const b=$('viewer-footer').querySelector('[data-copy]');
        if (b) b.textContent='已复制';
      } else toast(key==='thread'?'Codex 会话链接已复制':'会话 ID 已复制');
    } catch {window.prompt('手动复制',text)}
  }
  $('viewer').addEventListener('close',()=>{
    preview=[];
    $('viewer-body').replaceChildren();
  });
  document.addEventListener('error',ev=>{
    const el=ev.target;
    if (el.matches?.('#viewer-body img,#viewer-body video,#viewer-body audio')) {
      $('viewer-body').innerHTML=notice('当前浏览器无法播放或读取此文件，可定位到本机查看。');
    } else if (el.matches?.('.tile img,.hero img')) el.replaceWith('图片暂不可用');
  },true);
  document.addEventListener('keydown',ev=>{
    if ($('viewer').open && !ev.target.matches('video,audio') && ['ArrowLeft','ArrowRight'].includes(ev.key)) {
      ev.preventDefault();showPreview(ev.key==='ArrowLeft'?-1:1);
    } else if (ev.key==='Escape') document.body.classList.remove('show-tree');
  });
  document.addEventListener('click',async ev=>{
    // Native dispatch also works in the embedded browser, where protocol links
    // may be blocked. The actual href remains available for copy / fallback.
    const anchor=ev.target.closest('a[data-open]');
    if (anchor && !ev.ctrlKey && !ev.shiftKey && !ev.altKey && !ev.metaKey) {
      ev.preventDefault();
      try {
        const project=anchor.dataset.project;
        await request('/api/open/'+anchor.dataset.open,true,null,project?'/p/'+project:Views.prefix);
        toast('已请求 Codex 打开会话');
      } catch {
        toast('尝试用浏览器打开 Codex，可复制链接备用。');
        location.assign(anchor.href);
      }
      return;
    }
    const b=ev.target.closest('button');
    if (!b || b.disabled) return;
    const a=b.dataset;
    if (a.id) {
      if (b.classList.contains('hall-seat') && typeof Usage!=='undefined' && Usage.inspectDesk(a.id)) return;
      if ($('hall').open) $('hall').close();
      select(a.id,{jump:true,locate:!b.closest('#tree')});
    }
    else if (a.expand) {
      if (expanded.has(a.expand)) expanded.delete(a.expand); else expanded.add(a.expand);
      tree();
    } else if (a.filter) { filter=a.filter;tree() }
    else if (a.page) zoneChange(floor,page+Number(a.page));
    else if (a.team) zoneChange('team/'+a.team);
    else if (a.tab || a.work || a.record) {
      tab=a.tab || (a.work?'work':'timeline');
      if (a.work) work=a.work;
      else if (a.record) record=a.record;
      else work=record='all';
      detailPanel(true);
    } else if (a.copy) await copy(a.copy);
    else if (a.asset && details) openAsset(a.asset,a.reel!==undefined);
    else if (a.slide) showPreview(Number(a.slide));
    else if (a.reveal) {
      try {await request('/api/reveal/'+a.reveal,true)}
      catch {b.textContent='定位失败'}
    } else if (a.dismiss!==undefined) b.closest('dialog').close();
    else if (a.step) {
      const images=Views.reel(details);
      const at=Math.max(0,images.findIndex(t=>t.key===heroKey));
      heroKey=images[(at+Number(a.step)+images.length)%images.length].key;
      detailPanel();
    }
  });
  $('expand').onclick=()=>{
    if (filter!=='all' || $('query').value.trim()) {
      filter='all'; $('query').value='';
    } else if ([...children.keys()].every(id=>expanded.has(id))) expanded.clear();
    else for (const id of children.keys()) expanded.add(id);
    tree();
  };
  $('query').oninput=tree;
  $('query').onkeydown=e=>{
    if (e.key==='Enter') $('tree').querySelector('.match .who')?.click();
  };
  $('zone').onchange=e=>zoneChange(e.target.value);
  $('hall-toggle').onclick=()=>{
    if (!$('hall-wall').innerHTML) $('hall-wall').innerHTML=Studio.gallery();
    hoverId=selected;
    if (current()?.kind==='attached') includeAttached=true;
    $('hall-attached').setAttribute('aria-pressed',includeAttached);
    history.replaceState(null,'',(typeof Usage!=='undefined'?Usage.hallPath():'?view=hall')+'#'+selected);
    $('hall').showModal();
    drawHall();
    $('hall-rows').querySelector('[aria-pressed=true]')?.scrollIntoView({block:'nearest',inline:'nearest'});
  };
  $('hall').addEventListener('close',()=>history.replaceState(null,'',location.pathname+'#'+selected));
  $('hall-attached').onclick=()=>{
    includeAttached=!includeAttached;
    if (!includeAttached && index.get(hoverId)?.kind==='attached') hoverId=index.get(hoverId).parent;
    drawHall();
    history.replaceState(null,'',Usage.hallPath()+'#'+selected);
  };
  $('hall-rows').onpointerover=$('hall-rows').onfocusin=e=>{
    const seat=e.target.closest('.hall-seat');
    if (seat) peek(seat.dataset.id);
  };
  $('live-floor').onclick=()=>{
    if (floor!=='live') zoneChange('live');
    else if (current()) {focusFloor(current(),true);drawFloor()}
    else zoneChange(zones[0]);
  };
  $('tree-toggle').onclick=()=>document.body.classList.add('show-tree');
  $('hide-tree').onclick=$('scrim').onclick=()=>document.body.classList.remove('show-tree');
  $('about').onclick=()=>$('settings').showModal();
  $('refresh').onclick=()=>stopped?location.reload():poll(true);
  $('stop').onclick=async ()=>{
    if (!window.confirm('停止本机办公室服务？这会断开其他办公室页面，Codex 会话仍会继续工作。')) return;
    try {
      await request('/api/stop',true);
      stopped=true;
      clearTimeout(timer);
      $('settings').close();
      $('connection').textContent='已停止';
      $('connection').classList.add('off');
      $('warning').hidden=false;
      $('warning').textContent='本机服务已停止。重新启动 Agent Office 可再次打开。';
    } catch { $('stop').textContent='请求未成功，重试' }
  };
  window.addEventListener('hashchange',()=>{
    const id=location.hash.slice(1);
    if (index.has(id)) select(id,{locate:true,replace:true});
  });
  document.addEventListener('visibilitychange',()=>{ if (!document.hidden) poll() });
  function syncUsage(force=false) {
    if (typeof Usage!=='undefined') Usage.sync({index,children,roots,selected,plans},force);
    if (typeof Workflow!=='undefined') Workflow.sync({index,selected,plans});
  }
  const sharedTools={
    refresh:()=>poll(true),
    request,preview:(key,items)=>openAsset(key,false,items),
    visit(id) {
      if ($('hall').open) $('hall').close();
      $('query').value='';filter='all';
      select(id,{locate:true,jump:true});
      tab='overview';detailPanel(true);
    }
  };
  if (typeof Workflow!=='undefined') Workflow.boot(sharedTools);
  if (typeof Usage!=='undefined') Usage.boot({
    ...sharedTools,
    async refreshSeat(id) {
      await poll(true);
      if (index.has(id)) select(id,{locate:true});
      toast('工位安排已更新');
    }
  });
  if (typeof Projects!=='undefined') Projects.boot({request});
  poll();
})();
