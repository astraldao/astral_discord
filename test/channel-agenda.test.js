import test from 'node:test';
import assert from 'node:assert/strict';
import {ScheduleStore,scheduleEvent} from '../src/schedule-store.js';
import {channelAgenda,agendaRange,agendaLabel,scheduleWindow,agendaWeek} from '../src/schedule-agenda.js';
import {calendarAlt,calendarLayout,agendaWeekImage} from '../src/calendar-image.js';
import {channelAgendaScreen} from '../src/shared-schedule-ui.js';

const now=Date.parse('2026-12-31T23:30:00+09:00');
const input=(title,date,time='')=>({title,date,time,place:'private room',description:'private notes'});
const make=(...args)=>({id:args[0],revision:5,...scheduleEvent(input(...args))});
const agenda=(items,period='week',time=now)=>channelAgenda([{id:'p',title:'予定表',calendarId:'c'}],{agendaWindow:(_,a,b)=>scheduleWindow(items,a,b)},period,time);
test('agenda windows use Japanese midnight, keep ongoing events and count only the displayed part of an overnight session',()=>{
  const items=[
    make('finished','2026/12/31','20:00-23:30'),make('ending','2026/12/31','22:00-00:00'),
    make('carry','2026/12/31','22:30-01:00'),make('point','2026/12/31','23:30'),
    make('holiday','2026/12/20〜2027/01/02'),make('next','2027/01/01','00:00-00:30'),
    make('seven','2027/01/06','23:59'),make('eight','2027/01/07','00:00'),
    make('thirty','2027/01/29','23:59'),make('beyond','2027/01/30','00:00'),
  ];
  const ids=(period,time)=>agenda(items,period,time).events.map(e=>e.id);
  assert.deepEqual(ids('today'),['holiday','ending','carry','point']);
  assert.deepEqual(ids('tomorrow'),['holiday','carry','next']);
  assert.deepEqual(ids('week'),['holiday','ending','carry','point','next','seven']);
  assert.deepEqual(ids('month'),['holiday','ending','carry','point','next','seven','eight','thirty']);
  assert.deepEqual(ids('overlap'),['ending','carry','point','next']);
  assert.deepEqual(ids('today',now+60000),['holiday','ending','carry']);
  const first=agenda(items,'tomorrow');
  assert.equal(first.conflicts,2);
  assert.doesNotMatch(JSON.stringify(first),/private/);
  assert.match(agendaLabel(first.events[1],first.range),/翌01:00/);
  assert.match(agendaLabel(first.events[0],first.range),/2027\/1\/2/);
  assert.equal(agendaRange('week',Date.parse('2028-02-28T19:00Z')).today,'2028-02-29');
});
test('overlap marks every event once across calendars, including nested intervals and point events',async()=>{
  const store=new ScheduleStore(),a=await store.create('卓A'),b=await store.create('卓B');
  const add=(id,time,title=time)=>store.putEvent(id,null,input(title,'2027/01/01',time));
  await add(a,'','終日');await add(a,'12:00-15:00');await add(a,'12:15-12:30');
  await add(b,'13:00');await add(b,'14:00-15:00');await add(a,'15:00-16:00');
  await add(a,'16:00','卓1');await add(b,'16:00','卓2');await add(b,'17:00');
  const publications=[a,b].map((calendarId,i)=>({id:String(i),title:'卓'+i,calendarId}));
  const x=channelAgenda(publications,store,'overlap',now);
  assert.equal(x.conflicts,6);
  assert.deepEqual(x.events.map(e=>e.title),['12:00-15:00','12:15-12:30','13:00','14:00-15:00','卓1','卓2']);
  assert.ok(x.events.every(e=>e.overlap));
  assert.equal(x.events[2].publicationId,'1');assert.doesNotMatch(JSON.stringify(x),/private/);
  const later=channelAgenda(publications,store,'overlap',Date.parse('2027-01-01T15:01:00+09:00'));
  assert.deepEqual(later.events.map(e=>e.title),['卓1','卓2']);
});
test('agenda stays within display limits with long names, clips pages and retains only references in the session',()=>{
  const plan=agenda(Array.from({length:30},(_,n)=>make(String(n),'2027/01/01','19:00-20:00')));
  for(const e of plan.events){e.title='@everyone'+'*'.repeat(71);e.calendar='_'.repeat(60);}
  const s={id:'session',turn:2,agendaPage:99};
  const screen=channelAgendaScreen(s,plan);
  assert.equal(s.agendaPage,5);
  assert.equal(s.agenda.length,5);
  assert.doesNotMatch(JSON.stringify(s),/everyone/);
  assert.deepEqual(screen.allowedMentions.parse,[]);
  assert.ok(screen.components.length<=5);
  const raw=screen.embeds[0].toJSON();assert.doesNotMatch(raw.description,/@everyone/);
  assert.ok(raw.description.length<=4096);
  for(const row of screen.components){
    const c=row.toJSON().components;
    assert.ok(c.length<=3);
    for(const element of c)for(const option of element.options??[])assert.ok(option.label.length<=100&&(option.description?.length??0)<=100);
  }
  const empty=channelAgendaScreen(s,agenda([],'overlap'));
  assert.equal(s.agendaPage,0);assert.deepEqual(s.agenda,[]);
  assert.match(JSON.stringify(empty),/重なる予定はありません/);
});
test('week strip counts an overnight session on both days, leaves out midnight ends and can be disabled',()=>{
  const plan=agenda([
    make('carry','2026/12/31','21:00-00:01'),make('ends','2026/12/31','21:00-00:00'),
    make('three','2026/12/31〜2027/01/02'),make('seven','2027/01/06','23:59'),
  ]);
  const days=agendaWeek(plan);
  assert.deepEqual(days.map(d=>d.count),[3,2,1,0,0,0,1]);
  assert.deepEqual(days.map(d=>d.weekday),[...'木金土日月火水']);
  const s={id:'test',turn:1,agendaPage:0};
  const m=channelAgendaScreen(s,plan);
  assert.equal(m.files[0].name,'agenda-week.png');assert.match(m.files[0].description,/12\/31（木）3件、1\/1（金）2件/);
  assert.ok(m.files[0].attachment.length<20000);assert.deepEqual(s.dates,['2027-01-02','2027-01-06']);
  assert.equal(channelAgendaScreen(s,plan,false).files,undefined);
  assert.equal(channelAgendaScreen(s,agenda([])).files,undefined);
  assert.throws(()=>agendaWeekImage(days.slice(1)));
  assert.throws(()=>agendaWeekImage(days.map(d=>({...d,count:1001}))));
  assert.equal(agendaRange('2027-01-02',now+3600000).period,'2027-01-02');
  for(const value of ['today:1','2027-03-01','2026-12-30','__proto__','2026-12-35'])assert.throws(()=>agendaRange(value,now));
});
test('a very long accessible calendar description is clipped between complete Unicode characters',()=>{
  const events=Array.from({length:100},(_,i)=>make('🍀'.repeat(39)+i,'2026/12/31'));
  const alt=calendarAlt(calendarLayout('2026-12',events));
  assert.ok(alt.length<=1024);assert.equal(alt,alt.toWellFormed());assert.ok(alt.endsWith('…'));
});
