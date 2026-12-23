// Render only invented fixtures. Selects are closed, buttons are inert.
// Use actual builder output so the examples exercise Discord's size checks.
const escape=text=>String(text).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const md=value=>escape(value.replace(/<#\d+>/gu,'#ロビー').replace(/<t:\d+:T>/gu,'21:20:00').replace(/<t:\d+:[a-zA-Z]>/gu,'数分前'))
  .replace(/\[([^\[\]]+)\]\(https:\/\/github\.com\/astraldao\/astral_discord\/[a-zA-Z0-9/.#-]+\)/gu,'<u>$1</u>')
  .replace(/\[([^\[\]]+)\]\(https:\/\/booth\.pm\/ja\/items\/[0-9]+\)/gu,'<u>$1</u>')
  .replace(/\*\*([^*]+)\*\*/gu,'<strong>$1</strong>').replace(/\x60([^\x60]+)\x60/gu,'<code>$1</code>');
function controls(message){
  return (message.components??[]).map(row=>'<div class="row">'+row.toJSON().components.map(c=>{
    if(c.type===2)return `<span class="button s${Number(c.style)}${c.disabled?' disabled':''}">${escape(c.emoji?.name??'')}${escape(c.label??'')}</span>`;
    const defaults=c.options?.filter(o=>o.default).map(o=>o.label);
    return `<span class="picker">${escape(defaults?.length?defaults.join(' ・ '):c.placeholder??'選択する')}<b>⌄</b></span>`;
  }).join('')+'</div>').join('');
}
function panel(message,embed){
  const e=embed.toJSON(),color=Number(e.color).toString(16).padStart(6,'0');
  const fields=(e.fields??[]).map(f=>`<div class="field${f.inline?' pair':''}"><strong>${md(f.name)}</strong><div>${md(f.value)}</div></div>`).join('');
  const file=message.files?.find(f=>Buffer.isBuffer(f.attachment)&&e.image?.url===`attachment://${f.name}`&&f.name.endsWith('.png'));
  const picture=file?`<img style="display:block;width:100%;margin-top:12px;border-radius:6px" alt="${escape(file.description??'')}" src="data:image/png;base64,${file.attachment.toString('base64')}">`:'';
  return `<article style="border-left-color:#${color}">${e.author?`<small>${escape(e.author.name)}</small>`:''}<h3>${md(e.title)}</h3><div>${md(e.description)}</div><div class="fields">${fields}</div>${picture}<footer>${escape(e.footer?.text.split(' · ')[0]??'')}</footer></article>`;
}
function card(message){
  const content=message.content?`<div style="white-space:pre-line;margin-bottom:10px">${md(message.content)}</div>`:'';
  return content+message.embeds.map(embed=>panel(message,embed)).join('')+controls(message);
}
export function previewPanels(title,scenes){
  const blocks=scenes.map(([name,note,message],n)=>`<section id="scene-${n+1}"><div class="caption"><h2>${n+1}　${escape(name)}</h2><p>${escape(note)}</p></div><div class="surfaces"><div class="surface phone">${card(message)}</div><div class="surface pc">${card(message)}</div></div></section>`).join('');
  return `<!doctype html>
<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)} · ASTRAL</title>
<style>
*{box-sizing:border-box}body{margin:0;font-family:"Noto Sans CJK JP",sans-serif;background:#eef0f5;color:#242934}
main{max-width:1140px;margin:auto;padding:40px 24px}header{padding:0 0 24px;border-bottom:2px solid #222c45}
h1,h2,h3,p{margin:0}h1{font-size:28px;letter-spacing:.04em}h2{font-size:19px}header b{font-size:12px;color:#424dad;letter-spacing:.14em}
p{font-size:14px;line-height:1.7;color:#535e76;margin-top:6px}section{padding:24px 0;border-bottom:1px solid #c6cbd8}.caption{margin-bottom:16px}
.surfaces{display:grid;grid-template-columns:minmax(0,390px) minmax(0,1fr);gap:18px}
.surface{padding:22px 20px 26px 54px;background:white;border-radius:12px;font-size:14px;line-height:1.55;overflow-wrap:anywhere}
.pc{background:#2b2d31;color:#e1e4ea}.pc article{background:#242529;border-color:#393b43}
article{padding:14px 16px 11px;border:1px solid #e1e4eb;border-left:4px solid;border-radius:6px;background:#f7f8fa;white-space:pre-line;max-width:520px}
article+article{margin-top:8px}article small{display:block;margin-bottom:6px;opacity:.85;font-weight:600}
h3{font-size:16px;margin-bottom:7px}code{background:#757d9728;border-radius:3px;padding:1px 4px}footer{font-size:11px;margin-top:12px;opacity:.84}
.fields{display:flex;flex-wrap:wrap;gap:10px}.field{width:100%;margin-top:8px}.pc .pair{flex:1 1 40%}
.row{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px;max-width:520px}
.button,.picker{display:flex;align-items:center;min-height:34px;border-radius:6px;padding:5px 13px;background:#e3e6ed;font-weight:500}
.pc .button{background:#484b54}.button.s1{background:#4852cb;color:white}.button.s4{background:#bc3444;color:white}.disabled{opacity:.48}
.picker{font-weight:400;background:#eef0f4;justify-content:space-between;flex:1;min-height:38px}.pc .picker{background:#191a1e}.picker b{margin-left:6px}
@media(max-width:900px){.surfaces{grid-template-columns:1fr}.pc{display:none}.phone{width:100%;max-width:390px;margin:auto}main{padding:24px 12px}}
@media(max-width:450px){.surface{padding:16px 14px}.row{gap:5px}.button{padding:5px 10px}}
</style></head><body><main><header><b>ASTRAL　/　DISCORD BOT</b><h1>${escape(title)}</h1>
<p>Botの送信データを使った表示見本です。架空のデータで、ボタンは動作しません。<br>左はスマホ幅、右はPC幅の例です。狭い画面ではスマホ幅の例を表示します。</p></header>${blocks}</main></body></html>\n`;
}
