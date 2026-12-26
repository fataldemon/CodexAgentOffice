'use strict';

// Project intake never promotes a message, a sidebar attachment or a spawn to a plan on its own.
const Intake=(()=>{
  const titles={spawn:'子 Agent',side:'侧边',mail:'来信'};
  function model(roster){
    const children=new Map(), edges=[], inbox=[], people=[], depth=new Map(), groups=new Map();
    const connected=new Map([...roster.keys()].map(k=>[k,[]]));
    const add=(from,to,kind,notes=[])=>{
      const edge={id:kind+'-'+from+'-'+to,from,to,kind,notes,tasks:[]};
      edges.push(edge);
      connected.get(from).push(edge);
      connected.get(to).push(edge);
    };
    const pairs=new Map();
    for(const r of roster.values()){
      if(roster.has(r.parent)){
        if(!children.has(r.parent)) children.set(r.parent,[]);
        children.get(r.parent).push(r);
        add(r.parent,r.id,r.kind==='agent'?'spawn':'side');
      }
      for(const note of r.inbox||[]){
        if(!roster.has(note.sender)||note.sender===r.id) continue;
        const message={...note,from:note.sender,to:r.id,key:'note-'+note.sender+'-'+r.id+'-'+Number(note.ts)};
        const key=note.sender+'-'+r.id;
        if(!pairs.has(key)) pairs.set(key,[]);
        pairs.get(key).push(message);
        inbox.push(message);
      }
    }
    for(const notes of pairs.values()){
      notes.sort((a,b)=>b.ts-a.ts);
      add(notes[0].from,notes[0].to,'mail',notes);
    }
    const bySeat=(a,b)=>a.zone.localeCompare(b.zone,'zh-CN')||a.rank-b.rank||a.created-b.created||a.id.localeCompare(b.id);
    const walk=(r,level,root)=>{
      people.push(r);depth.set(r.id,level);groups.set(r.id,root);
      for(const child of (children.get(r.id)||[]).sort(bySeat)) walk(child,level+1,root);
    };
    const roots=[...roster.values()].filter(r=>!roster.has(r.parent)).sort(bySeat);
    for(const r of roots) walk(r,0,r.id);
    return {people,roots,depth,groups,edges,connected,inbox:inbox.sort((a,b)=>b.ts-a.ts)};
  }

  function diagram(data,scope='all'){
    const nodes=data.people.filter(r=>scope==='all'||(scope==='roots'?!r.parent:data.groups.get(r.id)===scope))
      .map(r=>({id:r.id,name:r.label}));
    const ids=new Set(nodes.map(n=>n.id));
    const routes=data.edges.filter(e=>ids.has(e.from)&&ids.has(e.to));
    const group=data.roots.find(r=>r.id===scope);
    const title=scope==='roots'?'仅主会话':group?group.label+' · 本组':'全部会话';
    const mailCount=routes.reduce((n,e)=>n+e.notes.length,0);
    const graph={id:'live',name:'实际关系图 · '+title,channel:'live',scope,mailCount,nodes,routes};
    FlowGraph.arrange(graph);
    return graph;
  }

  // The user chooses a sender, or keeps independent nodes. Existing placements and edges win.
  function proposal(doc,roster,selected,lead='',agents=false){
    const present=new Set(doc.nodes.map(n=>n.id));
    const pairs=new Set(doc.routes.map(e=>e.from+'>'+e.to));
    const nodes=[],routes=[],policy=doc.policy||{};
    const add=id=>{
      if(present.has(id)) return;
      nodes.push({id,name:roster.get(id)?.name||'项目负责人'});
      present.add(id);
    };
    for(const id of selected){
      const r=roster.get(id);
      if(!r) continue;
      add(id);
      const from=!r.parent?lead:agents&&r.kind==='agent'?r.parent:'';
      const owner=policy.owners?.[id];
      if(owner&&owner!=='open'&&owner!==from) continue;
      if(!from||id===from||from==='open'||(from!=='author'&&!roster.has(from))||pairs.has(from+'>'+id)) continue;
      if(doc.routes.some(e=>e.kind==='assign'&&e.to===id)) continue;
      add(from);
      routes.push({from,to:id,kind:'assign',tasks:[]});
      pairs.add(from+'>'+id);
    }
    return {nodes,routes};
  }

  function origin(from,to,ts){
    return from+'>'+to+'@'+Math.round(ts*1000);
  }
  function candidates(doc,data){
    const done=new Set(doc.routes.flatMap(r=>r.tasks.map(t=>t.origin).filter(Boolean)));
    const requests=data.roots.filter(r=>r.lastUserRequest?.text)
      .map(r=>({from:'author',to:r.id,...r.lastUserRequest}));
    return [...data.inbox,...requests].sort((a,b)=>b.ts-a.ts).map(m=>{
      const key=origin(m.from,m.to,m.ts),owner=doc.policy?.owners?.[m.to];
      const same=doc.routes.find(r=>r.from===m.from&&r.to===m.to);
      const reason=done.has(key)?'已登记':same&&same.kind!=='assign'?'已有其他关系':
        owner&&owner!=='open'&&owner!==m.from?'已有指定派工方':'';
      return {...m,origin:key,reason};
    });
  }
  function create(ctx){
    const $=id=>document.getElementById(id);
    const {esc,caption,lamp,activity,status,kinds,date,notice}=Views;
    const {btn,api}=ctx;
    let data,stamp='',mode='people',scope='all',drawing,editMode='',editing=[],before=new Map();
    const initial=new URL(location.href).searchParams;
    if(initial.get('mode')==='live'){
      const pane=initial.get('panel');
      if(['people','mail','graph'].includes(pane)) mode=pane;
      scope=initial.get('scope')||(mode==='graph'?'auto':'all');
    }
    const box=$('take-content'),inspector=$('wf-inspector'),editor=$('take-edit');
    const who=id=>ctx.roster.get(id)?.label||ctx.name(id);
    const option=(key,text)=>'<option value="'+esc(key)+'">'+esc(text)+'</option>';
    const tips={
      people:'点击会话查看工作和成果。自动简称可在「校对工位」批量修改。',
      graph:'按本机记录绘制。子 Agent、侧边会话和来信均不代表已派工。',
      mail:'仅显示双方都在本项目的近期来信，按时间倒序。点开核对后可登记到方案。'
    };
    const kind=r=>r.parent?kinds[r.kind]+' · '+who(r.parent):r.zone;
    function refresh(){
      const index=ctx.roster;
      if(index===before&&data) return false;
      before=index;
      const next=JSON.stringify([...index.values()].map(r=>[r.id,r.parent,r.name,r.zone,r.rank,r.label,r.labelSource,
        r.title,r.status,r.last,r.operation,r.request,r.summary,r.inbox,r.lastUserRequest,r.insight]));
      if(next===stamp) return false;
      stamp=next;data=model(index);
      if(scope==='auto') scope=data.people.length>24?'roots':'all';
      if(scope!=='roots'&&scope!=='all'&&!data.roots.some(t=>t.id===scope)) scope='all';
      const old=drawing;
      drawing=diagram(data,scope);
      const change=!old||old.nodes.length!==drawing.nodes.length||old.nodes.some((n,i)=>n.id!==drawing.nodes[i].id);
      if(!change) drawing.nodes=old.nodes;
      return true;
    }
    const focus=(ref,label)=>btn('live-pick',label,ref);
    const mailRow=(msg,wide=false)=>'<button data-w="live-pick" data-ref="'+msg.key+'" class="take-mail'+(wide?' wide':'')+'">'+
      '<span class="clip">'+esc(who(msg.from))+' → '+esc(who(msg.to))+'</span><time>'+date(msg.ts)+'</time>'+
      '<span>'+esc(msg.text)+'</span></button>';
    function relation(e,id=''){
      const other=id===e.from?'→ '+who(e.to):id===e.to?who(e.from)+' →':who(e.from)+' → '+who(e.to);
      return '<button class="wf-minirow" data-w="live-pick" data-ref="'+e.id+'"><span class="clip">'+esc(other)+
        '</span><small>'+titles[e.kind]+(e.notes.length?' × '+e.notes.length:'')+'</small></button>';
    }
    function detail(active){
      const r=ctx.roster.get(active),edge=data.edges.find(e=>e.id===active);
      const note=active.startsWith('note-')?data.inbox.find(m=>m.key===active):null;
      if(r){
        const links=data.connected.get(r.id);
        return ctx.back('工位详情')+'<div class="take-profile"><h3>'+lamp(r)+esc(r.label)+'</h3><small>'+
          esc(r.labelSource)+' · '+esc(kind(r))+'</small><p>'+esc(r.title||r.name)+'</p>'+Views.insight(r)+
          (r.request?'<small>'+esc(r.requestedBy?'来自 '+who(r.requestedBy):'最近要求')+' · '+date(r.requestAt)+'</small><p>'+esc(r.request)+'</p>':'')+
          '<small>'+esc(status[r.status])+' · '+date(r.last)+'</small><p>'+esc(r.summary||r.operation||r.recent||'暂时没有可读进展')+'</p></div>'+
          ctx.viewActions(r.id)+'<div class="wf-btns">'+btn('live-plan','登记任务',r.id,'control')+btn('live-edit','校对工位',r.id)+'</div>'+
          '<div class="wf-section"><b>实际关系 · '+links.length+'</b></div>'+
          (links.map(e=>relation(e,r.id)).join('')||notice('尚未看到本项目内的派生、侧边或来信记录。'));
      }
      if(edge||note){
        const {from,to}=edge||note;
        const pair='<div class="take-pair">'+focus(from,who(from))+' → '+focus(to,who(to))+'</div>';
        if(edge?.kind==='mail'&&edge.notes.length>1)
          return ctx.back('来信记录')+pair+edge.notes.map(n=>mailRow(n)).join('');
        const last=note||edge.notes[0], dest=ctx.roster.get(to);
        const hint=last?'会话来信 · '+date(last.ts,'full'):edge.kind==='spawn'?'Codex 派出的子 Agent':'Codex 侧边会话';
        return ctx.back('关系依据')+pair+'<div class="take-profile"><small>'+hint+'</small><p>'+
          esc(last?.text||activity(dest))+'</p></div>'+ctx.viewActions(to)+
          '<div class="wf-notice">核对方向和内容后再登记。回报或资料往来可以单独记录。</div><div class="wf-btns">'+
          btn('live-plan','登记任务',active,'control')+btn('live-notify','登记通报',active)+btn('live-asset','登记取件',active)+'</div>';
      }
      return '<div class="wf-tabtitle"><h3>接管已有项目</h3></div><div class="take-steps">'+
        ($('wf-analysis').hidden?'':'<button class="control cr-jump" type="button" data-w="live-review">用 Codex 梳理职责与分工</button>')+
        '<b>1　核对工位</b><p>简称旁标有来源。校对后只更新本机办公室，原会话保持不变。</p>'+
        '<b>2　看实际关系</b><p>点开连线或来信查依据。来信可能是回报、通报或派工，选择要登记的内容。</p>'+
        '<b>3　生成分工草稿</b><p>可保留独立工位，或指定派工方。先预览，加入后仍可撤销。</p></div>'+
        '<div class="wf-section"><b>近期来信 · '+data.inbox.length+'</b></div>'+
        (data.inbox.slice(0,5).map(m=>mailRow(m)).join('')||notice('未读到项目内的近期来信。仍可从工位生成草稿。'));
    }
    function row(r){
      const links=data.connected.get(r.id),n=links.filter(e=>e.from===r.id&&e.kind==='spawn').length;
      const indent=Math.min(4,data.depth.get(r.id))*15;
      return '<button data-w="live-pick" data-ref="'+r.id+'" class="take-person" aria-pressed="'+(ctx.active===r.id)+
        '" style="--indent:'+indent+'px"><span class="take-person-id">'+Studio.avatar(r)+'<span><b class="clip">'+
        esc(r.label)+'</b><small class="clip">'+esc(r.labelSource)+'</small></span></span>'+
        '<span><b class="clip" title="'+esc(r.insight?.duty||r.title||r.name)+'">'+esc(r.insight?.duty||r.title||r.name)+'</b><small class="clip">'+
        esc(kind(r))+(n?' · '+n+' 个子 Agent':'')+'</small></span><span><b class="clip">'+lamp(r)+esc(status[r.status])+
        '　<time>'+date(r.last)+'</time></b><small class="clip" title="'+esc(activity(r))+'">'+esc(activity(r))+'</small></span></button>';
    }
    function list(){
      const q=$('take-query').value.trim().toLowerCase();
      const matches=(...items)=>!q||items.some(s=>s?.toLowerCase().includes(q));
      const includes=id=>scope==='all'||(scope==='roots'?!ctx.roster.get(id)?.parent:data.groups.get(id)===scope);
      const line=mode==='mail'?data.inbox.map(msg=>(includes(msg.from)||includes(msg.to))&&
        matches(msg.text,msg.from,msg.to,caption(ctx.roster.get(msg.from)),caption(ctx.roster.get(msg.to)))?mailRow(msg,true):'').join(''):
        data.people.filter(r=>includes(r.id)&&matches(r.name,r.title,r.id,r.label,r.request,r.summary,r.nickname,r.zone,r.insight?.label,r.insight?.duty,r.insight?.tags.join(' '))).map(row).join('');
      const empty=!data.people.length?'还没有可接入的会话。可先预留工位，等在 Codex 开工后绑定。':
        mode==='mail'?'当前范围没有匹配的近期来信。':'没有匹配的工位。';
      box.innerHTML=line?(mode==='mail'?'':'<div class="take-head"><span>工位 / 简称来源</span><span>职责或标题 / 分组</span><span>状态 / 最近工作</span></div>')+line:notice(empty);
    }
    function render(refit,reset){
      refresh();
      const chart=mode==='graph',active=ctx.active;
      $('take-bar').hidden=$('take-tools').hidden=false;
      $('wf-policy').parentElement.hidden=$('wf-list').hidden=$('wf-order').hidden=true;
      $('wf-map').hidden=!chart;box.hidden=chart;
      $('wf-source').hidden=$('wf-connect-note').hidden=true;
      $('wf-export').hidden=!chart;
      $('wf-export').disabled=!drawing.nodes.length;
      $('wf-export').textContent='导出关系图';
      $('wf-export').title='只导出当前范围内的工位简称、状态和实际关系，省略消息正文';
      $('wf-tip').textContent=tips[mode];
      $('wf-count').textContent=data.roots.length+' 个主会话 · '+data.people.filter(r=>r.kind==='agent').length+
        ' 个子 Agent · '+data.people.filter(r=>r.kind==='attached').length+' 个侧边会话';
      $('wf-status').textContent=ctx.dirty()?'草稿未保存':location.pathname.startsWith('/p/demo/')?'临时示例 · 退出后清空':'本机自动识别';
      $('wf-save').disabled=!ctx.dirty();
      $('take-count').textContent=chart?drawing.routes.length+' 条关系 · '+drawing.mailCount+' 条来信':
        '项目内 '+data.inbox.length+' 条近期来信';
      $('take-query').parentElement.hidden=chart;
      $('take-labels').disabled=$('take-seed').disabled=$('take-tasks').disabled=!data.people.length;
      for(const b of $('take-mode').children) b.setAttribute('aria-pressed',b.dataset.take===mode);
      const menu=option('all','全部会话')+option('roots','仅主会话')+data.roots.map(r=>option(r.id,r.label+' · 本组')).join('');
      if($('take-group').innerHTML!==menu) $('take-group').innerHTML=menu;
      $('take-group').value=scope;
      if(chart){
        $('wf-empty').hidden=!!drawing.nodes.length;
        $('wf-empty').innerHTML=notice('还没有会话。');
        $('wf-key').innerHTML=Object.entries(titles).map(([k,v])=>'<span><i style="background:'+FlowGraph.inks[k]+'"></i>'+v+'</span>').join('');
        for(const id of ['wf-zoom-level','wf-minus','wf-plus','wf-layout','wf-fit']) $(id).disabled=!drawing.nodes.length;
        ctx.graph.draw(drawing,active,'',refit);
      } else list();
      inspector.classList.toggle('on',!!active);
      const y=inspector.scrollTop;
      inspector.innerHTML=detail(active);
      inspector.scrollTop=reset?0:y;
    }
    function group(){
      scope=$('take-group').value;
      drawing=diagram(data,scope);ctx.pick('',true);
    }
    $('take-group').onchange=group;
    $('take-mode').onclick=e=>{
      if(!e.target.dataset.take) return;
      mode=e.target.dataset.take;
      $('take-group').value=mode==='graph'&&data.people.length>24&&scope==='all'?'roots':scope;
      if(mode!=='graph'&&scope==='roots') $('take-group').value='all';
      group();
    };
    $('take-query').oninput=list;
    function prepare(which,id=''){
      refresh();
      editMode=which;
      if(which==='tasks'){
        editing=candidates(ctx.doc,data);
        $('take-title').textContent='整理近期任务';
        $('take-explain').textContent='只勾选确实交办的工作。用户请求按项目负责人发起登记，来信保留发送方向。这里只显示近期摘要，通报、回报和取件请分开处理。';
        $('take-options').innerHTML='<input type="search" id="take-filter" aria-label="筛选任务来源" placeholder="搜索会话或消息内容">';
        $('take-items').innerHTML=editing.map((m,i)=>'<label class="take-record"><input type="checkbox" value="'+i+'" '+
          (m.reason?'disabled':'')+'><span><b>'+esc(who(m.from))+' → '+esc(who(m.to))+'</b><small>'+
          (m.from==='author'?'用户请求':'会话来信')+' · '+date(m.ts,'full')+'</small><span>'+esc(m.text)+'</span></span>'+
          '<small>'+m.reason+'</small></label>').join('')||notice('暂未从近期本机记录中读到用户请求或项目内来信。可在分工图里自行登记。');
        $('take-filter').oninput=e=>{
          const q=e.target.value.trim().toLowerCase();
          for(const row of $('take-items').querySelectorAll('label')) row.hidden=!row.textContent.toLowerCase().includes(q);
        };
        $('take-apply').textContent='加入任务表';
        editor.showModal();$('take-items').scrollTop=0;preview();
        return;
      }
      const labels=which==='labels';
      editing=id?[ctx.roster.get(id)]:data.people;
      $('take-title').textContent=labels?'校对工位':'生成分工草稿';
      $('take-explain').textContent=labels?'只保存改过的字段。留空恢复建议。子 Agent 和侧边会话跟随所属主会话。':
        '选择加入「'+ctx.doc.name+'」的会话。已有工位、任务、直管设置和连线保留。默认不指定新的派工方，不会发送指令。';
      const zones=new Set(data.roots.map(r=>r.zone));
      $('take-options').innerHTML=labels?'<datalist id="take-zones">'+[...zones].map(z=>option(z,z)).join('')+'</datalist>'+
        '<div class="take-editrow"><span>原始会话</span><span>工位简称</span><span>分区</span></div>':
        '<label>主会话派工方 <select id="take-lead">'+option('','只加入工位')+option('author','项目负责人')+
        data.roots.map(r=>option(r.id,caption(r))).join('')+'</select></label>'+
        '<label><input type="checkbox" id="take-children"> 按派出关系加入子 Agent 连线</label>'+
        '<div class="wf-btns">'+btn('take-all','全选主会话')+btn('take-agents','加选子 Agent')+btn('take-none','清空')+'</div>';
      const placed=new Set(ctx.doc.nodes.map(n=>n.id));
      $('take-items').innerHTML=editing.map(r=>{
        const text=esc(r.title||r.name), a=esc(r.label);
        const title='<span><b class="clip" title="'+text+'">'+text+'</b><small class="clip">'+esc(r.labelSource)+' · '+esc(kind(r))+' · '+r.id.slice(-6)+'</small></span>';
        return labels?'<div class="take-editrow" data-tid="'+r.id+'">'+title+
          '<input aria-label="'+a+' 的简称" data-field="label" value="'+a+'" placeholder="'+esc(r.defaultLabel)+'" maxlength="12">'+
          (r.parent?'<small>跟随 '+esc(who(r.parent))+'</small>':'<input aria-label="'+a+' 的分区" data-field="zone" value="'+esc(r.zone)+'" list="take-zones" maxlength="24">')+'</div>':
          '<label class="take-check"><input type="checkbox" data-tid="'+r.id+'" '+(!r.parent&&!placed.has(r.id)?'checked':'')+'>'+
          '<b class="clip">'+a+'</b>'+title+'<small data-relation="'+r.id+'"></small></label>';
      }).join('');
      $('take-apply').textContent=labels?'保存工位':'加入草稿';
      editor.showModal();
      $('take-items').scrollTop=0;
      preview();
    }
    function review(){
      const changes={};
      for(const el of $('take-items').querySelectorAll('[data-field]')){
        const id=el.parentElement.dataset.tid,field=el.dataset.field;
        if(el.value.trim()!==el.defaultValue) (changes[id]??={})[field]=el.value.trim();
      }
      return changes;
    }
    function proposed(){
      const ids=Array.from($('take-items').querySelectorAll('input:checked'),el=>el.dataset.tid);
      return proposal(ctx.doc,ctx.roster,ids,$('take-lead').value,$('take-children').checked);
    }
    function preview(){
      let count;
      if(editMode==='tasks'){
        count=$('take-items').querySelectorAll('input:checked').length;
        $('take-hint').textContent='已勾选 '+count+' 条 · 加入后为「已登记」，可继续编辑';
      }else if(editMode==='labels'){
        count=Object.keys(review()).length;
        $('take-hint').textContent='已调整 '+count+' 个工位';
      } else {
        const {nodes,routes}=proposed();
        count=nodes.length+routes.length;
        const incoming=new Map(routes.map(x=>[x.to,x.from]));
        const ids=new Set(nodes.map(n=>n.id));
        for(const el of $('take-items').querySelectorAll('[data-relation]')){
          const id=el.dataset.relation;
          el.textContent=incoming.has(id)?'来自 '+who(incoming.get(id)):ids.has(id)?'新增工位':'';
        }
        $('take-hint').textContent='将新增 '+nodes.length+' 个工位、'+routes.length+' 条派工线，任务另行登记';
      }
      $('take-apply').disabled=!count;
    }
    $('take-options').onclick=e=>{
      const action=e.target.dataset.w;
      if(!action) return;
      for(const input of $('take-items').querySelectorAll('input')){
        const r=ctx.roster.get(input.dataset.tid);
        if(r) input.checked=action==='take-all'?!r.parent:action==='take-agents'?(input.checked||r.kind==='agent'):false;
      }
      preview();
    };
    $('take-form').oninput=preview;
    $('take-form').onsubmit=async e=>{
      e.preventDefault();
      if(editMode==='tasks'){
        const selected=Array.from($('take-items').querySelectorAll('input:checked'),el=>editing[Number(el.value)]);
        if(!selected.length) return;
        if(selected.some(m=>!ctx.roster.has(m.to)||m.from!=='author'&&!ctx.roster.has(m.from))){
          $('take-hint').textContent='会话目录已变化，请重新核对。';return;
        }
        editor.close();ctx.importTasks(selected);return;
      }
      if(editMode==='labels'){
        $('take-apply').disabled=true;
        try{
          await api.request('/api/seats',true,review());
          editor.close();
          await api.refresh();
        }catch{
          $('take-hint').textContent='未保存，请核对工位和分区后重试。';
          $('take-apply').disabled=false;
        }
      }else{
        const changes=proposed();
        if(!changes.nodes.length&&!changes.routes.length){preview();return}
        editor.close();ctx.merge(changes);
      }
    };
    $('take-labels').onclick=()=>prepare('labels');
    $('take-tasks').onclick=()=>prepare('tasks');
    $('take-seed').onclick=()=>prepare('seed');
    function click(action,ref){
      if(action==='live-review'){$('wf-analysis').click();return}
      if(action==='live-pick'){ctx.pick(ref);return}
      if(action==='live-edit'){prepare('labels',ref);return}
      if(action==='live-start'){ctx.open();return}
      const item=data.inbox.find(m=>m.key===ref)||data.edges.find(e=>e.id===ref);
      const note=item?.notes?.[0]||item;
      const r=ctx.roster.get(ref);
      if(!item&&!r) return;
      const from=item?.from||r.requestedBy||(r.request&&!r.parent?'author':''),to=item?.to||ref;
      const message=note?.text||r?.request||'';
      ctx.register(action,from,to,message,note?.ts||r?.requestAt);
    }
    return {render,refresh,click,get drawing(){return drawing},
      query:()=>'&panel='+mode+'&scope='+encodeURIComponent(scope),
      arrange(){FlowGraph.arrange(drawing);render(true,false)},
      move(m){const n=drawing.nodes.find(n=>n.id===m.id);if(n) Object.assign(n,m)}};
  }
  return {create,model,diagram,proposal,candidates,origin};
})();
