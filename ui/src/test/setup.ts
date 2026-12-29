// A test of plain functions runs in node (`// @vitest-environment node` at its top): a page takes about a second to
// make, and this is all the setup it needs. Every other test has a page, and what setupDom.ts watches for.
if (typeof document !== "undefined") await import("./setupDom");

export {};
