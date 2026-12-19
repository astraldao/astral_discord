import {existsSync} from 'node:fs';
import {resolve} from 'node:path';

export function voicePython(env=process.env){
  return env.VOICEVOX_PYTHON||(existsSync('.voicevox-venv/bin/python')?resolve('.voicevox-venv/bin/python'):'python3');
}

// The local synthesizers do not need Discord, BeatAPI or update credentials.
export function voiceEnvironment(threads=1,source=process.env){
  const env={OMP_NUM_THREADS:'1',OPENBLAS_NUM_THREADS:'1',VOICEVOX_BACKUP_THREADS:String(threads),PYTHONUTF8:'1',PYTHONDONTWRITEBYTECODE:'1'};
  for(const key of ['PATH','HOME','TMPDIR','TEMP','TMP','SystemRoot','WINDIR','LANG','LC_ALL','LD_LIBRARY_PATH','VOICEVOX_ROOT','VOICEVOX_DICTIONARY']){
    if(source[key]!==undefined)env[key]=source[key];
  }
  return env;
}
