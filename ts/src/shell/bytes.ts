// The shell holds every text as bytes in a latin1 string (as bash and awk see them). A child process gets its
// arguments and environment as UTF-8 from Node, so a text goes back to its own bytes at that point. Bytes that are
// not UTF-8 cannot pass through a Node argument; they become U+FFFD (Node's own argv has the same limit).
export const toOs = (s: string): string => Buffer.from(s, 'latin1').toString('utf8');
export const allToOs = (a: readonly string[]): string[] => a.map(toOs);
