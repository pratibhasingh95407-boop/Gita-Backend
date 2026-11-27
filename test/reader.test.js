import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {readFileSync} from 'node:fs';
import {normalizeEdition,validateCorpus} from '../src/corpus.js';
import {dayKey} from '../src/content.js';

const raw = JSON.parse(readFileSync(new URL('../data/verse.json',import.meta.url),'utf8'));
test('validates all 700 canonical references and records the Chapter 13 source reference',() => {
  const rows = normalizeEdition(raw);
  const verses = validateCorpus(rows);
  assert.equal(verses.length,700);
  assert.equal(verses.find(verse => verse._id==='13:1').sourceReference,'13:2');
  assert.throws(() => validateCorpus([...rows.slice(0,-1),rows[0]]),/duplicate/);
});
test('uses the local calendar day for daily content',() => {
  assert.equal(dayKey('Asia/Kolkata',new Date('2026-11-23T20:00Z')),'2026-11-24');
});
test('serves the reader and daily journeys without external services',async () => {
  delete process.env.MONGODB_URI;
  delete process.env.GITA_MONGODB_URI;
  delete process.env.USER_MONGODB_URI;
  const {app} = await import('../src/server.js');
  const server = app.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base = 'http://127.0.0.1:'+server.address().port;
  const get = async path => {
    const response = await fetch(base+path);
    assert.equal(response.status,200);
    return response.json();
  };
  try {
    const chapters = await get('/scripture/chapters');
    assert.equal(chapters.length,18);
    assert.equal(chapters.reduce((sum,chapter) => sum+chapter.count,0),700);
    assert.equal((await get('/scripture/verses?chapter=13')).length,34);
    const offlineChapter = await get('/scripture/verses?chapter=2&details=true');
    assert.equal(offlineChapter.length,72);
    assert.deepEqual(offlineChapter.find(verse => verse._id==='2:47').translations.map(item => item.language).sort(),['en','hi']);
    assert.equal((await get('/scripture/search?q=2%3A47'))[0]._id,'2:47');
    assert.equal((await get('/scripture/verse/2%3A47'))._id,'2:47');
    const daily = await get('/scripture/today?zone=Asia%2FKolkata');
    assert.match(daily._id,/^[0-9]+:[0-9]+$/);
    assert.deepEqual(daily.translations.map(row => row.language).sort(),['en','hi']);
    assert.equal((await get('/scripture/verse/2%3A47')).translations.length,2);
    const sharedHindi = (await get('/scripture/verse/12%3A13')).translations.find(row => row.language==='hi');
    assert.deepEqual(sharedHindi.verseIds,['12:13','12:14']);
    assert.equal((await get('/scripture/verse/12%3A14')).translations.find(row => row.language==='hi')._id,sharedHindi._id);
    assert.ok((await get('/daily')).practices.length);
    assert.equal((await get('/pricing')).currency,'INR');
    assert.equal((await fetch(base+'/scripture/verses?chapter=19')).status,400);
    assert.equal((await fetch(base+'/scripture/verse/13%3A35')).status,404);
    const voice = await fetch(base+'/voice/transcribe',{
      method:'POST',headers:{'Content-Type':'audio/webm'},body:Buffer.from([1,2,3])
    });
    assert.ok([401,503].includes(voice.status));
  } finally {
    await new Promise((resolve,reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
