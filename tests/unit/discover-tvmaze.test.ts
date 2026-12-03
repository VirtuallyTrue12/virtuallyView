import { describe, expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.VV_DATA_DIR = mkdtempSync(join(tmpdir(), 'vv-discover-'));

describe('TVmaze rows', () => {
  test('a full show becomes a compact row', async () => {
    const { parseTvmazeShow } = await import('../../apps/server/src/services/discover-tvmaze.js');
    const row = parseTvmazeShow({
      id: 1, name: 'Under the Dome', type: 'Scripted', language: 'English', genres: ['Drama', 'Thriller'], premiered: '2013-06-24', rating: { average: 6.6 }, weight: 100,
      network: { name: 'CBS' }, externals: { thetvdb: 264492, imdb: 'tt1553656' }, image: { medium: 'http://static.tvmaze.com/m.jpg' }, summary: '<p>x</p>'
    });
    expect(row).toEqual({ id: 1, name: 'Under the Dome', year: 2013, genres: ['Drama', 'Thriller'], language: 'English', network: 'CBS', type: 'Scripted', rating: 6.6, weight: 100, poster: 'https://static.tvmaze.com/m.jpg', tvdb: 264492, imdb: 'tt1553656' });
  });

  test('missing fields are tolerated; a web channel stands in for the network; no id or name is skipped', async () => {
    const { parseTvmazeShow } = await import('../../apps/server/src/services/discover-tvmaze.js');
    expect(parseTvmazeShow({ id: 5, name: 'Bare', genres: null, rating: { average: null }, image: null, network: null, webChannel: { name: 'Netflix' }, externals: {} }))
      .toEqual({ id: 5, name: 'Bare', genres: [], network: 'Netflix', weight: 0 });
    expect(parseTvmazeShow({ name: 'No id' })).toBeNull();
    expect(parseTvmazeShow({ id: 2 })).toBeNull();
    expect(parseTvmazeShow(null)).toBeNull();
  });

  test('HTML is stripped from summaries', async () => {
    const { stripHtml } = await import('../../apps/server/src/services/discover-tvmaze.js');
    expect(stripHtml('<p><b>Show</b> is a &amp; &quot;story&quot; &#39;x&#39;.<br>Next</p>')).toBe(`Show is a & "story" 'x'.Next`);
    expect(stripHtml(null)).toBe('');
  });

  test('only popular, well-rated shows are kept', async () => {
    const { worthSuggesting } = await import('../../apps/server/src/services/discover-tvmaze.js');
    expect(worthSuggesting({ id: 1, name: 'a', genres: [], weight: 80, rating: 7 })).toBe(true);
    expect(worthSuggesting({ id: 1, name: 'a', genres: [], weight: 79, rating: 9 })).toBe(false);
    expect(worthSuggesting({ id: 1, name: 'a', genres: [], weight: 99, rating: 6.9 })).toBe(false);
    expect(worthSuggesting({ id: 1, name: 'a', genres: [], weight: 99 })).toBe(false);
  });
});
