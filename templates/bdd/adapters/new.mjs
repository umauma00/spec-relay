// The new system's twin of adapters/old.mjs: the same names, doing the same
// on the new system (adapters/new/<ID>.mjs is the twin of adapters/old/<ID>.mjs).
// The implementer writes them while building the new system; they are the one
// part of tests/bdd/ (with paths.json) that may change after the business
// review, so they must only translate (where a row is stored, which table),
// never decide whether a scenario passes.
export default {};
