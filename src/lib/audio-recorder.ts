/**
 * Dynamic audio recording helper extracted for Phase 5 code splitting.
 * Loaded on demand via `import('../lib/audio-recorder')` inside the record handler.
 */
export interface StartedAudioRecording {
  recorder: MediaRecorder;
  stream: MediaStream;
  mimeType: string;
  chunks: Blob[];
}

export async function startAudioCapture(preferredMime: string): Promise<StartedAudioRecording> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    throw new Error('Este navegador não oferece suporte à gravação de áudio.');
  }
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const options: MediaRecorderOptions = preferredMime ? { mimeType: preferredMime } : {};
  const recorder = new MediaRecorder(stream, options);
  const chunks: Blob[] = [];
  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) chunks.push(ev.data);
  };
  return {
    recorder,
    stream,
    mimeType: recorder.mimeType || preferredMime || 'audio/mp4',
    chunks,
  };
}
