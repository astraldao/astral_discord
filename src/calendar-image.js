import {readFileSync} from 'node:fs';
import {inflateSync} from 'node:zlib';
import {encodeIndexedPng} from './sprite-image.js';
import {scheduleColors,validScheduleColor} from './schedule-colors.js';
const font=JSON.parse(readFileSync(new URL('../assets/calendar-font.json',import.meta.url),'utf8'));
const atlas=inflateSync(Buffer.from(font.pixels,'base64'),{maxOutputLength:8*1024*1024});
const theme={paper:[255,255,255],ink:[38,43,49],muted:[90,98,106],line:[232,235,238],weekend:[250,251,252],selected:[234,246,253],today:[38,43,49],sunday:[201,70,78],saturday:[43,111,177],white:[255,255,255]};
const bands=[[208,239,252],[210,244,229],[255,223,222],[233,223,251],[255,239,202],[223,233,244]];
const backgrounds=[...Object.values(theme),...bands];
const adjacentPaper=[248,249,251],adjacentBands=bands.map(color=>color.map(value=>Math.round(value*0.4+255*0.6)));
const adjacentBackgrounds=[adjacentPaper,...adjacentBands];
const foregrounds=[theme.ink,theme.muted,theme.white,theme.sunday,theme.saturday];
// Deduplicate the palette and preserve exact colors that share a 5-bit bucket.
const accents=bands.map(color=>color.map((value,index)=>Math.round(value*0.55+theme.ink[index]*0.45)));
const rawColors=[theme.paper,...accents,...adjacentBackgrounds,...adjacentBackgrounds.flatMap(a=>foregrounds.flatMap(b=>[1,2].map(n=>a.map((v,i)=>Math.round((v*(3-n)+b[i]*n)/3))))),...backgrounds.slice(1),...backgrounds.flatMap(a=>foregrounds.flatMap(b=>[1,2].map(n=>a.map((v,i)=>Math.round((v*(3-n)+b[i]*n)/3)))))];
const colors=[...new Map(rawColors.map(color=>[color.join(','),color])).values()];
const palette=Buffer.from(colors.flat()),lookup=Buffer.alloc(32768),exact=new Map(colors.map(([r,g,b],index)=>[(r<<16)|(g<<8)|b,index]));
const indexOf=([r,g,b])=>exact.get((r<<16)|(g<<8)|b)??lookup[((r>>3)<<10)|((g>>3)<<5)|(b>>3)];
for(let i=0;i<colors.length;i++){const [r,g,b]=colors[i];lookup[((r>>3)<<10)|((g>>3)<<5)|(b>>3)]=i;}
const paint=new Map([...backgrounds,...accents,...adjacentBackgrounds].map(color=>[color,indexOf(color)]));
// Glyph alpha in the bundled font is quantized to four levels. Precompute
// each foreground/background combination once, keeping exact pale colors.
const blend=new Map(foregrounds.map(ink=>{
  const table=new Uint8Array(4*256);
  for(let alpha=1;alpha<=3;alpha++)for(let i=0;i<colors.length;i++){
    table[alpha*256+i]=indexOf(colors[i].map((value,k)=>Math.round((value*(3-alpha)+ink[k]*alpha)/3)));
  }
  return [ink,table];
}));
// Only the digits and month marker have large glyphs. Use the complete
// 20px atlas for punctuation, units and fallback squares at any scale.
const largeGlyphs=new Set(Array.from('0123456789年月',char=>font.glyphs[`28:${char}`]));
const glyph=(char,size)=>(size>=24&&font.glyphs[`28:${char}`])||font.glyphs[`20:${char}`]||font.glyphs['20:□'];
const scaleFor=(g,size)=>size/(size>=24&&largeGlyphs.has(g)?28:20);
const advance=(char,size)=>{const g=glyph(char,size);return Math.round(g.advance*scaleFor(g,size));};
const measure=(value,size)=>[...value].reduce((n,c)=>n+advance(c,size),0);
// Explicit choices take priority; automatic colors stay stable for the same title.
function calendarEventColor(event){if(validScheduleColor(event.color))return scheduleColors[event.color].index;let hash=0;for(const c of String(event.title))hash=(Math.imul(hash,31)+c.codePointAt(0))>>>0;return hash%bands.length;}
export function calendarLayout(month,events,today,selectedDate){
  if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)||Number(month.slice(0,4))<2000||Number(month.slice(0,4))>2099)throw new Error('カレンダーの月が不正です。');
  const year=Number(month.slice(0,4)),m=Number(month.slice(5)),days=new Date(Date.UTC(year,m,0)).getUTCDate(),offset=new Date(Date.UTC(year,m-1,1)).getUTCDay();
  const first=`${month}-01`,last=`${month}-${String(days).padStart(2,'0')}`,monthRows=Math.ceil((offset+days)/7);
  // A Saturday ending otherwise hides every date of the following month.
  const rows=monthRows+((offset+days)%7===0?1:0),dateAt=index=>new Date(Date.UTC(year,m-1,index-offset+1)).toISOString().slice(0,10);
  const rangeStart=dateAt(0),rangeEnd=dateAt(rows*7-1),shown=events.filter(e=>e.date<=rangeEnd&&(e.endDate??e.date)>=rangeStart),visible=shown.filter(e=>e.date<=last&&(e.endDate??e.date)>=first);
  const gridCells=Array.from({length:rows*7},(_,index)=>{
    const date=dateAt(index),inMonth=date>=first&&date<=last,items=shown.filter(e=>e.date<=date&&(e.endDate??e.date)>=date).sort((a,b)=>(a.start??-1)-(b.start??-1)||a.title.localeCompare(b.title)||String(a.id??'').localeCompare(String(b.id??'')));
    return {day:Number(date.slice(8)),date,row:Math.floor(index/7),col:index%7,inMonth,today:date===today,selected:inMonth&&date===selectedDate,items,hidden:items.length};
  });
  const cells=gridCells.filter(c=>c.inMonth),contextCells=gridCells.filter(c=>!c.inMonth),spans=[],contextSpans=[];
  for(let row=0;row<rows;row++){
    const week=gridCells.slice(row*7,row*7+7),occupied=[0,0,0];
    const segments=shown.flatMap(event=>{
      const covered=week.filter(c=>event.date<=c.date&&(event.endDate??event.date)>=c.date);if(!covered.length)return [];
      const current=covered.filter(c=>c.inMonth),priority=current.length?0:1,rank=current.length?current:covered;
      return [{event,covered,priority,rankCol:rank[0].col,rankEnd:rank.at(-1).col}];
    }).sort((a,b)=>a.priority-b.priority||(b.rankEnd-b.rankCol)-(a.rankEnd-a.rankCol)||a.rankCol-b.rankCol||(a.event.start??-1)-(b.event.start??-1)||a.event.title.localeCompare(b.event.title)||String(a.event.id??'').localeCompare(String(b.event.id??'')));
    for(const {event,covered} of segments){
      const mask=((1<<(covered.at(-1).col-covered[0].col+1))-1)<<covered[0].col,lane=occupied.findIndex(bits=>!(bits&mask));if(lane===-1)continue;occupied[lane]|=mask;
      // Split at month boundaries, while keeping a continuous event in one lane.
      for(const part of [covered.filter(c=>c.date<first),covered.filter(c=>c.inMonth),covered.filter(c=>c.date>last)]){
        if(!part.length)continue;
        const outside=!part[0].inMonth,span={event,row,col:part[0].col,endCol:part.at(-1).col,lane,continuesBefore:event.date<part[0].date,continuesAfter:(event.endDate??event.date)>part.at(-1).date,...(outside?{outside:true}:{})};
        (outside?contextSpans:spans).push(span);for(const c of part)c.hidden--;
      }
    }
  }
  return {month,rows,offset,cells,spans,count:visible.length,gridCells,contextCells,contextSpans,rangeStart,rangeEnd};
}
function titleLines(value,maxWidth){
  const lines=[''];let used=0;for(const char of String(value).replace(/[\r\n\t]/g,' ')){const step=advance(char,20);if(used+step>maxWidth&&lines.at(-1)){lines.push('');used=0;}lines[lines.length-1]+=char;used+=step;}return lines;
}
function cardTitle(value,maxWidth){
  const clean=String(value).replace(/[\r\n\t]/g,' ');
  const width=measure(clean,20);
  if(width<=maxWidth)return {size:20,lines:[clean]};
  if(measure(clean,16)<=maxWidth)return {size:16,lines:[clean]};
  let lines=titleLines(clean,maxWidth);
  if(lines.length===2){
    const chars=[...clean];let best=Infinity,split=0,left=0;
    for(let i=1;i<chars.length;i++){
      left+=advance(chars[i-1],20);
      const right=width-left,difference=Math.abs(left-right);
      if(left<=maxWidth&&right<=maxWidth&&difference<best){best=difference;split=i;}
    }
    if(split)lines=[chars.slice(0,split).join(''),chars.slice(split).join('')];
  }
  return {size:20,lines};
}
const time=n=>n==null?'終日':`${String(Math.floor(n/60)).padStart(2,'0')}:${String(n%60).padStart(2,'0')}`;
function canvas(width,height,left){
  const pixels=Buffer.alloc(width*height);
  function rect(x,y,w,h,color){
    const start=Math.max(0,x),end=Math.min(width,x+w);
    if(start>=end)return;
    const index=paint.get(color);
    for(let row=Math.max(0,y);row<Math.min(height,y+h);row++){
      const offset=row*width;
      pixels.fill(index,offset+start,offset+end);
    }
  }
  function circle(x,y,r,color){for(let j=-r;j<=r;j++)for(let i=-r;i<=r;i++)if(i*i+j*j<=r*r)rect(x+i,y+j,1,1,color);}
  function text(value,x,y,size,color,maxWidth=width-x){
    x=Math.round(x);y=Math.round(y);const table=blend.get(color),origin=x,right=Math.min(width-left,x+maxWidth);
    const valueText=String(value).replace(/[\r\n\t]/g,' '),chars=[...valueText];let result=valueText,used=0;
    if(measure(valueText,size)>maxWidth){result='';for(const char of chars){const step=advance(char,size);if(used+step+measure('…',size)>maxWidth)break;result+=char;used+=step;}result+='…';}
    for(const char of result){const g=glyph(char,size),scale=scaleFor(g,size);for(let j=0;j<Math.ceil(g.h*scale);j++)for(let i=0;i<Math.ceil(g.w*scale);i++){const alpha=atlas[g.offset+Math.min(g.h-1,Math.floor(j/scale))*g.w+Math.min(g.w-1,Math.floor(i/scale))];if(!alpha)continue;const px=x+Math.round(g.x*scale)+i,py=y+Math.round(g.y*scale)+j;if(px<origin||py<0||px>=right||py>=height)continue;const at=py*width+px;pixels[at]=table[alpha*256+pixels[at]];}x+=advance(char,size);}
  }
  function roundedRect(x,y,w,h,r,color,{before=false,after=false}={}){
    for(let dy=0;dy<h;dy++){
      const edge=dy<r?r-dy-0.5:dy>=h-r?dy-(h-r)+0.5:0,inset=edge?Math.ceil(r-Math.sqrt(Math.max(0,r*r-edge*edge))):0;
      rect(x+(before?0:inset),y+dy,w-(before?0:inset)-(after?0:inset),1,color);
    }
  }
  return {rect,circle,text,roundedRect,png:()=>encodeIndexedPng(pixels,width,height,palette)};
}

// A rolling week, starting today (JST). Numeric counts remain visible even
// without the bar or weekend colors. No event or publication name in the PNG.
export function agendaWeekImage(days){
  if(days.length!==7||days.some(d=>!Number.isInteger(d.count)||d.count<0||d.count>1000))throw new Error('1週間の件数を確認してください。');
  const width=840,height=156,cell=110,gap=8,left=11;
  const {roundedRect,text,png}=canvas(width,height,left);
  const peak=Math.max(1,...days.map(d=>d.count));
  const center=(value,cx,y,size,color)=>text(value,cx-measure(value,size)/2,y,size,color,cell-4);
  for(const [i,d] of days.entries()){
    const x=left+(cell+gap)*i,cx=x+cell/2,today=i===0;
    const tint=today?theme.white:d.weekday==='土'?theme.saturday:d.weekday==='日'?theme.sunday:theme.muted;
    roundedRect(x,10,cell,height-20,14,today?theme.saturday:d.count?theme.selected:adjacentPaper);
    center(today?'今日':d.weekday,cx,14,20,tint);
    center(d.label,cx,36,28,today?theme.white:theme.ink);
    center(`${d.count}件`,cx,72,32,today?theme.white:d.count?theme.ink:theme.muted);
    roundedRect(x+13,122,cell-26,7,3,today?accents[0]:theme.line);
    if(d.count)roundedRect(x+13,122,Math.max(7,Math.round((cell-26)*d.count/peak)),7,3,today?theme.white:theme.saturday);
  }
  const alt='今日から7日間の件数。複数日にわたる予定は各日に含みます。'+days.map(d=>`${d.label}（${d.weekday}）${d.count}件`).join('、');
  return {buffer:png(),width,height,alt};
}

export function calendarImage(month,events,{today,selectedDate,title=''}={}){
  const layout=calendarLayout(month,events,today,selectedDate),allSpans=[...layout.spans,...layout.contextSpans],currentEvents=new Set(layout.cells.flatMap(c=>c.items)),width=840,cell=112,left=28,top=176;
  const cardTitles=new Map(allSpans.map(span=>[span,cardTitle(span.event.title,(span.endCol-span.col+1)*cell-16)]));
  let bottom=top;
  const weeks=Array.from({length:layout.rows},(_,row)=>{
    const spans=allSpans.filter(span=>span.row===row),lanes=spans.reduce((n,span)=>Math.max(n,span.lane+1),0),rich=lanes<=1;
    // Every visible card has a metadata row, including crowded and all-day weeks.
    const timed=lanes>0,wrapped=rich&&spans.some(span=>cardTitles.get(span).lines.length>1);
    const bandTop=40,bandHeight=(rich?(wrapped?52:30):28)+(timed?18:0),laneGap=bandHeight+4,hidden=layout.gridCells.slice(row*7,row*7+7).some(c=>c.hidden);
    const contentBottom=lanes?bandTop+(lanes-1)*laneGap+bandHeight:30,height=Math.max(58,contentBottom+(hidden?28:14));
    const week={row,top:bottom,height,lanes,rich,timed,wrapped,bandTop,bandHeight,laneGap,overflowY:contentBottom+3};bottom+=height;return week;
  });
  const rich=weeks.every(week=>week.rich),timed=weeks.some(week=>week.timed),wrapped=weeks.some(week=>week.wrapped);
  // Only expand titles actually shortened in a visible card. Object identity keeps
  // distinct same-title events separate while deduplicating week-crossing spans.
  const shortened=[...new Set(allSpans.filter(span=>cardTitles.get(span).lines.length>(weeks[span.row].wrapped?2:1)).map(span=>span.event))].sort((a,b)=>Number(!currentEvents.has(a))-Number(!currentEvents.has(b))||a.date.localeCompare(b.date)||(a.start??-1)-(b.start??-1)||a.title.localeCompare(b.title));
  const titleKey=shortened.slice(0,3).map(event=>({event,lines:titleLines(event.title,668)}));
  const keyMore=shortened.length>titleKey.length||titleKey.some(item=>item.lines.length>2);
  const keyHeight=titleKey.length?34+titleKey.reduce((n,item)=>n+Math.max(44,Math.min(item.lines.length,2)*24+8),0)+(keyMore?26:0):0;
  const footer=42,height=bottom+keyHeight+footer;
  const {rect,circle,text,roundedRect,png}=canvas(width,height,left);
  function eventTitle({size,lines},x,y,maxWidth,style,color=theme.ink){
    if(!style.wrapped||lines.length===1){text(lines.join(''),x,y+(size===16?3:0),size,color,maxWidth);return;}
    text(lines[0],x,y,20,color,maxWidth);text(lines.slice(1).join(''),x,y+22,20,color,maxWidth);
  }
  text(`${month.slice(0,4)}年`,left,14,20,theme.muted);
  text(`${Number(month.slice(5))}月`,left,38,38,theme.ink);
  const count=`当月 ${layout.count}件`,pillWidth=measure(count,20)+28;
  roundedRect(width-left-pillWidth,42,pillWidth,36,18,adjacentPaper);text(count,width-left-pillWidth+14,46,20,theme.ink);
  text('日本時間',width-left-measure('日本時間',16),88,16,theme.muted);
  text(title||'月間カレンダー',left,99,20,theme.muted,width-left*2);
  roundedRect(left,136,cell*7,32,8,adjacentPaper);
  ['日','月','火','水','木','金','土'].forEach((day,n)=>text(day,left+n*cell+(cell-20)/2,140,20,n===0?theme.sunday:n===6?theme.saturday:theme.muted));
  for(let row=0;row<layout.rows;row++){
    const style=weeks[row],y=style.top;
    for(let col=0;col<7;col++){
      const x=left+col*cell,c=layout.gridCells[row*7+col];
      rect(x,y,cell,style.height,!c.inMonth?adjacentPaper:c.selected?theme.selected:col===0||col===6?theme.weekend:theme.paper);
      rect(x,y,cell,1,theme.line);
      if(c.today&&c.inMonth)circle(x+cell/2,y+19,15,theme.saturday);
      const day=!c.inMonth&&(col===0||c.day===1)?`${Number(c.date.slice(5,7))}/${c.day}`:String(c.day);
      text(day,x+(cell-measure(day,20))/2,y+2,20,!c.inMonth?theme.muted:c.today?theme.white:col===0?theme.sunday:col===6?theme.saturday:theme.ink);
      if(c.selected)roundedRect(x+cell/2-10,y+34,20,3,1,theme.saturday);
    }
  }
  for(const span of allSpans){
    const style=weeks[span.row],x=left+3+span.col*cell,y=style.top+style.bandTop+span.lane*style.laneGap,w=(span.endCol-span.col+1)*cell-6,index=calendarEventColor(span.event);
    roundedRect(x,y,w,style.bandHeight,4,(span.outside?adjacentBands:bands)[index],{before:span.continuesBefore,after:span.continuesAfter});
    if(!span.outside&&!span.continuesBefore)rect(x+2,y+5,2,style.bandHeight-10,accents[index]);
    if(style.timed)text(time(span.event.start),x+6,y+1,16,theme.muted,w-16);
    eventTitle(cardTitles.get(span),x+6,y+(style.timed?18:1),w-10,style,span.outside?theme.muted:theme.ink);
    if(span.continuesBefore)rect(x,y+9,2,Math.min(12,style.bandHeight-18),theme.muted);
    if(span.continuesAfter)rect(x+w-2,y+9,2,Math.min(12,style.bandHeight-18),theme.muted);
  }
  for(const c of layout.gridCells)if(c.hidden){const style=weeks[c.row];text(`+${c.hidden}件`,left+7+c.col*cell,style.top+style.overflowY,16,theme.muted,cell-14);}
  rect(left,bottom,cell*7,1,theme.line);
  if(titleKey.length){
    let y=bottom+8;text('省略した予定名',left,y,20,theme.muted);y+=28;
    for(const {event,lines} of titleKey){
      const outside=!currentEvents.has(event),ink=outside?theme.muted:theme.ink;
      rect(left,y+4,3,Math.max(28,Math.min(lines.length,2)*24),(outside?adjacentBands:bands)[calendarEventColor(event)]);
      text(event.date.slice(5).replace('-','/'),left+12,y,20,ink,90);
      text(time(event.start),left+12,y+24,16,theme.muted,90);
      text(lines[0],144,y,20,ink,668);if(lines.length>1)text(lines.slice(1).join(''),144,y+24,20,ink,668);
      y+=Math.max(44,Math.min(lines.length,2)*24+8);
    }
    if(keyMore)text(`全${shortened.length}件の予定名は各月の一覧から`,left,y,16,theme.muted);
  }
  text('薄字は前後の月・詳細は各月の一覧から',left,height-29,16,theme.muted);
  return {buffer:png(),width,height,layout,geometry:{top,left,cellWidth:cell,weeks,gridBottom:bottom,rich,timed,wrapped,titleKeyCount:titleKey.length,shortenedCount:shortened.length,keyHeight}};
}
export function calendarAlt(layout){
  const limit=1024;
  let alt=`${layout.month}の月間カレンダー。日曜始まり。当月${layout.count}件。前後の月は薄字。`;
  const append=value=>{
    if(value.length<=limit-alt.length){alt+=value;return alt.length===limit;}
    alt=(alt+value).slice(0,limit-1).replace(/[\uD800-\uDBFF]$/u,'')+'…';return true;
  };
  const sections=[[layout.cells,'',cell=>`${cell.day}日`],[layout.contextCells,'。前後の月の予定：',cell=>cell.date]];
  for(const [cells,prefix,label] of sections){
    let separator=prefix;
    for(const cell of cells){
      if(!cell.items.length)continue;
      if(append(`${separator}${label(cell)}${cell.today?'（今日）':''}${cell.selected?'（選択中）':''}: ${cell.items.length}件`))return alt;
      for(const event of cell.items){
        const dates=event.endDate?`（${event.date}〜${event.endDate}）`:'';
        if(append(`、${time(event.start)} ${event.title}${dates}`))return alt;
      }
      separator='。';
    }
  }
  return alt;
}
