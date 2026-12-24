import { createSignal } from 'solid-js';

import { isAndroidCompanion, prepareCompanionPiper } from '../socket/companion';
import { postBlob } from '../utils';

import { cleanupSpeechText, splitSpeechSentences } from './speech-text';

const PIPER_TTS_ENABLED_KEY = 'appweaver.tts.piper-enabled';
const PIPER_LENGTH_SCALE_MULTIPLIER = 1.2;

let currentAudio: HTMLAudioElement | null = null;
let cancelCurrentAudio: (() => void) | null = null;
let playbackRequestId = 0;
let playbackController: AbortController | null = null;

const [piperTtsEnabled, setPiperTtsEnabledState] = createSignal(
  !isAndroidCompanion &&
    typeof window !== 'undefined' &&
    window.localStorage.getItem(PIPER_TTS_ENABLED_KEY) === '1',
);

type SpeakWithPiperTtsProps = {
  text: string;
  startSentenceIndex: number;
  onSentenceStart: ((index: number, sentences: string[]) => void) | null;
  onPlaybackStart: (() => void) | null;
  onPlaybackEnd: (() => void) | null;
};

function setPiperTtsEnabled(enabled: boolean): void {
  if (!isAndroidCompanion) {
    window.localStorage.setItem(PIPER_TTS_ENABLED_KEY, enabled ? '1' : '0');
  }

  setPiperTtsEnabledState(enabled);
}

export function isPiperTtsEnabled(): boolean {
  return piperTtsEnabled();
}

export function disablePiperTts(): void {
  setPiperTtsEnabled(false);
  stopPiperTts();
}

function clearCurrentAudio(): void {
  cancelCurrentAudio?.();
}

type PiperAudio = { src: string; release: () => void };

async function generatePiperAudio(
  text: string,
  signal: AbortSignal | null,
): Promise<PiperAudio> {
  if (isAndroidCompanion) {
    return prepareCompanionPiper(text, signal);
  }

  const blob = await postBlob('/api/tts/piper', {
    text,
    lengthScale: PIPER_LENGTH_SCALE_MULTIPLIER,
  });

  const src = URL.createObjectURL(blob);

  return { src, release: () => URL.revokeObjectURL(src) };
}

async function playPiperAudio(params: {
  source: PiperAudio;
  requestId: number;
  onPlaybackStart: (() => void) | null;
  onPlaybackEnd: (() => void) | null;
}): Promise<void> {
  if (params.requestId !== playbackRequestId) {
    return;
  }

  const audio = new Audio(params.source.src);
  currentAudio = audio;

  await new Promise<void>((resolve, reject) => {
    let settled = false;

    function finish(error: Error | null, ended: boolean): void {
      if (settled) {
        return;
      }

      settled = true;
      audio.onended = null;
      audio.onerror = null;
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
      currentAudio = null;
      cancelCurrentAudio = null;

      if (ended) {
        params.onPlaybackEnd?.();
      }

      if (error) {
        reject(error);
      } else {
        resolve();
      }
    }

    cancelCurrentAudio = () => finish(null, false);
    audio.onended = () => finish(null, true);

    audio.onerror = () =>
      finish(new Error('Piper TTS playback failed.'), false);

    void audio
      .play()
      .then(() => {
        if (!settled && params.requestId === playbackRequestId) {
          params.onPlaybackStart?.();
        }
      })
      .catch((err) => {
        finish(err instanceof Error ? err : new Error(String(err)), false);
      });
  });
}

export async function preparePiperTts(): Promise<void> {
  const warmupText = 'Piper TTS is ready.';
  const source = await generatePiperAudio(warmupText, null);
  source.release();
  setPiperTtsEnabled(true);
}

export function stopPiperTts(): void {
  playbackRequestId += 1;
  playbackController?.abort();
  playbackController = null;
  clearCurrentAudio();
}

export function pausePiperTts(): boolean {
  if (currentAudio == null || currentAudio.paused) {
    return false;
  }

  currentAudio.pause();

  return true;
}

export function resumePiperTts(): boolean {
  if (currentAudio == null || !currentAudio.paused) {
    return false;
  }

  const audio = currentAudio;

  void audio.play().catch(() => {
    if (currentAudio === audio) {
      clearCurrentAudio();
    }
  });

  return true;
}

export async function speakWithPiperTts(
  props: SpeakWithPiperTtsProps,
): Promise<void> {
  stopPiperTts();
  const requestId = playbackRequestId;
  const sentences = splitSpeechSentences(props.text);

  if (sentences.length === 0) {
    return;
  }

  const controller = new AbortController();
  playbackController = controller;

  const startIndex = Math.max(
    0,
    Math.min(props.startSentenceIndex, sentences.length - 1),
  );

  async function prepareSentence(index: number): Promise<PiperAudio> {
    const speechSentence = cleanupSpeechText(sentences[index] ?? '');

    if (speechSentence.length === 0) {
      throw new Error('empty_tts_sentence');
    }

    return generatePiperAudio(speechSentence, controller.signal);
  }

  let next: Promise<PiperAudio> | null = prepareSentence(startIndex);

  try {
    for (let index = startIndex; next !== null; index += 1) {
      const pending = next;
      next = null;
      const source = await pending;

      try {
        if (requestId !== playbackRequestId) {
          return;
        }

        if (index + 1 < sentences.length) {
          next = prepareSentence(index + 1);
          void next.catch(() => undefined);
        }

        props.onSentenceStart?.(index, sentences);

        await playPiperAudio({
          source,
          requestId,
          onPlaybackStart: index === startIndex ? props.onPlaybackStart : null,
          onPlaybackEnd: next === null ? props.onPlaybackEnd : null,
        });
      } finally {
        source.release();
      }

      if (requestId !== playbackRequestId) {
        return;
      }
    }
  } catch (err) {
    if (!controller.signal.aborted) {
      throw err;
    }
  } finally {
    controller.abort();

    if (playbackController === controller) {
      playbackController = null;
    }

    void next?.then((source) => source.release()).catch(() => undefined);
  }
}
