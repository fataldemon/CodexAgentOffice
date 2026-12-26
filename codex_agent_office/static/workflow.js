'use strict';

// Local planning and evidence only. The editor has no command transport.
const Workflow=(()=>{
  const $=id=>document.getElementById(id);
  const {esc,date,notice,kinds,status,lamp}=Views;
  const states={planned:'待安排',doing:'进行中',waiting:'等待中',review:'待复核',returned:'已退回',verified:'复验通过',author:'待项目负责人',done:'已完成',recorded:'已登记'};
  const priorities={normal:'普通',high:'优先',urgent:'紧急'};
  const {labels,inks}=FlowGraph;
  const uid=()=>crypto.randomUUID().replaceAll('-','');
  const copy=value=>JSON.parse(JSON.stringify(value));
  const fresh=name=>({id:uid(),revision:0,name,nodes:[],routes:[],basis:false});
  const opt=(k,v)=>'<option value="'+esc(k)+'">'+esc(v)+'</option>';
  const opts=map=>Object.entries(map).map(([k,v])=>opt(k,v)).join('');
  const btn=(code,text,ref='',kind='link')=>'<button type="button" class="'+kind+'" data-w="'+code+'" data-ref="'+esc(ref)+'">'+esc(text)+'</button>';
  const stateTag=key=>'<span class="wf-pill" data-state="'+key+'">'+states[key]+'</span>';
  const importance=k=>'<span class="wf-urgency '+k+'">'+priorities[k]+'</span>';
  const rightArrow='<i aria-hidden="true">›</i>';
  const modal=$('workflow'), initial=new URL(location.href);
  const compact=()=>matchMedia('(max-width:960px)').matches;
  let api, graph, allocation, exchange, intake, review, roster=new Map(),available=new Map(), plans={}, currentId='', first=true;
  let catalog={saved:[]}, doc=null, baseline='', previous='', busy=false, loading=false, generation=0;
  let stack=[],ahead=[],active='',connection='',focusTask='',mode='graph',editor=null;
  let picker,checked=new Set(),outputItems=[],outputsFor='',outputMode='files',outputSerial=0;
  const person=id=>available.get(id);
  const peerMode=()=>!!exchange&&['notify','asset'].includes(mode);
  const currentGraph=()=>mode==='live'?intake.drawing:peerMode()?Exchanges.diagram(doc,mode):doc;
  const node=id=>(peerMode()?Exchanges.network(doc,mode):doc)?.nodes.find(n=>n.id===id);
  const name=id=>roster.has(id)?Views.caption(roster.get(id)):person(id)?.name||node(id)?.name||'未选择';
  const route=id=>doc?.routes.find(r=>r.id===id);
  const between=(from,to)=>doc.routes.find(r=>r.from===from&&r.to===to);
  const allTasks=()=>doc.routes.flatMap(r=>r.tasks.map(t=>({r,t})));
  const job=id=>allTasks().find(item=>item.t.id===id);
  const onSelection=()=>node(active)||(peerMode()?active==='directory'||Exchanges.network(doc,mode).links.some(e=>e.id===active):route(active));
  const dirty=()=>!!doc && JSON.stringify(doc)!==baseline;
  const details=id=>{
    const r=person(id);
    if (!r) return '已离开目录 · '+id.slice(-6);
    if (r.kind==='author') return '直接交办或审定 · 仅本机角色';
    if (r.kind==='plan') return '预留工位 · '+r.zone;
    return [kinds[r.kind],r.parent?name(r.parent):r.zone,id.slice(-6)].join(' · ');
  };
  function liveCard(id) {
    const r=person(id),live=roster.get(id);
    const label=id==='author'?'直接交办与审定':live?kinds[live.kind]+' · '+status[live.status]:r?'预留工位':'需重新绑定';
    return Studio.avatar({id})+'<span><b class="clip">'+esc(live?.label||name(id))+'</b><small>'+
      (live?lamp(live):'')+esc(label)+'</small></span>';
  }
  function personText(id,extra=''){
    return Studio.avatar({id})+'<span><b class="clip">'+esc(name(id))+'</b><small class="clip">'+
      (roster.has(id)?lamp(person(id)):'')+esc(details(id))+'</small></span>'+extra;
  }
  function personButton(id) {
    return '<button class="wf-person" data-w="pick-node" data-ref="'+id+'" title="'+esc(name(id)+' · '+id)+'">'+personText(id,rightArrow)+'</button>';
  }
  function clock(ts){return ts?date(ts,'full').slice(5,16):'暂无时间'}
  function error(message='',conflict=false) {
    $('wf-error').hidden=!message;
    $('wf-error').innerHTML=esc(message)+(conflict?btn('copy-flow','另存为')+btn('reload','重新载入'):'');
  }
  function prompt(title,text,actions,defaultName,plain) {
    const popup=$('wf-prompt'), input=$('wf-name'), usingName=typeof defaultName==='string';
    $('wf-prompt-title').textContent=title;
    $('wf-prompt-text').textContent=text;
    $('wf-name-wrap').hidden=!usingName;
    input.disabled=!usingName;
    input.value=defaultName||'';
    $('wf-plain').hidden=plain===undefined;
    $('wf-plain').value=plain||'';
    $('wf-prompt-actions').innerHTML=actions.map(([k,t,c=''])=>
      '<button class="control '+c+'" '+(k==='cancel'?'type="button" data-dismiss':'type="submit" value="'+k+'"')+'>'+esc(t)+'</button>').join('');
    return new Promise(resolve=>{
      let result=null;
      popup.onclose=()=>resolve(result);
      input.onkeydown=e=>{
        if(e.key!=='Enter'||e.isComposing) return;
        e.preventDefault();
        $('wf-prompt-form').requestSubmit($('wf-prompt-actions').lastElementChild);
      };
      $('wf-prompt-form').onsubmit=e=>{
        e.preventDefault();
        const choice=e.submitter?.value || actions.at(-1)[0];
        if(usingName && !input.value.trim() && choice!=='delete'){ input.focus();return }
        result={choice,value:input.value.trim()};
        popup.close();
      };
      popup.showModal();
      if(usingName) input.select();
      else if(plain!==undefined) $('wf-plain').select();
    });
  }
  async function askDrop(title,text,label='移除'){
    return !!await prompt(title,text,[['cancel','取消'],['drop',label,'wf-warn']]);
  }
  function titleBar() {
    const changed=dirty();
    $('wf-status').textContent=busy?'正在保存…':changed?'有未保存的调整':doc.id==='reference'?'原文摘录 · 可编辑':
      location.pathname.startsWith('/p/demo/')?'临时示例 · 退出服务后清空':doc.revision?'已存于本机 · '+date(doc.updated,'clock'):'本机草稿';
    $('wf-status').classList.toggle('changed',changed);
    $('wf-save').textContent=(doc.id==='reference'?'保存副本':'保存')+(changed?' *':'');
    $('wf-save').disabled=busy||loading||(!changed && !!doc.revision);
    $('wf-redo').disabled=!ahead.length||busy;
    $('wf-undo').disabled=!stack.length||busy;
    const list=[...catalog.saved];
    if(catalog.reference) list.push(catalog.reference);
    if(!list.some(d=>d.id===doc.id)) list.unshift(doc);
    $('wf-choose').innerHTML=list.map(d=>opt(d.id,(d.id==='reference'?'原分工 · ':'')+(d.id===doc.id?doc.name:d.name))).join('');
    $('wf-choose').value=doc.id;
    $('wf-choose').title=doc.name;
    $('wf-count').textContent=doc.nodes.length+(node('author')?' 个节点 · ':' 个会话 · ')+doc.routes.length+' 条连线 · '+allTasks().length+' 项任务';
    $('wf-source').hidden=peerMode()||!(doc.basis&&catalog.source);
    if(exchange) exchange.toolbar(peerMode()?currentGraph():null);
    if(mode==='live'){
      $('wf-policy').parentElement.hidden=true;
      $('wf-source').hidden=true;
      $('wf-save').disabled=busy||loading||!changed;
    }
    const url='?view=workflow'+(doc.revision||doc.id==='reference'?'&flow='+doc.id:'')+
      '&mode='+mode+(mode==='live'?intake.query():'')+(currentId?'#'+currentId:'');
    history.replaceState(null,'',url);
  }
  function clearFilters(){
    $('wf-query').value='';$('wf-filter').value='';$('wf-owner').value='';
  }
  function use(next,isNew=false){
    doc=copy(next);
    doc.policy??=allocation.defaults();
    if(doc.id==='reference'){
      FlowGraph.arrange(doc);
      if(exchange) Exchanges.arrange(doc);
    }
    baseline=isNew?'':JSON.stringify(doc);
    stack=[];ahead=[];active=connection=focusTask='';
    clearFilters();error();render(true);
  }
  async function save(asCopy=false,newName=''){
    if(!doc || busy || loading) return false;
    const sent=copy(doc);
    if(asCopy||doc.id==='reference') {
      sent.id=uid();sent.revision=0;
      if(newName) sent.name=newName;
      else if(doc.name===catalog.reference?.name) sent.name=doc.name.slice(0,75)+' · 副本';
    }
    busy=true;error();titleBar();
    try {
      const answer=await api.request('/api/workflows',true,{...sent,action:'save'});
      catalog.saved=[answer,...catalog.saved.filter(d=>d.id!==answer.id)];
      doc=answer;
      baseline=JSON.stringify(doc);
      if(asCopy){stack=[];ahead=[]}
      return true;
    } catch(e){
      error(e.status===400||e.status===409?e.message:'暂时无法保存。编辑内容仍在，请检查本机服务后重试。',e.status===409);
      return false;
    } finally {busy=false;titleBar()}
  }
  async function guard(){
    if(busy) return false;
    if(!dirty()) return true;
    const result=await prompt('保存当前分工方案？','「'+doc.name+'」有未保存的调整。保存后仅在本项目的办公室可见。',
      [['cancel','继续编辑'],['discard','放弃调整','wf-warn'],['save','保存到本机','primary']]);
    if(!result) return false;
    return result.choice==='discard'||await save();
  }
  async function manage(action='manage'){
    if(!doc || busy) return;
    const isNew=action==='new', copying=action==='copy';
    if(isNew && !await guard()) return;
    const options=[['cancel','取消']];
    if(!isNew&&!copying){
      if(doc.revision) options.push(['delete','删除','wf-warn']);
      options.push(['copy','另存为']);
    }
    options.push(['apply',isNew?'创建草稿':copying?'保存副本':'应用名称','primary']);
    const hint=isNew?'创建空白分工方案。可选本项目会话、子 Agent、侧边会话及预留工位。':
      copying?'将当前内容保存在一份独立副本中。':'仅管理本机分工方案，原始派工文档和会话均保持不变。';
    const result=await prompt(isNew?'新建分工方案':copying?'另存为':'管理分工方案',hint,options,
      isNew?'':copying?doc.name.slice(0,75)+' · 副本':doc.name);
    if(!result) return;
    if(isNew) {mode='graph';use(fresh(result.value),true);return}
    if(result.choice==='delete'){
      if(!await askDrop('删除本机分工方案？','将删除「'+doc.name+'」及其中的连线和任务。此操作无法撤销，不影响实际会话。','确认删除')) return;
      busy=true;
      try {
        await api.request('/api/workflows',true,{action:'delete',id:doc.id,revision:doc.revision});
        catalog.saved=catalog.saved.filter(d=>d.id!==doc.id);
        busy=false;
        use(catalog.saved[0]||catalog.reference||fresh('我的分工方案'));
      } catch(e){error(e.status===409?e.message:'删除失败，保留当前分工方案。',e.status===409)}
      finally{busy=false}
    } else if(copying||result.choice==='copy'){
      const newName=result.value===doc.name?doc.name.slice(0,75)+' · 副本':result.value;
      await save(true,newName);
    } else commit(()=>{doc.name=result.value});
  }
  function remember(list){
    list.push(copy(doc));
    if(list.length>60) list.shift();
  }
  function commit(fn,refit=false){
    if(!doc||busy||loading) return;
    remember(stack);
    fn();
    if(JSON.stringify(doc)===JSON.stringify(stack.at(-1))) stack.pop();
    else ahead=[];
    connection='';render(refit);
  }
  function undo(redo=false){
    const [from,to]=redo?[ahead,stack]:[stack,ahead];
    if(!from.length||busy) return;
    remember(to);
    doc={...from.pop(),id:doc.id,revision:doc.revision,updated:doc.updated};
    active=connection=focusTask='';
    render(true);
  }

  function openRow(item){
    const {r,t}=item;
    return '<button class="wf-minirow" data-w="pick-task" data-ref="'+t.id+'"><span><b class="clip">'+esc(t.title)+
      '</b><small class="clip">'+esc(name(r.from))+' → '+esc(name(r.to))+'</small></span>'+stateTag(t.state)+rightArrow+'</button>';
  }
  function overview(){
    const jobs=allTasks(),done=jobs.filter(a=>a.t.state==='done').length;
    const next=jobs.filter(a=>a.t.state==='review').length,returned=jobs.filter(a=>a.t.state==='returned').length;
    const stat=(label,value,filter)=>'<button data-w="table" data-ref="'+filter+'"><b>'+value+'</b><small>'+label+'</small></button>';
    return '<div class="wf-tabtitle"><h3>分工概览</h3>'+btn('table','任务表 ›')+'</div>'+
      '<div class="wf-summary">'+stat('任务',jobs.length,'')+stat('已退回',returned,'returned')+stat('待复核',next,'review')+stat('已完成',done,'done')+'</div>'+
      '<div class="wf-notice"><b>'+esc(allocation.summary())+'</b><br>'+(doc.id==='reference'?
        '「已登记」仅表示原文有派工。结案和退回按原文标记，点任务可核对证据。':'任务进度手动更新，会话状态随本机记录刷新。')+
        '</div>'+
      '<div class="wf-section"><b>任务清单</b>'+btn('new-task','＋ 任务')+'</div>'+
      (jobs.map(openRow).join('')||'<p class="wf-info-copy">点击「＋ 任务」选择发起和接收会话，也可以先画连线，再登记任务。</p>')+
      (!jobs.length&&doc.routes.length?'<div class="wf-section">已有连线</div>'+doc.routes.map(r=>routeRow(r)).join(''):'');
  }
  function liveText(id){
    const r=roster.get(id);
    if(id==='author') return '<p>项目负责人可以直接交办或审定。此节点没有关联的 Codex 会话。</p>';
    if(!r) return '<p>'+ (person(id)?'等待在「新会话与工位」中绑定真实会话。':'已离开项目目录，可重新绑定到另一会话。')+'</p>';
    return '<small>'+esc(status[r.status])+' · '+clock(r.last)+'</small><p>'+
      esc(Views.shorten(r.summary||r.recent||'暂无可读消息。',150))+'</p>';
  }
  function viewActions(id){
    if(!roster.has(id)) return '';
    return '<div class="wf-btns">'+btn('results','看成果',id,'control')+
      (roster.get(id).reports?btn('reports','看回报',id):'')+btn('visit','查看工位',id)+
      Views.link(roster.get(id),'原会话 ↗','link wf-end')+'</div>';
  }
  const liveBlock=id=>'<div data-live="'+id+'">'+liveText(id)+'</div>'+viewActions(id);
  function routeRow(r,id=''){
    const tag=r.from===id?'→ '+name(r.to):r.to===id?name(r.from)+' →':name(r.from)+' → '+name(r.to);
    return '<button class="wf-minirow" data-w="pick-route" data-ref="'+r.id+'"><span><b class="clip">'+esc(tag)+'</b><small>'+
      labels[r.kind]+' · '+r.tasks.length+' 项任务</small></span>'+rightArrow+'</button>';
  }
  const back=title=>'<div class="wf-tabtitle wf-sticky"><h3 class="clip" title="'+esc(title)+'">'+esc(title)+'</h3>'+btn('deselect',compact()?'返回 ‹':'返回概览')+'</div>';
  function nodeInfo(id) {
    const incoming=doc.routes.filter(r=>r.to===id),out=doc.routes.filter(r=>r.from===id);
    const group=(title,arr)=>'<div class="wf-section"><b>'+title+' · '+arr.length+'</b></div>'+
      (arr.map(r=>routeRow(r,id)).join('')||'<p class="wf-info-copy">暂无连线</p>');
    return back('会话分工')+'<div class="wf-node-info"><div class="wf-person">'+personText(id)+'</div>'+liveBlock(id)+'</div>'+
      '<div class="wf-btns">'+btn('new-route','从这里连线',id,'control')+btn('new-task','＋ 发起任务',id,'control')+btn('table-node','相关任务',id)+'</div>'+
      group('发给谁',out)+group('接收自',incoming)+
      '<div class="wf-divider-line"></div><div class="wf-btns">'+btn('center','定位节点',id)+btn('replace','更换会话',id)+btn('drop-node','移出图',id,'link wf-warn wf-end')+'</div>';
  }
  function taskPanel(r,t){
    return '<article class="wf-task-info" data-job="'+t.id+'"><div class="wf-job-head">'+
      '<select data-state-job="'+t.id+'" aria-label="变更进度 '+esc(t.title)+'">'+Object.entries(states).map(([s,v])=>
        '<option value="'+s+'"'+(s===t.state?' selected':'')+'>'+v+'</option>').join('')+'</select>'+importance(t.priority)+'</div>'+
      '<h3>'+esc(t.title)+'</h3>'+(t.notes?'<p>'+esc(t.notes)+'</p>':'')+
      (t.accept?'<p><small>验收与回报</small>'+esc(t.accept)+'</p>':'')+allocation.card(r,t)+
      '<div class="wf-btns">'+btn('edit-job','编辑任务',t.id)+btn('copy-job','复制任务',t.id)+btn('drop-job','移除',t.id,'link wf-end wf-warn')+'</div></article>';
  }
  function routeInfo(r) {
    const heading=back(name(r.from)+' → '+name(r.to));
    const body='<div class="wf-node-info">'+personButton(r.from)+'<div class="wf-join-name" style="--wire:'+inks[r.kind]+'">'+labels[r.kind]+
      '</div>'+personButton(r.to)+viewActions(r.to)+(roster.has(r.to)?
        '<details class="wf-source-record"><summary>接收会话近况</summary><div data-live="'+r.to+'">'+liveText(r.to)+'</div></details>':'')+'</div>';
    const actions='<div class="wf-btns">'+btn('edit-route','调整连线',r.id,'control')+
      btn('next-route','继续分派',r.to,'control')+btn('drop-route','移除连线',r.id,'link wf-end wf-warn')+'</div>';
    const tasks='<div class="wf-section"><b>本线任务 · '+r.tasks.length+'</b>'+btn('on-route','＋ 任务',r.id)+'</div>'+
      (r.tasks.map(t=>taskPanel(r,t)).join('')||'<p class="wf-info-copy">这条连线暂时只记录关系，可以随时添加任务。</p>');
    const hint=allocation.warning(r.from,r.to,r.kind);
    return heading+body+(hint?'<div class="wf-notice">'+esc(hint)+' 本地连线不会变更实际安排。</div>':'')+actions+tasks;
  }

  function inspect(reset=true){
    const el=$('wf-inspector'),r=route(active),n=node(active);
    const top=el.scrollTop;
    if(peerMode()){
      el.classList.toggle('on',!!active);
      el.innerHTML=exchange.inspector(active,currentGraph());
      el.scrollTop=reset?0:top;
      return;
    }
    el.classList.toggle('on',!!(r||n));
    el.innerHTML=r?routeInfo(r):n?nodeInfo(active):overview();
    el.scrollTop=reset?0:top;
    if(focusTask) {
      const target=el.querySelector('[data-job="'+focusTask+'"]');
      if(target){
        target.classList.add('focused');
        if(reset) target.scrollIntoView({block:'nearest'});
      }
    }
  }
  function renderList(){
    const who=$('wf-owner').value, key=$('wf-query').value.trim().toLowerCase(),filter=$('wf-filter').value;
    const list=allTasks().filter(({r,t})=>{
      if(filter && t.state!==filter) return false;
      if(who && ![r.from,r.to,allocation.receiver(r,t)].includes(who)) return false;
      return !key||[t.title,t.notes,t.accept,name(r.from),name(r.to),r.from,r.to,...allocation.copyText(r,t)].some(v=>v.toLowerCase().includes(key));
    });
    const head='<div class="wf-task-row wf-caption-row"><span>任务 · '+list.length+'</span><span>发起 → 负责</span><span>进度</span><span>优先级</span></div>';
    $('wf-list-body').innerHTML=head+(list.map(({r,t})=>
      '<button class="wf-task-row'+(focusTask===t.id?' chosen':'')+'" data-w="pick-task" data-ref="'+t.id+'" title="'+esc(t.title)+'">'+
      '<span class="wf-card-copy"><b class="clip">'+esc(t.title)+'</b><small class="clip">'+esc(t.plan?.blocker?'卡点 · '+t.plan.blocker:allocation.sourceTitle(t)?'原文 · '+allocation.sourceTitle(t):t.notes||t.accept||labels[r.kind])+'</small></span>'+
      '<span class="wf-route-tag" style="--wire:'+inks[r.kind]+'">'+esc(name(r.from))+' <em>→</em> '+esc(name(r.to))+'<small>验收 · '+esc(name(allocation.receiver(r,t)))+(t.plan?.signoff?' · 项目负责人审定':'')+'</small></span>'+
      '<span>'+stateTag(t.state)+'</span>'+importance(t.priority)+'</button>').join('')||
      notice(doc.routes.some(r=>r.tasks.length)?'没有匹配的任务。':'点击「＋ 任务」开始分配工作。'));
  }
  function render(refit=false,reset=true) {
    if(!doc) return;
    if(mode==='live') intake.refresh();
    else if(!onSelection()) active='';
    titleBar();
    $('wf-modes').querySelectorAll('button').forEach(b=>b.setAttribute('aria-pressed',b.dataset.wmode===mode));
    if(mode==='live'){intake.render(refit,reset);return}
    $('take-tools').hidden=$('take-content').hidden=$('take-bar').hidden=true;
    $('wf-export').hidden=false;
    $('wf-export').textContent='导出图';
    $('wf-export').title='导出完整分工图和任务摘要到本机';
    const list=mode==='list',order=mode==='order',drawing=currentGraph();
    $('wf-list').hidden=!list;
    $('wf-map').hidden=list||order;
    $('wf-order').hidden=!order;
    if(order) allocation.order();
    $('wf-empty').hidden=drawing.nodes.length>0;
    if(!doc.nodes.length&&!peerMode()) {
      const first=[...available.keys()].slice(0,2);
      $('wf-empty').innerHTML='<div class="wf-empty-line">'+(first.length===2?first.map(id=>Studio.avatar({id})).join(' → '):'◇ → ◇')+
        '</div><h3>谁把工作交给谁？</h3><p>'+(available.size>=2?'先选发起和接收会话。可以只画关系，也可以同时添加任务。':
          '可以先在「新会话与工位」预留位置，等新会话接入后再绑定。')+'</p>'+
        (roster.size?btn('live-start','从已有会话整理','','control primary')+'　':'')+
        (available.size>=2?btn('new-route','创建第一条连线','','control'):btn('seating','查看工位安排','','control primary'));
    }
    for(const id of ['wf-export','wf-zoom-level','wf-minus','wf-plus','wf-layout','wf-fit']) $(id).disabled=!drawing.nodes.length;
    $('wf-connect-note').hidden=!connection;
    $('wf-connect-note').textContent='从「'+name(connection)+'」连到另一个会话 · 点此取消';
    $('wf-tip').textContent=compact()?'仅本机保存，不发送指令':order?'点任务看接收方和验收记录。交接顺序由前置任务决定。':list?'点任务查看与调整进度。会话执行状态单独显示。':
      '拖动工位排版 · 从 ＋ 拖出或点选两端连线 · 滚轮缩放，拖空白平移';
    const legend=peerMode()?{[mode]:mode==='notify'?'双向通报':'使用方 → 维护方'}:labels;
    $('wf-key').innerHTML=Object.entries(legend).map(([k,v])=>'<span><i style="background:'+inks[k]+'"></i>'+v+'</span>').join('');
    if(peerMode()) $('wf-tip').textContent=compact()?'仅记资料往来，不派工、不发消息':exchange.summary();
    const owner=$('wf-owner'), last=owner.value;
    const ids=new Set([...doc.nodes.map(n=>n.id),...allTasks().map(({r,t})=>allocation.receiver(r,t))]);
    owner.innerHTML=opt('','全部参与会话')+[...ids].map(id=>opt(id,name(id)+(id==='author'?'':' · '+id.slice(-6)))).join('');
    if(ids.has(last)) owner.value=last;
    if(list) renderList();
    if(!list&&!order) graph.draw(drawing,active,connection,refit);
    inspect(reset);
  }
  function pick(id='',taskId=''){
    connection='';
    active=id;
    focusTask=taskId;
    render(false);
  }
  function start(id){
    if(busy) return;
    connection=connection===id?'':id;
    active=focusTask='';
    render();
  }
  function table(filter='',owner=''){
    clearFilters();
    mode='list';
    $('wf-filter').value=filter;
    $('wf-owner').value=owner;
    pick();
  }
  function add(id,anchor=null){
    if(!id || node(id)) return;
    doc.nodes.push({id,name:name(id),...FlowGraph.free(doc.nodes,anchor)});
  }
  function pickerList(){
    if(!picker) return;
    const q=$('wf-find').value.trim().toLowerCase(),kind=$('wf-kind').value;
    const group=r=>r.kind==='author'?-1:r.kind==='plan'?3:r.kind==='root'?0:r.kind==='agent'?1:2;
    const rank=r=>node(r.id)?0:group(r)+1;
    const entries=[...available.values()].filter(r=>{
      if(kind==='placed'?!node(r.id):kind!=='all'&&kind!==r.kind) return false;
      return !q||[r.name,r.title,r.id,r.label,r.nickname,r.zone,r.report,r.parent?name(r.parent):''].some(s=>s?.toLowerCase().includes(q));
    }).sort((a,b)=>rank(a)-rank(b)||(b.status==='active')-(a.status==='active')||a.name.localeCompare(b.name,'zh-CN'));
    $('wf-picker-body').innerHTML=entries.map(r=>{
      const placed=!!node(r.id),picked=checked.has(r.id);
      const disabled=picker.mode==='replace'||picker.mode==='add'?placed:r.id===picker.exclude;
      const text=disabled?(placed && picker.mode!=='end'?'图中已有':'已选另一端'):picked?'✓':picker.mode==='add'?'＋':'›';
      return '<button class="wf-person'+(picked?' is-checked':'')+'" data-choose="'+r.id+'" '+(disabled?'disabled':'')+
        ' title="'+esc(r.name+' · '+r.id)+'" aria-pressed="'+picked+'">'+personText(r.id,'<small>'+text+'</small>')+'</button>';
    }).join('')||notice('没有匹配的会话。新会话产生记录后会自动加入此列表。');
    $('wf-join').disabled=!checked.size;
    $('wf-join').textContent='加入分工图'+(checked.size?' · '+checked.size:'');
    $('wf-picker-hint').textContent=entries.length+' 个可见 · '+(picker.mode==='add'?'可多选。预留工位绑定后承接连线。':picker.mode==='replace'?'替换节点会保留所有连线和任务。':'选择后返回编辑，不修改 Codex。');
  }
  function choose(mode,value=''){
    picker={mode,value,exclude:mode==='peer'?value.exclude:mode==='end'?editor[value==='from'?'to':'from']:''};
    checked=new Set();
    $('wf-find').value=''; $('wf-kind').value='all';
    $('wf-picker-title').textContent=mode==='peer'?'选择'+$(value.side==='from'?'wf-side-a':'wf-side-b').textContent:
      mode==='add'?'添加会话':mode==='replace'?'更换「'+name(value)+'」':value==='from'?'选择发起会话':'选择接收会话';
    $('wf-join').hidden=mode!=='add';
    pickerList();
    $('wf-picker').showModal();
    $('wf-find').focus();
    $('wf-picker-body').scrollTop=0;
  }
  function chooseOne(id){
    if(!picker||!person(id)) return;
    const {mode,value}=picker;
    if(mode==='add'){
      if(checked.has(id)) checked.delete(id);else checked.add(id);
      pickerList();
      return;
    }
    $('wf-picker').close();
    if(mode==='peer'){value.callback(id);return}
    if(mode==='end'){
      editor[value]=id;
      if(value==='to'&&!editor.from&&$('wf-relation').value==='assign'){
        const suggested=allocation.source(id);
        if(person(suggested)) editor.from=suggested;
      }
      pair();return;
    }
    commit(()=>{
      const changed=node(value);
      Object.assign(changed,{id,name:name(id)});
      for(const r of doc.routes){
        if(r.from===value) r.from=id;
        if(r.to===value) r.to=id;
      }
      active=id;focusTask='';
    });
  }

  function pair(){
    const {from,to,type,routeId,taskId}=editor;
    const end=(id,placeholder)=>'<b class="clip">'+esc(id?name(id):placeholder)+'</b><small class="clip">'+esc(id?details(id):'点此选择会话')+'</small>';
    $('wf-from').innerHTML=end(from,'选择发起方');
    $('wf-to').innerHTML=end(to,'选择接收方');
    const existing=between(from,to);
    const reuse=type==='job'&&existing;
    const duplicate=type==='route'&&existing&&existing.id!==routeId;
    const kind=$('wf-relation');
    kind.disabled=!!reuse;
    if(reuse) kind.value=existing.kind;
    $('wf-pair-tip').textContent=duplicate?'此方向已有连线。可在该连线内增加任务。':
      reuse?'使用这两个会话间的已有连线。':
      type==='job'?(taskId?'仅转移本项任务。原连线保留。':'自动把所选会话和连线加入分工方案。'):
      routeId?'同时调整这条线上的全部任务。':'保存关系后可继续添加多项任务。';
    allocation.ends(editor,kind.value);
    $('wf-apply').disabled=!!duplicate;
    $('wf-entry-error').hidden=true;
  }
  function edit(type,from='',to='',routeId='',taskId=''){
    const link=route(routeId),t=taskId?job(taskId).t:null,isTask=type==='job';
    editor={type,from:link?.from||from,to:link?.to||to,routeId,taskId};
    if(connection){connection='';graph.draw(doc,active,connection)}
    const title=isTask?t?'编辑任务':'新建任务':link?'调整连线':'新建连线';
    $('wf-entry-title').textContent=title;
    $('wf-apply').textContent=(isTask?t:link)?'应用修改':isTask?'加入任务表':'添加连线';
    $('wf-relation').value=link?.kind||'assign';
    $('wf-job').hidden=!isTask;
    $('wf-job-title').value=t?.title||'';
    $('wf-job-title').required=isTask;
    $('wf-state').value=t?.state||'planned';
    $('wf-priority').value=t?.priority||'normal';
    $('wf-notes').value=t?.notes||'';
    $('wf-accept').value=t?.accept||'';
    if(isTask) allocation.edit(t);
    pair();
    $('wf-entry').showModal();
    $('wf-entry').querySelector('.wf-fields').scrollTop=0;
    if(!editor.from) $('wf-from').focus();
    else if(!editor.to) $('wf-to').focus();
    else if(isTask) $('wf-job-title').focus();
  }
  function submit(e){
    e.preventDefault();
    const {type,from,to,routeId,taskId}=editor;
    const invalid=reason=>{
      $('wf-entry-error').textContent=reason;
      $('wf-entry-error').hidden=false;
      $('wf-entry-error').scrollIntoView({block:'nearest'});
    };
    if(!from||!to||from===to) return invalid('请分别选择两个不同的会话。');
    if([from,to].some(id=>!node(id)&&!person(id))) return invalid('工位已变化，请重新选择。');
    const same=between(from,to);
    if(type==='route'&&same&&same.id!==routeId) return invalid('这个方向已有连线。');
    const title=$('wf-job-title').value.trim();
    if(type==='job'&&!title) return invalid('请填写任务名称。');
    const kind=$('wf-relation').value,willAdd=!node(from)||!node(to);
    const task={id:taskId||uid(),title,state:$('wf-state').value,priority:$('wf-priority').value,
      notes:$('wf-notes').value.trim(),accept:$('wf-accept').value.trim()};
    if(type==='job'){
      const origin=taskId?job(taskId).t.origin:editor.origin;
      if(origin) task.origin=origin;
      task.plan=allocation.read(taskId?job(taskId).t:null);
      if(!task.plan) return invalid('前置任务形成了循环。请选择可先独立交付的任务。');
    }
    $('wf-entry').close();
    commit(()=>{
      if(mode==='live') mode='graph';
      add(from,node(to)); add(to,node(from));
      let r=type==='route'?route(routeId):same;
      if(!r) {
        r={id:uid(),from,to,kind,tasks:[]};doc.routes.push(r);
      } else if(type==='route') Object.assign(r,{from,to,kind});
      if(type==='job'){
        const old=taskId&&job(taskId);
        if(old&&old.r===r) Object.assign(old.t,task);
        else {
          if(old) old.r.tasks=old.r.tasks.filter(t=>t.id!==taskId);
          r.tasks.push(task);
        }
        clearFilters();
      } else mode='graph';
      active=r.id;
      focusTask=type==='job'?task.id:'';
    },willAdd);
  }
  async function remove(what,id){
    const edges=doc.routes.filter(r=>r.from===id||r.to===id);
    const r=route(id),info=job(id);
    const text=what==='node'?'将从图中移出「'+name(id)+'」及关联的 '+edges.length+' 条连线、'+edges.reduce((n,e)=>n+e.tasks.length,0)+' 项任务。':
      what==='route'?'将移除「'+name(r.from)+' → '+name(r.to)+'」和线上的 '+r.tasks.length+' 项任务。':
      '将移除任务「'+info.t.title+'」，两端会话和连线都会保留。';
    if(!await askDrop('确认移除？',text+'相关回报和前置引用会一并移除。仅影响这份分工方案。')) return;
    commit(()=>{
      if(what==='node'){
        doc.nodes=doc.nodes.filter(n=>n.id!==id);
        doc.routes=doc.routes.filter(t=>!edges.includes(t));
      } else if(what==='route') doc.routes=doc.routes.filter(t=>t.id!==id);
      else info.r.tasks=info.r.tasks.filter(t=>t.id!==id);
      allocation.clean();
      active=what==='job'?info.r.id:'';
      focusTask='';
    });
  }
  async function copyJob(id,b){
    const {r,t}=job(id);
    const text=['【'+labels[r.kind]+'】'+name(r.from)+' → '+name(r.to),'任务名称　'+t.title,'优先级　'+priorities[t.priority],
      t.notes?'任务说明　'+t.notes:'',t.accept?'验收与回报　'+t.accept:'',...allocation.copyText(r,t)].filter(Boolean).join('\n');
    try{
      await navigator.clipboard.writeText(text);
      b.textContent='已复制';
      setTimeout(()=>{b.textContent='复制任务'},2000);
    }catch{
      await prompt('复制任务','手动复制以下内容。页面不会发送消息。',[['cancel','关闭']],undefined,text);
    }
  }

  function reportList(res,stops) {
    const records=res.reports.filter(n=>!stops||n.kind==='停工回报');
    return '<div class="wf-report-list"><div class="wf-notice">这是该会话的专项记录。请核对任务和版本，记录不会改变验收结论。</div>'+
      (records.map(n=>{
        const keys=new Set(n.assets),files=res.assets.filter(a=>keys.has(a.key));
        return '<article class="wf-review-row"><b>'+esc(n.kind||'专项回报')+' · '+esc(n.title)+'</b>'+
          [n.done,n.risk?'未做与风险　'+n.risk:'',n.next?'下一步　'+n.next:''].filter(Boolean).map(v=>'<p>'+esc(v)+'</p>').join('')+
          '<div class="wf-btns">'+files.map(a=>btn('preview',a.caption,a.key)).join('')+'</div></article>';
      }).join('')||notice('没有符合条件的专项记录。'))+'</div>';
  }
  async function outputs(id,force=false,mode='files'){
    if(!roster.has(id)) return;
    const epoch=++outputSerial;
    outputsFor=id;outputMode=mode;outputItems=[];
    const files=mode==='files',stops=mode==='stops';
    $('wf-outputs-title').textContent=name(id)+(files?' · 会话成果':stops?' · 停工回报':' · 专项回报');
    $('wf-results').innerHTML=notice('读取关联文件…');
    $('wf-output-actions').innerHTML=(files?'<small>按修改时间倒序，请核对任务归属。</small>'+
      (roster.get(id).reports?btn('reports','看回报',id):''):btn(stops?'reports':'stops',stops?'全部回报':'只看停工',id)+btn('results','看成果',id))+
      btn('outputs-reload','刷新',id)+Views.link(roster.get(id),'原会话 ↗','control');
    if(!$('wf-outputs').open) $('wf-outputs').showModal();
    try{
      const res=await api.request('/api/thread/'+id+(force?'?refresh=1':''));
      if(epoch!==outputSerial||!$('wf-outputs').open) return;
      if(!files){
        outputItems=res.assets;
        $('wf-results').innerHTML=reportList(res,stops);
        $('wf-results').scrollTop=0;
        return;
      }
      outputItems=Views.buckets(res).all;
      $('wf-results').innerHTML=outputItems.map(a=>'<button class="wf-result" data-w="preview" data-ref="'+a.key+'" title="'+esc(a.path)+'">'+
        (a.kind==='image'?'<img alt="" loading="lazy" src="'+Views.prefix+'/thumb/'+a.key+'?v='+a.modified+'">':'<i>'+Views.types[a.kind]+'</i>')+
        '<span><b class="clip">'+esc(a.caption)+'</b><small class="clip">'+esc(a.name)+' · '+esc(a.source)+'</small></span>'+
        '<small>'+date(a.modified,'full').slice(5)+'</small></button>').join('')||
        notice('这个会话暂时没有可定位的成果文件。可回原会话查看答复。');
      $('wf-results').scrollTop=0;
    } catch {
      if(epoch===outputSerial) $('wf-results').innerHTML=notice('读取失败，可刷新重试。');
    }
  }

  async function load(requested=''){
    const token=++generation;
    loading=true;
    error();
    $('wf-status').textContent='读取中…';
    $('wf-save').disabled=true;
    try {
      const result=await api.request('/api/workflows');
      if(token!==generation||!modal.open) return;
      catalog=result;
      loading=false;
      const choices=[...result.saved,result.reference].filter(Boolean);
      const match=choices.find(d=>d.id===requested);
      if(mode==='auto') mode=!choices.length&&roster.size?'live':matchMedia('(max-width:620px)').matches?'list':'graph';
      use(match||choices[0]||fresh('我的分工方案'));
      if(review && initial.searchParams.has('analysis')){
        const pane=initial.searchParams.get('analysis');
        initial.searchParams.delete('analysis');
        review.open(pane);
      }
      if(requested&&!match) error('原分工方案已不在本机，已打开可用分工方案。');
    } catch {
      if(token!==generation) return;
      loading=false;
      error('分工方案读取失败。原有内容保持不变，请重新载入。');
      if(doc) titleBar();
      else $('wf-status').textContent='读取失败';
    }
  }
  function show(direct=false) {
    if(modal.open) return;
    previous=direct?location.pathname+location.hash:location.pathname+location.search+location.hash;
    const requested=direct?initial.searchParams.get('mode'):null;
    mode=(['live','list','graph','order'].includes(requested)||exchange&&['notify','asset'].includes(requested))?
      requested:'auto';
    modal.showModal();
    load(direct?initial.searchParams.get('flow')||'':doc?.revision?doc.id:'');
  }
  async function close(then){
    if(!await guard()) return;
    ++generation;loading=false;
    modal.close();
    history.replaceState(null,'',previous);
    if(then) then();
  }
  async function reload(){
    if(await guard()) load(doc?.revision||doc?.id==='reference'?doc.id:'');
  }
  function sync(data) {
    roster=data.index;
    plans=data.plans;
    currentId=data.selected;
    available=new Map(roster);
    available.set('author',{id:'author',kind:'author',name:'项目负责人'});
    for(const [key,p] of Object.entries(plans)){
      const id='seat-'+key;
      available.set(id,{...p,id,kind:'plan'});
    }
    const currentProject=$('project-name').textContent;
    $('wf-project').textContent=currentProject;
    $('wf-project').title=Projects.currentPath()||currentProject;
    if(first) {
      first=false;
      if(initial.searchParams.get('view')==='workflow') show(true);
    }
    if(!modal.open||!doc||loading) return;
    if(mode==='live'){
      if(intake.refresh()) intake.render(false,false);
    } else graph.refresh();
    for(const el of $('wf-inspector').querySelectorAll('[data-live]')){
      const html=liveText(el.dataset.live);
      if(el.innerHTML!==html) el.innerHTML=html;
    }
    if($('wf-picker').open && picker) {
      const key=[...available.values()].map(r=>[r.id,r.name,r.status].join(':')).join('/');
      if(key!==picker.key){picker.key=key;pickerList()}
    }
  }
  async function click(e) {
    const button=e.target.closest('button[data-w]');
    if(!button||!doc||busy||loading) return;
    const {w,ref}=button.dataset;
    if(w.startsWith('live-')){intake.click(w,ref);return}
    switch(w){
      case 'pick-node':
      case 'pick-route':pick(ref);break;
      case 'pick-task':pick(job(ref).r.id,ref);break;
      case 'deselect':pick();break;
      case 'visit':await close(()=>api.visit(ref));break;
      case 'results':outputs(ref);break;
      case 'reports':case 'stops':outputs(ref,false,w);break;
      case 'outputs-reload':outputs(outputsFor,true,outputMode);break;
      case 'preview':api.preview(ref,outputItems);break;
      case 'center':mode='graph';pick();graph.center(ref);break;
      case 'replace':choose('replace',ref);break;
      case 'new-route':edit('route',ref);break;
      case 'next-route':case 'new-task':edit('job',ref);break;
      case 'edit-route':edit('route','','',ref);break;
      case 'on-route':edit('job','','',ref);break;
      case 'edit-job':edit('job','','',job(ref).r.id,ref);break;
      case 'record':await allocation.record(ref);break;
      case 'source-proof':allocation.sourceProof(ref);break;
      case 'proof':await allocation.proof(ref);break;
      case 'copy-job':await copyJob(ref,button);break;
      case 'drop-node':case 'drop-route':case 'drop-job':await remove(w.slice(5),ref);break;
      case 'table':table(ref);break;
      case 'table-node':table('',ref);break;
      case 'reload':await reload();break;
      case 'copy-flow':await manage('copy');break;
      case 'seating':await close(()=>$('seating').click());break;
      default:if(peerMode()) await exchange.click(w,ref);
    }
  }
  function boot(actions) {
    api=actions;
    if(!/^\/p\/(?:demo|inbox)\//.test(location.pathname)){
      review=CodexReview.create({
        api,uid,guard,get roster(){return roster},get busy(){return !doc||busy||loading},
        reference:()=>catalog.reference?.routes||[],
        policy:()=>copy(allocation.policy()),policyText:()=>allocation.summary(),
        warning:r=>allocation.warning(r.from,r.to,'assign'),
        previewPlan(newDoc,tab){
          mode=tab;
          FlowGraph.arrange(newDoc);Exchanges.arrange(newDoc);
          use(newDoc,true);
        }
      });
    }
    intake=Intake.create({
      api,btn,name,back,viewActions,dirty,
      get roster(){return roster},get doc(){return doc},get active(){return active},get graph(){return graph},
      pick(id,fit=false){active=id;render(fit)},
      open(){mode='live';active=connection=focusTask='';render(true)},
      merge({nodes,routes}){
        commit(()=>{
          const empty=!doc.nodes.length;
          mode='graph';active=connection=focusTask='';
          for(const n of nodes) add(n.id);
          for(const r of routes) doc.routes.push({...r,id:uid()});
          if(empty) FlowGraph.arrange(doc);
        },true);
      },
      importTasks(selected){
        commit(()=>{
          const empty=!doc.nodes.length;
          mode='list';active=connection=focusTask='';clearFilters();
          for(const m of selected){
            add(m.from,node(m.to));add(m.to,node(m.from));
            let r=between(m.from,m.to);
            if(!r){
              r={id:uid(),from:m.from,to:m.to,kind:'assign',tasks:[]};
              doc.routes.push(r);
            }
            r.tasks.push({id:uid(),origin:m.origin,title:m.text.slice(0,100),state:'recorded',priority:'normal',
              notes:date(m.ts,'full')+' · '+m.text,accept:''});
          }
          if(empty) FlowGraph.arrange(doc);
        },true);
      },
      register(action,from,to,message,ts){
        const text=(ts?date(ts,'full')+' · ':'')+message;
        if(action==='live-plan'){
          const origin=ts&&from&&to?Intake.origin(from,to,ts):'';
          const existing=origin&&allTasks().find(({t})=>t.origin===origin);
          if(existing){mode='list';clearFilters();pick(existing.r.id,existing.t.id);return}
          edit('job',from,to);
          editor.origin=origin;
          $('wf-job-title').value=message.slice(0,100);
          $('wf-notes').value=text;
          $('wf-state').value='recorded';
        } else {
          mode=action==='live-asset'?'asset':'notify';active=connection=focusTask='';
          render(true);
          exchange.edit(from,to);
          $('wf-peer-subject').value=message.slice(0,100);
          $('wf-peer-ask').value=text;
        }
      }
    });
    allocation=Assignments.create({
      get doc(){return doc},get people(){return available},get roster(){return roster},
      get catalog(){return catalog},api,name,job,jobs:allTasks,btn,tag:stateTag,personText,commit,
      focus:id=>{focusTask=id},warn:error,ask:prompt
    });
    if(typeof Exchanges!=='undefined'){
      exchange=Exchanges.create({
        get doc(){return doc},get people(){return available},get kind(){return mode},
        get active(){return active},get catalog(){return catalog},api,name,btn,personText,personButton,viewActions,
        node,commit,choose,pick,back,details,uid,error,drop:askDrop,
        select:id=>{active=id;focusTask=''}
      });
      for(const button of $('wf-modes').children) button.hidden=false;
    }
    matchMedia('(max-width:960px)').addEventListener('change',()=>{
      if(modal.open&&doc&&!loading) render(true,false);
    });
    graph=FlowGraph.create({
      name,card:liveCard,
      select:id=>{if(!busy) pick(id)},
      start,
      move:m=>mode==='live'?intake.move(m):commit(()=>Object.assign(node(m.id),m)),
      connect:(from,to)=>{
        if(busy) return;
        if(peerMode()){connection='';render();exchange.edit(from,to);return}
        const existing=between(from,to);
        if(existing) edit('job','','',existing.id);
        else edit('route',from,to);
      }
    });
    $('wf-state').innerHTML=opts(states);
    $('wf-priority').innerHTML=opts(priorities);
    $('wf-relation').innerHTML=opts(labels);
    $('wf-filter').innerHTML=opt('','全部进度')+opts(states);
    $('wf-open').hidden=$('wf-hall').hidden=false;
    $('wf-open').onclick=$('wf-hall').onclick=()=>show();
    modal.oncancel=e=>{e.preventDefault();if(connection||active) pick();else close()};
    modal.onclick=click;
    $('wf-outputs').onclick=click;
    $('wf-outputs').onclose=()=>{++outputSerial;outputItems=[];$('wf-results').replaceChildren()};
    $('wf-new').onclick=()=>manage('new');
    $('wf-policy').onclick=()=>{if(doc&&!loading) allocation.settings()};
    $('wf-export').onclick=async()=>{
      if(!doc||!currentGraph().nodes.length) return;
      $('wf-export').disabled=true;
      try{
        const drawing=currentGraph(),people=drawing.nodes.map(({id})=>{
          const live=roster.get(id),detail=live?kinds[live.kind]+' · '+status[live.status]:
            id==='author'?'直接交办与审定':person(id)?'预留工位':'需重新绑定';
          return {id,name:mode==='live'?live.label:name(id),detail,active:live?.status==='active'};
        });
        if(mode==='live'){
          const counts=kind=>drawing.routes.filter(r=>r.kind===kind).length;
          const summary=drawing.scope==='roots'?'仅统计主会话之间的来信，展开本组或切到全部会话可查看下级。':
            '派出 '+counts('spawn')+' 个子 Agent    ·    '+counts('side')+' 个侧边会话    ·    '+drawing.mailCount+' 条近期来信';
          const jobs=drawing.routes.map(r=>({r,t:{title:r.kind==='mail'?'近期来信 × '+r.notes.length:
            r.kind==='spawn'?'派出子 Agent':'侧边会话',ts:r.notes[0]?.ts||0}})).sort((a,b)=>b.t.ts-a.t.ts);
          await Diagram.download(copy(drawing),{project:$('wf-project').textContent,summary,people,states,jobs});
          return;
        }
        const jobs=peerMode()?drawing.routes.flatMap(r=>r.records.map(t=>({r:{...r,from:t.from,to:t.to},t}))):allTasks();
        await Diagram.download(copy(drawing),{project:$('wf-project').textContent,
          summary:peerMode()?exchange.summary():allocation.summary(),people,states,jobs:copy(jobs),draft:dirty()});
      } catch {error('无法导出分工图。请检查浏览器是否支持本机图片下载。')}
      finally {$('wf-export').disabled=!doc||!currentGraph().nodes.length}
    };
    $('wf-relation').onchange=pair;
    $('wf-guidance').onclick=e=>{
      const id=e.target.closest('[data-w=use-sender]')?.dataset.ref;
      if(id){editor.from=id;pair()}
    };
    $('wf-manage').onclick=()=>manage();
    $('wf-reload').onclick=reload;
    $('wf-save').onclick=()=>save();
    $('wf-undo').onclick=()=>undo();
    $('wf-redo').onclick=()=>undo(true);
    $('wf-close').onclick=()=>close();
    $('wf-choose').onchange=async e=>{
      const id=e.target.value;
      $('wf-choose').value=doc.id;
      if(await guard()) {if(mode==='live')mode='graph';load(id)}
    };
    $('wf-source').onclick=()=>{
      if(catalog.source)api.preview(catalog.source.key,[catalog.source]);
    };
    $('wf-modes').onclick=e=>{
      const next=e.target.closest('[data-wmode]')?.dataset.wmode;
      if(!doc||!next||mode===next) return;
      if(compact()||peerMode()||mode==='live'||['live','notify','asset'].includes(next)) active=focusTask='';
      mode=next;connection='';
      render(true);
    };
    $('wf-add').onclick=()=>{if(doc) choose('add')};
    $('wf-connect').onclick=()=>{if(doc) edit('route',connection||node(active)?.id||'')};
    $('wf-task').onclick=()=>{if(doc) edit('job',connection||node(active)?.id||'','',route(active)?.id||'')};
    $('wf-connect-note').onclick=()=>pick();
    $('wf-layout').onclick=()=>mode==='live'?intake.arrange():commit(()=>FlowGraph.arrange(currentGraph()),true);
    $('wf-fit').onclick=$('wf-zoom-level').onclick=graph.fit;
    $('wf-plus').onclick=()=>graph.zoom(1.22);
    $('wf-minus').onclick=()=>graph.zoom(1/1.22);
    $('wf-find').oninput=$('wf-kind').onchange=pickerList;
    $('wf-picker-body').onclick=e=>{
      const el=e.target.closest('button[data-choose]');
      if(el && !el.disabled) chooseOne(el.dataset.choose);
    };
    $('wf-join').onclick=()=>{
      const ids=[...checked].filter(id=>available.has(id));
      $('wf-picker').close();
      commit(()=>{
        mode='graph';active=focusTask='';
        const empty=!doc.nodes.length;
        for(const id of ids) add(id);
        if(empty) FlowGraph.arrange(doc);
      },true);
    };
    $('wf-from').onclick=()=>choose('end','from');
    $('wf-to').onclick=()=>choose('end','to');
    $('wf-swap').onclick=()=>{[editor.from,editor.to]=[editor.to,editor.from];pair()};
    $('wf-entry-form').onsubmit=submit;
    $('wf-query').oninput=$('wf-owner').onchange=$('wf-filter').onchange=renderList;
    $('wf-inspector').onchange=e=>{
      const key=e.target.dataset.stateJob;
      if(key) commit(()=>{job(key).t.state=e.target.value;focusTask=key});
    };
    window.addEventListener('beforeunload',e=>{
      if(modal.open&&dirty()){e.preventDefault();e.returnValue=true}
    });
    modal.addEventListener('keydown',e=>{
      if(!doc||e.target.matches('input,textarea,select')||!(e.ctrlKey||e.metaKey)) return;
      const key=e.key.toLowerCase();
      if(!['s','y','z'].includes(key)) return;
      e.preventDefault();
      if(key==='s') {if(!$('wf-save').disabled) save()}
      else undo(key==='y'||e.shiftKey);
    });
  }
  return {boot,sync};
})();
