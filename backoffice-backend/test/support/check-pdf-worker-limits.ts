import { match } from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const limits = readFileSync('/proc/self/limits', 'utf8');
match(limits, /^Max data size\s+268435456\s+268435456\s+bytes[ \t]*$/mu);
match(limits, /^Max core file size\s+0\s+0\s+bytes[ \t]*$/mu);
