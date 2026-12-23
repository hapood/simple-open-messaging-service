export function toggleSelectedSeqs(
  selected: ReadonlySet<number>,
  seqs: readonly number[],
): ReadonlySet<number> {
  if (!seqs.length) return selected;
  const clear = seqs.every((seq) => selected.has(seq));
  const next = new Set(selected);
  for (const seq of seqs) {
    if (clear) next.delete(seq);
    else next.add(seq);
  }
  return next;
}

export function excludeTombs(
  selected: ReadonlySet<number>,
  tombs: ReadonlyMap<number, unknown>,
): ReadonlySet<number> {
  let next: Set<number> | undefined;
  for (const seq of tombs.keys()) {
    if (selected.has(seq)) (next ??= new Set(selected)).delete(seq);
  }
  return next ?? selected;
}
