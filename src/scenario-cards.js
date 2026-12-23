import {ActionRowBuilder,ButtonBuilder,ButtonStyle,StringSelectMenuBuilder,escapeMarkdown} from 'discord.js';
import {adminSectionButton,adminFeatureButton,menuHomeButton,themed} from './ui.js';
import {nextQuestion} from './scenario-dialogue.js';
import {questions,tasteLabel,moodMatches} from './scenario-intent.js';
import {filterLabel,minuteLabel} from './scenario-query.js';
import {describeFailure} from './scenario-failures.js';
import {resetTime,staleAfter} from './scenario-search.js';
import {dollar,reservation} from './scenario-budget.js';

const {payload}=themed('trpg','🌙');
const row=(...components)=>new ActionRowBuilder().addComponents(components);
const action=(s,name,label,main=false)=>new ButtonBuilder().setCustomId(`scenario:${s.key}:${name}`).setLabel(label).setStyle(main?ButtonStyle.Primary:ButtonStyle.Secondary);
const picker=(s,name,label)=>new StringSelectMenuBuilder().setCustomId(`scenario:${s.key}:${name}`).setPlaceholder(label);
const page=(title,body,components,options)=>({...payload(title,body,{components,...options}),attachments:[]});
const unconfirmed='未確認',safe=value=>value==null?unconfirmed:escapeMarkdown(value);
const yesNo=flag=>flag==null?unconfirmed:flag?'あり':'なし';
const dateLabel=ms=>`<t:${Math.floor(ms/1000)}:f>`;
const amount=value=>value.toLocaleString('ja-JP');
const price=r=>r.price===null?unconfirmed:r.price===0?'無料':r.currency==='JPY'?amount(r.price)+'円':`${amount(r.price)} ${r.currency}`;
const people=r=>{
  const {minPlayers:a,maxPlayers:b}=r;
  if(r.standardPlayers)return `基本${r.standardPlayers}PL`;
  if(a&&b)return a===b?`${a}PL固定`:`${a}〜${b}PL`;
  return a?`${a}PL以上`:b?`${b}PL以下`:'人数未確認';
};
function time(r,mode){
  const a=r[mode+'Min'],b=r[mode+'Max'];
  if(a&&b)return a===b?minuteLabel(a):a%60===0&&b%60===0?`${a/60}〜${b/60}時間`:`${minuteLabel(a)}〜${minuteLabel(b)}`;
  return a?minuteLabel(a)+'以上':b?minuteLabel(b)+'以内':unconfirmed;
}
const system=r=>[safe(r.system),r.edition?safe(r.edition):'版未確認'].join(' ');
const byline=r=>[r.author,r.circle].filter(Boolean).map(safe).join(' ｜ ')||'作者・サークル未確認';
const loss=r=>[safe(r.loss),r.lossCondition].filter(Boolean).join(' · ');
const link=r=>`[${r.saleUrl?'公式販売ページ':'公式出典'}](${r.sourceUrl})`;
const duration=r=>['voice','text','other'].flatMap(mode=>{
  const label=time(r,mode);
  return label===unconfirmed?[]:[({voice:'ボイス ',text:'テキスト ',other:'方式未確認 '})[mode]+label];
}).join('・')||'時間未確認';
const checked=(r,now)=>`確認 ${dateLabel(r.checkedAt)}${now-r.checkedAt>=staleAfter?' · **7日以上前**':''}`;
function overview(r,now){
  return [byline(r),`**${system(r)} / ${people(r)} / ${safe(r.format)}**`,duration(r),'',
    safe(r.summary),'',`✦ 推奨技能 ｜ ${safe(r.recommended)}`,`✦ 舞台 ｜ ${safe(r.setting)}`,
    `✦ 価格 ｜ ${price(r)}`,`✦ ロスト率 ｜ ${loss(r)}`,
    ...(r.favorites!==null?[`✦ BOOTHお気に入り ｜ ${amount(r.favorites)}件`]:[]),
    '',`${link(r)}　${checked(r,now)}`].join('\n');
}
function details(r,now){
  return [byline(r),`${system(r)} / ${people(r)}`,'',
    `**想定時間**　ボイス ${time(r,'voice')} ｜ テキスト ${time(r,'text')}`,
    ...(time(r,'other')!==unconfirmed?[`方式未確認の記載　${time(r,'other')}`]:[]),
    `**舞台・形式**　${safe(r.setting)} ｜ ${safe(r.format)}`,
    `**ジャンル・テーマ**　${safe(r.genre)} ｜ ${safe(r.theme)}`,'',
    `**HO**　${yesNo(r.ho)} ｜ 秘匿HO ${yesNo(r.secretHo)}`,
    `**探索者**　新規 ${safe(r.newPC)} ｜ 継続 ${safe(r.ongoingPC)}`,
    `**難易度**　${safe(r.difficulty)} ｜ ロスト率 ${loss(r)}`,'',
    `✦ 必須 ｜ ${safe(r.required)}`,`✦ 推奨 ｜ ${safe(r.recommended)}`,`✦ 準推奨 ｜ ${safe(r.optional)}`,'',
    `**${price(r)}**　SPLL ${safe(r.spll)}`,
    `出典　${link(r)} ｜ ${checked(r,now)}`,
    ...(r.referenceUrl?[`[補足リンク](${r.referenceUrl}) · 公式条件の判定には使用していません。`]:[]),
    '未確認の条件は購入前に公式ページをご確認ください。'].join('\n');
}
function compare(r,now){
  return payload(safe(r.title),[
    `**${people(r)} ｜ ${price(r)}**　${system(r)}`,duration(r),
    `${safe(r.setting)} · ${safe(r.format)} · ${safe(r.genre)}`,
    `ロスト ${loss(r)} ｜ 秘匿HO ${yesNo(r.secretHo)}`,
    `新規 ${safe(r.newPC)} ｜ 継続 ${safe(r.ongoingPC)}`,
    `${link(r)}　${checked(r,now)}`,
  ].join('\n')).embeds[0];
}
function followUp(slot,f){
  if(slot!=='relax')return questions[slot];
  const example=f.budget!==undefined?'予算は不問':f.maxMinutes||f.minMinutes?'時間は不問':
    f.secretHo!==undefined||f.ho!==undefined?'秘匿HOは不問':f.edition?'版は不問':'システムは不問';
  return `どの条件なら広げられますか？ 「${example}」のように教えてください。`;
}
const emptyTitle=c=>c.interrupted?'Web調査は完了していません':
  c.checkedWeb?'今回の調査で条件に一致する作品は見つかりませんでした':'DB内で条件に一致する作品は見つかりませんでした';
function resultNotice(c,now,thread=false){
  if(c.retryAt==null)return c.note;
  const when=c.retryAt>now?resetTime(c.retryAt)+'（日本時間）以降に':c.retryAt===0?'混雑が落ち着いたら':'';
  const action=thread?'「もう一度」と送ると、同じ条件で再検索できます。':'再検索ボタンで同じ条件を試せます。';
  return [when+action,thread?'「DBのみ」と送ると、この相談の外部送信を停止します。':'',c.advisory].filter(Boolean).join('\n');
}
const isShelf=s=>s.tab==='saved';
export const currentRows=s=>isShelf(s)?s.saved:s.result?.rows??[];
export function searchScreen(s,now,notice=''){
  const rows=currentRows(s),f=s.result?.filters??{},label=filterLabel(f);
  const more=action(s,'more','条件を追加',s.tab==='results'&&!rows.length),search=action(s,'new','条件を入力',true),local=action(s,'local','DBのみ');
  const saved=action(s,'saved',`保存候補 · ${s.saved.length}`),back=action(s,'home','検索へ');
  const noticeText=[notice,s.tab==='results'&&!notice?resultNotice(s.result,now):''].filter(Boolean).join('\n');
  const interrupted=s.tab==='results'&&rows.length&&s.result.interrupted;
  const header=[interrupted==='web'?'Web調査は未完了です。登録済みの候補を表示します。':
    interrupted==='rank'?'比較を完了できなかったため、DBの順で表示します。':'',noticeText].filter(Boolean).map(t=>t+'\n').join('');
  if(s.tab==='home'){
    return page('シナリオ検索',header+[
      '**遊びたい条件を、いつもの言葉で。**',
      '「対話」は専用の非公開スレッドを作ります。投稿はDiscordに残り、スレッド管理者も閲覧できます。',
      ...(s.online?['「AIで対話」では、曖昧な希望の判定にその投稿もOpenAIへ送ります。']:[]),
      '「2人で、現代日本のCoCがいい」 → 「秘匿HOあり、無料で」',
      '',...(s.result?[`前回の条件　**${label}**`,'この場所でのあなたの条件だけを20分間覚えます。','']:[]),
      s.online?'フォームでも希望を入力できます。通常検索はDBを先に確認し、必要なときだけOpenAIで比較・Web調査します。':'登録済みの作品を検索できます。Web調査は現在お休み中です。',
      '「DBのみ」「DBで対話」は外部送信なし。個人情報や秘匿内容は入力しないでください。',
    ].join('\n'),[
      row(...(s.online?[action(s,'talk','AIで対話',true)]:[]),action(s,'talklocal','DBで対話',!s.online)),
      row(search.setStyle(ButtonStyle.Secondary),local),...(s.result?[row(more,action(s,'resume','前回の結果'))]:[]),
      row(saved,menuHomeButton()),
    ]);
  }
  if(!rows.length){
    if(isShelf(s))return page('保存候補',header+'まだ候補がありません。気になる作品の「候補に保存」を押すと、ここに残せます。',[row(back,menuHomeButton())]);
    const c=s.result;
    const line=c.interrupted?'登録済みの作品では一致が0件です。条件は保持しています。':
      '未確認の項目は一致に含めていません。\n\n'+followUp(nextQuestion(c,rows),f);
    const retry=c.retryAt!=null?[action(s,'retry','同じ条件で再検索',true)]:[];
    return page(emptyTitle(c),`**${label}**\n${line}\n\n${noticeText}`.trim(),
      [row(...retry,more.setStyle(retry.length?ButtonStyle.Secondary:ButtonStyle.Primary)),row(local,back,saved)]);
  }
  const r=rows[s.index],pinned=s.saved.some(item=>item.sourceUrl===r.sourceUrl);
  if(s.view==='compare')return {...page('比較','候補を比較',[row(action(s,'list','作品に戻る'),back)]),
    embeds:s.compare.map(n=>compare(rows[n],now))};
  const from=Math.floor(s.index/25)*25,group=rows.slice(from,from+25);
  const options=group.map((v,i)=>({label:`${from+i+1} · ${v.title}`,value:String(from+i),description:`${people(v)} ｜ ${price(v)}`}));
  if(s.view==='pick')return page('候補を比較','比較したい作品を2〜3件選んでください。',[
    row(picker(s,'compare','比較する作品を選ぶ').setMinValues(2).setMaxValues(Math.min(3,group.length)).addOptions(options)),
    row(action(s,'list','作品に戻る'),back),
  ]);
  const toggle=action(s,pinned?'remove':'save',pinned?'保存を解除':'候補に保存');
  if(s.view==='detail')return page(safe(r.title),header+details(r,now),[row(action(s,'list','紹介に戻る'),toggle),row(back)]);
  const go=picker(s,'go',group.length>1?'比較・ほかの操作':'ほかの操作').addOptions(
    ...(group.length>1?[{label:'候補を比較',value:'pick',description:'2〜3件を並べて見る'}]:[]),
    ...(isShelf(s)?[]:[{label:'保存候補を開く',value:'saved'}]),
    ...(isShelf(s)&&s.result?[{label:'前回の検索結果',value:'resume'}]:[]),
    {label:'条件を入れ直す・DBのみ',value:'home'},
  );
  const components=[
    row(action(s,'detail','詳しい情報',true),toggle),
    row(action(s,'similar','類似作品を探す'),isShelf(s)?back:more,
      ...(!isShelf(s)&&s.result.retryAt!=null?[action(s,'retry','再検索')]:[])),
    ...(group.length>1?[row(picker(s,'jump',`作品を選ぶ · ${s.index+1}/${rows.length}`).addOptions(options))]:[]),
    ...(rows.length>25?[row(action(s,'page',from?'前の25件':'次の25件'))]:[]),row(go),
  ];
  const subline=isShelf(s)?'保存候補':`${s.result.local?'DBのみ':s.result.source}${s.result.similar?' · 類似作品':''} ｜ ${label}`;
  const m=page(safe(r.title),header+overview(r,now),components);
  m.embeds[0].setAuthor({name:`${s.index+1} / ${rows.length}　${subline}`.slice(0,250)});
  return m;
}
export const progressScreen=()=>page('シナリオを検索中','登録済みの条件と公開情報を確認しています。',[]);
export const errorScreen=()=>page('検索を続けられませんでした','閲覧権限や操作の期限をご確認のうえ、メニューからシナリオ検索を開き直してください。',[row(menuHomeButton())],{state:'warning'});
const usd=n=>n>0&&n<1000?'$0.000001未満':`$${(n/dollar).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:6})}`;
export function scenarioUsage(s){
  const {limits:c}=s;
  const state=!s.online?'DBのみ':s.blockedUntil?`外部調査休止 · ${dateLabel(s.blockedUntil)} 以降に再試行可`:
    s.remaining<reservation('web',c)?'新規Web調査の予算不足':'利用可';
  const failure=s.lastFailure;
  const recent=failure?.elapsed==null?'旧版の記録 · 開始時刻':`直近の失敗 · ${(failure.elapsed/1000).toFixed(1)}秒`;
  return {...themed('admin').payload('シナリオ検索 / 使用量',[
    `**${state}**　同時実行 ${s.active}/${c.concurrent}`,'',
    ...(failure?[`**${recent}**　${dateLabel(failure.at)}`,describeFailure(failure),'']:[]),
    `**Bot全体**　${dateLabel(s.from)} から`,
    `利用額の目安 ${usd(s.cost)} ｜ 予約・不明 ${usd(s.held)}`,
    `残り **${usd(s.remaining)}** / ${usd(s.cap)}`,
    `月の更新 ${dateLabel(s.until)} ｜ 1調査の予約額 ${usd(reservation('web',c))}`,'',
    `API ${s.requests}回 · Web調査 ${s.web} / DB比較 ${s.ranks} / 対話判定 ${s.turns??0} / 制限案内 ${s.notices}`,
    `課金対象の検索 ${s.searches}回 · 使用量未確認 ${s.unknown}件`,
    `入力 ${amount(s.input)}（再利用 ${amount(s.cache)}・書込 ${amount(s.writes)}）`,
    `出力 ${amount(s.output)}（推論 ${amount(s.reasoning)}）`,'',
    `**今日のWeb調査**　このサーバー ${s.guildWeb}/${c.guildWebDaily} · あなた ${s.userWeb}/${c.userWebDaily}`,
    `日本時間0時にリセット。あなたの検索は直近1分 ${s.minute}/${c.perMinute}件。`,
    `1調査につき最大${c.maxWebCalls}回。料金は標準単価での推計です。`,
  ].join('\n'),{components:[row(adminFeatureButton('open-scenarios').setLabel('使用量を更新'),adminSectionButton('schedule'))]}),attachments:[]};
}

const conversationHint='「2番を詳しく」「1と2を比較」「もっとエモい話」「戻る」などで続けられます。';
export const threadWelcome=(local,mention)=>page('どんな卓にしましょうか？',[
  '**'+questions.players+'**','人数が未定なら、好きな雰囲気からでも大丈夫です。',
  '例　「2人で遊べるCoC」 → 「怖いのは苦手」 → 「2番の詳細」','',
  local?'**DBのみ** · 外部AIは使いません。':'**AIで対話** · 曖昧な希望はその投稿と条件をOpenAIへ送ります。外部調査を伴うことがあります。',
  mention?'本文取得が制限されています。毎回、先頭にこのBotへのメンションを付けてください。':'このスレッドにそのまま書き込んでください。',
  '開始した方だけが操作できます。「終了」または20分無操作で受付終了。投稿はDiscordに残り、管理者も閲覧できます。個人情報や秘匿内容は書かないでください。',
].join('\n'),[]);
export function threadCard(turn,key,now){
  const {kind,state}=turn,c=state.current;
  const question=followUp(state.asking??c?.asking,c?.filters??{})??(c?'':questions.players);
  const say=body=>({content:body,allowedMentions:{parse:[],repliedUser:false}});
  if(kind==='question')return say((state.dbOnly?'この相談は以降も「DBのみ」で続けます。\n':'')+question);
  if(kind==='help')return say(conversationHint+'\n「もう一度」で同じ条件を再検索。「DBのみ」でこの相談の外部送信を停止します。'+'\n「最初から」で条件をリセット、「終了」で相談を閉じます。');
  if(kind==='end')return say('相談を終了しました。また遊びたいときは /menu からどうぞ。');
  if(kind==='shelf')return say('保存した候補は /menu → シナリオ検索 →「保存候補」で、あなただけに表示します。');
  if(kind==='notice')return say(turn.note);
  if(kind==='number'&&(!c||c.rows.length))return say(c?.rows.length?'指定した候補を選べませんでした。「一覧」で番号を確認できます。比較には別々の作品を2〜3件選んでください。':'まず、遊びたい人数や雰囲気を教えてください。');
  if(kind==='compare'){
    const costed=turn.rows.filter(r=>r.currency==='JPY'&&r.price!==null).sort((a,b)=>a.price-b.price);
    const hint=costed.length===turn.rows.length&&costed[0].price<costed[1].price?
      `価格を優先するなら「${safe(costed[0].title)}」が一番安く、${price(costed[0])}です。`:'人数、時間、秘匿HOのうち、どれを優先しますか？';
    return {...say(hint),embeds:turn.rows.map(r=>compare(r,now))};
  }
  const conditions=[filterLabel(c.filters),tasteLabel(c.taste)].filter(Boolean).join('\n');
  const mode=state.dbOnly?'この相談は「DBのみ」で続けます。':'';
  const notice=state.dbOnly&&!c.local?'':resultNotice(c,now,true);
  if(!c.rows.length)return say([mode,`**${conditions}**`,emptyTitle(c)+'。',
    c.interrupted?'登録済みの作品では一致が0件です。':'',notice,
    state.previous?.rows.length?'「戻る」で前の候補に戻れます。':'',c.interrupted?'':question].filter(Boolean).join('\n'));
  const r=c.rows[c.index],matched=c.taste.like.filter(tag=>moodMatches(r,tag));
  const mood=matched.length?'公開情報で好みに近い点　'+matched.join('・'):c.taste.like.length?'好みに合うかは公開情報から確認できません。':'';
  const other=c.rows.map((item,n)=>{
    const label=Array.from(item.title);
    return `${n===c.index?'▸':'　'} **${n+1}**　${safe(label.slice(0,26).join(''))}${label.length>26?'…':''} ｜ ${price(item)}`;
  }).join('\n');
  const target={key:'talk:'+key};
  const controls=[row(action(target,'detail','詳しい情報'),action(target,'save','候補に保存')),row(action(target,'similar','類似作品を探す'))];
  const more=kind==='details'?details(r,now):overview(r,now);
  const answer=turn.facet&&({
    time:'想定時間は '+duration(r),price:'本編の価格は '+price(r),players:'参加人数は '+people(r),
    loss:'ロスト率は '+loss(r),handouts:'HOは '+yesNo(r.ho)+'、秘匿HOは '+yesNo(r.secretHo),
    skills:'推奨技能は '+safe(r.recommended),pc:'新規は '+safe(r.newPC)+'、継続は '+safe(r.ongoingPC),
    setting:'舞台は '+safe(r.setting),story:safe(r.summary),
  })[turn.facet];
  const fallback=c.interrupted==='web'?'Web調査は未完了です。登録済みの候補を表示します。':
    c.interrupted==='rank'?'比較を完了できなかったため、DBの順で表示します。':'';
  const notes=[answer,conditions,...(kind==='results'?[mode,fallback,notice]:[]),mood,c.taste.avoid.length?'苦手な要素の記載がある候補を除きました。記載のない作品も含みます。':'',
    kind==='results'&&c.rows.length>1?'\n'+other:'',kind==='results'?question:''].filter(Boolean);
  const content=notes.join('\n');
  const result=page(`${c.index+1}　${safe(r.title)}`,more,controls);
  result.embeds[0].setAuthor({name:`${c.local?'DBのみ':c.source}　${turn.recommend?'おすすめ':kind==='details'?'詳細':'候補'}　${c.index+1}/${c.rows.length}`});
  return {...result,...say(content.length<=2000?content:notes.filter(n=>n!==('\n'+other)).join('\n'))};
}
