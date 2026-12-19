import {lobbyEntryGuide,destinationScreen,reservationScreen} from '../src/vc-entry-ui.js';
import {profileScreen} from '../src/profile-ui.js';
import {previewPanels} from './preview-panels.js';

const rooms=Array.from({length:28},(_,n)=>({id:String(n),parent:'卓一覧',name:`セッション${n+1}`,count:n%4,limit:6}));
const job={interaction:{id:'demo'},config:{seconds:5},started:true,moving:false,deadline:5000};
const s={id:'demo',name:'星川',words:[{surface:'星川',reading:'ホシカワ'}]};
const scenes=[
  ['入室先','空室と参加者のいるVCを切り替えられます。',destinationScreen(rooms.slice(0,7),5)],
  ['入室先の切り替え','多数のVCがある場合はページを送って選びます。',destinationScreen(rooms,5)],
  ['入室予約','別の非公開画面からも進み具合を確認し、移動開始まで取り消せます。',reservationScreen(job,rooms[1],1800)],
  ['自分の読み方','読み方が未登録の間は、登録と移動の操作だけを表示します。',profileScreen(s,null)],
  ['解除の確認','解除する前に、登録中と自動の告知文を見比べられます。',profileScreen({...s,view:'delete',deleteToken:'example'},'セイセン')],
  ['ロビーに未参加','ロビーと入室先の確認を同じ画面から開けます。',await lobbyEntryGuide({guild:{id:'111111111111111111',channels:{fetch:async id=>({type:2,id,permissionsFor:()=>({has:()=>true})})}},member:{},lobbyId:'222222222222222222'})],
];
process.stdout.write(previewPanels('v8.2　入室先と予約・読み方',scenes));
