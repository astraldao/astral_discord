import {AudioResource} from '@discordjs/voice';

// The worker already produces Discord-ready Opus packets. Construct the same
// pass-through resource (including five silence frames) without asking the
// generic media pipeline to probe local FFmpeg binaries on first playback.
export function opusResource(packets){
  return new AudioResource([],[packets],null,5);
}
