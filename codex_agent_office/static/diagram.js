'use strict';

// Reuse the live graph's coordinates and arrow paths. Never export conversation text or file paths.
const Diagram=(()=>{
  const {inks,labels,connections,bounds,W,H}=FlowGraph;
  const white='#e8f1f6',dim='#9db3c6',mint='#80dfc3',gold='#f1ce8d',line='#314556';
  async function portrait(node) {
    const image=new Image();
    const svg=Studio.avatar(node).replace('<svg ','<svg width="80" height="80" xmlns="http://www.w3.org/2000/svg" ');
    image.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg);
    await image.decode();
    return image;
  }
  async function download(doc,{project,summary,people,states,jobs,draft}) {
    const links=connections(doc),box=bounds(doc,links);
    const names=new Map(people.map(p=>[p.id,p.name]));
    const subset=jobs.slice(0,16);
    const gw=Math.max(940,Math.min(1850,box.width+56)),gh=Math.max(540,Math.min(1380,box.height+60),subset.length*65+78);
    const width=gw+436,height=gh+192,x0=28,y0=108,side=gw+48;
    const canvas=document.createElement('canvas');
    canvas.width=width*2;canvas.height=height*2;
    const c=canvas.getContext('2d');
    c.scale(2,2);
    c.fillStyle='#0b141f';c.fillRect(0,0,width,height);
    const rect=(x,y,w,h,r,fill,border)=>{
      c.beginPath();c.roundRect(x,y,w,h,r);
      c.fillStyle=fill;c.fill();
      if(border){c.strokeStyle=border;c.lineWidth=1;c.stroke()}
    };
    const text=(s,x,y,size,color,max,weight=400,align='left')=>{
      c.font=weight+' '+size+'px "Segoe UI", "Microsoft YaHei UI", sans-serif';
      c.fillStyle=color;c.textAlign=align;
      const chars=Array.from(s||'');
      if(c.measureText(s).width>max) {
        while(chars.length&&c.measureText(chars.join('')+'…').width>max) chars.pop();
        s=chars.join('')+'…';
      }
      c.fillText(s,x,y);
    };
    const now=Views.date(Date.now()/1000,'full');
    rect(29,28,5,56,2,mint);
    text(project+'   /   工作分配',52,42,15,mint,width-490,600);
    text(doc.name,51,79,26,white,width-516,600);
    const channel=doc.channel,live=channel==='live';
    const count=live?doc.mailCount+' 条近期来信':jobs.length+(channel?' 条记录':' 项任务');
    text(doc.nodes.length+' 个节点    ·    '+doc.routes.length+' 条连线    ·    '+count,width-30,43,18,white,455,600,'right');
    text((live?'本机观察':draft?'本机草稿':doc.id==='reference'?'原派工记录':'本机方案')+'    /    '+now,width-30,77,13,dim,440,400,'right');
    rect(x0,y0,gw,gh,16,'#101c29',line);
    c.fillStyle='#293c4e';
    for(let i=x0+14;i<x0+gw-4;i+=20) for(let j=y0+14;j<y0+gh-6;j+=20) c.fillRect(i,j,1.5,1.5);
    c.save();
    const s=Math.min(1.22,(gw-52)/box.width,(gh-56)/box.height);
    c.translate(x0+(gw-box.width*s)/2-box.x*s,y0+(gh-box.height*s)/2-box.y*s);
    c.scale(s,s);
    for(const l of links){
      const color=inks[l.r.kind];
      if(channel&&!live)c.setLineDash(channel==='notify'?[6,4]:[2,3]);
      c.strokeStyle=color;c.lineWidth=2;c.stroke(new Path2D(l.path));
      c.setLineDash([]);
      if(channel==='notify'){
        c.save();c.translate(l.startX,l.startY);c.rotate(l.startAngle);
        c.fillStyle=color;c.fill(new Path2D('M2 0L-9 -5L-9 5Z'));c.restore();
      }
      c.save();c.translate(l.u,l.v);c.rotate(l.angle);
      c.fillStyle=color;c.fill(new Path2D('M2 0L-9 -5L-9 5Z'));
      c.restore();
    }
    for(const l of links){
      const color=inks[l.r.kind];
      rect(l.x-l.width/2,l.y-12,l.width,24,12,'#142531',color);
      text(l.label,l.x,l.y+4.5,12,color,l.width-6,500,'center');
    }
    const images=await Promise.all(people.map(p=>portrait({id:p.id})));
    c.imageSmoothingEnabled=false;
    for(const [i,n] of doc.nodes.entries()){
      const person=people[i],x=n.x,y=n.y;
      const received=links.filter(l=>l.r.to===n.id).length,sent=links.filter(l=>l.r.from===n.id).length;
      const root=!received&&sent;
      rect(x,y,W,H,11,root?'#253747':'#1c2c3b',root?gold:'#476075');
      c.drawImage(images[i],x+10,y+10,38,38);
      text(person.name,x+58,y+24,14.5,white,135,600);
      rect(x+58,y+36,6,6,3,person.active?mint:dim);
      text(person.detail,x+70,y+44,11,person.active?mint:dim,125);
      rect(x+1,y+57,W-2,1,0,'#344857');
      text(channel==='notify'?'互通  '+(received+sent)+' 组':(live?'连入   ':channel==='asset'?'提供   ':'接收   ')+received,x+14,y+77,12,dim,87);
      text(channel==='notify'?'双向':(live?'连出   ':channel==='asset'?'取件   ':'发出   ')+sent,x+106,y+77,12,root?gold:dim,85);
    }
    c.restore();
    rect(side,y0,width-side-28,gh,16,'#162332',line);
    text(live?'实际关系':channel?FlowGraph.channels[channel]+'摘要':'任务摘要',side+20,y0+34,16,white,177,600);
    text(jobs.length>subset.length?'前 '+subset.length+' / '+jobs.length+' 项':jobs.length+' 项',width-50,y0+34,13,dim,156,400,'right');
    if(!jobs.length) text(live?'当前范围未发现会话间关系。':'本图仅记录分工关系。',side+20,y0+83,14,dim,300);
    subset.forEach(({t,r},i)=>{
      const top=y0+56+65*i;
      const tone=t.plan?.blocker||t.state==='returned'?'#ffad90':t.state==='done'?mint:t.state==='review'?gold:dim;
      rect(side+20,top-4,322,1,0,'#2b3e4e');
      rect(side+20,top+12,3,34,1,inks[r.kind]);
      text((channel&&t.code?t.code+' · ':'')+t.title,side+34,top+22,14,white,237,600);
      text(channel?(t.example?'示例':'本机记录'):t.plan?.blocker?'有卡点':states[t.state],width-50,top+22,12,tone,77,500,'right');
      text(names.get(r.from)+(channel==='notify'?'  ↔  ':'  →  ')+names.get(r.to),side+34,top+45,12,dim,300);
    });
    text(summary,x0+2,height-47,14,white,width-440,500);
    text(live?'仅显示本机可见的派出、侧边及来信关系，正式分工和验收需另行确认。':
      '本地分工记录    ·    任务进度由人确认    ·    连线不会向会话发送指令',x0+2,height-22,12,dim,width-430);
    Object.entries(inks).filter(([key])=>live?['spawn','side','mail'].includes(key):channel?key===channel:labels[key]).forEach(([key,ink],i)=>{
      const x=side+10+i*89;
      rect(x,height-46,18,3,2,ink);text(FlowGraph.channels[key]||labels[key],x+26,height-40,13,ink,54);
    });
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
    const link=document.createElement('a');
    link.href=URL.createObjectURL(blob);
    link.download='工作分配_'+doc.name.replace(/[\\/:*?"<>|]/g,'_')+'_'+now.slice(0,10)+'.png';
    link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),30000);
  }
  return {download};
})();
