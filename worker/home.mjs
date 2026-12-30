const escape = value => String(value)
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;').replaceAll("'", '&#39;');

export function home(profile, season, status = null) {
  const name = escape(profile.name);
  const alias = escape(profile.alias);
  const franchise = profile.franchiseId ? escape(profile.franchiseId) : null;
  const url = 'https://www.myfantasyleague.com/' + encodeURIComponent(season)
    + '/home/' + encodeURIComponent(profile.leagueId);
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${alias} · MyFantasyLeague</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#10151c;color:#f7f8fb;font:1rem/1.55 system-ui,sans-serif}
main{max-width:690px;margin:7vh auto;padding:25px}header,section,footer{display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap}
header{border-bottom:1px solid #37404b;padding-bottom:1.15rem;font-weight:750}
svg{color:#ff917d;width:40px;vertical-align:middle;margin-right:10px}
small,.meta,footer{font-size:.875rem;color:#b7c3d1}
h1{font-size:clamp(2.25rem,6vw,3.4rem);margin:2rem 0 .8rem;line-height:1.1;letter-spacing:-.05em}
p{color:#c6d0da;margin:0 0 1.75rem}
section{border-top:1px solid #37404b;padding:20px 0}
h2{font-size:1.1rem;margin:0 0 5px}
a{color:inherit;text-underline-offset:5px;text-decoration-color:#a7b6c8}
article{border-radius:14px;background:#1c2632;padding:20px 22px;margin:18px 0 26px}
article p{margin:.6rem 0}a:hover{color:#ff917d}
.probe{display:inline-block;padding:9px 16px;border-radius:9px;background:#ff917d;color:#11161f;font-weight:700;text-decoration:none}
.probe:hover{background:#ffbba9;color:#11161f}.check{margin:0 0 16px;color:#d4e5fa}
@media(max-width:520px){main{margin:2vh auto}section{align-items:start;flex-direction:column}}
</style></head><body><main>
<header><span><svg viewBox="0 0 48 36" aria-hidden="true" stroke="currentColor" stroke-width="2.5" fill="none"><rect x="2" y="3" width="44" height="30" rx="6"/><path d="M10 3v30M38 3v30M24 3v30M17 8v4m0 4v4m0 4v4M31 8v4m0 4v4m0 4v4"/></svg>${alias} MFL</span><small>${escape(season)} season · Read only</small></header>
<h1>${name}</h1>
<p>${franchise
    ? '“My team” means franchise ' + franchise + '. Name a different team in your question to switch.'
    : 'Name a team or give its franchise ID when asking about a roster, draft picks, cap room or waivers. You can ask about the whole league without choosing a team.'}</p>
<section><div><h2>${franchise ? 'Franchise ' + franchise : 'All franchises'}</h2>
<div class="meta">League ${escape(profile.leagueId)} · ${franchise ? 'Default team set' : 'No default team'}</div></div>
<a href="${url}">Open ${alias} on MFL</a></section>
${status ? '<p class="check" role="status">' + escape(status) + '</p>' : ''}
<a class="probe" href="/?check=1">${status ? 'Check again' : franchise ? 'Check roster' : 'Check league'}</a>
<article><h2>Try asking in ChatGPT</h2>
<p>“List the teams in ${alias} and their franchise IDs.”</p>
<p>“Show me the five most recent trades involving a wide receiver.”</p></article>
<footer><span>Uses public MyFantasyLeague reports</span><a href="https://github.com/gsypolt/mfl-mcp-server">Based on MFL MCP Server</a></footer>
</main></body></html>`;
}
