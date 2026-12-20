import { run } from './cli.mjs';

process.exitCode = run(process.argv.slice(2));
