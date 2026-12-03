import { setTimeout } from 'node:timers/promises';

// A controlled slow child for process supervision tests. It never reads or parses the input.
void setTimeout(60_000);
