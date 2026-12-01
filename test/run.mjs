// Zero-dependency test runner for the edition/source/prefetch state modules.
//   node test/run.mjs   (or: npm test)
const files = ['./edition.test.mjs', './sources.test.mjs', './prefetch.test.mjs'];

let failed = 0;
for (const f of files) {
  console.log(`\n— ${f}`);
  try {
    await import(f);
  } catch (err) {
    failed++;
    console.error(`Runner error in ${f}:`, err);
  }
}
// Give every test file's microtask queue a final drain.
await new Promise((r) => setTimeout(r, 200));
if (process.exitCode) failed++;
if (failed) {
  console.error(`\n${failed} test file(s) reported failures.`);
  process.exit(1);
}
console.log('\nAll test files completed.');
