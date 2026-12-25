import type { WorkRound } from '../../shared/workSessions.js';

// A local heuristic, never an estimate of the remaining context window. Local
// rechecks have no model input and do not count as extra conversation turns.
export function inputTrend(rounds: WorkRound[]) {
  const relevant=rounds.filter(r=>!r.revalidatedFrom).slice(-3);
  if(relevant.length!==3||relevant.some(r=>!r.ended||r.phase!=='pending'||r.inputTokens==null||
    !Number.isSafeInteger(r.inputTokens)||r.inputTokens<=0))return;
  const values=relevant.map(r=>r.inputTokens!);
  const [first,second,last]=values;
  if(last<16000||second<=first||last<=second||last<first*1.25)return;
  return {values,cache:relevant[2].includedCacheRead};
}
