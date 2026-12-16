/**
 * Resolve a species to its English Wikipedia article, once, on the server —
 * never from a visitor's browser.
 *
 *   1. a manual override (data/wikipedia-overrides.json: {"Sci name": "Article title"})
 *   2. Wikidata: the item whose taxon name (P225) is the scientific name → its enwiki title
 *   3. the scientific name itself as the article title (usually a redirect)
 *
 * BirdNET uses eBird names and Wikipedia often follows IOC, so a few species need
 * the override. Only fixed Wikimedia hosts are ever called.
 * @module collector/wikipedia
 */

import {fetchJson} from './http.js';

const WIKIDATA = 'https://www.wikidata.org/w/api.php';
const SUMMARY = 'https://en.wikipedia.org/api/rest_v1/page/summary/';

/**
 * @typedef {Object} WikiEntry
 * @property {'ok' | 'missing'} status
 * @property {string} [via]          'override' | 'wikidata' | 'scientific-name'
 * @property {string} [title]
 * @property {string} [url]
 * @property {string} [description]  short phrase, e.g. "Species of bird"
 * @property {string} [extract]      the summary paragraph (CC BY-SA)
 * @property {{url: string, width: number, height: number} | null} [photo] the article's lead image
 * @property {string} [wikidataId]
 * @property {string} [credit]
 */

/**
 * @param {Object} cfg
 * @param {string} cfg.userAgent
 * @param {Record<string, string>} [cfg.overrides]
 * @param {typeof fetch} [cfg.fetchImpl]
 * @param {number} [cfg.timeoutMs]
 */
export function createWikipedia(cfg) {
  const fetchImpl = cfg.fetchImpl ?? fetch;
  const opts = {headers: {'user-agent': cfg.userAgent, 'api-user-agent': cfg.userAgent}, timeoutMs: cfg.timeoutMs};
  const overrides = cfg.overrides ?? {};

  /** @param {string} title @returns {Promise<Omit<WikiEntry, 'via'> | null>} */
  async function summary(title) {
    const res = await fetchJson(fetchImpl, `${SUMMARY}${encodeURIComponent(title.replace(/ /g, '_'))}?redirect=true`, opts);
    if (res.status === 404) return null;
    if (res.status !== 200 || !res.json) throw new Error(`wikipedia summary responded ${res.status}`);
    const j = res.json;
    if (j.type !== 'standard' || !j.extract) return null; // disambiguation pages etc.
    const page = j.content_urls?.desktop?.page;
    return {
      status: 'ok',
      title: String(j.title),
      url: typeof page === 'string' ? page : `https://en.wikipedia.org/wiki/${encodeURIComponent(String(j.title).replace(/ /g, '_'))}`,
      description: j.description ? String(j.description) : undefined,
      extract: String(j.extract),
      photo: j.thumbnail?.source
        ? {url: String(j.thumbnail.source), width: Number(j.thumbnail.width), height: Number(j.thumbnail.height)}
        : null,
      wikidataId: j.wikibase_item ? String(j.wikibase_item) : undefined,
      credit: 'Text from Wikipedia, licensed CC BY-SA 4.0',
    };
  }

  /** @param {string} sciName @returns {Promise<string | null>} enwiki title */
  async function titleFromWikidata(sciName) {
    const search = new URLSearchParams({
      action: 'query',
      list: 'search',
      srsearch: `haswbstatement:"P225=${sciName.replace(/"/g, '')}"`,
      srlimit: '1',
      format: 'json',
    });
    const found = await fetchJson(fetchImpl, `${WIKIDATA}?${search}`, opts);
    if (found.status !== 200 || !found.json) throw new Error(`wikidata search responded ${found.status}`);
    const qid = found.json.query?.search?.[0]?.title;
    if (typeof qid !== 'string' || !/^Q\d+$/.test(qid)) return null;
    const ent = new URLSearchParams({action: 'wbgetentities', ids: qid, props: 'sitelinks', sitefilter: 'enwiki', format: 'json'});
    const got = await fetchJson(fetchImpl, `${WIKIDATA}?${ent}`, opts);
    if (got.status !== 200 || !got.json) throw new Error(`wikidata entity responded ${got.status}`);
    const title = got.json.entities?.[qid]?.sitelinks?.enwiki?.title;
    return typeof title === 'string' ? title : null;
  }

  return {
    /**
     * @param {string} sciName
     * @returns {Promise<WikiEntry>} status 'missing' when nothing matched (add an override)
     */
    async resolve(sciName) {
      const override = overrides[sciName];
      if (override) {
        const s = await summary(override);
        if (s) return {...s, via: 'override'};
      }
      const title = await titleFromWikidata(sciName);
      if (title) {
        const s = await summary(title);
        if (s) return {...s, via: 'wikidata'};
      }
      const s = await summary(sciName);
      if (s) return {...s, via: 'scientific-name'};
      return {status: 'missing'};
    },
  };
}
