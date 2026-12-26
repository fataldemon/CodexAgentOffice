'use strict';

// Coordinates stay in diagram space. Panning and zooming never rewrite saved positions.
const FlowGraph = (() => {
  const W=204, H=88, DX=342, DY=130;
  const inks={assign:'#65d8b4',collaborate:'#8bc3ff',review:'#efc57c',report:'#beabff',notify:'#8cd4ff',asset:'#edc282',
    spawn:'#70dfbd',side:'#b6aeff',mail:'#efc57c'};
  const labels={assign:'派发',collaborate:'协作',review:'复核',report:'回报'};
  const channels={notify:'通报',asset:'取件',spawn:'派出',side:'侧边',mail:'来信'};
  const $=id=>document.getElementById(id);
  const {esc}=Views;

  // Real communication can be cyclic. Pack each connected team around its most
  // connected desk, then fit unconnected desks in free columns, without inventing links.
  function arrangeLive(doc){
    const neighbors=new Map(doc.nodes.map(n=>[n.id,new Set()]));
    for(const {from,to} of doc.routes){neighbors.get(from).add(to);neighbors.get(to).add(from)}
    const degree=id=>neighbors.get(id).size;
    const pending=new Set([...neighbors.keys()].sort((a,b)=>degree(b)-degree(a)));
    const blocks=[];
    for(const hub of pending){
      pending.delete(hub);
      const root={id:hub,kids:[]},queue=[root];
      for(const item of queue){
        for(const id of neighbors.get(item.id)){
          if(!pending.delete(id)) continue;
          const kid={id,kids:[]};item.kids.push(kid);queue.push(kid);
        }
      }
      for(const item of queue.reverse()){
        item.span=Math.max(1,item.kids.reduce((n,k)=>n+k.span,0));
        item.depth=1+Math.max(0,...item.kids.map(k=>k.depth));
      }
      const sides=[{h:0,w:0,items:[]},{h:0,w:0,items:[]}];
      for(const kid of root.kids.sort((a,b)=>b.span-a.span||b.depth-a.depth)){
        const side=sides[0].h<=sides[1].h?sides[0]:sides[1];
        side.items.push(kid);side.h+=kid.span;side.w=Math.max(side.w,kid.depth);
      }
      const w=1+sides[0].w+sides[1].w,h=Math.max(1,sides[0].h,sides[1].h);
      const cells=[[hub,sides[0].w,(h-1)/2]];
      function place(items,x,top,sign){
        for(const node of items){
          cells.push([node.id,x,top+(node.span-1)/2]);
          place(node.kids,x+sign,top,sign);
          top+=node.span;
        }
      }
      sides.forEach((s,i)=>place(s.items,sides[0].w+(i?1:-1),(h-s.h)/2,i?1:-1));
      blocks.push({cells,w,h});
    }
    const dx=308,dy=116;
    const area=blocks.reduce((sum,b)=>sum+b.w*b.h,0);
    const cols=Math.max(Math.ceil(Math.sqrt(area*.8)),...blocks.map(b=>b.w));
    const heights=Array(cols).fill(0),byId=new Map(doc.nodes.map(n=>[n.id,n]));
    for(const {cells,w,h} of blocks.sort((a,b)=>b.h-a.h||b.w-a.w)){
      let top=Infinity,left=0;
      for(let c=0;c<=cols-w;c++){
        const y=Math.max(...heights.slice(c,c+w));
        if(y<top){top=y;left=c}
      }
      heights.fill(top+h,left,left+w);
      for(const [id,x,y] of cells) Object.assign(byId.get(id),{x:(left+x)*dx,y:(top+y)*dy});
    }
  }

  function arrange(doc) {
    if(doc.channel==='live') return arrangeLive(doc);
    const outgoing=new Map(doc.nodes.map(n=>[n.id,[]]));
    const degree=new Map(doc.nodes.map(n=>[n.id,0]));
    for (const r of doc.routes) {
      outgoing.get(r.from).push(r.to);
      degree.set(r.to,degree.get(r.to)+1);
    }
    const positions=new Map();
    const column=(ids,i)=>{
      const members=new Set(ids);
      const gap=ids.some(id=>outgoing.get(id).some(o=>members.has(o)))?DY+40:DY;
      ids.forEach((id,j)=>positions.set(id,{x:i*DX,y:Math.round((j-(ids.length-1)/2)*gap)}));
    };
    const sources=doc.nodes.filter(n=>degree.get(n.id)===0 && outgoing.get(n.id).length).map(n=>n.id);
    const loose=doc.nodes.filter(n=>!degree.get(n.id) && !outgoing.get(n.id).length).map(n=>n.id);
    // Notices are undirected. A reply must not rearrange the entire team.
    const neighbors=new Map(doc.nodes.map(n=>[n.id,new Set(outgoing.get(n.id))]));
    if(doc.channel==='notify') for(const r of doc.routes) neighbors.get(r.to).add(r.from);
    const hub=doc.nodes.find(n=>neighbors.get(n.id).size>=4 &&
      neighbors.get(n.id).size===doc.nodes.length-loose.length-1);
    if(hub) {
      const people=doc.nodes.filter(n=>neighbors.get(hub.id).has(n.id)).map(n=>n.id);
      const split=Math.floor(people.length/2);
      column([hub.id],0);
      column(people.slice(0,split),-1);
      column(people.slice(split),1);
    } else {
      // Place each layer only once. Return paths and feedback cycles are valid.
      const done=new Set(loose);
      let group=sources, i=0;
      while (done.size<doc.nodes.length) {
        if (!group.length) {
          const remaining=doc.nodes.filter(n=>!done.has(n.id));
          remaining.sort((a,b)=>outgoing.get(b.id).length-outgoing.get(a.id).length);
          group=[remaining[0].id];
        }
        column(group,i++);
        group.forEach(id=>done.add(id));
        const next=new Set();
        for (const id of group) for (const other of outgoing.get(id)) {
          degree.set(other,degree.get(other)-1);
          if(!done.has(other) && !degree.get(other)) next.add(other);
        }
        group=[...next];
      }
    }
    const y=positions.size?Math.max(...[...positions.values()].map(p=>p.y))+DY+24:0;
    const cols=Math.max(1,Math.ceil(Math.sqrt(loose.length)));
    loose.forEach((id,i)=>positions.set(id,{x:(i%cols)*(W+60),y:y+Math.floor(i/cols)*DY}));
    for(const n of doc.nodes) Object.assign(n,positions.get(n.id));
  }

  function free(nodes,anchor) {
    const x=anchor?anchor.x+DX:0,y=anchor?anchor.y:0;
    for(let i=0;;i++) {
      const p={x:x+Math.floor(i/5)*DX,y:y+[0,1,-1,2,-2][i%5]*DY};
      if(nodes.every(n=>Math.abs(n.x-p.x)>W+32 || Math.abs(n.y-p.y)>H+21)) return p;
    }
  }

  // Keep arrowheads outside the card. Opposite directions use separate lanes.
  function wire(a,b,reverse,nodes=[]) {
    const dx=b.x-a.x,dy=b.y-a.y;
    const horizontal=Math.abs(dx)>=W+42 || Math.abs(dy)<H+12 && Math.abs(dx)>Math.abs(dy);
    const sign=horizontal?(dx>=0?1:-1):(dy>=0?1:-1);
    const offset=reverse?sign*(horizontal?19:43):0;
    const x=a.x+W/2+(horizontal?sign*(W/2+3):offset);
    const y=a.y+H/2+(horizontal?offset:sign*(H/2+3));
    const u=b.x+W/2-(horizontal?sign*(W/2+9):-offset);
    const v=b.y+H/2-(horizontal?-offset:sign*(H/2+9));
    const middle=(i,j,k,l,t)=>(1-t)**3*i+3*(1-t)**2*t*j+3*(1-t)*t*t*k+t**3*l;
    const d=Math.max(34,Math.abs(horizontal?x-u:y-v)*.46)*sign;
    const x2=x+(horizontal?d:0), y2=y+(horizontal?0:d);
    const x3=u-(horizontal?d:0), y3=v-(horizontal?0:d);
    const t=!reverse && horizontal && Math.abs(dy)>DY*.75 ? .67 : .5;
    const tip={u,v,angle:Math.atan2(v-y3,u-x3),startX:x,startY:y,startAngle:Math.atan2(y-y2,x-x2)};
    const line={path:'M '+x+' '+y+' C '+x2+' '+y2+' '+x3+' '+y3+' '+u+' '+v,
      x:middle(x,x2,x3,u,t),y:middle(y,y2,y3,v,t),...tip};
    // A return across several columns/rows needs a lane past the intervening cards.
    const [start,end,c,dest]=horizontal?[x,u,y,v]:[y,v,x,u];
    const between=nodes.filter(n=>{
      const mid=horizontal?n.x+W/2:n.y+H/2;
      return n.id!==a.id && n.id!==b.id && (mid-start)*sign>0 && (end-mid)*sign>0;
    });
    const covered=between.some(n=>{
      if(line.x>n.x-36 && line.x<n.x+W+36 && line.y>n.y-14 && line.y<n.y+H+14) return true;
      const f=((horizontal?n.x+W/2:n.y+H/2)-start)/(end-start);
      const near=middle(c,c,dest,dest,f);
      const pos=horizontal?n.y:n.x;
      return near>pos-12 && near<pos+(horizontal?H:W)+12;
    });
    if(!covered) return line;
    const range=between.map(n=>horizontal?n.y:n.x);
    const low=Math.min(...range)-(horizontal?33:50);
    const high=Math.max(...range)+(horizontal?H+33:W+50);
    const lane=reverse?(sign>0?high:low):Math.abs(low-(c+dest)/2)<=Math.abs(high-(c+dest)/2)?low:high;
    const bend=(horizontal?43:17)*sign;
    const p=start+bend,q=end-bend;
    const pt=(i,j)=>horizontal?i+' '+j:j+' '+i;
    const path='M '+pt(start,c)+' C '+pt(p,c)+' '+pt(p,lane)+' '+pt(p+bend,lane)+
      ' L '+pt(q-bend,lane)+' C '+pt(q,lane)+' '+pt(q,dest)+' '+pt(end,dest);
    const mid=(start+end)/2;
    return {path,x:horizontal?mid:lane,y:horizontal?lane:mid,...tip};
  }

  function connections(doc,moving) {
    const byId=new Map(doc.nodes.map(n=>[n.id,n]));
    if(moving) byId.set(moving.id,moving);
    const nodes=[...byId.values()], pairs=new Set(doc.routes.map(r=>r.from+'/'+r.to));
    return doc.routes.map(r=>{
      const count=r.notes?.length??r.records?.length??r.tasks.length;
      return {r,...wire(byId.get(r.from),byId.get(r.to),pairs.has(r.to+'/'+r.from),nodes),
        label:(channels[r.kind]||labels[r.kind])+(count?' · '+count:''),width:count?68:50};
    });
  }

  function bounds(doc,links) {
    if(!doc.nodes.length) return {x:0,y:0,width:W,height:H};
    const xs=doc.nodes.flatMap(n=>[n.x,n.x+W]),ys=doc.nodes.flatMap(n=>[n.y,n.y+H]);
    for(const l of links) {xs.push(l.x-l.width/2,l.x+l.width/2);ys.push(l.y-12,l.y+12)}
    const x=Math.min(...xs),y=Math.min(...ys);
    return {x,y,width:Math.max(...xs)-x,height:Math.max(...ys)-y};
  }

  function create(actions) {
    const canvas=$('wf-canvas'),world=$('wf-world'),lines=$('wf-lines'),cards=$('wf-cards');
    let doc, links=[], selected='', source='', scale=1, left=0,top=0,gesture=null,moved=false,auto=true;
    const arrows=Object.entries(inks).map(([k,ink])=>
      '<marker id="wf-arrow-'+k+'" markerWidth="10" markerHeight="10" refX="9" refY="5" orient="auto-start-reverse" markerUnits="userSpaceOnUse"><path d="M0 0L10 5L0 10Z" fill="'+ink+'"/></marker>').join('');
    const transform=()=>{
      world.classList.toggle('wf-compact',scale<.87);
      world.classList.toggle('wf-small',scale<.63);
      world.style.setProperty('--wf-title',Math.min(29,Math.max(15,14/scale))+'px');
      world.style.transform='translate('+left+'px,'+top+'px) scale('+scale+')';
      $('wf-zoom-level').textContent=Math.round(scale*100)+'%';
    };
    function fit(){
      if(!doc || !canvas.clientWidth) return;
      auto=true;
      const {x,y,width,height}=bounds(doc,links);
      scale=Math.max(.08,Math.min(1.16,(canvas.clientWidth-68)/width,(canvas.clientHeight-78)/height));
      left=(canvas.clientWidth-width*scale)/2-x*scale;
      top=(canvas.clientHeight-height*scale)/2-y*scale-5;
      transform();
    }
    function zoom(factor,x=canvas.clientWidth/2,y=canvas.clientHeight/2){
      auto=false;
      const next=Math.max(.08,Math.min(2.2,scale*factor));
      left=x-(x-left)*next/scale;
      top=y-(y-top)*next/scale;
      scale=next;
      transform();
    }
    function center(id) {
      const n=doc.nodes.find(n=>n.id===id);
      if(!n) return;
      auto=false;
      scale=Math.max(.85,scale);
      left=canvas.clientWidth/2-(n.x+W/2)*scale;
      top=canvas.clientHeight/2-(n.y+H/2)*scale;
      transform();
    }
    function point(e) {
      const box=canvas.getBoundingClientRect();
      return {x:(e.clientX-box.left-left)/scale,y:(e.clientY-box.top-top)/scale};
    }
    function wires(moving,ghost) {
      links=connections(doc,moving).sort((a,b)=>(a.r.id===selected)-(b.r.id===selected));
      const content=links.map(w=>{
        const {r,label,width}=w;
        const active=[r.id,r.from,r.to].includes(selected);
        const color=inks[r.kind];
        const both=r.kind==='notify';
        const caption=actions.name(r.from)+(both?' ↔ ':' → ')+actions.name(r.to)+' · '+label;
        const extra=both?' marker-start="url(#wf-arrow-notify)" stroke-dasharray="6 4"':r.kind==='asset'?' stroke-dasharray="2 3"':'';
        return '<g class="wf-wire'+(active?' is-active':'')+'" data-edge="'+r.id+'" style="--wire:'+color+'">'+
          '<title>'+esc(caption)+'</title><path class="wf-track" d="'+w.path+'"'+extra+' marker-end="url(#wf-arrow-'+r.kind+')"/>'+
          '<path class="wf-hit" d="'+w.path+'"/><g class="wf-edge-label" role="button" tabindex="0" aria-label="'+esc(caption)+'" transform="translate('+w.x+' '+w.y+')">'+
          '<rect x="'+(-width/2)+'" y="-12" width="'+width+'" height="24" rx="12"/><text y="4.5" text-anchor="middle">'+label+'</text></g></g>';
      }).join('');
      let guide='';
      if(ghost) {
        const n=doc.nodes.find(n=>n.id===gesture.id);
        guide='<path class="wf-guide" d="M '+(n.x+W)+' '+(n.y+H/2)+' L '+ghost.x+' '+ghost.y+'"/>';
      }
      lines.innerHTML='<defs>'+arrows+'</defs>'+content+guide;
    }

    function draw(next,pick,connecting,refit=false){
      doc=next; selected=pick; source=connecting;
      const edge=doc.routes.find(r=>r.id===selected);
      canvas.classList.toggle('wf-connecting',!!source);
      cards.innerHTML=doc.nodes.map(n=>{
        const incoming=doc.routes.filter(r=>r.to===n.id);
        const outgoing=doc.routes.filter(r=>r.from===n.id);
        const text=esc(actions.name(n.id));
        const primary=n.id===selected || n.id===source;
        const near=edge?[edge.from,edge.to].includes(n.id):
          outgoing.some(r=>r.to===selected)||incoming.some(r=>r.from===selected);
        const flags=(primary?' is-selected':'')+(near?' is-near':'')+(!incoming.length&&outgoing.length?' is-root':'');
        const data=doc.channel==='notify'?'<span>互通 <b>'+(incoming.length+outgoing.length)+'</b> 组</span><span>双向</span>':
          '<span>'+(doc.channel==='live'?'连入':doc.channel==='asset'?'提供':'接收')+' <b>'+incoming.length+'</b></span><span>'+
          (doc.channel==='live'?'连出':doc.channel==='asset'?'取件':'发出')+' <b>'+outgoing.length+'</b></span>';
        return '<div class="wf-node'+flags+'" data-node="'+n.id+'" style="left:'+n.x+'px;top:'+n.y+'px;width:'+W+'px;height:'+H+'px">'+
          '<button class="wf-node-main" aria-label="'+(source&&n.id!==source?'连到':'查看节点')+text+'" title="'+text+' · '+esc(n.id)+'">'+
          '<span class="wf-node-live">'+actions.card(n.id)+'</span><span class="wf-node-flow">'+data+'</span></button>'+
          (doc.channel==='live'?'':'<button class="wf-port" aria-label="从'+text+'连线" title="拖到接收会话，或点此处再选目标">＋</button>')+'</div>';
      }).join('');
      wires();
      if(refit || auto) fit();
    }
    function refresh(){
      if(gesture || !doc) return;
      for (const el of cards.children) {
        const live=el.querySelector('.wf-node-live');
        const markup=actions.card(el.dataset.node);
        if(live.innerHTML!==markup) live.innerHTML=markup;
      }
    }
    canvas.onwheel=e=>{
      if(!doc?.nodes.length) return;
      e.preventDefault();
      const box=canvas.getBoundingClientRect();
      zoom(Math.exp(-Math.sign(e.deltaY)*.15),e.clientX-box.left,e.clientY-box.top);
    };
    canvas.onpointerdown=e=>{
      if(e.button!==0||!e.isPrimary||!doc?.nodes.length) return;
      moved=false;
      if(e.target.closest('.wf-wire')) return;
      const el=e.target.closest('.wf-node'),id=el?.dataset.node;
      const type=!id?'pan':e.target.closest('.wf-port')?'connect':'node';
      const n=doc.nodes.find(t=>t.id===id);
      gesture={type,el,id,x:n?.x,y:n?.y,clientX:e.clientX,clientY:e.clientY,left,top,pointer:e.pointerId};
      (e.target.closest('button')||canvas).setPointerCapture(e.pointerId);
    };
    function hover(e) {
      return document.elementFromPoint(e.clientX,e.clientY)?.closest('.wf-node');
    }
    canvas.onpointermove=e=>{
      if(!gesture || e.pointerId!==gesture.pointer) return;
      const g=gesture,dx=e.clientX-g.clientX,dy=e.clientY-g.clientY;
      if(!moved && Math.abs(dx)+Math.abs(dy)<5) return;
      moved=true;
      canvas.classList.add('wf-dragging');
      if(g.type==='pan'){
        auto=false;left=g.left+dx;top=g.top+dy;transform();
      } else if(g.type==='node') {
        auto=false;
        g.move={id:g.id,x:g.x+Math.round(dx/scale),y:g.y+Math.round(dy/scale)};
        g.el.style.left=g.move.x+'px';g.el.style.top=g.move.y+'px';
        g.el.classList.add('wf-moving');
        wires(g.move);
      } else {
        const target=hover(e);
        if(g.target!==target) {
          g.target?.classList.remove('wf-drop');
          g.target=target;
          if(target && target!==g.el) target.classList.add('wf-drop');
        }
        wires(null,point(e));
      }
    };
    function release(e,cancel=false) {
      if(!gesture||gesture.pointer!==e.pointerId) return;
      const g=gesture;
      gesture=null;
      canvas.classList.remove('wf-dragging');
      g.target?.classList.remove('wf-drop');
      if(!moved) return;
      if(cancel) { draw(doc,selected,source); return }
      if(g.move) actions.move(g.move);
      else if(g.type==='connect'){
        wires();
        const to=hover(e)?.dataset.node;
        if(to && to!==g.id) actions.connect(g.id,to);
        else actions.start(g.id);
      }
    }
    canvas.onpointerup=e=>release(e);
    canvas.onpointercancel=e=>release(e,true);
    canvas.onclick=e=>{
      if(moved && e.detail) {moved=false;return}
      const id=e.target.closest('.wf-node')?.dataset.node;
      const edge=e.target.closest('.wf-wire')?.dataset.edge;
      if(e.target.closest('.wf-port')) actions.start(id);
      else if(id && source && id!==source) actions.connect(source,id);
      else actions.select(id||edge||'');
    };
    lines.onkeydown=e=>{
      if(e.key==='Enter'||e.key===' ') {
        const id=e.target.closest('.wf-wire')?.dataset.edge;
        if(id) {e.preventDefault();actions.select(id)}
      }
    };
    new ResizeObserver(()=>{if(auto && canvas.clientWidth) fit()}).observe(canvas);
    return {draw,fit,center,refresh,zoom};
  }
  return {create,arrange,free,wire,connections,bounds,labels,channels,inks,W,H};
})();
