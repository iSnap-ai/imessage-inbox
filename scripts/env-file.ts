import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';

/**
 * Reads and writes one variable of an env file without printing it. The file
 * is written with mode 0600: it holds signing secrets.
 */
export function readVar(file: string, name: string): string | null {
  if (!existsSync(file)) return null;
  const line = readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .find((l) => l.startsWith(`${name}=`));
  return line ? line.slice(name.length + 1).trim() : null;
}

export function writeVar(file: string, name: string, value: string): void {
  const lines = existsSync(file) ? readFileSync(file, 'utf8').split(/\r?\n/) : [];
  const i = lines.findIndex((l) => l.startsWith(`${name}=`));
  if (i >= 0) lines[i] = `${name}=${value}`;
  else lines.push(`${name}=${value}`);
  writeFileSync(file, lines.filter((l, n) => l !== '' || n < lines.length - 1).join('\n') + '\n', { mode: 0o600 });
  chmodSync(file, 0o600);
}

export function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

/** Loads the env file into process.env when Node supports it (20.12+). */
export function loadEnv(file: string): void {
  const load = (process as unknown as { loadEnvFile?: (f: string) => void }).loadEnvFile;
  if (existsSync(file) && load) load(file);
}
