import {recordKeys,validateRecord} from './scenario-record.js';

// Manually checked public listing facts, never a downloaded scenario or
// background crawler. Do not refresh the timestamp on installs or upgrades.
export const starterChecked=Date.parse('2026-12-23T02:57:00Z');
function listing(id,data){
  const link=`https://booth.pm/ja/items/${id}`;
  const empty=Object.fromEntries(recordKeys.map(k=>[k,null]));
  return validateRecord({...empty,system:'CoC',circle:'サイコロウパル',currency:'JPY',saleUrl:link,sourceUrl:link,...data});
}
export const starterRecords=[
  listing(647539,{title:'星の神話、エンドロール',minPlayers:3,maxPlayers:3,voiceMin:360,voiceMax:480,price:600,
    spll:'107588',format:'シティ',setting:'現代日本・英国',recommended:'英語・オカルト・天文学・音楽',
    summary:'神戸で暮らす友人に誘われ、探索者たちは英国へ。旅の先で人々の思惑と歴史が交錯する。'}),
  listing(8914960,{title:'煉瓦と硝子（無料版）',edition:'6版',minPlayers:2,maxPlayers:2,voiceMin:480,voiceMax:480,
    setting:'現代日本・軽井沢',theme:'RP重視・うちよそ',ho:true,secretHo:true,loss:'可能性あり',spll:'E186274',price:0,
    summary:'初夏の軽井沢で小説家の様子を見てくる依頼を受け、かつての親友同士が十五年ぶりに再会する。描写の補完が必要な簡易版。'}),
  listing(3319223,{title:'白百合の殻',edition:'6版・7版',minPlayers:2,maxPlayers:2,otherMin:360,otherMax:480,
    setting:'孤島の学園',ho:true,loss:'高',price:1000,
    summary:'孤島の学園で姉妹の関係を結んだ少女たちが、力を合わせて脱出を目指す。公式ページに描写に関する注意あり。'}),
];
