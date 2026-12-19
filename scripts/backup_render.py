"""Bounded synthesis adapters. Core 0.17's hidden renderer stays isolated here."""
import copy
import io
import time
import wave

MAX_FRAMES = 3750  # 40 seconds at the native 93.75 Hz; PCM remains below 8 MiB.
FIRST_FRAMES = 12
MAX_CHUNK_FRAMES = 192
CONTEXT_FRAMES = 28  # Core 0.17 renders 14 extra frames on each side.
FRAME_RATE = 93.75


def first_window(total, threads):
    if threads == 1:
        if 10 < total % MAX_CHUNK_FRAMES <= FIRST_FRAMES:
            return FIRST_FRAMES
        return 10
    return 18 if threads and threads > 1 else FIRST_FRAMES


def prefetch_head(frames, lead_ms, seconds_per_frame):
    """Spend only spare playback time, reserving 30% for scheduling jitter."""
    if not seconds_per_frame or lead_ms <= 0:
        return 0
    budget = min(2000, lead_ms) * .0007
    size = min(frames, MAX_CHUNK_FRAMES, int(budget / seconds_per_frame) - CONTEXT_FRAMES)
    return size if size >= min(frames, 48) else 0


def next_render_frames(remaining, part, previous_rate, head=0, first=FIRST_FRAMES):
    if part == 0:
        return min(head or first, remaining)
    cap = MAX_CHUNK_FRAMES
    # Preserve the conservative 10s target and the existing 15s hard deadline.
    if previous_rate and previous_rate > 0:
        cap = min(cap, max(16, int(10 / previous_rate)))
    if head:
        # The initial ramp is already buffered. Balance the remaining calls
        # instead of spending a separate native call on another short ramp.
        calls = (remaining + cap - 1) // cap
        return (remaining + calls - 1) // calls
    if part > 1:
        return min(remaining, cap)
    count = (remaining + cap - 1) // cap
    # Advance enough work into the second chunk to avoid an unnecessary final call.
    # Later chunks retain the original maximum-size schedule and native call shapes.
    size = min(remaining, max(min(48, cap), remaining - cap * (count - 1)))
    if part == 1 and previous_rate and previous_rate > 0:
        # Estimate the old ramp's longest playback starvation, accounting for context.
        # Keep its short second chunk if merging would exceed that estimated pause.
        rate = previous_rate * first / (first + CONTEXT_FRAMES)
        short = min(48, cap)
        pause = max(0, rate * (short + CONTEXT_FRAMES) - first / FRAME_RATE,
                    rate * (cap + CONTEXT_FRAMES) - short / FRAME_RATE)
        limit = max(short, int((pause + first / FRAME_RATE) / rate - CONTEXT_FRAMES))
        if size > limit:
            size = min(remaining, short)
    return size


def predicted_wait(plan, rate, first):
    """Return total and longest buffer underrun, in seconds."""
    lead = first / FRAME_RATE
    total = longest = 0.
    for frames in plan:
        lead -= (frames + CONTEXT_FRAMES) * rate
        if lead < 0:
            longest = max(longest, -lead)
            total -= lead
            lead = 0.
        lead += frames / FRAME_RATE
    return total, longest


def balanced_plan(remaining, first, measured, standard):
    """Distribute work across the existing native calls to avoid a long stall.

    For a proposed maximum pause each call can render only as many frames
    as the current buffer and that pause cover. Search for the smallest
    feasible pause, then independently reject any increase in total gaps.
    """
    rate = measured * first / (first + CONTEXT_FRAMES)
    cap = MAX_CHUNK_FRAMES
    if not 0 < rate < .04 or standard >= remaining or measured * cap > 10:
        return []
    baseline = [standard] + [cap] * ((remaining - standard) // cap)
    if (remaining - standard) % cap:
        baseline.append((remaining - standard) % cap)
    total, worst = predicted_wait(baseline, rate, first)
    if worst < .02:
        return []

    def fit(peak):
        lead, left, plan = first / FRAME_RATE, remaining, []
        for _ in baseline:
            size = min(int((peak + lead) / rate) - CONTEXT_FRAMES, left, cap)
            if size < 1:
                return []
            plan.append(size)
            left -= size
            if not left:
                return plan
            lead = max(0., lead - (size + CONTEXT_FRAMES) * rate) + size / FRAME_RATE
        return []

    lower, upper = 0., worst + .00001
    result = fit(upper)
    if not result:
        return []
    for _ in range(14):
        mid = (lower + upper) / 2
        candidate = fit(mid)
        if candidate:
            upper, result = mid, candidate
        else:
            lower = mid
    gap, peak = predicted_wait(result, rate, first)
    if gap > total + .00001 or peak > worst + .00001 or max(total - gap, worst - peak) < .02:
        return []
    return result


def packed_queries(query):
    """Keep pronunciation/pauses, but combine short accent phrases in later chunks."""
    index, phrases, used = 0, [], 0
    for phrase in query.accent_phrases:
        offset = 0
        while offset < len(phrase.moras):
            capacity = 2 if index == 0 else 12
            length = min(capacity - used, len(phrase.moras) - offset)
            piece = copy.copy(phrase)
            piece.moras = copy.deepcopy(phrase.moras[offset:offset + length])
            piece.accent = max(1, min(length, phrase.accent - offset))
            last = offset + length == len(phrase.moras)
            piece.pause_mora = copy.deepcopy(phrase.pause_mora) if last else None
            piece.is_interrogative = phrase.is_interrogative if last else False
            phrases.append(piece)
            offset += length
            used += length
            if used == capacity:
                part = copy.copy(query)
                part.accent_phrases = phrases
                part.pre_phoneme_length = .02 if index == 0 else 0
                part.post_phoneme_length = 0
                yield part
                index, phrases, used = index + 1, [], 0
    if phrases:
        part = copy.copy(query)
        part.accent_phrases = phrases
        part.pre_phoneme_length = .02 if index == 0 else 0
        part.post_phoneme_length = 0
        yield part


def checked_wav(wav):
    if not isinstance(wav, bytes) or not 44 < len(wav) <= 4 * 1024 * 1024:
        raise ValueError('Invalid audio')
    with wave.open(io.BytesIO(wav), 'rb') as source:
        if (source.getnchannels(), source.getsampwidth(), source.getframerate(), source.getcomptype()) != (2, 2, 48000, 'NONE'):
            raise ValueError('Invalid audio format')
        pcm = source.readframes(source.getnframes())
        if len(pcm) != source.getnframes() * 4 or not pcm:
            raise ValueError('Incomplete audio')
    return wav


class PackedRenderer:
    mode = 'packed'

    def __init__(self, synth):
        self.synth = synth

    def chunks(self, query, on_progress=lambda _: None, *, lead_ms=0, buffered=False):
        for part in packed_queries(query):
            progress = {'moras': sum(len(p.moras) for p in part.accent_phrases)}
            on_progress(progress)
            yield progress, checked_wav(self.synth.synthesis(part, 3))


class FeatureRenderer:
    mode = 'features'

    def __init__(self, synth, clock=time.monotonic, threads=None):
        self.threads = threads
        self.precompute = getattr(synth, '_Synthesizer__precompute_render')
        self.render = getattr(synth, '_Synthesizer__render')
        if not callable(self.precompute) or not callable(self.render):
            raise ValueError('Unavailable renderer')
        self.clock = clock
        self.seconds_per_frame = None

    def chunks(self, query, on_progress=lambda _: None, *, lead_ms=0, buffered=False):
        if not any(p.moras for p in query.accent_phrases):
            return
        began = self.clock() if lead_ms else 0
        feature = self.precompute(query, 3)
        count = feature.frame_length
        if type(count) is not int or not 1 <= count <= MAX_FRAMES or feature.frame_rate != FRAME_RATE:
            raise ValueError('Invalid feature dimensions')
        if lead_ms:
            lead_ms -= max(0, self.clock() - began) * 1000
        head = prefetch_head(count, lead_ms, self.seconds_per_frame)
        if buffered:
            # Whole-message playback can use every native call efficiently.
            # Retain a conservative limit when warmup or a previous post ran slowly.
            cap = MAX_CHUNK_FRAMES
            if self.seconds_per_frame:
                cap = min(cap, max(16, int(10 / self.seconds_per_frame) - CONTEXT_FRAMES))
            head = min(count, cap)
        first = first_window(count, self.threads)
        plan = []
        start, part, previous_rate = 0, 0, None
        while start < count:
            size = next_render_frames(count - start, part, previous_rate, head, first)
            if part == 1 and not head and previous_rate and self.threads:
                plan = balanced_plan(count - start, first, previous_rate, size)
            if plan:
                # Slowdown or invalidated timing budget: resume capped sizes.
                if previous_rate * plan[0] > 10:
                    plan = []
                else:
                    size = plan.pop(0)
            stop = min(count, start + size)
            progress = {'frameStart': start, 'frameEnd': stop, 'frames': count}
            on_progress(progress)
            began = self.clock()
            pcm = self.render(feature, start, stop)
            elapsed = max(0, self.clock() - began)
            if not isinstance(pcm, bytes) or len(pcm) != (stop - start) * 2048:
                raise ValueError('Invalid rendered audio')
            previous_rate = elapsed / (stop - start)
            if elapsed:
                # React immediately to slowdowns, but do not extrapolate from
                # one unusually fast native call when preparing the next post.
                rate = elapsed / (size + CONTEXT_FRAMES)
                self.seconds_per_frame = max(rate, ((self.seconds_per_frame or rate) + rate) / 2)
            output = io.BytesIO()
            with wave.open(output, 'wb') as target:
                target.setnchannels(2)
                target.setsampwidth(2)
                target.setframerate(48000)
                target.writeframes(pcm)
            yield progress, checked_wav(output.getvalue())
            start, part = stop, part + 1


def prepare_renderer(synth, query, version=None, on_prepare=lambda _: None, *, threads=None):
    if version is None:
        try:
            from voicevox_core import __version__
            version = __version__
        except ImportError:
            version = ''
    if version == '0.17.0':
        try:
            renderer = FeatureRenderer(synth, threads=threads)
            on_prepare('warmup-features')
            warmup = list(renderer.chunks(query))
            if not warmup or sum(len(wav) for _, wav in warmup) > 8 * 1024 * 1024:
                raise ValueError('Invalid warmup')
            return renderer, warmup
        except Exception:
            # No data has been emitted. Do not change adapters partway through a channel post.
            pass
    renderer = PackedRenderer(synth)
    on_prepare('warmup-packed')
    warmup = list(renderer.chunks(query))
    if not warmup or sum(len(wav) for _, wav in warmup) > 8 * 1024 * 1024:
        raise ValueError('Invalid warmup')
    return renderer, warmup
