export const SELECTION_METHOD='top3-support2-v1';
// New records use their saved selection order; old records retain their saved win rank.
export function selectionOrder(horses:any[]){
 const available=horses.filter(h=>h.mark!=='消'&&h._rank!=null&&h._rank!==''&&Number.isFinite(Number(h._rank))&&Number(h._rank)>0);
 const modern=available.length>0&&available.every(h=>h._selectionMethod===SELECTION_METHOD&&Number.isInteger(h._selectionRank)&&h._selectionRank>0)&&new Set(available.map(h=>h._selectionRank)).size===available.length;
 return [...available].sort((a,b)=>modern?a._selectionRank-b._selectionRank:a._rank-b._rank);
}
