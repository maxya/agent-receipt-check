import fs from 'node:fs/promises';
import path from 'node:path';
import type { ShowOptions } from '../args.js';
import { CliError } from '../errors.js';
import { loadReceipt, renderShow, showJson } from '../receipt/show.js';
import { receiptDirectory } from '../receipt/write.js';
import { resolveRoot } from '../root.js';

async function resolveLatestReceipt(cwd: string): Promise<string> {
  const root = await resolveRoot(cwd, null);
  const dir = await receiptDirectory(root);
  let entries: string[];
  try {
    entries = await fs.readdir(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new CliError('no receipts found; pass a <receipt-file> or run verify first');
    }
    throw err;
  }
  const latest = entries
    .filter((name) => name.endsWith('.json') && !name.endsWith('.tmp'))
    .sort()
    .at(-1);
  if (latest === undefined) {
    throw new CliError('no receipts found; pass a <receipt-file> or run verify first');
  }
  return path.join(dir, latest);
}

export async function runShow(opts: ShowOptions, cwd: string = process.cwd()): Promise<number> {
  const file = opts.file ?? (await resolveLatestReceipt(cwd));
  const result = await loadReceipt(file);

  if (result.kind === 'unreadable') {
    process.stderr.write(`error: could not read receipt: ${result.code}\n`);
    return 1;
  }
  if (result.kind === 'not-a-receipt') {
    process.stderr.write(`error: not a receipt: ${file}\n`);
    return 1;
  }

  if (opts.json) {
    const body = showJson(result.receipt, result.expected, result.actual, result.valid);
    process.stdout.write(`${JSON.stringify(body, null, 2)}\n`);
  } else if (result.valid) {
    process.stdout.write(renderShow(result.receipt));
  } else {
    process.stdout.write(
      `SEAL BROKEN — contents were modified after the receipt was written ` +
        `(stored ${result.expected}, computed ${result.actual})\n`,
    );
  }

  return result.valid ? 0 : 2;
}
