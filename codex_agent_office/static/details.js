'use strict';

// Render only escaped text and file handles issued by this instance of the office.
const Views = (() => {
  const status = {active:'执行中',idle:'本轮结束',quiet:'待核',unknown:'暂无记录',interrupted:'已中断',failed:'失败',archived:'已归档'};
  const kinds = {root:'主会话',agent:'子 Agent',attached:'侧边会话'};
  const sources = {events:'本地事件',history:'历史索引',none:'仅目录'};
  const types = {image:'图片',video:'▶ 视频',audio:'♫ 音频',page:'网页',text:'文档',file:'文件'};
  const labels = {message:'进度',final:'最终答复',user:'任务消息',tool:'工具',change:'文件变更',view:'查看图片'};
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c =>
    ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
  const shorten = (s,n) => s.length>n ? s.slice(0,n)+'…' : s;
  const pad = n => String(n).padStart(2,'0');
  function date(ts,fmt='short') {
    if (!ts) return '时间未知';
    const d = new Date(ts*1000), today = new Date();
    const clock = [d.getHours(),d.getMinutes(),d.getSeconds()].map(pad).join(':');
    const day = pad(d.getMonth()+1)+'-'+pad(d.getDate());
    if (fmt==='full') return d.getFullYear()+'-'+day+' '+clock;
    if (fmt==='clock') return d.toDateString()===today.toDateString() ? clock : day;
    return day+' '+clock.slice(0,5);
  }
  const lamp = r => '<i class="lamp '+r.status+'" title="'+status[r.status]+'"></i>';
  const activity = r => r.request ? (r.requestedBy?'最近来信 · ':'最近要求 · ')+r.request :
    r.summary ? '最近进展 · '+r.summary : r.operation||r.recent||r.title||r.name;
  const caption = r => r.label && r.name!==r.label && !r.name.startsWith(r.label)?r.label+' · '+r.name:r.name;
  const stamp = ts => '<time title="'+date(ts,'full')+'">'+date(ts)+'</time>';
  const notice = text => '<p class="empty">'+esc(text)+'</p>';
  const codex = r => location.pathname.startsWith('/p/demo/')?'':'codex://threads/'+r.id;
  const link = (r,label='打开原会话 ↗',classes='control primary') =>
    location.pathname.startsWith('/p/demo/')?'':'<a class="'+classes+'" data-open="'+esc(r.id)+'"'+(r.project?' data-project="'+esc(r.project)+'"':'')+
    ' href="'+esc(codex(r))+'" aria-label="在 Codex 打开'+esc(r.name)+'" title="在 Codex 打开 · '+esc(r.id)+'">'+label+'</a>';
  const tab = (name,text) => '<button class="link" data-tab="'+name+'">'+text+' ›</button>';
  const header = (name,action='') => '<div class="line"><h3>'+name+'</h3>'+action+'</div>';
  const prefix=location.pathname.match(/^\/p\/[a-z0-9]+(?=\/)/)?.[0]||'';
  const imgSrc = a => prefix+'/thumb/'+a.key+'?v='+a.modified;
  const media = a => prefix+'/media/'+a.key+'?v='+a.modified;
  const thumb = (a,lazy=true) => '<img '+(lazy?'loading="lazy" ':'')+'decoding="async" src="'+imgSrc(a)+'" alt="'+esc(a.caption)+'">';
  const reel = d => d.assets.filter(a=>['image','video'].includes(a.kind) && a.source!=='查看过的图片');
  const miniFile = a => '<button class="mini" data-asset="'+a.key+'" title="'+esc(a.name)+'">'+esc(a.caption)+'</button>';
  function refs(entry,d) {
    if (!entry.assets?.length) return '';
    const items=entry.assets.map(key=>d.assets.find(a=>a.key===key)).filter(Boolean);
    return '<div class="group">'+items.map(miniFile).join('')+'</div>';
  }
  function message(s) {
    // Local links are supplied separately as verified attachments on the same entry.
    return esc(s.replace(/!?\[([^\]\n]*)\]\((?:[^()\n]|\([^()\n]*\))+\)/g,'$1'))
        .replace(/\*\*([^*\n]{1,300})\*\*/g,'<strong>$1</strong>')
        .replace(/\x60([^\x60\n]+)\x60/g,'<code>$1</code>');
  }
  function size(n) {
    return n>=1048576 ? (n/1048576).toFixed(1)+' MB' : n>=1024 ? Math.round(n/1024)+' KB' : n+' B';
  }
  function insight(r){
    const note=r.insight;
    if(!note) return '';
    if(!note.duty) return '<div class="cr-brief">没有可读正文，职责待确认。</div>';
    return '<div class="cr-brief"><small>Codex 梳理 · '+date(note.at)+'</small><p>'+esc(note.duty)+'</p>'+
      '<div class="cr-tags">'+note.tags.map(v=>'<span>'+esc(v)+'</span>').join('')+'</div></div>';
  }
  function identity(r,ancestors) {
    const path = ancestors.map(p=>'<button data-id="'+p.id+'">'+esc(p.name)+'</button> › ').join('');
    const role = [r.nickname,r.model].filter(Boolean).map(esc).join(' · ') || kinds[r.kind];
    return '<div class="crumb">'+(path||esc(r.zone)+' › ')+kinds[r.kind]+' · '+sources[r.data]+'</div>'+
      '<div class="user-id">'+Studio.avatar(r)+'<div><h1 title="'+esc(r.title)+'">'+esc(caption(r))+'</h1><small>'+role+' · '+esc(r.labelSource)+'</small></div>'+
      '<span class="state '+r.status+'">'+lamp(r)+status[r.status]+'</span></div>'+
      '<div class="asset-actions">'+link(r)+'<button class="control" data-copy="thread" title="'+codex(r)+'">复制链接</button></div>';
  }
  function members(list) {
    return list.map(r=>'<div class="member-entry"><button class="simple" data-id="'+r.id+'">'+Studio.avatar(r)+
      '<span><b>'+esc(r.name)+'</b><small>'+lamp(r)+' '+status[r.status]+' · '+(r.nickname?esc(r.nickname)+' · ':'')+
      date(r.last)+'</small><span class="sum">'+esc(r.summary || r.recent || r.id)+'</span></span></button>'+
      link(r,'↗','icon')+'</div>').join('');
  }
  function children(r,parents,kids) {
    const agents=kids.filter(c=>c.kind==='agent'), attached=kids.filter(c=>c.kind==='attached');
    let html='';
    if (parents.length) html+='<section class="block">'+header('上级会话')+members(parents.slice(-1))+'</section>';
    if (agents.length) html+='<section class="block">'+header('子 Agent · '+agents.length,'<button class="link" data-team="'+r.id+'">查看工位 ›</button>')+members(agents)+'</section>';
    if (attached.length) html+='<section class="block">'+header('侧边会话 · '+attached.length)+members(attached)+'</section>';
    if (!kids.length) html+=notice('本会话下没有登记的子 Agent 或侧边会话。');
    return html;
  }
  function hero(d,key) {
    const images = reel(d);
    if (!images.length) return '';
    const i = Math.max(0,images.findIndex(a=>a.key===key)), a=images[i];
    const prev='<button class="icon" data-step="-1" aria-label="上一个成果">‹</button>';
    const next='<button class="icon" data-step="1" aria-label="下一个成果">›</button>';
    const video=a.kind==='video';
    const cover=video?'<video muted playsinline preload="metadata" src="'+media(a)+'#t=0.15"></video><span class="play">▶</span>':thumb(a,false);
    return '<section class="block">'+header('成果预览 · 最新在前',tab('work','全部成果'))+
      '<div class="hero"><button class="preview" data-asset="'+a.key+'" data-reel title="放大查看" aria-label="查看'+esc(a.caption)+'">'+cover+
      '<span class="enlarge icon">⤢</span></button></div><div class="hero-tools">'+
      '<span class="clip" title="'+esc(a.name)+'">'+esc(a.caption)+'</span>'+
      (images.length>1?prev+(i+1)+' / '+images.length+next:'')+'</div>'+
      '<div class="caption">'+a.source+' · 文件更新于 '+date(a.modified,'full').slice(5)+'</div></section>';
  }
  function report(n,d) {
    const text=[n.done,n.risk?'待核与风险　'+n.risk:'',n.next?'后续　'+n.next:''].filter(Boolean);
    return '<article class="log report"><div class="line"><b>'+esc((n.kind?n.kind+' · ':'')+n.title)+'</b></div>'+
      text.map(p=>'<p>'+esc(p)+'</p>').join('')+refs(n,d)+'</article>';
  }
  function overview(r,d,kids,key) {
    const current=d.events.filter(e=>!r.turn || e.turn===r.turn);
    const recent=current[0], msg=current.find(e=>['message','final','user'].includes(e.kind));
    const title=r.status==='active'?'正在做什么':r.status==='quiet'?'最后进展':msg?.kind==='final'?'本轮答复':'最近进展';
    const summary=r.summary || (msg ? msg.text : '') || (r.data==='none'?'目前只有会话目录，没有可读取的消息。':'本轮还没有可显示的消息。');
    const operation=r.operation?(r.status==='active'?'正在':'最后操作 · ')+r.operation : recent && !['message','final','user'].includes(recent.kind)?
      (recent.error?'未成功 · ':'')+recent.text:'';
    const summaryTitle=msg?.kind==='user'?'收到的任务':title;
    let html=insight(r)+'<section class="block">'+header(summaryTitle,tab('timeline',date(r.last)))+
      '<p class="brief">'+esc(shorten(summary,150))+'</p>'+
      (msg?.text.length>97?'<button class="link" data-record="talk">查看完整消息 ›</button>':'')+
      (operation?'<div class="operation" title="'+esc(operation)+'">'+esc(operation)+'</div>':'')+
      (r.status==='quiet'?'<p class="warn">未收到结束事件，已有 10 分钟没有新进度。</p>':'')+'</section>';
    const agents=kids.filter(t=>t.kind==='agent');
    if (agents.length) html+='<section class="block">'+header('子 Agent · '+agents.length,tab('children','全部成员'))+
      '<div class="group">'+agents.slice(0,4).map(t=>'<button class="mini" data-id="'+t.id+'" title="'+esc(t.name+' · '+t.nickname)+'">'+lamp(t)+esc(t.label)+'</button>').join('')+'</div></section>';
    const visual=hero(d,key);
    html+=visual;
    const top=d.assets.filter(a=>!['image','video'].includes(a.kind) && a.source!=='查看过的图片').slice(0,visual?2:4);
    if (top.length) html+='<section class="block">'+header('相关文件',tab('work','查看全部'))+'<div class="group">'+top.map(miniFile).join('')+'</div></section>';
    if (d.reports.length) html+='<section class="block">'+header('最近专项回报','<button class="link" data-record="reports">共 '+d.reports.length+' 条 ›</button>')+report(d.reports[0],d)+'</section>';
    if (!agents.length && kids.length) html+='<section class="block">'+header('侧边会话 · '+kids.length,tab('children','全部成员'))+members(kids.slice(0,2))+'</section>';
    return html+'<section class="block">'+header('会话 ID','<button class="link" data-copy="id">复制 ID</button>')+'<code>'+r.id+'</code>'+
      (r.started?'<div class="caption">本轮开始于 '+date(r.started,'full')+'</div>':'')+'<div class="caption">最后事件 '+date(r.last,'full')+'</div></section>';
  }
  function filters(key,map,value) {
    return '<div class="filters">'+Object.entries(map).map(([id,name])=>
      '<button data-'+key+'="'+id+'" aria-pressed="'+(id===value)+'">'+name+'</button>').join('')+'</div>';
  }
  function buckets(d) {
    return {
      all:d.assets.filter(a=>a.source!=='查看过的图片'),
      shared:d.assets.filter(a=>['会话交付','进度附件','专项回报','历次回报'].includes(a.source)),
      gallery:d.assets.filter(a=>['image','video','audio'].includes(a.kind) && a.source!=='查看过的图片'),
      docs:d.assets.filter(a=>['text','page','file'].includes(a.kind)),
      changes:d.assets.filter(a=>a.change).sort((a,b)=>b.changeTime-a.changeTime),
      views:d.assets.filter(a=>a.source==='查看过的图片')
    };
  }
  function work(d,key) {
    const lists=buckets(d), items=lists[key], categories={all:'全部',shared:'交付与回报',gallery:'图影音',docs:'文档与文件',changes:'改动',views:'查看过'};
    const response=d.events.find(e=>e.kind==='final');
    const names={};
    for (const [id,title] of Object.entries(categories)) {
      if (lists[id].length || id===key || id==='all') names[id]=title+' '+lists[id].length;
    }
    if (response) names.reply='答复';
    let html=filters('work',names,key);
    if (key==='reply' || (key==='all' && !items.length && response)) {
      if (!response) return html+notice('未找到答复。');
      return html+'<section class="block">'+header('最近一次最终答复',stamp(response.ts))+'<p>'+message(response.text)+'</p>'+refs(response,d)+'</section>';
    }
    if (key==='views') html+='<p class="caption">这些图片曾被打开查看，不能据此确定由该会话制作。</p>';
    if (key==='shared') html+='<p class="caption">来自可见消息和专项回报的文件，含引用的参考资料。验收状态请查看回报。</p>';
    if (key==='changes') html+='<p class="caption">按会话记录的修改时间排序。预览显示文件目前的内容，后续可能被其他组改过。</p>';
    if (!items.length) return html+notice('未找到可用的本地成果文件。可查看消息或打开原会话。');
    return html+'<div class="tiles">'+items.map(a=>
      '<button class="tile" data-asset="'+a.key+'" title="'+esc(a.name)+'"><span class="file-img">'+
      (a.kind==='image'?thumb(a):types[a.kind])+'</span><b>'+esc(key==='changes'?a.name:a.caption)+'</b><small>'+
      (key==='changes'?a.change:a.source)+' · '+date(key==='changes'?a.changeTime:a.modified,'full').slice(5)+'</small></button>').join('')+'</div>';
  }
  function timeline(d,key) {
    const names={all:'最近记录',talk:'消息',tools:'操作',reports:'回报 '+d.reports.length};
    const list=filters('record',names,key);
    if (key==='reports') return list+(d.reports.map(n=>report(n,d)).join('') || notice('没有独立的专项回报。'));
    const log=d.events.filter(e=>key==='all' || (key==='talk')===['message','user','final'].includes(e.kind));
    return list+(log.map(e=>'<article class="log '+e.kind+'"><div class="line"><b>'+labels[e.kind]+(e.error?' · 未成功':'')+
      '</b><time title="'+date(e.ts,'full')+'">'+date(e.ts,'full').slice(5)+'</time></div><p>'+message(e.text)+'</p>'+refs(e,d)+'</article>').join('') ||
      notice('当前没有可读记录。'));
  }
  return {esc,status,kinds,date,lamp,notice,shorten,identity,insight,members,children,overview,reel,timeline,prefix,link,activity,caption,
          work,buckets,media,codex,types,size};
})();
