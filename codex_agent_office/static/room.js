// Original office artwork, projected in two oblique axes. Labels remain native buttons.
const Studio = (() => {
const portrait=['#bb6553','#419580','#7e79b5','#bb8a42','#5084ac','#985775'];
const hair=['#603728','#512e2b','#8b4f27','#85705b','#292637','#a35b39'];

const svg=(tag,attr,inner='')=>'<'+tag+' '+attr+'>'+inner+'</'+tag+'>';
const shape=(d,fill,stroke='none',width=1)=>svg('path','d="'+d+'" fill="'+fill+'" stroke="'+stroke+'" stroke-width="'+width+'"');
const rect=(x,y,w,h,c)=>svg('rect','x="'+x+'" y="'+y+'" width="'+w+'" height="'+h+'" fill="'+c+'"');
const group=(t,body)=>svg('g','transform="'+t+'"',body);
const at=(x,y,b)=>group('translate('+x+' '+y+')',b);
const use=(id,x,y)=>svg('use','href="#mold-'+id+'" x="'+x+'" y="'+y+'"');
const times=(n,f)=>Array.from({length:n},(_,i)=>f(i)).join('');
const ink='#202133';
const defs='<defs><linearGradient id="mold-sky" x2="0" y2="1"><stop stop-color="#627aa8"/><stop offset=".65" stop-color="#fcac88"/><stop offset="1" stop-color="#fbce90"/></linearGradient><radialGradient id="mold-glow"><stop stop-color="#ffe4a0" stop-opacity=".68"/><stop offset="1" stop-color="#f79948" stop-opacity="0"/></radialGradient>'+
svg('g','id="mold-window"',shape('M-22 0V-43Q-22-63 0-72Q22-63 22-43V0Z','#342934','#b8906b',3)+shape('M-17-4V-42Q-17-58 0-65Q17-58 17-42V-4Z','url(#mold-sky)')+shape('M-17-25L-7-35L2-25L11-39L17-35V-4H-17Z','#77728c')+shape('M-17-16H-11V-28L-7-35L-3-28V-16H7V-23H12V-17H17V-4H-17Z','#445168')+rect(-1.5,-65,3,62,'#302e3d')+rect(-17,-43,34,3,'#383446')+rect(-24,-3,48,6,'#b28965')+rect(-24,3,48,3,'#51394a'))+
svg('g','id="mold-banner"',rect(-21,-3,42,4,'#d3a35f')+shape('M-16 0H16V48L0 63L-16 48Z','#7f3943','#d8ae68',2)+shape('M-12 0V45L0 57L12 45V0M-8 34V15L0 26L8 15V34M0 9V18M-4 12H4','none','#e9c781',2))+
svg('g','id="mold-lamp"',svg('circle','r="33" fill="url(#mold-glow)"')+rect(-2,-17,4,14,ink)+rect(-6,-9,12,18,ink)+rect(-4,-7,8,13,'#ffb251')+rect(-2,-5,4,9,'#fff0a2')+rect(-7,-10,14,3,'#513844')+rect(-7,6,14,3,'#513844'))+
svg('g','id="mold-fern"',shape('M-14-18L-10 0L1 5L12-1L15-18Z','#965544',ink,2)+shape('M-15-18L0-25L15-18L0-11Z','#e59b64',ink,2)+shape('M-2-16L-17-23L-21-35L-10-33L-5-26L-10-42L-6-51L2-44L3-28L9-41L19-43L17-33L7-23L21-28L19-19L3-15Z','#328071',ink,2)+shape('M-16-32L-7-24L-17-27ZM-5-46L0-32L-5-36ZM15-39L7-29L8-35Z','#a5c875'))+'</defs>';
function wall(n,flip){
let b=rect(0,-108,n,108,flip?'#53475a':'#645365');
for(let j=0;j<6;j++) for(let i=0;i<n/38+1;i++){
let x=i*38-(j%2)*19;const w=Math.min(n,x+38)-Math.max(x,0);
if(w>2)b+=rect(Math.max(x,0)+1,j*16-99,w-2,14,(flip?['#6a5a66','#716170','#625565']:['#857079','#8d777a','#7c6971'])[(i+j*2)%3]);
}
b+=rect(0,-16,n,16,'#473444')+rect(0,-17,n,3,'#b28161')+rect(0,-110,n,10,'#593f47')+rect(0,-110,n,3,'#d29b6f');
for(let x of [0,n/3,2*n/3,n-5])b+=rect(x-5,-110,11,110,'#402f3d')+rect(x-4,-108,4,104,'#966046')+rect(x-7,-20,15,17,'#573e42');
for(let j=0;j<3;j++){const x=(j+.5)*n/3;b+=j===1?use('banner',x,-87):use('window',x,-24)}
return group('matrix('+(flip?'1 .5':'-1 .5')+' 0 1 290 145)',b);
}
function figure(i,on,live){
let jacket=portrait[i%6],h=hair[i%6],skin=['#ecae78','#f1ba89','#ce855d','#ecb487','#eab482','#bc7153'][i%6];
const screen=live?'#193d43':'#293146';
let b=shape('M-64 3L-8-25L56 7L0 35Z',on?'#916336':'#493341',on?'#ffda83':'#745249',on?3:1);
b+=shape('M-55 3L-8-20L47 7L0 30Z','none',on?'#efb550':'#a87659',1.5);
b+=shape('M-26-14V9L-18 13V-12M40-8V13L47 10V-12M3 3V29L11 25V2','#4d3135',ink,2);
b+=shape('M-40-13L0 7L54-20V-12L0 16L-40-4Z','#714236',ink,2)+shape('M-40-13L12-39L54-20L0 7Z','#c58b5a',ink,2)+shape('M-38-13L0 5L51-20M-24-17L12 0M-10-24L26-6','none','#edb678',1.6);
b+=shape('M2-23L20-32L32-26L14-17Z','#46505b',ink,1.4)+rect(15,-43,5,18,'#262438');
b+=shape('M1-65L39-46V-17L1-36Z','#666375',ink,2.5)+shape('M4-60L36-44V-23L4-39Z',screen);
b+=group('matrix(1 .5 0 1 7 -55)',times(5,j=>rect(j%2?4:0,j*3.1,[18,20,11,14,8][j],1.7,live?['#9ce6bd','#eeba82','#86cbd4'][j%3]:'#74839a')));
b+=shape('M-14-19L1-26L21-16L7-9Z','#443340',ink,1.4)+shape('M-10-19L0-24L16-16L7-12Z','#d0ccc5')+shape('M-6-19L7-13M-3-21L10-15','none','#7e7370',1);
b+=rect(31,-22,10,9,'#ece1bb')+rect(31,-23,10,3,'#704433')+rect(41,-20,3,5,'#c7b387');
b+=shape('M-43-29L-23-40L-11-32V-3L-34 8L-45-1Z','#302c3b',ink,2)+rect(-35,2,7,12,ink)+shape('M-50 14L-32 8L-15 16M-36 17L-29 8','none',ink,4);
b+=shape('M-37-23L-24-33L-13-32L-5-22L6-17L1-10L-12-13L-16-1L-34-8Z',jacket,ink,2)+rect(-6,-20,8,6,skin)+rect(-17,-25,7,6,skin);
b+=at(-25,-46,rect(-12,-10,26,23,ink)+rect(-8,-7,22,18,skin)+rect(12,0,5,6,skin)+rect(7,0,3,4,ink)+rect(-12,-8,13,18,h)+rect(-8,-14,19,12,h)+rect(-13,-10,19,10,h)+rect(3,-10,11,5,h)+rect(-7,2,6,7,skin)+rect(-6,-12,12,3,'#ffc67b66')+(i%3===1?rect(-16,-5,6,23,h)+rect(-13,-15,6,8,'#d5a655'):i%3===2?rect(5,7,10,6,h)+rect(2,-2,13,2,ink):rect(-11,-11,23,3,'#dcab64')));
b+=shape('M-46-23L-28-15V5L-46-4Z','#584554',ink,2)+shape('M-44-20L-31-14V-10L-44-16Z','#96705d');
if (live) b+=svg('g','class="keystroke"',rect(-4,-20,7,5,skin)+rect(4,-19,3,3,'#ffdda1'));
return b;
}
function number(key){
  let n=0;
  for(const c of key) n=(n*31+c.charCodeAt(0))>>>0;
  return n;
}
const people=new Map();
function persona(t){
  if(!people.has(t.id)) people.set(t.id, number(t.id)%36);
  return people.get(t.id);
}
const spots=[[280,209],[390,264],[500,319],[146,276],[256,331],[366,386]];
function floorplan(){
  let floor=shape('M22 279L290 145L620 310V326L352 460L22 295Z','#463441',ink,3)+shape('M22 279L352 444L620 310V318L352 452L22 287Z','#925c46');
  for(let u=0;u<15;u++)for(let v=0;v<12;v++)floor+=at(290+u*22-v*22.333,145+u*11+v*11.167,shape('M0 0L22 11L-.33 22.17L-22.33 11.17Z',['#a77959','#b08261','#ad805e','#a57559','#b88c68'][(u*9+v*7+u*v)%5],'#805940',.8));
  floor+=wall(268,false)+wall(330,true)+use('lamp',200,132)+use('lamp',400,141)+use('lamp',510,196)+use('lamp',110,176)+use('fern',64,277)+use('fern',570,312);
  return floor;
}
const background=floorplan();
function shelf(){
  let s=shape('M-36-31V0L0 18L36 0V-31L0-49Z','#634033',ink,2);
  s+=shape('M-36-31L0-49L36-31L0-13Z','#b78354',ink,2)+shape('M0-13V18L36 0V-31Z','#49303a',ink,1);
  for(let i=0;i<5;i++)s+=rect(-31+i*5,-23+i*2.5,4,16,['#829da5','#cf9253','#739187','#975a3f','#9a7d94'][i]);
  return s+use('fern',0,-29);
}
function bookTable(){
  return shape('M-44-13L0-35L45-13V-4L0 18L-44-4Z','#744739',ink,2)+shape('M-44-13L0-36L45-13L0 10Z','#ba8555',ink,2)+shape('M-24-12L0-24L22-12L-3 0Z','#f3d8a1','#69513b',1)+shape('M-18-12L2-18L4-12L14-13M-6-8L-2-5L3-7','none','#a27a56',2)+rect(23,-35,6,22,'#ecd799')+use('lamp',26,-37);
}
function avatar(t){
  const i=persona(t), h=hair[i%6], suit=portrait[i%6];
  return '<svg class="avatar" viewBox="0 0 40 40" aria-hidden="true">'+rect(0,0,40,40,'#252f3d')+rect(0,30,40,10,'#1f2632')+
    rect(7,30,26,11,suit)+rect(11,27,18,5,suit)+rect(13,13,18,14,'#e1a273')+rect(12,13,6,11,h)+rect(11,9,20,9,h)+rect(8,12,6,12,h)+rect(14,6,12,5,h)+rect(27,12,7,6,h)+rect(14,19,4,4,'#f4bc8c')+rect(21,18,3,4,ink)+rect(28,18,3,4,ink)+rect(15,9,12,2,'#ffcb8859')+rect(23,25,4,1,'#84484a')+rect(19,27,8,4,'#cc9168')+
    (i%3===0?rect(8,12,22,3,'#dfb664'):i%3===1?rect(6,17,6,14,h)+rect(5,14,5,4,'#e6b06d'):rect(19,24,12,4,h)+rect(18,17,14,1,ink))+rect(20,31,5,4,'#e2c280')+'</svg>';
}
function draw(container,list,chosen,counts,escape,status){
  let drawing='',buttons='';
  const slots=list.length===1?[0]:list.length===2?[0,1]:list.length===3?[0,1,3]:list.map((_,i)=>i);
  spots.forEach(([x,y],i)=>{
    const t=list[slots.indexOf(i)];
    if(!t){drawing+=at(x,y,i%2?shelf():bookTable());return}
    const on=t.id===chosen;
    const more=counts.get(t.id);
    drawing+=at(x,y,figure(persona(t),on,t.status==='active'));
    const caption=escape(t.label);
    const hint=escape(Views.caption(t)+' · '+status[t.status]+(more?' · '+more+' 个子 Agent':'')+'\n'+Views.activity(t));
    buttons+='<button type="button" class="seat" data-id="'+t.id+'" style="left:'+x/6.48+'%;top:'+((y+45)/4.82-23)+'%" aria-pressed="'+on+'" aria-label="'+hint+'" title="'+hint+'"><span class="tag"><i class="lamp '+t.status+'"></i><b>'+caption+'</b>'+(more?'<sup>'+more+'</sup>':'')+'</span></button>';
  });
  container.innerHTML='<svg class="floor" viewBox="0 0 648 482" aria-hidden="true">'+defs+background+drawing+'</svg>'+buttons;
}
function desk(t){
  return '<svg viewBox="-65 -73 124 112" aria-hidden="true">'+figure(persona(t),false,t.status==='active')+'</svg>';
}
function gallery(){
  let art=rect(0,0,1350,88,'#463344');
  for(let i=0;i<5;i++) for(let j=-1;j<38;j++){
    art+=rect(j*39+i%2*19,16*i+1,38,15,['#63525e','#5e4c58','#6b5863'][(i*5+j+3)%3]);
  }
  for(let i=0;i<15;i++){
    const x=45+i*90;
    art+=rect(x-49,0,8,85,'#422f39')+rect(x-48,0,3,85,'#976148')+rect(x-51,70,12,14,'#392936');
    art+=i%3===1?use('banner',x,6)+use('lamp',x-45,46)+use('lamp',x+45,46):use('window',x,77);
  }
  art+=rect(0,80,1350,8,'#49323a')+rect(0,81,1350,2,'#b6815c');
  return ('<svg viewBox="0 0 1350 88" aria-hidden="true" preserveAspectRatio="none">'+defs+art+'</svg>').replaceAll('mold-','hall-');
}
function sample(){
  const team=[1,5,null,10,3,20];
  const scene=spots.map(([x,y],i)=>at(x,y,team[i]===null?shelf():figure(team[i],false,i%3!==1))).join('');
  return '<svg viewBox="0 18 648 456" aria-hidden="true">'+defs+background+scene+'</svg>';
}
return {draw,avatar,desk,gallery,sample};
})();
