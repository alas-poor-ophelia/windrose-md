import { describe, it, expect } from 'vitest';
import { insertCodeBlockOnOwnLines } from '../../../src/core/codeBlockInsertion';

const BLOCK = '```windrose-map\nid: m\n```';

/** Applies the insertion to `doc`, where `|` marks the cursor (or `[`…`]` a selection). */
function insertInto(doc: string): string {
  const start = doc.includes('[') ? doc.indexOf('[') : doc.indexOf('|');
  const plain = doc.replace(/[[\]|]/g, '');
  const end = doc.includes(']') ? doc.indexOf(']') - 1 : start;
  const pos = (offset: number) => {
    const lines = plain.slice(0, offset).split('\n');
    return { line: lines.length - 1, ch: lines[lines.length - 1].length };
  };
  let out = '';
  insertCodeBlockOnOwnLines({
    getCursor: (which?: string) => pos(which === 'to' ? end : start),
    getLine: (line: number) => plain.split('\n')[line],
    replaceSelection: (text: string) => { out = plain.slice(0, start) + text + plain.slice(end); },
  } as never, BLOCK);
  return out;
}

describe('insertCodeBlockOnOwnLines', () => {
  it('breaks the line before a block inserted at the end of text', () => {
    expect(insertInto('A dungeon.|')).toBe('A dungeon.\n' + BLOCK);
  });

  it('breaks the line on both sides of a block inserted mid-line', () => {
    expect(insertInto('Empty |note')).toBe('Empty \n' + BLOCK + '\nnote');
  });

  it('adds nothing on an empty line', () => {
    expect(insertInto('Intro\n|\nOutro')).toBe('Intro\n' + BLOCK + '\nOutro');
  });

  it('measures the text around a selection, not the cursor', () => {
    expect(insertInto('[replace me]')).toBe(BLOCK);
    expect(insertInto('keep [this]')).toBe('keep \n' + BLOCK);
  });
});
