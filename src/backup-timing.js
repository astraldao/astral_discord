// A rolling window is for messages submitted while the reader was free.
// The all-message counters still include queued and paused posts.
const windowSize=40;
const time=value=>Number.isSafeInteger(value)&&value>=0&&value<=3600000;
export function recordFreeStart(metrics,ms){
  if(!time(ms))return;
  const times=metrics.freeStarts??=[];
  if(times.length>=windowSize)times.shift();
  times.push(ms);
}
export function freeStartStats(metrics){
  const times=metrics?.freeStarts;
  if(!Number.isSafeInteger(metrics?.started)||!Array.isArray(times)||times.length<1||times.length>windowSize||times.length>metrics.started||!times.every(time))return null;
  const data=[...times].sort((a,b)=>a-b),count=data.length;
  return {count,within:data.filter(ms=>ms<=300).length,
    median:Math.round((data[Math.floor((count-1)/2)]+data[Math.floor(count/2)])/2),p95:data[Math.ceil(count*.95)-1]};
}
export function freeStartLine(stats){
  if(!stats)return '';
  const values=stats.count>=2?` · 中央値 ${stats.median}ms`:'';
  return `すぐ再生・待ちなしの直近 **${stats.within}/${stats.count}件** が300ms以内${values}${stats.count>=20?` · 95%点 ${stats.p95}ms`:''}`;
}

// Player time includes silence inserted on starvation. Resource time counts
// only Opus packets read. A normal end also has five 20 ms padding packets.
export function playbackGap(state,resource){
  if(!state||state.resource!==resource||resource?.silenceRemaining!==0||!resource.playStream?.readableEnded)return;
  const {playbackDuration:played}=state,{playbackDuration:audio,silencePaddingFrames:padding}=resource;
  if(!time(played)||!time(audio)||audio<=0||!Number.isSafeInteger(padding)||padding<0||padding>20)return;
  const gap=played-audio-20*padding;
  if(gap<0||gap%20||gap>60000)return;
  return gap;
}
export function gapStats(metrics){
  if(!time(metrics?.lastGapMs)||metrics.lastGapMs>60000||metrics.lastGapMs%20)return null;
  return {ms:metrics.lastGapMs};
}
export const gapLine=stats=>stats?`前回の再生中の音声待ち **${stats.ms}ms**`:'';
