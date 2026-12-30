import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import worker from '../dist/server/index.js';
import { home } from './home.mjs';

const profile = JSON.parse(readFileSync(new URL('../config/league.json', import.meta.url), 'utf8'));
const originalFetch = globalThis.fetch;
const seen = [];
const first = { MFL_FRANCHISE_ID: '51' };
const second = { MFL_FRANCHISE_ID: '0052' };

globalThis.fetch = async req => {
  const url = new URL(req);
  assert.equal(url.origin, 'https://api.myfantasyleague.com');
  assert.match(url.pathname, /^\/\d{4}\/export$/);
  const q = url.searchParams, league = q.get('L'), type = q.get('TYPE');
  const season = url.pathname.split('/')[1];
  assert.ok(!q.has('APIKEY') && !q.has('PASSWORD'));
  assert.equal(league, type === 'players' ? null : profile.history?.[season] ?? profile.leagueId);
  seen.push([type, league, season]);
  const fixtures = {
    league: { league: {
      id: league, name: profile.name, usesSalaries: '1', salaryCapAmount: '10000',
      franchises: { franchise: [{ id: '0051', name: 'Test Alpha' }, { id: '0052', name: 'Test Beta' }] },
    } },
    rosters: { rosters: { franchise: [
      { id: '0051', player: { id: '42', salary: '500', contractYear: '3', status: 'ROSTER' } },
      { id: '0052', player: { id: '45', salary: '800', contractYear: '2', status: 'ROSTER' } },
    ] } },
    players: { players: { player: [
      { id: '42', name: 'One, Test', position: 'S' },
      { id: '44', name: 'Three, Test', position: 'CB' },
      { id: '45', name: 'Four, Test', position: 'WR' },
    ] } },
    freeAgents: { freeAgents: { leagueUnit: { player: [{ id: '44' }, { id: '42' }, { id: '45' }] } } },
    playerScores: { playerScores: { playerScore: [{ id: '44', score: '3' }, { id: '42', score: '7' }] } },
    transactions: { transactions: { transaction: {
      type: 'TRADE', franchise: '0052', franchise2: '0051', timestamp: '1723450000',
      franchise1_gave_up: '45,', franchise2_gave_up: 'FP_0052_2027_1,',
    } } },
    futureDraftPicks: { futureDraftPicks: { franchise: [
      { id: '0051', futureDraftPick: { round: 1, year: 2027 } },
      { id: '0052', futureDraftPick: { round: 4, year: 2027 } },
    ] } },
  };
  assert.ok(type in fixtures, type);
  return Response.json(fixtures[type]);
};

async function rpc(method, params = {}, env = {}) {
  const response = await worker.fetch(new Request('https://test/mcp', {
    method: 'POST', body: JSON.stringify({ id: 7, jsonrpc: '2.0', method, params }),
  }), env);
  assert.equal(response.status, 200);
  const b = await response.json();
  assert.equal(b.id, 7);
  return b.result;
}

async function call(name, args = {}, env = {}, fail = false) {
  const data = await rpc('tools/call', { name: 'mfl_' + name, arguments: args }, env);
  assert.equal(!!data.isError, fail, name + ' returned ' + JSON.stringify(data));
  assert.equal(data.structuredContent, undefined);
  return data.content[0].text;
}

try {
  assert.ok((await rpc('server/discover')).capabilities.tools);
  assert.ok((await rpc('initialize')).serverInfo);
  const list = (await rpc('tools/list')).tools;
  assert.equal(list.length, 18);
  assert.ok(list.every(t => t.annotations.readOnlyHint && t.inputSchema.type === 'object'));
  await call('export', { type: 'import' }, {}, true);
  await call('export', { type: 'rules', params: { L: '12345' } }, {}, true);
  await call('get_roster', { league: '99999', franchise: '0051' }, {}, true);
  await call('get_roster', { league: profile.alias, season: '2026' }, {}, true);
  await call('submit_lineup', {}, {}, true);
  assert.equal(seen.length, 0);
  assert.ok((await call('list_leagues')).includes(profile.leagueId));

  for (const [tool, args] of [
    ['get_roster', {}], ['get_future_draft_picks', {}], ['cap_scenario', {}],
    ['compare_waivers', { position: 'DB' }], ['trade_partners', { want: 'WR' }],
  ]) await call(tool, args, {}, true);

  const a = await call('get_roster', { position: 'DB', franchise: '0051' });
  assert.match(a, /Test Alpha/);
  assert.match(a, /Test One/);
  assert.doesNotMatch(a, /Test Four/);
  assert.match(await call('get_roster', { franchise: 'Test Beta' }), /Test Four/);
  assert.match(await call('get_roster', { franchise: 'all' }), /Test One[\s\S]*Test Four/);
  assert.match(await call('get_roster', {}, first), /Test One/);
  assert.match(await call('get_roster', {}, second), /Test Four/);
  assert.match(await call('get_roster', { franchise: '0052' }, first), /Test Four/);
  await call('get_roster', {}, {}, true);
  await call('get_roster', { franchise: 'mine' }, {}, true);
  const history = String(profile.firstSeason);
  const past = await call('get_roster', { league: profile.leagueId, season: Number(history), franchise: '0051' });
  assert.ok(past.includes(history + ' season'));
  assert.ok(seen.some(([type, league, season]) => type === 'rosters' &&
    league === (profile.history?.[history] ?? profile.leagueId) && season === history));

  const picks = await call('get_future_draft_picks', {}, first);
  assert.match(picks, /2027 round 1/);
  assert.doesNotMatch(picks, /round 4/);
  assert.match(await call('get_future_draft_picks', { franchise: 'all' }), /round 1[\s\S]*round 4/);
  assert.match(await call('cap_scenario', { changes: [{ id: '45', remove: true }] }, second), /Hypothetical .*0 players/);
  await call('cap_scenario', { changes: [{ id: '42', remove: true }] }, second, true);
  assert.match(await call('trade_comparables', { position: 'WR', franchise: 'mine' }, first), /Test Four.*2027 round 1/);
  assert.match(await call('trade_partners', { want: 'WR', franchise: '0051' }), /Test Beta.*trades 1/);
  // The title names the selected franchise. Only the rows are potential partners.
  const partners = await call('trade_partners', { want: 'S', franchise: '0052' }, first);
  assert.match(partners, /Test Beta .*Active depth/);
  assert.match(partners, /\nTest Alpha .*Test One/);
  assert.doesNotMatch(partners, /\nTest Beta/);
  const waive = await call('compare_waivers', { position: 'DB' }, first);
  assert.match(waive, /Test One.*7[\s\S]*Available[\s\S]*Test Three/);
  assert.doesNotMatch(waive.split('Available')[1], /Test One/);

  const page = async env => (await worker.fetch(new Request('https://test/?check=1'), env)).text();
  const neutral = await page({});
  assert.match(neutral, /League verified · 2 franchises/);
  assert.doesNotMatch(neutral, /Test One|Test Four|0051|0052/);
  assert.match(await page(first), /Roster verified · 1 players?/);
  assert.doesNotMatch(home({ ...profile, name: '<script>', alias: '<script>' }, 2026, '<script>'), /<script>/);
  console.log('Worker tests passed for ' + profile.alias + ' including franchise selection, isolation and history.');
} finally {
  globalThis.fetch = originalFetch;
}
