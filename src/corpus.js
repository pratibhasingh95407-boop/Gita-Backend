import { chapterCounts } from './content.js';

export function validateCorpus(input) {
  if (!Array.isArray(input) || input.length !== 700) throw Error('Expected 700 verses');
  const seen = new Set();
  return input.map(row => {
    const chapter = row.chapter_number;
    const verse = Number(row.verse_number);
    const id = chapter + ':' + verse;
    if (!Number.isInteger(chapter) || !Number.isInteger(verse) || verse < 1 ||
        verse > (chapterCounts[chapter-1] ?? 0) || seen.has(id) ||
        typeof row.text !== 'string' || !/\p{Script=Devanagari}/u.test(row.text)) {
      throw Error('Invalid or duplicate verse ' + id);
    }
    seen.add(id);
    return {_id:id, chapter, verse, text:row.text.trim(), transliteration:row.transliteration ?? '',
      source:'Gita Initiative', sourceUrl:'https://github.com/gita/gita/blob/main/data/verse.json',
      sourceReference:row.sourceReference || id, language:'sa'};
  });
}

export function normalizeEdition(input) {
  if (!Array.isArray(input) || input.length !== 701) return input;
  const opening = input.find(row => row.chapter_number === 13 && Number(row.verse_number) === 1);
  if (!opening?.text.includes('प्रकृतिं पुरुषं चैव')) throw Error('Unrecognized 701-verse edition');
  return input.filter(row => row !== opening).map(row => {
    if (row.chapter_number !== 13) return row;
    const verse = Number(row.verse_number);
    return {...row,verse_number:verse-1,sourceReference:'13:'+verse,
      text:row.text.trimEnd().replace(/।।13\.\d{1,2}।।$/u,'।।')};
  });
}
