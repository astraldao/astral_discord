import {writeFile} from 'node:fs/promises';
import {previewPanels} from './preview-panels.js';
import {ScheduleStore} from '../src/schedule-store.js';
import {channelAgenda} from '../src/schedule-agenda.js';
import {channelAgendaScreen} from '../src/shared-schedule-ui.js';

// Fictional tables, no file-backed calendars or Discord requests.
const store=new ScheduleStore(),now=Date.parse('2026-10-29T20:15:00+09:00');
const calendars=[];
for(const title of ['週末の卓','交流会','お知らせ']){
  const calendarId=await store.create(title);
  calendars.push({calendarId,title,id:String(calendars.length)});
}
for(const [n,date,title,time=''] of [
  [0,'10/29','月の庭・第一夜','19:00-22:30'],
  [1,'10/29','ボードゲーム会','21:00-23:00'],
  [0,'10/30','図書室の秘密','19:30-23:30'],
  [2,'10/31','ハロウィン企画'],
  [1,'10/31','衣装のお披露目会','17:00-18:30'],
  [0,'10/31','月の庭・第二夜','22:00-01:00'],
  [0,'11/03','謎解き大会','14:00-18:00'],
  [1,'11/03','初心者向け説明会','16:00-17:00'],
])await store.putEvent(calendars[n].calendarId,null,{title,date:`2026/${date}`,time,place:'',description:''});
const show=(period,page=0)=>channelAgendaScreen({id:'agenda',turn:1,agendaPage:page},channelAgenda(calendars,store,period,now));
const week=show('week');
if(process.argv[2])await writeFile(process.argv[2],week.files[0].attachment);
process.stdout.write(previewPanels('v8.1　このチャンネルの予定',[
  ['7日間をまとめて見る','今日からの7日間を並べ、日をまたぐ卓は両日に数えます。',week],
  ['次のページ','詳細画面から開いていたページに戻れます。',show('week',1)],
  ['明日の予定','終日と時刻指定の両方を日本時間で確認します。',show('tomorrow')],
  ['時刻の重なり','実際に時間が重なる予定だけを一覧にします。',show('overlap')],
]));
