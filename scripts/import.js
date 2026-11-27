import { readFile } from 'node:fs/promises';
import OpenAI from 'openai';
import { connectGita } from '../src/databases.js';
import { normalizeEdition,validateCorpus } from '../src/corpus.js';
import { chapterCounts } from '../src/content.js';

const [, , filename, option] = process.argv;
if (!filename) throw Error('Pass the reviewed Gita Initiative verse JSON file');
const verses = validateCorpus(normalizeEdition(JSON.parse(await readFile(filename,'utf8'))));
if (option === '--validate') {
  console.log('Validated ' + verses.length + ' verses across 18 chapters');
} else {
  const connection = connectGita();
  if (!connection) throw Error('Set GITA_MONGODB_URI before importing scripture.');
  const {client,db} = connection;
  try {
    for (const name of ['gita_translations','gita_commentaries','gita_topics','gita_audio','gita_embeddings']) {
      await db.createCollection(name).catch(error => { if (error.code !== 48) throw error; });
    }
    await db.collection('gita_verses').createIndex({chapter:1,verse:1},{unique:true});
    await db.collection('gita_verses').bulkWrite(verses.map(({_id,...row}) => ({
      updateOne:{filter:{_id},update:{$set:row},upsert:true}
    })));
    await db.collection('gita_chapters').bulkWrite(chapterCounts.map((count,i) => ({
      updateOne:{filter:{_id:i+1},update:{$set:{count}},upsert:true}
    })));
    if (option === '--embed') {
      const openai = new OpenAI();
      const model = process.env.OPENAI_EMBEDDING_MODEL || 'text-embedding-3-small';
      for (let i=0;i<verses.length;i+=50) {
        const batch = verses.slice(i,i+50);
        const result = await openai.embeddings.create({model,input:batch.map(v => v.text + '\n' + v.transliteration)});
        await db.collection('gita_embeddings').bulkWrite(result.data.map(item => ({
          updateOne:{filter:{_id:batch[item.index]._id},update:{$set:{embedding:item.embedding,model}},upsert:true}
        })));
      }
    }
    console.log('Imported ' + verses.length + ' verses');
  } finally { await client.close(); }
}
