// The shell holds every text as bytes in a latin1 string (as bash and awk see them). A child process gets its
// arguments and environment as UTF-8 from Node, so a text goes back to its own bytes at that point. Bytes that are
// not UTF-8 cannot pass through a Node argument; they become U+FFFD (Node's own argv has the same limit).
export const toOs = (s: string): string => Buffer.from(s, 'latin1').toString('utf8');
export const allToOs = (a: readonly string[]): string[] => a.map(toOs);
// an environment variable as the shell holds text (its UTF-8 bytes in a latin1 string); undefined when it is not set
// bash's awk reads characters in a UTF-8 locale, bytes in the C locale
export const utf8Locale = (): boolean => /utf-?8/i.test(process.env.LC_ALL || process.env.LC_CTYPE || process.env.LANG || '');
// latin1-held bytes as UTF-8 text (bad bytes: U+FFFD), with no list of chars in between (a long text is many MB)
export const utf8 = (s: string): string => new TextDecoder().decode(Buffer.from(s, 'latin1'));
// BSD cut -c1-<n>: characters in a UTF-8 locale (a text that is not UTF-8, or the C locale: bytes). GNU cut -c cuts
// bytes: there squad-ts differs from bash on purpose
export const clip = (s: string, n: number): string => {
  const u = utf8(s);
  return utf8Locale() && Buffer.from(u, 'utf8').toString('latin1') === s ? Buffer.from([...u].slice(0, n).join(''), 'utf8').toString('latin1') : s.slice(0, n);
};
export const envL = (k: string): string | undefined => { const v = process.env[k]; return v === undefined ? undefined : Buffer.from(v, 'utf8').toString('latin1'); };
