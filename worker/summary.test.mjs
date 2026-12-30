import { strict as assert } from "node:assert";
import { summarize } from "./summary.mjs";
const lg = {salaryCapAmount:"100",includeIRWithSalary:"50",franchises:{franchise:[{id:"01",salaryCapAmount:"85"}]}};
const players = [
  {id:"a",status:"ROSTER",salary:"50.25",contractYear:"\t2"},
  {id:"b",status:"INJURED_RESERVE",salary:"20",contractYear:"0"},
];
const current = summarize(lg, players, [], "01");
assert.match(current,/2 players · \$70.25 · 2 yr/);
assert.match(current,/Team cap \$85 · estimated room \$24.75 · IR 50%/);
assert.match(summarize(lg, players),/Team cap unavailable/);
const adjusted = summarize(lg, players, [{id:"a",salary:90,contractYear:4},{id:"b",remove:true}],"01");
assert.match(adjusted,/Hypothetical .*1 player · \$90 · 4 yr/);
assert.match(adjusted,/estimated room -\$5/);
assert.equal(summarize(lg, players, [], "01"),current);
assert.match(summarize(lg, [...players,{id:"c",status:"TAXI_SQUAD",salary:"10",contractYear:""}], [], "01"),/2 yr \+ 1 unknown\n.*Taxi weighting unknown/);
assert.match(summarize({salaryCapAmount:"100"},[{...players[0],salary:""}]),/salary data incomplete/);
assert.match(summarize({salaryCapAmount:"100"},players[0]),/League cap \$100 · estimated room \$49.75/);
for (const changes of [[{id:"a",salary:-1}], [{id:"a",contractYear:1.5}], [{id:"a",remove:true,salary:0}], [{id:"a"}], [{id:"x",remove:true}], [{id:"a",salary:0},{id:"a",contractYear:1}]]) assert.throws(()=>summarize(lg,players,changes));
