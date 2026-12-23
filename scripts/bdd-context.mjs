// @ts-check
// Keep the walk order: it determines both the serialized lock and the order
// in which problems are shown.
/** @typedef {{rel:string, hash?:string, open?:string, problem?:string, owner:string|null}} FileEntry */

/** @param {FileEntry[]} entries */
export function indexTests(entries) {
  /** @type {FileEntry[]} */
  const sharedFiles = [];
  /** @type {Map<string, FileEntry[]>} */
  const filesByOwner = new Map();
  const order = new Map(entries.map((entry, i) => [entry, i]));
  for (const entry of entries) {
    if (!entry.owner) sharedFiles.push(entry);
    else {
      const owned = filesByOwner.get(entry.owner) ?? [];
      owned.push(entry);
      filesByOwner.set(entry.owner, owned);
    }
  }
  /** @param {string|null} owner */
  function select(owner) {
    if (!owner) return entries;
    const own = filesByOwner.get(owner) ?? [];
    if (!own.length) return sharedFiles;
    return [...sharedFiles, ...own].sort((a, b) => Number(order.get(a)) - Number(order.get(b)));
  }
  return { sharedFiles, filesByOwner, select };
}

/** @typedef {{problems:string[], legacy:string[], sealed:number, resolution?:{id:string, problem:string}}} RecordResult */

// A resolution's exact feature id is checked only on a feature query.
// Keep that check at its original position, even for case or filename aliases.
/** @param {RecordResult[]} entries @param {string|null} id */
export function summarizeRecords(entries, id) {
  /** @type {string[]} */
  const problems = [];
  /** @type {string[]} */
  const legacy = [];
  let sealed = 0;
  for (const entry of entries) {
    problems.push(...entry.problems);
    if (entry.resolution && id !== null && entry.resolution.id !== id) problems.push(entry.resolution.problem);
    legacy.push(...entry.legacy);
    sealed += entry.sealed;
  }
  return { problems, legacy, sealed };
}
