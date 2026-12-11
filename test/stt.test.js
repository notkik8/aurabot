import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { SpeechClient } from '../src/stt.js';
import { pcmToWav } from '../src/audio.js';

test('STT client sends a WAV with authentication and rejects a broken response', async () => {
  let broken = false;
  const server = createServer(async (request, response) => {
    response.setHeader('Content-Type', 'application/json');
    if (request.url === '/health') { response.end(JSON.stringify({ model: 'small', ready: true })); return; }
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    assert.equal(request.headers['x-stt-key'], 'test');
    assert.equal(request.headers['content-type'], 'audio/wav');
    assert.equal(Buffer.concat(chunks).toString('ascii', 0, 4), 'RIFF');
    response.end(JSON.stringify(broken ? { text: 5 } : { text: 'пантера', confidence: 0.9 }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const client = new SpeechClient({ sttUrl: `http://127.0.0.1:${server.address().port}`, sttSecret: 'test' });
  try {
    assert.equal((await client.health()).model, 'small');
    const result = await client.transcribe(pcmToWav(Buffer.alloc(192_000)), new AbortController().signal);
    assert.equal(result.text, 'пантера');
    broken = true;
    await assert.rejects(client.transcribe(pcmToWav(Buffer.alloc(192_000)), new AbortController().signal), /STT/);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
