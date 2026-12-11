export class SpeechClient {
  constructor({ sttUrl, sttSecret }) {
    this.url = sttUrl.replace(/\/$/, '');
    this.secret = sttSecret;
  }
  async health() {
    const response = await fetch(`${this.url}/health`, { signal: AbortSignal.timeout(3000) });
    if (!response.ok) throw new Error('Распознаватель ещё загружается или недоступен.');
    return response.json();
  }
  async transcribe(wav, signal) {
    const response = await fetch(`${this.url}/transcribe`, {
      method: 'POST', body: wav,
      headers: { 'Content-Type': 'audio/wav', ...(this.secret ? { 'X-STT-Key': this.secret } : {}) },
      signal: AbortSignal.any([signal, AbortSignal.timeout(45_000)]),
    });
    if (!response.ok) throw new Error(`STT HTTP ${response.status}`);
    const result = await response.json();
    if (typeof result.text !== 'string' || !Number.isFinite(result.confidence)) {
      throw new Error('Некорректный ответ STT.');
    }
    return result;
  }
}
