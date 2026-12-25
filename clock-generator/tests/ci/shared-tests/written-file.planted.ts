import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { it } from 'vitest';

it('writes a file', () => fs.writeFileSync(path.join(os.tmpdir(), 'planted'), ''));
