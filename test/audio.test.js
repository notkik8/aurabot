import test from 'node:test';
import assert from 'node:assert/strict';
import prism from 'prism-media';
import { once } from 'node:events';
import { generateDependencyReport } from '@discordjs/voice';
import { pcmToWav, rms } from '../src/audio.js';

test('WAV header describes the actual PCM format and silence has zero RMS', () => {
  const pcm = Buffer.alloc(192_000);
  const wav = pcmToWav(pcm);
  assert.equal(wav.readUInt32LE(40), pcm.length);
  assert.equal(wav.readUInt32LE(24), 48_000);
  assert.equal(wav.readUInt16LE(22), 2);
  assert.equal(wav.readUInt32LE(28), 192_000);
  assert.equal(rms(pcm), 0);
});

test('installed Opus decoder actually decodes a Discord-format silence packet', async () => {
  const decoder = new prism.opus.Decoder({ rate: 48_000, channels: 2, frameSize: 960 });
  const chunks = [];
  decoder.on('data', chunk => chunks.push(chunk));
  const done = once(decoder, 'end');
  decoder.end(Buffer.from([0xf8, 0xff, 0xfe]));
  await done;
  assert.equal(Buffer.concat(chunks).length, 960 * 2 * 2);
  const report = generateDependencyReport();
  assert.ok(!report.includes('@snazzah/davey: not found'), 'DAVE native module must load');
});
